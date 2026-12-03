import { once } from 'node:events';
import { createHash } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import { HttpError } from '../../shared/http-error.js';
import { authenticatedSession } from '../auth/auth.middleware.js';
import type { Begin, Job } from './chat-repository.js';
import type { ChatService } from './chat-service.js';
import { validateQuestion } from './chat-scope.js';

const uuidShape = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function invalid() {
  return new HttpError(
    400,
    'INVALID_REQUEST',
    'The assistant request is invalid.',
  );
}
function id(value: unknown) {
  if (typeof value !== 'string' || !uuidShape.test(value)) throw invalid();
  return value.toLowerCase();
}
function object(
  value: unknown,
  allowed: readonly string[],
  optional = false,
): Record<string, unknown> {
  if (value === undefined && optional) return {};
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    throw invalid();
  return value as Record<string, unknown>;
}
function text(value: unknown, max: number) {
  if (
    typeof value !== 'string' ||
    !value.isWellFormed() ||
    value.includes('\0')
  )
    throw invalid();
  const result = value.normalize('NFC').trim();
  if (!result || [...result].length > max) throw invalid();
  return result;
}

type Cursor =
  | { scope: 'conversations'; owner: string; at: string; id: string }
  | { scope: 'turns'; owner: string; conversation: string; turn: number };
