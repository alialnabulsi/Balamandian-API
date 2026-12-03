import type { Pool, PoolClient } from 'pg';
import { HttpError } from '../../shared/http-error.js';
import type { AuthenticatedSession } from '../auth/auth.types.js';
import type { ResponseUsage } from '../../integrations/openai/response-stream.js';
import type { ChatConfig } from './chat-config.js';
import {
  promptVersion,
  type CitationRef,
  type HistoryTurn,
} from './chat-prompt.js';
import type { KnowledgeLocale } from './knowledge.types.js';
import type { KnowledgeSource } from './knowledge-retrieval.repository.js';

export type Status = 'streaming' | 'completed' | 'cancelled' | 'failed';
export interface GenerationIds {
  generationId: string;
  userMessageId: string;
  assistantMessageId: string;
}
export interface GenerationView extends GenerationIds {
  status: Status;
  body: string | null;
  citations: CitationView[];
  failureCode: string | null;
}
export interface CitationView {
  articleId: string;
  version: number;
  title: string;
  heading: string | null;
  availability: 'current' | 'updated' | 'unavailable';
  source: KnowledgeSource | null;
}
export interface Job extends GenerationIds {
  owner: string;
  session: string;
  conversationId: string;
  turn: number;
  text: string;
  locale: KnowledgeLocale;
  contextArticleId: string | null;
  createdAt: Date;
  deadline: Date;
}
export type Begin = { key: string; hash: string } & (
  | {
      kind: 'send';
      text: string;
      locale: KnowledgeLocale;
      contextArticleId: string | null;
    }
  | { kind: 'regenerate'; userMessageId: string }
);

interface Conversation {
  conversationId: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
}
const summary = `id AS "conversationId",title,created_at AS "createdAt",updated_at AS "updatedAt"`;
const activeSession = `s.user_id=$1 AND s.id=$2 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
  AND u.status='active' AND u.email_verified_at IS NOT NULL`;
const windows = `(VALUES ('minute'::text,date_trunc('minute',$2::timestamptz)),('day'::text,date_trunc('day',$2::timestamptz,'UTC')))`;
const citeSql = `LEFT JOIN LATERAL (
  SELECT jsonb_agg(jsonb_build_object('articleId',x.article_id,'version',x.article_version,'title',r.title,
    'heading',x.heading,'availability',CASE WHEN p.article_id IS NULL THEN 'unavailable' WHEN p.version=x.article_version THEN 'current' ELSE 'updated' END,
    'source',CASE WHEN p.article_id IS NULL THEN NULL ELSE jsonb_build_object('key',s.source_key,'url',s.url,'label',s.label,'locator',s.locator) END)
    ORDER BY x.ordinal) AS items
  FROM public.ai_citation x JOIN public.guide_article_revision r ON (r.article_id,r.version)=(x.article_id,x.article_version)
  JOIN public.guide_article_source s ON (s.article_id,s.version,s.source_key)=(x.article_id,x.article_version,x.source_key)
  LEFT JOIN public.guide_published_article p ON p.article_id=x.article_id WHERE x.assistant_message_id=m.id
) refs ON true`;

export function notFound() {
  return new HttpError(
    404,
    'NOT_FOUND',
    'The requested assistant resource was not found.',
  );
}
export function contextUnavailable() {
  return new HttpError(
    404,
    'CONTEXT_UNAVAILABLE',
    'This Guide article is no longer available.',
  );
}
export function sessionEnded() {
  return new HttpError(
    401,
    'UNAUTHENTICATED',
    'A valid application session is required.',
  );
}

export class ChatRepository {
  constructor(
    private readonly pool: Pool,
    private readonly config: ChatConfig,
  ) {}

  async create(owner: string, title: string) {
    return (
      await this.pool.query<Conversation>(
        `INSERT INTO public.ai_conversation(user_id,title) VALUES($1,$2) RETURNING ${summary}`,
        [owner, title],
      )
    ).rows[0]!;
  }

  async list(
    owner: string,
    limit: number,
    after: { at: string; id: string } | null,
  ) {
    return (
      await this.pool.query<Conversation & { cursorAt: string }>(
        `SELECT ${summary},
      to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorAt"
      FROM public.ai_conversation WHERE user_id=$1 AND ($2::timestamptz IS NULL OR updated_at<$2 OR (updated_at=$2 AND id>$3))
      ORDER BY updated_at DESC,id LIMIT $4`,
        [owner, after?.at ?? null, after?.id ?? null, limit + 1],
      )
    ).rows;
  }

