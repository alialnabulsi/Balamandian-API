import { localMinute } from './calendar.time.js';
import { Router, json } from 'express';
import type { AuthService } from '../auth/auth.service.js';
import {
  authenticatedSession,
  sessionAuthentication,
} from '../auth/auth.middleware.js';
import { ProfileRateLimiter } from '../profile/profile.middleware.js';
import { jsonType, noBody } from '../tasks/tasks.middleware.js';
import * as v from '../../shared/tool-validation.js';
import * as c from './calendar.validators.js';
import type { CalendarService } from './calendar.service.js';
export function createCalendarRouter(s: CalendarService, auth: AuthService) {
  const r = Router(),
    body = json({ limit: '16kb', strict: true, inflate: false });
  r.get('/meta', noBody, (_q, res) =>
    res.json({
      data: {
        timezone: 'Asia/Beirut',
        today: localMinute(new Date()).slice(0, 10),
      },
    }),
  );
  r.get('/academic', noBody, async (q, res) => {
    const range = c.range(q.query);
    res.json({ data: await s.repository.list(null, range.from, range.to) });
  });
  r.get('/academic/:id', noBody, async (q, res) =>
    res.json({ data: await s.repository.read(null, v.uuid(q.params.id)) }),
  );
  r.use(
    sessionAuthentication(auth),
    async (_q, res, next) => {
      await s.eligible(authenticatedSession(res.locals).user);
      next();
    },
    new ProfileRateLimiter(180, 60000).middleware(),
  );
  const owner = (locals: Record<string, unknown>) =>
    authenticatedSession(locals).user.id;
  r.get('/events', noBody, async (q, res) => {
    const range = c.range(q.query);
    res.json({
      data: await s.repository.list(owner(res.locals), range.from, range.to),
    });
  });
  r.get('/reminders', noBody, async (_q, res) =>
    res.json({ data: await s.repository.reminders(owner(res.locals)) }),
  );
  r.post('/events', jsonType, body, async (q, res) =>
    res.status(201).json({
      data: await s.repository.save(owner(res.locals), null, c.event(q.body)),
    }),
  );
  r.get('/events/:id', noBody, async (q, res) =>
    res.json({
      data: await s.repository.read(owner(res.locals), v.uuid(q.params.id)),
    }),
  );
  r.patch('/events/:id', jsonType, body, async (q, res) =>
    res.json({
      data: await s.repository.save(
        owner(res.locals),
        v.uuid(q.params.id),
        c.event(q.body, true),
      ),
    }),
  );
  r.delete('/events/:id', noBody, async (q, res) => {
    const f = v.fields(q.query, ['revision']);
    if (
      typeof f.revision !== 'string' ||
      !/^([1-9][0-9]{0,8})$/.test(f.revision)
    )
      v.invalid();
    await s.repository.delete(
      owner(res.locals),
      v.uuid(q.params.id),
      Number(f.revision),
    );
    res.status(204).end();
  });
  r.put('/events/:id/reminder', jsonType, body, async (q, res) => {
    const f = v.fields(q.body, ['leadMinutes']);
    if (!Object.hasOwn(f, 'leadMinutes')) v.invalid();
    res.json({
      data: await s.repository.optIn(
        owner(res.locals),
        v.uuid(q.params.id),
        c.lead(f.leadMinutes),
      ),
    });
  });
  return r;
}
