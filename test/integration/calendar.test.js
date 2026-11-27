import process from 'node:process';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { createApp } from '../../dist/app.js';
import { readDatabaseConfig } from '../../dist/config/database.js';
import {
  createDatabasePool,
  verifyDatabase,
} from '../../dist/shared/database/pool.js';
import { runMigrations } from '../../dist/shared/database/migrations.js';
import { AuthRepository } from '../../dist/modules/auth/auth.repository.js';
import { AuthService } from '../../dist/modules/auth/auth.service.js';
import { hashSessionToken } from '../../dist/modules/auth/auth.security.js';
import { ProfileRepository } from '../../dist/modules/profile/profile.repository.js';
import { ProfileService } from '../../dist/modules/profile/profile.service.js';
import { createMarketplaceDependencies } from '../../dist/modules/marketplace/marketplace.composition.js';
import { CalendarService } from '../../dist/modules/calendar/calendar.service.js';
import { CalendarRepository } from '../../dist/modules/calendar/calendar.repository.js';
import {
  importPublished,
  unpublish,
} from '../../dist/modules/calendar/calendar.admin.js';
import { LostFoundService } from '../../dist/modules/lost-found/lost-found.service.js';
import { LostFoundRepository } from '../../dist/modules/lost-found/lost-found.repository.js';
const { fetch } = globalThis;
test('Calendar privacy, dates and reminder persistence in isolated PostgreSQL', async (t) => {
  const config = readDatabaseConfig(),
    database = `balamandian_calendar_${randomUUID().replaceAll('-', '')}_test`;
  assert.match(database, /^balamandian_calendar_[a-f0-9]{32}_test$/);
  assert.notEqual(database, config.database);
  const admin = createDatabasePool(config);
  let pool,
    server,
    created = false;
  t.after(async () => {
    try {
      if (server) {
        server.closeAllConnections();
        await new Promise((r) => server.close(r));
      }
      await pool?.end();
      if (
        created &&
        /^balamandian_calendar_[a-f0-9]{32}_test$/.test(database) &&
        database !== config.database
      )
        await admin.query(`DROP DATABASE "${database}"`);
    } finally {
      await admin.end();
    }
  });
  await verifyDatabase(admin);
  await admin.query(`CREATE DATABASE "${database}"`);
  created = true;
  pool = createDatabasePool({ ...config, database });
  await verifyDatabase(pool);
  assert.equal(
    (await pool.query('SELECT current_database() AS name')).rows[0].name,
    database,
  );
  assert.equal(
    (await runMigrations(pool)).at(-1),
    '0017_academic_profile_cache.sql',
  );
  assert.deepEqual(await runMigrations(pool), []);
  async function account(label, roles) {
    const id = (
      await pool.query(
        `INSERT INTO public.app_user(sis_user_id,institutional_email,email_verified_at) VALUES ($1,$2,CURRENT_TIMESTAMP) RETURNING id`,
        [label, `${label}@example.edu`],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO public.user_profile(user_id,username,first_name,last_name,roles,academic) VALUES ($1,$2,'Test','Member',$3,'{"campus":null,"admissionYear":null,"programs":[],"departments":[]}')`,
      [id, label, roles],
    );
    const token = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO public.app_session(user_id,token_hash,expires_at) VALUES ($1,$2,CURRENT_TIMESTAMP+interval '1 day')`,
      [id, hashSessionToken(token)],
    );
    return { id, token };
  }
  const one = await account('notes.one', ['student']),
    two = await account('notes.two', ['advisor']),
    mixed = await account('notes.mixed', ['staff', 'advisor']),
    staff = await account('notes.staff', ['staff']);
  const sis = {
    verify: async () => {
      throw Error('not used');
    },
    member: async () => {
      throw Error('not used');
    },
  };
  const auth = new AuthService(
    new AuthRepository(pool),
    sis,
    { sendOtp: async () => {} },
    {
      otpSecret: randomBytes(32).toString('hex'),
      sessionLifetimeSeconds: 86400,
    },
  );
  const profile = new ProfileService(new ProfileRepository(pool), sis),
    lost = new LostFoundService(new LostFoundRepository(pool), profile);
  server = createServer(
    createApp(
      auth,
      createMarketplaceDependencies(pool).service,
      profile,
      undefined,
      undefined,
      {
        lostFound: lost,
        calendar: new CalendarService(new CalendarRepository(pool), profile),
      },
    ),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/calendar`;
  async function req(path = '', method = 'GET', body, who = one, headers = {}) {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(who ? { Authorization: `Bearer ${who.token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      ...(body !== undefined
        ? { body: Buffer.isBuffer(body) ? body : JSON.stringify(body) }
        : {}),
    });
    const binary =
      response.headers.get('content-type')?.startsWith('image/') ||
      response.headers.get('content-type')?.startsWith('application/pdf');
    return {
      status: response.status,
      data:
        response.status === 204
          ? null
          : binary
            ? Buffer.from(await response.arrayBuffer())
            : await response.json(),
    };
  }

  let id;
  const input = {
    title: 'Project meeting',
    allDay: false,
    start: '2027-04-01T10:00',
    end: '2027-04-01T11:00',
    reminderMinutes: 30,
    requestKey: 'a'.repeat(32),
  };
  await t.test(
    'authenticated academic dates are structured, multi-day and read only',
    async () => {
      assert.equal(
        (
          await req(
            '/academic?from=2026-12-01&to=2027-02-01',
            'GET',
            undefined,
            null,
          )
        ).status,
        401,
      );
      const academic = await req(
        '/academic?from=2026-12-01&to=2027-02-01',
        'GET',
        undefined,
        one,
      );
      assert.equal(academic.status, 200);
      assert.ok(academic.data.data.length > 5);
      assert.ok(
        academic.data.data.every(
          (e) => e.category === 'academic' && e.allDay && e.sourceUrl,
        ),
      );
      const winter = academic.data.data.find(
        (e) => e.title === 'Winter vacation',
      );
      assert.equal(winter.start, '2026-12-23');
      assert.equal(winter.end, '2027-01-06');
      assert.equal((await req('/events', 'POST', input, null)).status, 401);
      assert.equal((await req('/events', 'POST', input, staff)).status, 403);
      assert.equal((await req('/academic', 'POST', input, null)).status, 401);
      assert.equal(
        (
          await req(
            '/academic?from=2027-02-30&to=2027-03-01',
            'GET',
            undefined,
            one,
          )
        ).status,
        400,
      );
    },
  );
  await t.test(
    'personal CRUD, clearing optional fields, owner isolation and optimistic edits',
    async () => {
      const created = await req('/events', 'POST', {
        ...input,
        details: 'Private details',
        location: 'Library',
      });
      assert.equal(created.status, 201);
      id = created.data.data.id;
      assert.equal(created.data.data.startsAt, '2027-04-01T07:00:00.000Z');
      assert.equal(created.data.data.reminderAt, '2027-04-01T06:30:00.000Z');
      assert.equal(
        (
          await req('/events', 'POST', {
            ...input,
            details: 'Private details',
            location: 'Library',
          })
        ).data.data.id,
        id,
      );
      for (const who of [two, mixed])
        assert.equal(
          (
            await req(
              '/events?from=2027-04-01&to=2027-04-02',
              'GET',
              undefined,
              who,
            )
          ).status,
          200,
        );
      assert.equal(
        (await req(`/events/${id}`, 'GET', undefined, two)).status,
        404,
      );
      const edited = {
        ...input,
        details: null,
        location: null,
        revision: 1,
        reminderMinutes: 5,
      };
      delete edited.requestKey;
      assert.equal(
        (await req(`/events/${id}`, 'PATCH', edited, two)).status,
        404,
      );
      const updated = await req(`/events/${id}`, 'PATCH', edited);
      assert.equal(updated.status, 200);
      assert.equal(updated.data.data.details, null);
      assert.equal(updated.data.data.location, null);
      assert.equal(updated.data.data.revision, 2);
      assert.equal((await req(`/events/${id}`, 'PATCH', edited)).status, 409);
      assert.equal(
        (await req(`/events/${id}?revision=2`, 'DELETE', undefined, two))
          .status,
        404,
      );
      assert.equal(
        (await req('/reminders')).data.data.filter((e) => e.id === id).length,
        1,
      );
      assert.equal(
        (await req(`/events/${id}?revision=2`, 'DELETE')).status,
        204,
      );
      assert.equal(
        (await req('/reminders')).data.data.filter((e) => e.id === id).length,
        0,
      );
    },
  );
  await t.test(
    'all-day and reminder opt-in is private; invalid ranges and DST rejected',
    async () => {
      const all = {
        title: 'Trip',
        allDay: true,
        start: '2027-04-01',
        end: '2027-04-04',
        requestKey: 'b'.repeat(32),
        reminderMinutes: 1440,
      };
      const created = await req('/events', 'POST', all);
      assert.equal(created.status, 201);
      assert.equal(created.data.data.reminderAt, '2027-03-31T06:00:00.000Z');
      for (const invalid of [
        { ...input, title: ' ' },
        { ...input, end: input.start },
        { ...input, start: '2027-03-28T00:30' },
        { ...input, allDay: true, start: '2027-02-30', end: '2027-03-01' },
        { ...input, reminderMinutes: 2 },
        { ...input, userId: two.id },
      ])
        assert.equal((await req('/events', 'POST', invalid)).status, 400);
      const official = (
        await req(
          '/academic?from=2027-04-01&to=2027-06-01',
          'GET',
          undefined,
          one,
        )
      ).data.data[0];
      assert.equal(
        (
          await req(`/events/${official.id}/reminder`, 'PUT', {
            leadMinutes: 15,
          })
        ).status,
        200,
      );
      assert.equal(
        (await req(`/events/${official.id}`, 'GET', undefined, two)).data.data
          .reminderMinutes,
        null,
      );
      assert.equal(
        (
          await req(`/events/${official.id}/reminder`, 'PUT', {
            leadMinutes: null,
          })
        ).data.data.reminderAt,
        null,
      );
      assert.equal(
        (await req(`/events/${official.id}?revision=1`, 'DELETE')).status,
        404,
      );
    },
  );
  await t.test(
    'trusted publication import is repeatable and no institutional role grants admin',
    async () => {
      const doc = {
        academicYear: '2026-2027',
        sourceUrl:
          'https://www.balamand.edu.lb/CurrentStudents/Pages/AcademicCalendar.aspx',
        sourceLabel: 'Integration fixture, not real university event',
        events: [
          {
            key: 'test-private-university',
            title: 'Explicit test fixture',
            allDay: true,
            start: '2027-04-01',
            end: '2027-04-02',
          },
        ],
      };
      await assert.rejects(
        () => importPublished(pool, one.id, doc, 'university'),
        (e) => e.status === 403,
      );
      process.env.TOOLS_SUPER_ADMIN_IDS = two.id;
      try {
        await importPublished(pool, two.id, doc, 'university');
        await assert.rejects(
          () => importPublished(pool, two.id, doc, 'academic'),
          (e) => e.status === 409,
        );
        await importPublished(pool, two.id, doc, 'university');
        assert.equal(
          (
            await pool.query(
              "SELECT count(*) FROM public.calendar_event WHERE source_key='test-private-university'",
            )
          ).rows[0].count,
          '1',
        );
        assert.ok(
          !(
            await req(
              '/academic?from=2027-04-01&to=2027-04-03',
              'GET',
              undefined,
              one,
            )
          ).data.data.some((e) => e.category === 'university'),
        );
        assert.ok(
          (await req('/events?from=2027-04-01&to=2027-04-03')).data.data.some(
            (e) => e.category === 'university',
          ),
        );
        const published = (
          await pool.query(
            "SELECT id FROM public.calendar_event WHERE source_key='test-private-university'",
          )
        ).rows[0].id;
        await req(`/events/${published}/reminder`, 'PUT', { leadMinutes: 15 });
        await unpublish(pool, two.id, published);
        assert.equal(
          (
            await pool.query(
              'SELECT count(*) FROM public.calendar_reminder WHERE event_id=$1',
              [published],
            )
          ).rows[0].count,
          '0',
        );
        assert.equal((await req(`/events/${published}`)).status, 404);
      } finally {
        delete process.env.TOOLS_SUPER_ADMIN_IDS;
      }
    },
  );
});
