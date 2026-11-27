import process from 'node:process';
import { configureSemester } from '../../dist/modules/scheduler/scheduler.admin.js';
import { SchedulerService } from '../../dist/modules/scheduler/scheduler.service.js';
import { SchedulerRepository } from '../../dist/modules/scheduler/scheduler.repository.js';
import { SisScheduleAdapter } from '../../dist/integrations/sis/sis.schedule.js';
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
import { LostFoundService } from '../../dist/modules/lost-found/lost-found.service.js';
import { LostFoundRepository } from '../../dist/modules/lost-found/lost-found.repository.js';
const { fetch } = globalThis;
test('Scheduler ownership, caches and draft revalidation in isolated PostgreSQL', async (t) => {
  const config = readDatabaseConfig(),
    database = `balamandian_scheduler_${randomUUID().replaceAll('-', '')}_test`;
  assert.match(database, /^balamandian_scheduler_[a-f0-9]{32}_test$/);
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
        /^balamandian_scheduler_[a-f0-9]{32}_test$/.test(database) &&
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
  const store = new SchedulerRepository(pool),
    scheduler = new SchedulerService(store, profile, new SisScheduleAdapter());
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
        scheduler,
      },
    ),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/scheduler`;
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

  const now = Date.now(),
    semester = 'test-upcoming';
  await pool.query(
    `INSERT INTO public.scheduler_semester(id,label,phase,registration_opens_at,registration_closes_at,source,version) VALUES($1,'Explicit test semester','upcoming',$2,$3,'integration fixture, not SIS','s1')`,
    [semester, new Date(now - 3600000), new Date(now + 86400000)],
  );
  const data = {
    member: {
      source: 'test fixture',
      version: 'm1',
      syncedAt: new Date(),
      data: {
        studentRecord: true,
        registration: 'not_registered',
        completed: [],
        inProgress: [],
        eligibility: { A: { status: 'eligible', reason: null } },
        progress: { earnedCredits: 3, requiredCredits: 120 },
        actual: [],
      },
    },
    offerings: {
      source: 'test fixture',
      version: 'o1',
      syncedAt: new Date(),
      data: {
        complete: true,
        courses: [
          {
            id: 'A',
            title: 'Fixture course',
            credits: 3,
            prerequisites: [],
            corequisites: [],
            requiredComponents: ['lecture'],
            bundles: [
              {
                id: 'A1',
                components: [
                  {
                    id: 'lec',
                    kind: 'lecture',
                    label: 'Test section',
                    meetings: [
                      {
                        days: [1, 3],
                        startMinute: 540,
                        endMinute: 600,
                        startDate: '2027-01-04',
                        endDate: '2027-05-31',
                        weekInterval: 1,
                        weekAnchor: '2027-01-04',
                        location: null,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    },
  };
  const versions = {
      offeringVersion: 'o1',
      memberVersion: 'm1',
      semesterVersion: 's1',
    },
    save = {
      ...versions,
      targetCredits: 3,
      courseBundles: [{ courseId: 'A', bundleId: 'A1' }],
      revision: null,
    };
  await t.test(
    'source unavailable remains honest; roles and missing student/registration are gated',
    async () => {
      assert.equal((await req('', 'GET', undefined, null)).status, 401);
      assert.equal((await req('', 'GET', undefined, staff)).status, 403);
      for (const who of [one, two, mixed])
        assert.equal((await req('', 'GET', undefined, who)).status, 200);
      assert.equal(
        (await req('/' + semester)).data.data.planning.enabled,
        false,
      );
      assert.equal(
        (await req('/' + semester + '/refresh', 'POST')).status,
        503,
      );
      await store.cache(one.id, semester, data);
      assert.equal(
        (await req('/' + semester)).data.data.planning.enabled,
        true,
      );
      await store.cache(two.id, semester, {
        ...data,
        member: {
          ...data.member,
          version: 'm2',
          data: { ...data.member.data, studentRecord: false },
        },
      });
      const advisor = (await req('/' + semester, 'GET', undefined, two)).data
        .data;
      assert.equal(advisor.planning.enabled, false);
      assert.match(advisor.planning.reason, /no applicable student/);
    },
  );
  await t.test(
    'generation and private draft persist and revalidate ownership, versions, sections and revision',
    async () => {
      const generated = await req('/' + semester + '/generate', 'POST', {
        ...versions,
        candidateIds: ['A'],
        targetCredits: 3,
      });
      assert.equal(generated.status, 200);
      assert.equal(generated.data.data.options.length, 1);
      const saved = await req('/' + semester + '/draft', 'PUT', save);
      assert.equal(saved.status, 200);
      assert.equal(saved.data.data.draft.revision, 1);
      assert.equal(
        (await req('/' + semester, 'GET', undefined, two)).data.data.draft,
        null,
      );
      assert.equal(
        (await req('/' + semester + '/draft', 'PUT', save, two)).status,
        409,
      );
      assert.equal(
        (await req('/' + semester + '/draft', 'PUT', save)).status,
        409,
      );
      assert.equal(
        (
          await req('/' + semester + '/draft', 'PUT', {
            ...save,
            revision: 1,
            courseBundles: [{ courseId: 'A', bundleId: 'fake' }],
          })
        ).status,
        409,
      );
      assert.equal(
        (await req('/' + semester + '/draft', 'PUT', { ...save, revision: 1 }))
          .status,
        200,
      );
      await store.cache(one.id, semester, {
        ...data,
        offerings: { ...data.offerings, version: 'o2' },
      });
      const stale = (await req('/' + semester)).data.data;
      assert.equal(stale.draftStale, true);
      assert.equal(
        (await req('/' + semester + '/draft', 'PUT', { ...save, revision: 2 }))
          .status,
        409,
      );
    },
  );
  await t.test(
    'draft registration reminders are private, replaceable and honestly named',
    async () => {
      // Restore a fresh, version-matching fixture after the previous stale-version test.
      await store.cache(one.id, semester, data);
      const reminder = await req('/' + semester + '/reminder', 'PUT', {
        leadMinutes: 60,
      });
      assert.equal(reminder.status, 200);
      const eventId = reminder.data.data.eventId;
      assert.equal(
        (await req('/' + semester + '/reminder', 'PUT', { leadMinutes: 15 }))
          .data.data.eventId,
        eventId,
      );
      assert.equal(
        (
          await req(
            '/' + semester + '/reminder',
            'PUT',
            { leadMinutes: 15 },
            two,
          )
        ).status,
        409,
      );
      const row = (
        await pool.query(
          'SELECT user_id,title,reminder_minutes FROM public.calendar_event WHERE id=$1',
          [eventId],
        )
      ).rows[0];
      assert.equal(row.user_id, one.id);
      assert.match(row.title, /not enrolled/);
      assert.equal(row.reminder_minutes, 15);
    },
  );
  await t.test(
    'already registered/add-drop, outside registration and stale data prevent planning; actual stays separate',
    async () => {
      const actual = [
        {
          courseId: 'ACTUAL',
          title: 'Registered fixture',
          credits: 4,
          components: [],
        },
      ];
      await store.cache(one.id, semester, {
        ...data,
        member: {
          ...data.member,
          version: 'm2',
          data: { ...data.member.data, registration: 'registered', actual },
        },
      });
      let state = (await req('/' + semester)).data.data;
      assert.equal(state.planning.enabled, false);
      assert.equal(state.actual[0].courseId, 'ACTUAL');
      const config = {
        id: semester,
        label: 'Explicit test semester',
        phase: 'upcoming',
        registrationOpensAt: new Date(now - 3600000).toISOString(),
        registrationClosesAt: new Date(now + 86400000).toISOString(),
        source: 'integration fixture, not SIS',
        version: 's1',
      };
      await assert.rejects(
        () => configureSemester(pool, one.id, config),
        (e) => e.status === 403,
      );
      process.env.TOOLS_SUPER_ADMIN_IDS = two.id;
      try {
        await configureSemester(pool, two.id, config);
        await assert.rejects(
          () =>
            configureSemester(pool, two.id, { ...config, phase: 'current' }),
          (e) => e.status === 409,
        );
      } finally {
        delete process.env.TOOLS_SUPER_ADMIN_IDS;
      }
      assert.equal(
        (
          await pool.query(
            "SELECT count(*) FROM public.calendar_event WHERE user_id=$1 AND title='Register draft in SIS (not enrolled)'",
            [one.id],
          )
        ).rows[0].count,
        '0',
      );
      assert.equal(state.draft.option.courses[0].courseId, 'A');
      assert.equal(
        (await req('/' + semester + '/draft', 'PUT', { ...save, revision: 2 }))
          .status,
        409,
      );
      assert.equal(
        (await req('/' + semester + '/refresh', 'POST')).status,
        503,
      );
      state = (await req('/' + semester)).data.data;
      assert.equal(state.actual[0].courseId, 'ACTUAL');
      await store.cache(one.id, semester, data);
      await pool.query(
        "UPDATE public.scheduler_semester SET phase='current' WHERE id=$1",
        [semester],
      );
      assert.equal(
        (await req('/' + semester)).data.data.planning.enabled,
        true,
      );
      const revisionNow = (await store.draft(one.id, semester)).revision;
      assert.equal(
        (
          await req('/' + semester + '/draft', 'PUT', {
            ...save,
            revision: revisionNow,
          })
        ).status,
        200,
      );
      await pool.query(
        "UPDATE public.scheduler_semester SET phase='upcoming',registration_closes_at=CURRENT_TIMESTAMP-interval '1 minute',registration_opens_at=CURRENT_TIMESTAMP-interval '1 day' WHERE id=$1",
        [semester],
      );
      assert.equal(
        (await req('/' + semester)).data.data.planning.enabled,
        false,
      );
      await pool.query(
        "UPDATE public.scheduler_semester SET registration_closes_at=CURRENT_TIMESTAMP+interval '1 day' WHERE id=$1",
        [semester],
      );
      await pool.query(
        "UPDATE public.scheduler_member_cache SET synced_at=CURRENT_TIMESTAMP-interval '25 hours' WHERE user_id=$1",
        [one.id],
      );
      assert.equal((await req('/' + semester)).data.data.sourceStale, true);
      assert.equal(
        (await req('/' + semester + '/draft', 'PUT', { ...save, revision: 2 }))
          .status,
        409,
      );
    },
  );
  await t.test(
    'delete own proposal is revision checked and cannot delete another owner proposal',
    async () => {
      await store.cache(one.id, semester, data);
      await store.cache(two.id, semester, data);
      await pool.query(
        "UPDATE public.scheduler_semester SET phase='upcoming',registration_opens_at=CURRENT_TIMESTAMP-interval '1 day',registration_closes_at=CURRENT_TIMESTAMP+interval '1 day' WHERE id=$1",
        [semester],
      );
      const own = await store.draft(one.id, semester);
      assert.ok(own);
      {
        assert.equal(
          (
            await req(
              '/' + semester + '/draft?revision=' + (own.revision + 1),
              'DELETE',
            )
          ).status,
          409,
        );
        assert.equal(
          (
            await req(
              '/' + semester + '/draft?revision=' + own.revision,
              'DELETE',
            )
          ).status,
          204,
        );
        assert.equal(await store.draft(one.id, semester), null);
      }
      assert.equal(
        (
          await req(
            '/' + semester + '/draft?revision=1',
            'DELETE',
            undefined,
            two,
          )
        ).status,
        404,
      );
    },
  );
});