function encode(cursor: Cursor) {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}
function decode(raw: unknown): Record<string, unknown> | null {
  if (raw === undefined) return null;
  if (typeof raw !== 'string' || !/^[a-z0-9_-]{1,512}$/i.test(raw))
    throw invalid();
  try {
    return object(
      JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown,
      ['scope', 'owner', 'at', 'id', 'conversation', 'turn'],
    );
  } catch {
    throw invalid();
  }
}
function size(raw: unknown) {
  if (raw === undefined) return 20;
  if (typeof raw !== 'string' || !/^\d{1,4}$/.test(raw) || Number(raw) < 1)
    throw invalid();
  return Math.min(Number(raw), 50);
}
function hash(body: object) {
  return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

async function write(
  res: Response,
  event: string,
  data: object,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (res.destroyed || res.writableEnded) throw new Error('Stream closed.');
  if (!res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
    await once(res, 'drain', { signal });
}

async function stream(
  service: ChatService,
  req: Request,
  res: Response,
  job: Job,
) {
  const connection = new AbortController();
  const closed = () => connection.abort();
  res.once('close', closed);
  if (req.aborted || res.destroyed) closed();
  let heartbeat: NodeJS.Timeout | undefined;
  let sequence = 0;
  try {
    const result = await service.execute(
      job,
      connection.signal,
      async () => {
        res.status(200).set({
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Accel-Buffering': 'no',
        });
        res.flushHeaders();
        const initial = AbortSignal.any([
          connection.signal,
          AbortSignal.timeout(1000),
        ]);
        await write(
          res,
          'start',
          {
            generationId: job.generationId,
            userMessageId: job.userMessageId,
            assistantMessageId: job.assistantMessageId,
          },
          initial,
        );
        heartbeat = setInterval(() => {
          if (!res.destroyed && !res.writableEnded && !res.writableNeedDrain)
            res.write(': heartbeat\n\n');
        }, 10000);
        heartbeat.unref();
      },
      async (value, signal) => {
        await write(
          res,
          'delta',
          { sequence: ++sequence, text: value },
          signal,
        );
      },
    );
    if (!connection.signal.aborted) {
      const terminal = AbortSignal.any([
        connection.signal,
        AbortSignal.timeout(1000),
      ]);
      await write(res, result.event, result.data, terminal);
    }
  } catch {
    // An interrupted socket or an unavailable database cannot safely claim a
    // persisted terminal outcome. The caller reconciles using generation status.
    if (!connection.signal.aborted && !res.destroyed) res.destroy();
  } finally {
    clearInterval(heartbeat);
    res.off('close', closed);
    if (!res.destroyed) res.end();
  }
}

export function createChatRouter(service: ChatService) {
  const router = express.Router();
  const repository = service.repository;
  router.use(express.json({ limit: '24kb', inflate: false }));
  const owner = (res: Response) => authenticatedSession(res.locals).user.id;
  router.post('/conversations', async (req, res) => {
    const { title } = object(req.body, ['title'], true);
    res.status(201).json({
      data: await repository.create(
        owner(res),
        title === undefined ? 'New conversation' : text(title, 160),
      ),
    });
  });
  router.get('/conversations', async (req, res) => {
    const user = owner(res),
      limit = size(req.query.limit),
      cursor = decode(req.query.cursor);
    let after: { at: string; id: string } | null = null;
    if (cursor) {
      if (
        cursor.scope !== 'conversations' ||
        cursor.owner !== user ||
        typeof cursor.at !== 'string' ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(cursor.at) ||
        !Number.isFinite(Date.parse(cursor.at))
      )
        throw invalid();
      after = { at: cursor.at, id: id(cursor.id) };
    }
    const rows = await repository.list(user, limit, after);
    const page = rows.slice(0, limit),
      last = page.at(-1);
    res.json({
      data: {
        items: page.map(({ conversationId, title, createdAt, updatedAt }) => ({
          conversationId,
          title,
          createdAt,
          updatedAt,
        })),
        nextCursor:
          rows.length > limit && last
            ? encode({
                scope: 'conversations',
                owner: user,
                at: last.cursorAt,
                id: last.conversationId,
              })
            : null,
      },
    });
  });
  router.patch('/conversations/:id', async (req, res) => {
    res.json({
      data: await repository.rename(
        owner(res),
        id(req.params.id),
        text(object(req.body, ['title']).title, 160),
      ),
    });
  });
  router.delete('/conversations/:id', async (req, res) => {
    await service.delete(owner(res), id(req.params.id));
    res.sendStatus(204);
  });
  router.get('/conversations/:id/messages', async (req, res) => {
    const user = owner(res),
      conversation = id(req.params.id),
      limit = size(req.query.limit),
      cursor = decode(req.query.before);
    let before: number | null = null;
    if (cursor) {
      if (
        cursor.scope !== 'turns' ||
        cursor.owner !== user ||
        cursor.conversation !== conversation ||
        typeof cursor.turn !== 'number' ||
        !Number.isInteger(cursor.turn) ||
        cursor.turn < 1 ||
        cursor.turn > 2147483647
      )
        throw invalid();
      before = cursor.turn;
    }
    const rows = await repository.historyPage(
      user,
      conversation,
      limit,
      before,
    );
    const page = rows.slice(0, limit),
      oldest = page.at(-1);
    res.json({
      data: {
        items: page.reverse(),
        nextCursor:
          rows.length > limit && oldest
            ? encode({
                scope: 'turns',
                owner: user,
                conversation,
                turn: oldest.turnNo,
              })
            : null,
      },
    });
  });

  async function send(req: Request, res: Response, body: Begin) {
    const result = await repository.begin(
      authenticatedSession(res.locals),
      id(req.params.id),
      body,
    );
    if ('replay' in result) {
      res.json({ data: result.replay });
      return;
    }
    await stream(service, req, res, result.job);
  }
  router.post('/conversations/:id/messages\\:stream', async (req, res) => {
    const input = object(req.body, ['text', 'locale', 'contextArticleId']);
    const locale = input.locale;
    if (locale !== 'en' && locale !== 'ar') throw invalid();
    const body = {
      kind: 'send' as const,
      text: text(input.text, 2000),
      locale,
      contextArticleId:
        input.contextArticleId === undefined
          ? null
          : id(input.contextArticleId),
    } as const;
    validateQuestion(body.text);
    await send(req, res, {
      ...body,
      key: id(req.get('Idempotency-Key')),
      hash: hash(body),
    });
  });
  router.post(
    '/conversations/:id/messages/:userMessageId\\:regenerate',
    async (req: Request, res) => {
      object(req.body, [], true);
      const body = {
        kind: 'regenerate' as const,
        userMessageId: id(req.params.userMessageId),
      };
      await send(req, res, {
        ...body,
        key: id(req.get('Idempotency-Key')),
        hash: hash(body),
      });
    },
  );
  router.get(
    '/conversations/:id/generations/:generationId',
    async (req, res) => {
      res.json({
        data: await repository.get(
          owner(res),
          id(req.params.id),
          id(req.params.generationId),
        ),
      });
    },
  );
  router.post(
    '/conversations/:id/generations/:generationId\\:cancel',
    async (req: Request, res) => {
      object(req.body, [], true);
      res.json({
        data: await service.cancel(
          owner(res),
          id(req.params.id),
          id(req.params.generationId),
        ),
      });
    },
  );
  router.put(
    '/conversations/:id/messages/:assistantId/feedback',
    async (req, res) => {
      const { vote, comment } = object(req.body, ['vote', 'comment']);
      if (vote !== -1 && vote !== 1) throw invalid();
      await repository.feedback(
        owner(res),
        id(req.params.id),
        id(req.params.assistantId),
        vote,
        comment === undefined ? null : text(comment, 500),
      );
      res.sendStatus(204);
    },
  );
  router.delete(
    '/conversations/:id/messages/:assistantId/feedback',
    async (req, res) => {
      await repository.feedback(
        owner(res),
        id(req.params.id),
        id(req.params.assistantId),
        null,
        null,
      );
      res.sendStatus(204);
    },
  );
  return router;
}
