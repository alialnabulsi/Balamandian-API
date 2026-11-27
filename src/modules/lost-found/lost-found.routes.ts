import { Router, json, raw } from 'express';
import type { AuthService } from '../auth/auth.service.js';
import {
  authenticatedSession,
  sessionAuthentication,
} from '../auth/auth.middleware.js';
import { ProfileRateLimiter } from '../profile/profile.middleware.js';
import { jsonType, noBody } from '../tasks/tasks.middleware.js';
import * as v from '../../shared/tool-validation.js';
import { submission } from './lost-found.validators.js';
import type { LostFoundService } from './lost-found.service.js';
export function createLostFoundRouter(s: LostFoundService, auth: AuthService) {
  const r = Router(),
    body = json({ limit: '16kb', strict: true, inflate: false });
  r.use(
    sessionAuthentication(auth),
    async (_q, res, next) => {
      await s.eligible(authenticatedSession(res.locals).user);
      next();
    },
    new ProfileRateLimiter(120, 60000).middleware(),
  );
  const owner = (locals: Record<string, unknown>) =>
    authenticatedSession(locals).user.id;
  r.get('/', noBody, async (q, res) => {
    const f = v.fields(q.query, ['page']);
    const page = f.page ?? '1';
    if (typeof page !== 'string' || !/^([1-9][0-9]{0,4})$/.test(page))
      v.invalid();
    res.json({
      data: await s.repository.list(owner(res.locals), (Number(page) - 1) * 50),
    });
  });
  r.post('/', jsonType, body, async (q, res) => {
    v.fields(q.query, []);
    res.status(201).json({
      data: await s.repository.submit(owner(res.locals), submission(q.body)),
    });
  });
  r.post(
    '/uploads',
    raw({
      type: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
      limit: '5mb',
      inflate: false,
    }),
    async (q, res) => {
      res.status(201).json({
        data: await s.upload(
          owner(res.locals),
          q.get('Idempotency-Key'),
          q.get('Content-Type'),
          q.get('X-Filename'),
          q.body,
        ),
      });
    },
  );
  r.get('/uploads/:id', noBody, async (q, res) => {
    const file = await s.repository.download(
      owner(res.locals),
      v.uuid(q.params.id),
    );
    res
      .set({
        'Content-Type': file.mediaType,
        'Content-Disposition': `attachment; filename="${file.filename}"`,
        'Content-Security-Policy': "default-src 'none'",
      })
      .send(file.bytes);
  });
  r.delete('/uploads/:id', noBody, async (q, res) => {
    await s.repository.discard(owner(res.locals), v.uuid(q.params.id));
    res.status(204).end();
  });
  r.get('/:id', noBody, async (q, res) =>
    res.json({
      data: await s.repository.read(owner(res.locals), v.uuid(q.params.id)),
    }),
  );
  r.post('/:id/withdraw', noBody, async (q, res) =>
    res.json({
      data: await s.repository.transition(
        owner(res.locals),
        v.uuid(q.params.id),
        'withdrawn',
      ),
    }),
  );
  return r;
}
