import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { chunkPublishedArticle, chunkerVersion } from './knowledge-chunker.js';
import type {
  EmbeddingProfile,
  KnowledgeChunk,
  PublishedKnowledgeArticle,
} from './knowledge.types.js';

interface ChunkRow {
  id: string;
  ordinal: number;
  headingPath: string[];
  body: string;
  contentHash: string;
  inputHash: string | null;
}

export interface EmbeddingTarget {
  readonly id: string;
  readonly inputHash: string;
  readonly embeddingInput: string;
}

export interface IndexLease {
  readonly article: PublishedKnowledgeArticle;
  readonly token: string;
  readonly targets: readonly EmbeddingTarget[];
  readonly missing: readonly EmbeddingTarget[];
  readonly durationMs: number;
}

type Outcome =
  | 'skipped'
  | 'unchanged'
  | 'pending'
  | 'ready'
  | 'failed'
  | 'busy'
  | 'deferred';
type Preparation =
  | { outcome: Outcome; reused: number }
  | { outcome: 'leased'; reused: number; lease: IndexLease };
type TerminalState = 'pending' | 'ready' | 'failed';

export class KnowledgeIndexRepository {
  constructor(
    private readonly pool: Pool,
    private readonly profile: EmbeddingProfile,
  ) {}

  async listPublished(articleId?: string) {
    const { rows } = await this.pool.query<PublishedKnowledgeArticle>(
      `
      SELECT article_id AS "articleId", version, title, locale, markdown
      FROM public.guide_published_article
      WHERE $1::uuid IS NULL OR article_id=$1
      ORDER BY article_id`,
      [articleId ?? null],
    );
    return rows;
  }

  async status() {
    const { rows } = await this.pool.query<
      PublishedKnowledgeArticle & {
        slug: string;
        state: string;
        chunks: number;
        embeddings: number;
        attempts: number;
        failureCode: string | null;
        retryAt: Date | null;
        leaseExpiresAt: Date | null;
      }
    >(
      `
      SELECT p.article_id AS "articleId",p.version,p.slug,p.title,p.locale,p.markdown,
        CASE WHEN i.state = 'indexing' AND i.lease_expires_at <= clock_timestamp() THEN 'expired-lease'
             ELSE coalesce(i.state, 'pending') END AS state,
        counts.chunks, counts.embeddings, coalesce(i.attempts, 0) AS attempts,
        i.failure_code AS "failureCode", i.retry_at AS "retryAt", i.lease_expires_at AS "leaseExpiresAt"
      FROM public.guide_published_article p
      LEFT JOIN public.ai_article_index i ON (i.article_id,i.article_version,i.chunker_version,i.profile_id)=
          (p.article_id,p.version,$1,$2)
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS chunks, count(e.chunk_id)::int AS embeddings
        FROM public.ai_article_chunk c
        LEFT JOIN public.ai_chunk_embedding e ON e.chunk_id=c.id AND e.profile_id=$2
        WHERE (c.article_id,c.article_version,c.chunker_version)=(p.article_id,p.version,$1)
      ) counts ORDER BY p.slug, p.article_id`,
      [chunkerVersion, this.profile.id],
    );
    return rows.map(({ title, locale, markdown, ...item }) => {
      const expectedChunks = chunkPublishedArticle({
        articleId: item.articleId,
        version: item.version,
        title,
        locale,
        markdown,
      }).length;
      const incomplete =
        item.chunks !== expectedChunks || item.embeddings !== expectedChunks;
      return {
        ...item,
        state: item.state === 'ready' && incomplete ? 'pending' : item.state,
        expectedChunks,
      };
    });
  }