  async rename(owner: string, id: string, title: string) {
    const row = (
      await this.pool.query<Conversation>(
        `UPDATE public.ai_conversation SET title=$3,updated_at=greatest(updated_at,clock_timestamp())
      WHERE user_id=$1 AND id=$2 RETURNING ${summary}`,
        [owner, id, title],
      )
    ).rows[0];
    if (!row) throw notFound();
    return row;
  }

  async delete(owner: string, id: string) {
    return this.transaction(async (client) => {
      await this.lockConversation(client, owner, id);
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM public.ai_generation WHERE conversation_id=$1 AND status='streaming'`,
        [id],
      );
      await client.query(
        `DELETE FROM public.ai_conversation WHERE id=$1 AND user_id=$2`,
        [id, owner],
      );
      return rows.map((row) => row.id);
    });
  }

  async historyPage(
    owner: string,
    id: string,
    limit: number,
    before: number | null,
  ) {
    return this.transaction(async (client) => {
      await this.lockConversation(client, owner, id, 'SHARE');
      await this.recover(client, id);
      const { rows } = await client.query<{
        turnNo: number;
        user: unknown;
        assistantAttempts: unknown[];
      }>(
        `
        WITH page AS (SELECT m.* FROM public.ai_message m WHERE m.conversation_id=$1 AND m.role='user'
          AND ($2::int IS NULL OR m.turn_no<$2) ORDER BY m.turn_no DESC LIMIT $3)
        SELECT p.turn_no AS "turnNo",jsonb_build_object('messageId',p.id,'role',p.role,'body',p.body,'createdAt',
          to_char(p.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS "user",coalesce(a.items,'[]'::jsonb) AS "assistantAttempts"
        FROM page p LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object('messageId',m.id,'role',m.role,'body',m.body,'createdAt',
            to_char(m.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'attemptNo',m.attempt_no,
            'generationId',g.id,'status',g.status,'citations',coalesce(refs.items,'[]'::jsonb)) ORDER BY m.attempt_no) AS items
          FROM public.ai_message m JOIN public.ai_generation g ON g.assistant_message_id=m.id ${citeSql}
          WHERE m.conversation_id=p.conversation_id AND m.turn_no=p.turn_no AND m.role='assistant'
        ) a ON true ORDER BY p.turn_no DESC`,
        [id, before, limit + 1],
      );
      return rows;
    });
  }

  async context(job: Job) {
    const { rows } = await this.pool.query<HistoryTurn>(
      `
      SELECT u.body AS question, a.body AS answer FROM public.ai_message u
      JOIN public.ai_conversation c ON c.id=u.conversation_id AND c.user_id=$2
      LEFT JOIN LATERAL (
        SELECT CASE WHEN NOT EXISTS (SELECT FROM public.ai_citation x LEFT JOIN public.guide_published_article p
          ON (p.article_id,p.version)=(x.article_id,x.article_version) WHERE x.assistant_message_id=m.id AND p.article_id IS NULL)
          THEN m.body END AS body
        FROM public.ai_message m JOIN public.ai_generation g ON g.assistant_message_id=m.id AND g.status='completed'
        WHERE m.conversation_id=u.conversation_id AND m.turn_no=u.turn_no ORDER BY m.attempt_no DESC LIMIT 1
      ) a ON true WHERE u.conversation_id=$1 AND u.role='user' AND u.turn_no<$3 ORDER BY u.turn_no DESC LIMIT 4`,
      [job.conversationId, job.owner, job.turn],
    );
    return rows.reverse();
  }

  async begin(
    session: AuthenticatedSession,
    id: string,
    body: Begin,
  ): Promise<{ job: Job } | { replay: GenerationIds & { status: Status } }> {
    return this.transaction(async (client) => {
      // One short database lock for quota admission and cross-process capacity.
      await client.query('SELECT pg_advisory_xact_lock(18022026,3)');
      const owner = session.user.id;
      const turnNumber = await this.lockConversation(client, owner, id);
      await this.recover(client, id);
      const existing = (
        await client.query<GenerationIds & { status: Status; hash: string }>(
          `
        SELECT g.id AS "generationId",m.id AS "assistantMessageId",u.id AS "userMessageId",g.status,g.request_hash AS hash
        FROM public.ai_generation g JOIN public.ai_message m ON m.id=g.assistant_message_id
        JOIN public.ai_message u ON u.conversation_id=g.conversation_id AND u.turn_no=m.turn_no AND u.role='user'
        WHERE g.conversation_id=$1 AND g.request_key=$2`,
          [id, body.key],
        )
      ).rows[0];
      if (existing) {
        const { hash, ...replay } = existing;
        if (hash !== body.hash)
          throw new HttpError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'That request key already belongs to another request.',
          );
        return { replay };
      }
      await this.requireSession(client, owner, session.sessionId);
      const counts = (
        await client.query<{ count: number; occupied: boolean }>(
          `SELECT count(*)::int AS count,
        coalesce(bool_or(conversation_id=$1),false) AS occupied FROM public.ai_generation WHERE status='streaming' AND deadline_at>clock_timestamp()`,
          [id],
        )
      ).rows[0]!;
      if (counts.occupied)
        throw new HttpError(
          409,
          'GENERATION_ACTIVE',
          'This conversation already has an active answer.',
        );
      if (counts.count >= this.config.concurrency)
        throw new HttpError(429, 'RATE_LIMITED', 'The assistant is busy.', 5);
      const data =
        body.kind === 'send'
          ? {
              text: body.text,
              locale: body.locale,
              contextArticleId: body.contextArticleId,
              turn: turnNumber,
              userMessageId: null,
              attempt: 1,
            }
          : await this.regeneration(
              client,
              id,
              body.userMessageId,
              turnNumber - 1,
            );
      if (data.contextArticleId)
        await this.requireCurrent(
          client,
          [{ articleId: data.contextArticleId, version: null }],
          contextUnavailable,
        );
      const {
        rows: [clock],
      } = await client.query<{ createdAt: Date; deadline: Date }>(
        `SELECT now() AS "createdAt",clock_timestamp()+$1::int*interval '1 millisecond' AS deadline`,
        [this.config.deadlineMs],
      );
      if (!clock) throw new Error('Database clock unavailable.');
      await this.reserveRequests(client, owner, clock.createdAt);
      const userMessageId =
        data.userMessageId ??
        (
          await client.query<{ id: string }>(
            `INSERT INTO public.ai_message(conversation_id,role,turn_no,attempt_no,body)
        VALUES($1,'user',$2,0,$3) RETURNING id`,
            [id, data.turn, data.text],
          )
        ).rows[0]!.id;
      const assistantMessageId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.ai_message(conversation_id,role,turn_no,attempt_no)
        VALUES($1,'assistant',$2,$3) RETURNING id`,
          [id, data.turn, data.attempt],
        )
      ).rows[0]!.id;
      const generationId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.ai_generation
        (conversation_id,assistant_message_id,origin_session_id,request_key,request_hash,context_article_id,model,prompt_version,deadline_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [
            id,
            assistantMessageId,
            session.sessionId,
            body.key,
            body.hash,
            data.contextArticleId,
            this.config.model,
            `${promptVersion}/${data.locale}`,
            clock.deadline,
          ],
        )
      ).rows[0]!.id;
      await client.query(
        `UPDATE public.ai_conversation SET next_turn_no=next_turn_no+$2,updated_at=greatest(updated_at,clock_timestamp()) WHERE id=$1`,
        [id, body.kind === 'send' ? 1 : 0],
      );
      return {
        job: {
          owner,
          session: session.sessionId,
          conversationId: id,
          generationId,
          userMessageId,
          assistantMessageId,
          turn: data.turn,
          text: data.text,
          locale: data.locale,
          contextArticleId: data.contextArticleId,
          ...clock,
        },
      };
    });
  }

  private async regeneration(
    client: PoolClient,
    id: string,
    messageId: string,
    latest: number,
  ) {
    const row = (
      await client.query<{
        text: string;
        locale: KnowledgeLocale;
        contextArticleId: string | null;
        turn: number;
        userMessageId: string;
        attempt: number;
      }>(
        `
      SELECT u.body AS text,CASE WHEN g.prompt_version LIKE '%/ar' THEN 'ar' ELSE 'en' END AS locale,
      g.context_article_id AS "contextArticleId",u.turn_no AS turn,u.id AS "userMessageId",m.attempt_no+1 AS attempt
      FROM public.ai_message u JOIN public.ai_message m ON m.conversation_id=u.conversation_id AND m.turn_no=u.turn_no AND m.role='assistant'
      JOIN public.ai_generation g ON g.assistant_message_id=m.id
      WHERE u.conversation_id=$1 AND u.id=$2 AND u.role='user' AND u.turn_no=$3 ORDER BY m.attempt_no DESC LIMIT 1`,
        [id, messageId, latest],
      )
    ).rows[0];
    if (!row) throw notFound();
    return row;
  }

  async get(owner: string, id: string, generation: string) {
    return this.transaction(async (client) => {
      await this.lockConversation(client, owner, id, 'SHARE');
      await this.recover(client, id);
      return this.view(client, owner, id, generation);
    });
  }

  async cancel(owner: string, id: string, generation: string) {
    return this.transaction(async (client) => {
      await this.lockConversation(client, owner, id, 'SHARE');
      await this.recover(client, id);
      await client.query(
        `UPDATE public.ai_generation SET status='cancelled',finished_at=clock_timestamp()
        WHERE id=$1 AND conversation_id=$2 AND status='streaming'`,
        [generation, id],
      );
      return this.view(client, owner, id, generation);
    });
  }

  private async view(
    client: PoolClient,
    owner: string,
    id: string,
    generation: string,
  ) {
    const row = (
      await client.query<GenerationView>(
        `SELECT g.id AS "generationId",u.id AS "userMessageId",m.id AS "assistantMessageId",
      g.status,m.body,g.failure_code AS "failureCode",coalesce(refs.items,'[]'::jsonb) AS citations
      FROM public.ai_generation g JOIN public.ai_conversation c ON c.id=g.conversation_id
      JOIN public.ai_message m ON m.id=g.assistant_message_id JOIN public.ai_message u ON u.conversation_id=c.id AND u.turn_no=m.turn_no AND u.role='user'
      ${citeSql} WHERE c.user_id=$1 AND c.id=$2 AND g.id=$3`,
        [owner, id, generation],
      )
    ).rows[0];
    if (!row) throw notFound();
    return row;
  }

  async feedback(
    owner: string,
    id: string,
    message: string,
    vote: number | null,
    comment: string | null,
  ) {
    await this.transaction(async (client) => {
      await this.lockConversation(client, owner, id, 'SHARE');
      const exists = await client.query(
        `SELECT FROM public.ai_generation WHERE conversation_id=$1 AND assistant_message_id=$2 AND status='completed' FOR SHARE`,
        [id, message],
      );
      if (!exists.rowCount) throw notFound();
      if (vote === null)
        await client.query(
          `DELETE FROM public.ai_feedback WHERE assistant_message_id=$1`,
          [message],
        );
      else
        await client.query(
          `INSERT INTO public.ai_feedback(assistant_message_id,vote,comment) VALUES($1,$2,$3)
        ON CONFLICT(assistant_message_id) DO UPDATE SET vote=excluded.vote,comment=excluded.comment,updated_at=clock_timestamp()`,
          [message, vote, comment],
        );
    });
  }

  async state(job: Job) {
    const {
      rows: [row],
    } = await this.pool.query<{
      status: Status;
      sessionValid: boolean;
      inTime: boolean;
    }>(
      `
      SELECT g.status,g.deadline_at>clock_timestamp() AS "inTime", EXISTS (SELECT FROM public.app_session s
        JOIN public.app_user u ON s.user_id=u.id WHERE ${activeSession}) AS "sessionValid"
      FROM public.ai_generation g JOIN public.ai_conversation c ON c.id=g.conversation_id AND c.user_id=$1 WHERE g.id=$3`,
      [job.owner, job.session, job.generationId],
    );
    return row;
  }

  async reserveTokens(job: Job, tokens: number) {
    await this.transaction(async (client) => {
      await this.requireSession(client, job.owner, job.session);
      await this.requireRunning(client, job);
      const updated = await client.query(
        `UPDATE public.ai_usage_window w SET reserved_tokens=w.reserved_tokens+$3
        FROM ${windows} t(kind,at) WHERE w.user_id=$1 AND (w.window_kind,w.window_start)=(t.kind,t.at)`,
        [job.owner, job.createdAt, tokens],
      );
      if (updated.rowCount !== 2)
        throw new HttpError(
          503,
          'AI_BUDGET_UNAVAILABLE',
          'The assistant spending guard is unavailable.',
        );
    });
  }

  async settleTokens(
    job: Job,
    reserved: number,
    used: number,
    receipt:
      | { kind: 'embedding'; tokens: number | null }
      | {
          kind: 'response';
          usage: ResponseUsage | null;
          requestId: string | null;
        },
  ) {
    await this.transaction(async (client) => {
      // Follow the generation -> usage lock order used by reservations.
      if (receipt.kind === 'embedding')
        await client.query(
          `UPDATE public.ai_generation SET query_embedding_tokens=$2 WHERE id=$1`,
          [job.generationId, receipt.tokens],
        );
      else
        await client.query(
          `UPDATE public.ai_generation SET input_tokens=$2,output_tokens=$3,cached_input_tokens=$4,provider_request_id=$5 WHERE id=$1`,
          [
            job.generationId,
            receipt.usage?.input ?? null,
            receipt.usage?.output ?? null,
            receipt.usage?.cached ?? null,
            receipt.requestId,
          ],
        );
      await client.query(
        `UPDATE public.ai_usage_window w SET reserved_tokens=w.reserved_tokens-$3,consumed_tokens=w.consumed_tokens+$4
        FROM ${windows} t(kind,at) WHERE w.user_id=$1 AND (w.window_kind,w.window_start)=(t.kind,t.at) AND w.reserved_tokens>=$3`,
        [job.owner, job.createdAt, reserved, used],
      );
    });
  }

  async validateContext(job: Job) {
    if (!job.contextArticleId) return;
    if (
      !(
        await this.pool.query(
          `SELECT FROM public.guide_published_article WHERE article_id=$1`,
          [job.contextArticleId],
        )
      ).rowCount
    )
      throw contextUnavailable();
  }

  async finish(
    job: Job,
    body: string,
    citations: readonly CitationRef[],
    evidence: readonly CitationRef[],
  ) {
    return this.transaction(async (client) => {
      await this.requireSession(client, job.owner, job.session);
      await this.requireRunning(client, job);
      await this.requireCurrent(
        client,
        job.contextArticleId
          ? [...evidence, { articleId: job.contextArticleId, version: null }]
          : evidence,
        () =>
          new HttpError(
            409,
            'AI_SOURCE_CHANGED',
            'Guide evidence changed. Please regenerate the answer.',
          ),
      );
      await client.query(`UPDATE public.ai_message SET body=$2 WHERE id=$1`, [
        job.assistantMessageId,
        body,
      ]);
      await client.query(
        `UPDATE public.ai_generation SET status='completed',finished_at=clock_timestamp() WHERE id=$1`,
        [job.generationId],
      );
      for (const [index, citation] of citations.entries())
        await client.query(
          `INSERT INTO public.ai_citation
        (assistant_message_id,ordinal,article_id,article_version,source_key,heading) VALUES($1,$2,$3,$4,$5,$6)`,
          [
            job.assistantMessageId,
            index + 1,
            citation.articleId,
            citation.version,
            citation.sourceKey,
            citation.heading,
          ],
        );
      return this.view(client, job.owner, job.conversationId, job.generationId);
    });
  }

  async fail(
    job: Job,
    status: 'failed' | 'cancelled',
    code: string | null,
    partial: string | null = null,
  ) {
    await this.pool.query(
      `WITH ended AS (
        UPDATE public.ai_generation g SET status=$2,failure_code=$3,finished_at=clock_timestamp()
        FROM public.ai_conversation c WHERE g.conversation_id=c.id AND c.user_id=$4 AND g.id=$1 AND g.status='streaming'
        RETURNING g.assistant_message_id
      )
      UPDATE public.ai_message m SET body=$5 FROM ended
      WHERE m.id=ended.assistant_message_id AND $5::text IS NOT NULL`,
      [job.generationId, status, code, job.owner, partial],
    );
    return (await this.state(job))?.status;
  }

  private async reserveRequests(client: PoolClient, owner: string, at: Date) {
    const { rows } = await client.query<{
      window_kind: string;
      requests: number;
    }>(
      `SELECT window_kind,requests
      FROM public.ai_usage_window w JOIN ${windows} t(kind,at) ON (w.window_kind,w.window_start)=(t.kind,t.at) WHERE user_id=$1`,
      [owner, at],
    );
    for (const row of rows) {
      const minute = row.window_kind === 'minute';
      if (row.requests >= (minute ? this.config.perMinute : this.config.perDay))
        throw new HttpError(
          429,
          'RATE_LIMITED',
          'The assistant request limit has been reached.',
          minute ? 60 : 86400,
        );
    }
    await client.query(
      `INSERT INTO public.ai_usage_window(user_id,window_kind,window_start,requests)
      SELECT $1,kind,at,1 FROM ${windows} t(kind,at)
      ON CONFLICT(user_id,window_kind,window_start) DO UPDATE SET requests=ai_usage_window.requests+1`,
      [owner, at],
    );
  }

  private async requireCurrent(
    client: PoolClient,
    refs: readonly { articleId: string; version: number | null }[],
    failure: () => HttpError,
  ) {
    if (!refs.length) return;
    const ids = [...new Set(refs.map((row) => row.articleId))].sort();
    await client.query(
      `SELECT id FROM public.guide_article WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE`,
      [ids],
    );
    const active = (
      await client.query<{ articleId: string; version: number }>(
        `SELECT article_id AS "articleId",version FROM public.guide_published_article
      WHERE article_id=ANY($1::uuid[]) AND (valid_until IS NULL OR valid_until>clock_timestamp())`,
        [ids],
      )
    ).rows;
    if (
      refs.some(
        (ref) =>
          !active.some(
            (row) =>
              row.articleId === ref.articleId &&
              (ref.version === null || row.version === ref.version),
          ),
      )
    )
      throw failure();
  }

  private async requireRunning(client: PoolClient, job: Job) {
    if (
      !(
        await client.query(
          `SELECT g.id FROM public.ai_generation g JOIN public.ai_conversation c ON c.id=g.conversation_id
      WHERE g.id=$1 AND c.user_id=$2 AND g.origin_session_id=$3 AND g.status='streaming' AND g.deadline_at>clock_timestamp() FOR UPDATE OF g`,
          [job.generationId, job.owner, job.session],
        )
      ).rowCount
    )
      throw new HttpError(
        409,
        'AI_GENERATION_ENDED',
        'This assistant request has ended.',
      );
  }

  private async requireSession(
    client: PoolClient,
    owner: string,
    session: string,
  ) {
    if (
      !(
        await client.query(
          `SELECT s.id FROM public.app_session s JOIN public.app_user u ON u.id=s.user_id WHERE ${activeSession} FOR SHARE OF s,u`,
          [owner, session],
        )
      ).rowCount
    )
      throw sessionEnded();
  }

  private async recover(client: PoolClient, conversationId?: string) {
    await client.query(
      `UPDATE public.ai_generation SET status='failed',failure_code='AI_TIMEOUT',finished_at=clock_timestamp()
      WHERE ($1::uuid IS NULL OR conversation_id=$1) AND status='streaming' AND deadline_at<=clock_timestamp()`,
      [conversationId ?? null],
    );
  }

  private async lockConversation(
    client: PoolClient,
    owner: string,
    id: string,
    mode: 'UPDATE' | 'SHARE' = 'UPDATE',
  ) {
    const row = (
      await client.query<{ next_turn_no: number }>(
        `SELECT next_turn_no FROM public.ai_conversation WHERE user_id=$1 AND id=$2 FOR ${mode}`,
        [owner, id],
      )
    ).rows[0];
    if (!row) throw notFound();
    return row.next_turn_no;
  }

  private async transaction<T>(work: (client: PoolClient) => Promise<T>) {
    const client = await this.pool.connect();
    let usable = false;
    try {
      await client.query('BEGIN');
      const value = await work(client);
      await client.query('COMMIT');
      usable = true;
      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      usable = true;
      throw error;
    } finally {
      client.release(!usable);
    }
  }
}
