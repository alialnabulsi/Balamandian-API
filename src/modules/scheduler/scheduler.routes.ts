import { lead } from '../calendar/calendar.validators.js';
import { fields, invalid } from '../../shared/tool-validation.js';
import { Router, json } from 'express';
import type { AuthService } from '../auth/auth.service.js';
import {
  authenticatedSession,
  sessionAuthentication,
} from '../auth/auth.middleware.js';
import { ProfileRateLimiter } from '../profile/profile.middleware.js';
import { jsonType, noBody } from '../tasks/tasks.middleware.js';
import { code } from './scheduler.validators.js';
import type { SchedulerService } from './scheduler.service.js';
export function createSchedulerRouter(s: SchedulerService, auth: AuthService) {
  const r = Router(),
    body = json({ limit: '32kb', inflate: false, strict: true });
  r.use(
    sessionAuthentication(auth),
    async (_q, res, next) => {
      await s.eligible(authenticatedSession(res.locals).user);
      next();
    },
    new ProfileRateLimiter(60, 60000).middleware(),
  );
  const user = (l: Record<string, unknown>) => authenticatedSession(l).user;
  r.get('/', noBody, async (_q, res) =>
    res.json({ data: await s.overview(user(res.locals)) }),
  );
  r.get('/:semester', noBody, async (q, res) =>
    res.json({
      data: await s.cached(user(res.locals), code(q.params.semester)),
    }),
  );
  r.post(
    '/:semester/refresh',
    noBody,
    new ProfileRateLimiter(3, 60000).middleware(),
    async (q, res) =>
      res.json({
        data: await s.refresh(user(res.locals), code(q.params.semester)),
      }),
  );
  r.post('/:semester/generate', jsonType, body, async (q, res) =>
    res.json({
      data: await s.generate(
        user(res.locals).id,
        code(q.params.semester),
        q.body,
        user(res.locals),
      ),
    }),
  );
  r.put('/:semester/draft', jsonType, body, async (q, res) =>
    res.json({
      data: await s.save(
        user(res.locals).id,
        code(q.params.semester),
        q.body,
        user(res.locals),
      ),
    }),
  );
  r.put('/:semester/reminder', jsonType, body, async (q, res) => {
    const f = fields(q.body, ['leadMinutes']);
    const minutes = lead(f.leadMinutes);
    if (minutes === null) invalid();
    res.json({
      data: await s.repository.registrationReminder(
        user(res.locals).id,
        code(q.params.semester),
        minutes,
      ),
    });
  });
  r.post('/sync', noBody, async (_q, res) =>
    res.json({ data: await s.overview(user(res.locals), true) }),
  );
  r.delete('/:semester/draft', noBody, async (q, res) => {
    const revision = Number(q.query.revision);
    if (!Number.isInteger(revision) || revision < 1 || revision >= 2147483647)
      invalid();
    await s.deleteDraft(user(res.locals), code(q.params.semester), revision);
    res.status(204).end();
  });
  return r;
}
