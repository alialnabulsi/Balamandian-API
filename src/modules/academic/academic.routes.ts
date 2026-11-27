import { Router, json, raw, type Response } from 'express';
import { authenticatedSession } from '../auth/auth.middleware.js';
import { jsonType, ProfileRateLimiter } from '../profile/profile.middleware.js';
import {
  body,
  invalid,
  missing,
  text,
  uuid,
} from '../community/community.shared.js';
import { flag, selected } from '../messaging/messaging.policy.js';
import { academicKinds, type AcademicItems } from './academic.items.js';
import type { AcademicSpaces } from './academic.spaces.js';

export type AcademicServices = { spaces: AcademicSpaces; items: AcademicItems };
const actor = (res: Response) => authenticatedSession(res.locals).user.id;
const send = (res: Response, data: unknown) => res.json({ data });
const payload = [
  jsonType,
  json({ limit: '72kb', strict: true, inflate: false }),
];
const optUuid = (value: unknown) => (value == null ? null : uuid(value));

export function createAcademicRouter({ spaces, items }: AcademicServices) {
  const router = Router();
  const mutation = new ProfileRateLimiter(45, 60_000).middleware();
  const uploads = new ProfileRateLimiter(8, 60_000).middleware();
  router.get('/capabilities', async (_req, res) =>
    send(res, await spaces.capabilities(actor(res))),
  );
  router.get('/courses', async (req, res) =>
    send(
      res,
      await spaces.courses(
        text(req.query.q ?? '', 100),
        req.query.after == null ? null : text(req.query.after, 20, 1),
      ),
    ),
  );
  router.get('/spaces', async (req, res) =>
    send(
      res,
      await spaces.discovery(
        actor(res),
        selected(req.query.kind, ['channel', 'study']),
        text(req.query.q ?? '', 100),
        optUuid(req.query.after),
      ),
    ),
  );
  router.get('/spaces/:thread', async (req, res) => {
    const { items } = await spaces.discovery(
      actor(res),
      selected(req.query.kind, ['channel', 'study']),
      '',
      null,
      uuid(req.params.thread),
    );
    send(res, items[0] ?? missing());
  });
  router.put('/rooms/:thread', mutation, ...payload, async (req, res) => {
    const v = body(req.body, ['course', 'title', 'description', 'image']);
    send(
      res,
      await spaces.create(
        actor(res),
        uuid(req.params.thread),
        text(v.course, 20, 1),
        text(v.title, 80, 2),
        text(v.description ?? '', 420),
        optUuid(v.image),
      ),
    );
  });
  router.put('/spaces/:thread/join', mutation, async (req, res) =>
    send(res, await spaces.join(actor(res), uuid(req.params.thread))),
  );
  router.get('/rooms/:thread/items', async (req, res) =>
    send(
      res,
      await items.list(
        actor(res),
        uuid(req.params.thread),
        selected(req.query.kind, academicKinds),
        optUuid(req.query.after),
        optUuid(req.query.question),
      ),
    ),
  );
  router.put(
    '/rooms/:thread/items/:id',
    mutation,
    ...payload,
    async (req, res) => {
      const v = body(req.body, [
        'kind',
        'title',
        'body',
        'parent',
        'startsAt',
        'location',
      ]);
      const kind = selected(v.kind, ['note', 'question', 'answer', 'session']);
      let startsAt: string | null = null;
      if (kind === 'session') {
        const input = text(v.startsAt, 35, 20);
        if (
          !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(input) ||
          !Number.isFinite(Date.parse(input))
        )
          invalid('Choose a valid date and time.');
        startsAt = new Date(input).toISOString();
        if (!startsAt.startsWith(input.substring(0, 19)))
          invalid('Choose a valid date and time.');
      }
      const parent = optUuid(v.parent);
      if (Boolean(parent) !== (kind === 'answer')) invalid();
      send(
        res,
        await items.publish(
          actor(res),
          uuid(req.params.thread),
          uuid(req.params.id),
          {
            kind,
            title: kind === 'answer' ? '' : text(v.title, 100, 2),
            body: text(v.body ?? '', 12000, kind === 'session' ? 0 : 1),
            parent,
            startsAt,
            location:
              kind === 'session' ? text(v.location ?? '', 160) || null : null,
          },
        ),
      );
    },
  );
  router.patch(
    '/rooms/:thread/items/:id',
    mutation,
    ...payload,
    async (req, res) => {
      const v = body(req.body, ['action', 'value']);
      const action = selected(v.action, ['pin', 'delete', 'resolve', 'remind']);
      send(
        res,
        await items.modify(
          actor(res),
          uuid(req.params.thread),
          uuid(req.params.id),
          action,
          action === 'resolve'
            ? optUuid(v.value)
            : action === 'pin' || action === 'remind'
              ? flag(v.value)
              : null,
        ),
      );
    },
  );
  router.put(
    '/rooms/:thread/resources/:id',
    uploads,
    raw({
      type: ['application/pdf', 'text/plain'],
      limit: 8_000_000,
      inflate: false,
    }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body))
        invalid('Choose a PDF or UTF-8 text document.');
      const name = text(req.query.filename, 100, 1);
      send(
        res,
        await items.upload(
          actor(res),
          uuid(req.params.thread),
          uuid(req.params.id),
          name,
          req.is(['application/pdf', 'text/plain']) || '',
          req.body,
          text(req.query.title ?? name, 100, 1),
          text(req.query.description ?? '', 500),
        ),
      );
    },
  );
  router.get('/rooms/:thread/resources/:id', async (req, res) => {
    const file = await items.download(
      actor(res),
      uuid(req.params.thread),
      uuid(req.params.id),
    );
    res
      .attachment(file.filename)
      .type(file.mime)
      .set({
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': "sandbox; default-src 'none'",
      })
      .send(file.bytes);
  });
  return router;
}