  async prepare(
    article: PublishedKnowledgeArticle,
    chunks: readonly KnowledgeChunk[],
    options: {
      embed: boolean;
      retryFailed: boolean;
      leaseMs: number;
    },
  ): Promise<Preparation> {
    return this.transaction(async (client) => {
      // Serialize writes to the shared chunk set, including across profiles.
      if (!(await this.lockPublished(client, article, true)))
        return { outcome: 'skipped', reused: 0 };
      const key = this.key(article);
      await client.query(
        `INSERT INTO public.ai_article_index (article_id, article_version, chunker_version, profile_id)
        VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        key,
      );
      const {
        rows: [job],
      } = await client.query<{
        state: string;
        active: boolean | null;
        delayed: boolean | null;
        retryAt: Date | null;
      }>(
        `
        SELECT state, lease_expires_at > clock_timestamp() AS active, retry_at > clock_timestamp() AS delayed,
            retry_at AS "retryAt"
        FROM public.ai_article_index WHERE (article_id,article_version,chunker_version,profile_id)=($1,$2,$3,$4) FOR UPDATE`,
        key,
      );
      if (!job) throw new Error('Index job was not created.');
      if (job.state === 'indexing' && job.active)
        return { outcome: 'busy', reused: 0 };
      if (
        job.delayed ||
        (job.state === 'failed' && !job.retryAt && !options.retryFailed)
      )
        return { outcome: 'deferred', reused: 0 };

      const existing = await this.chunkRows(client, article);
      if (
        !chunks.length ||
        existing.some((row) => {
          const expected = chunks[row.ordinal];
          return (
            !expected ||
            expected.contentHash !== row.contentHash ||
            expected.body !== row.body ||
            JSON.stringify(expected.headingPath) !==
              JSON.stringify(row.headingPath)
          );
        })
      ) {
        await this.setState(
          client,
          article,
          'failed',
          chunks.length ? 'INDEX_CHUNK_SET_MISMATCH' : 'INDEX_EMPTY_ARTICLE',
        );
        return { outcome: 'failed', reused: 0 };
      }
      const existingOrdinals = new Set(existing.map(({ ordinal }) => ordinal));
      const missingChunks = chunks.filter(
        ({ ordinal }) => !existingOrdinals.has(ordinal),
      );
      if (missingChunks.length) {
        await client.query(
          `INSERT INTO public.ai_article_chunk
          (article_id,article_version,chunker_version,ordinal,heading_path,body,content_hash,locale)
          SELECT $1,$2,$3,c.ordinal,c.heading_path,c.body,c.content_hash,$4
          FROM jsonb_to_recordset($5::jsonb) c(ordinal int,heading_path text[],body text,content_hash text)`,
          [
            article.articleId,
            article.version,
            chunkerVersion,
            article.locale,
            JSON.stringify(
              missingChunks.map((chunk) => ({
                ordinal: chunk.ordinal,
                heading_path: chunk.headingPath,
                body: chunk.body,
                content_hash: chunk.contentHash,
              })),
            ),
          ],
        );
      }
      const rows = missingChunks.length
        ? await this.chunkRows(client, article)
        : existing;
      const targets: EmbeddingTarget[] = [];
      const absent: EmbeddingTarget[] = [];
      for (const row of rows) {
        const chunk = chunks[row.ordinal];
        if (!chunk) throw new Error('Unexpected chunk ordinal.');
        const target = {
          id: row.id,
          inputHash: chunk.inputHash,
          embeddingInput: chunk.embeddingInput,
        };
        targets.push(target);
        if (row.inputHash !== chunk.inputHash) absent.push(target);
      }
      let missing = absent;
      if (absent.length) {
        const copied = await client.query<{ id: string }>(
          `
          INSERT INTO public.ai_chunk_embedding(chunk_id,profile_id,dimensions,input_hash,embedding)
          SELECT t.id,$1,$2,t.input_hash,cached.embedding
          FROM jsonb_to_recordset($3::jsonb) t(id uuid,input_hash text)
          CROSS JOIN LATERAL (SELECT e.embedding FROM public.ai_chunk_embedding e
            WHERE e.profile_id=$1 AND e.input_hash=t.input_hash ORDER BY e.chunk_id LIMIT 1) cached
          ON CONFLICT (chunk_id,profile_id) DO UPDATE SET input_hash=EXCLUDED.input_hash,
            embedding=EXCLUDED.embedding, created_at=clock_timestamp()
          RETURNING chunk_id AS id`,
          [this.profile.id, this.profile.dimensions, this.targetJson(absent)],
        );
        const reusedIds = new Set(copied.rows.map(({ id }) => id));
        missing = absent.filter(({ id }) => !reusedIds.has(id));
      }
      const reused = absent.length - missing.length;
      if (!missing.length) {
        if (job.state === 'ready' && !absent.length)
          return { outcome: 'unchanged', reused };
        await this.setState(client, article, 'ready');
        return { outcome: 'ready', reused };
      }
      if (!options.embed) {
        if (job.state !== 'pending')
          await this.setState(client, article, 'pending');
        return { outcome: 'pending', reused };
      }
      const token = randomUUID();
      await client.query(
        `UPDATE public.ai_article_index SET state='indexing', attempts=attempts+1,
        lease_token=$5, lease_expires_at=clock_timestamp()+$6::int*interval '1 millisecond',
        retry_at=NULL, failure_code=NULL, completed_at=NULL, updated_at=clock_timestamp()
        WHERE (article_id,article_version,chunker_version,profile_id)=($1,$2,$3,$4)`,
        [...key, token, options.leaseMs],
      );
      return {
        outcome: 'leased',
        reused,
        lease: {
          article,
          token,
          targets,
          missing,
          durationMs: options.leaseMs,
        },
      };
    });
  }

  async renew(lease: IndexLease) {
    return this.withLease(lease, async (client) => {
      await client.query(
        `UPDATE public.ai_article_index SET
        lease_expires_at=clock_timestamp()+$5::int*interval '1 millisecond',updated_at=clock_timestamp()
        WHERE (article_id,article_version,chunker_version,profile_id)=($1,$2,$3,$4)`,
        [...this.key(lease.article), lease.durationMs],
      );
    });
  }

  async saveBatch(
    lease: IndexLease,
    batch: readonly { id: string; inputHash: string; vector: number[] }[],
  ) {
    return this.withLease(lease, async (client) => {
      await client.query(
        `INSERT INTO public.ai_chunk_embedding (chunk_id,profile_id,dimensions,input_hash,embedding)
        SELECT t.id,$1,$2,t.input_hash,t.vector::public.vector
        FROM jsonb_to_recordset($3::jsonb) t(id uuid,input_hash text,vector text)
        ON CONFLICT (chunk_id,profile_id) DO UPDATE SET input_hash=EXCLUDED.input_hash,
          embedding=EXCLUDED.embedding, created_at=clock_timestamp()`,
        [
          this.profile.id,
          this.profile.dimensions,
          JSON.stringify(
            batch.map((item) => ({
              id: item.id,
              input_hash: item.inputHash,
              vector: JSON.stringify(item.vector),
            })),
          ),
        ],
      );
    });
  }

  async complete(lease: IndexLease) {
    let complete = false;
    const owned = await this.withLease(lease, async (client) => {
      const {
        rows: [result],
      } = await client.query<{ count: number }>(
        `
        SELECT count(*)::int FROM jsonb_to_recordset($2::jsonb) t(id uuid,input_hash text)
        JOIN public.ai_chunk_embedding e ON e.chunk_id=t.id AND e.input_hash=t.input_hash AND e.profile_id=$1`,
        [this.profile.id, this.targetJson(lease.targets)],
      );
      complete = result?.count === lease.targets.length;
      await this.setState(
        client,
        lease.article,
        complete ? 'ready' : 'pending',
      );
    });
    if (!owned) return 'lease-lost';
    return complete ? 'ready' : 'pending';
  }

  async release(
    lease: IndexLease,
    failure?: { code: string; retryMs: number | null },
  ) {
    return this.withLease(lease, (client) =>
      this.setState(
        client,
        lease.article,
        failure ? 'failed' : 'pending',
        failure?.code,
        failure?.retryMs,
      ),
    );
  }

  private async withLease(
    lease: IndexLease,
    work: (client: PoolClient) => Promise<void>,
  ) {
    return this.transaction(async (client) => {
      if (!(await this.lockPublished(client, lease.article, false)))
        return false;
      const owned = await client.query(
        `SELECT 1 FROM public.ai_article_index
        WHERE (article_id,article_version,chunker_version,profile_id)=($1,$2,$3,$4)
          AND state='indexing' AND lease_token=$5 AND lease_expires_at > clock_timestamp() FOR UPDATE`,
        [...this.key(lease.article), lease.token],
      );
      if (!owned.rowCount) return false;
      await work(client);
      return true;
    });
  }

  private async lockPublished(
    client: PoolClient,
    article: PublishedKnowledgeArticle,
    skipLocked: boolean,
  ) {
    const locked = await client.query(
      `SELECT id FROM public.guide_article WHERE id=$1 FOR NO KEY UPDATE ${skipLocked ? 'SKIP LOCKED' : ''}`,
      [article.articleId],
    );
    if (!locked.rowCount) return false;
    // A new statement after the lock sees a publication that committed while we waited.
    const published = await client.query(
      `SELECT 1 FROM public.guide_published_article
      WHERE article_id=$1 AND version=$2 AND (valid_until IS NULL OR valid_until > clock_timestamp())`,
      [article.articleId, article.version],
    );
    return !!published.rowCount;
  }

  private key(article: PublishedKnowledgeArticle) {
    return [
      article.articleId,
      article.version,
      chunkerVersion,
      this.profile.id,
    ];
  }

  private async setState(
    client: PoolClient,
    article: PublishedKnowledgeArticle,
    state: TerminalState,
    code?: string,
    retryMs?: number | null,
  ) {
    await client.query(
      `UPDATE public.ai_article_index SET state=$5, failure_code=$6,
      retry_at=CASE WHEN $7::bigint IS NOT NULL THEN clock_timestamp()+$7*interval '1 millisecond' END,
      lease_token=NULL, lease_expires_at=NULL,
      completed_at=CASE WHEN $5='ready' THEN clock_timestamp() END, updated_at=clock_timestamp()
      WHERE (article_id,article_version,chunker_version,profile_id)=($1,$2,$3,$4)`,
      [...this.key(article), state, code ?? null, retryMs ?? null],
    );
  }

  private async chunkRows(
    client: PoolClient,
    article: PublishedKnowledgeArticle,
  ) {
    const { rows } = await client.query<ChunkRow>(
      `SELECT c.id,c.ordinal,c.heading_path AS "headingPath",c.body,
      c.content_hash AS "contentHash", e.input_hash AS "inputHash" FROM public.ai_article_chunk c
      LEFT JOIN public.ai_chunk_embedding e ON e.chunk_id=c.id AND e.profile_id=$4
      WHERE (c.article_id,c.article_version,c.chunker_version)=($1,$2,$3) ORDER BY c.ordinal`,
      this.key(article),
    );
    return rows;
  }

  private targetJson(targets: readonly EmbeddingTarget[]) {
    return JSON.stringify(
      targets.map(({ id, inputHash }) => ({ id, input_hash: inputHash })),
    );
  }

  private async transaction<T>(work: (client: PoolClient) => Promise<T>) {
    const client = await this.pool.connect();
    let committed = false;
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      committed = true;
      return result;
    } finally {
      try {
        if (!committed) await client.query('ROLLBACK');
      } finally {
        client.release(!committed);
      }
    }
  }
}
