import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { readDatabaseConfig } from '../../dist/config/database.js';
import { createDatabasePool } from '../../dist/shared/database/pool.js';
import { runMigrations } from '../../dist/shared/database/migrations.js';
import { SisAdapter } from '../../dist/integrations/sis/sis.adapter.js';
import { SisAcademicsAdapter } from '../../dist/integrations/sis/sis.academics.js';
import { SisScheduleAdapter } from '../../dist/integrations/sis/sis.schedule.js';
import { SchedulerRepository } from '../../dist/modules/scheduler/scheduler.repository.js';
import { SchedulerService } from '../../dist/modules/scheduler/scheduler.service.js';
import { ProfileRepository } from '../../dist/modules/profile/profile.repository.js';
import { ProfileService } from '../../dist/modules/profile/profile.service.js';
import { syncCatalog } from '../../dist/modules/academic/academic.catalog.js';
import { generateSchedules } from '../../dist/modules/scheduler/scheduler.generator.js';

test('institutional HTTP boundary authenticates SIS requests and preserves app caches', async (t) => {
  const config = readDatabaseConfig(),
    database = 'balamandian_http_' + randomUUID().replaceAll('-', '') + '_test';
  assert.match(database, /^balamandian_http_[a-f0-9]{32}_test$/);
  assert.notEqual(database, config.database);
  const admin = createDatabasePool(config);
  let pool,
    server,
    created = false;
  t.after(async () => {
    if (server) {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
    await pool?.end();
    try {
      if (
        created &&
        /^balamandian_http_[a-f0-9]{32}_test$/.test(database) &&
        database !== config.database
      )
        await admin.query('DROP DATABASE "' + database + '"');
    } finally {
      await admin.end();
    }
  });
  await admin.query('CREATE DATABASE "' + database + '"');
  created = true;
  pool = createDatabasePool({ ...config, database });
  await runMigrations(pool);
  const user = (
    await pool.query(
      "INSERT INTO public.app_user(sis_user_id,institutional_email,email_verified_at) VALUES('FIRST','http-test@example.invalid',CURRENT_TIMESTAMP) RETURNING id",
    )
  ).rows[0].id;
  await pool.query(
    "INSERT INTO public.user_profile(user_id,username,first_name,last_name,roles,academic) VALUES($1,'http.test','Test','Member',ARRAY['student','advisor'],'{\"campus\":null,\"admissionYear\":null,\"programs\":[],\"departments\":[]}')",
    [user],
  );
  const owner = { id: user, sisUserId: 'FIRST' },
    seen = [];
  let status = 200,
    bodyOverride = null;
  const term = {
    id: 2,
    term: 'spring',
    academicYear: 2027,
    startsOn: '2027-01-04',
    endsOn: '2027-05-31',
    registrationOpensAt: null,
    registrationClosesAt: null,
  };
  const grade = {
    semesterId: 2,
    term: 'spring',
    academicYear: 2027,
    startsOn: '2027-01-04',
    endsOn: '2027-05-31',
    courseCode: 'OLD',
    credits: 3,
    enrollmentStatus: 'completed',
    finalGrade: '90',
  };
  const member = {
    studentRecord: true,
    registration: 'not_registered',
    completed: ['OLD'],
    inProgress: [],
    eligibility: { NEW: { status: 'eligible', reason: null } },
    progress: null,
    actual: [],
  };
  const meeting = {
    days: [1],
    startMinute: 540,
    endMinute: 600,
    startDate: '2027-01-04',
    endDate: '2027-05-31',
    weekInterval: 1,
    weekAnchor: '2027-01-04',
    location: null,
  };
  const offerings = {
    complete: true,
    courses: [
      {
        id: 'NEW',
        title: 'Course fixture',
        credits: 3,
        prerequisites: ['OLD'],
        corequisites: [],
        requiredComponents: ['lecture'],
        bundles: [
          {
            id: 'L1',
            components: [
              {
                id: 'L1.lecture',
                kind: 'lecture',
                label: 'L1',
                meetings: [meeting],
              },
            ],
          },
        ],
      },
    ],
  };
  const snapshot = {
    userId: 'FIRST',
    semesterId: 2,
    semester: term,
    member,
    offerings,
  };
  server = createServer((req, res) => {
    seen.push({
      path: req.url,
      method: req.method,
      authorization: req.headers.authorization,
    });
    if (req.headers.authorization !== 'Bearer test-only-service-token') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'SERVICE_UNAUTHORIZED' } }));
      return;
    }
    let data = bodyOverride;
    if (data === null) {
      if (req.url.endsWith('/academics/results'))
        data = { userId: 'FIRST', studentRecord: true, grades: [grade] };
      else if (req.url.endsWith('/academics/semesters'))
        data = { items: [term] };
      else if (req.url.endsWith('/snapshot')) data = snapshot;
      else if (req.url.includes('/catalog/departments'))
        data = {
          items: [{ id: 1, code: 'TEST', name: 'Test', faculty: 'TEST' }],
          next: null,
        };
      else if (req.url.includes('/catalog/courses'))
        data = {
          items: [{ code: 'NEW', name: 'Course fixture', departmentIds: [1] }],
          next: null,
        };
      else data = {};
    }
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify(
        status === 200
          ? { data }
          : {
              error: { code: 'ENDPOINT_UNAVAILABLE', message: 'not forwarded' },
            },
      ),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const http = new SisAdapter({
    sisBaseUrl: `http://127.0.0.1:${server.address().port}`,
    sisServiceKey: 'test-only-service-token',
    sisTimeoutMs: 2000,
  });
  const api = new SisAcademicsAdapter(http),
    profiles = new ProfileService(new ProfileRepository(pool), http, api),
    store = new SchedulerRepository(pool),
    scheduler = new SchedulerService(
      store,
      profiles,
      new SisScheduleAdapter(api, true),
    );
  await t.test(
    'GPA imports through authenticated SIS HTTP and persists only in the private app profile',
    async () => {
      const result = await profiles.syncAcademics(owner);
      assert.equal(result.summary.cgpa.average, 90);
      assert.equal(result.summary.cgpa.equivalent, 3.9);
      const count = seen.length;
      assert.deepEqual(await profiles.academics(owner), result);
      assert.equal(seen.length, count);
      assert.equal(seen[0].path, '/api/v1/members/FIRST/academics/results');
    },
  );
  await t.test(
    'semesters study-plan eligibility and sections cross HTTP and populate app caches',
    async () => {
      await scheduler.overview(owner);
      await scheduler.refresh(owner, '2');
      const saved = await store.snapshots(user, '2');
      assert.deepEqual(saved.member.data.completed, ['OLD']);
      assert.equal(saved.member.data.eligibility.NEW.status, 'eligible');
      assert.equal(
        generateSchedules(saved.offerings.data, saved.member.data, ['NEW'], 3)
          .options.length,
        1,
      );
      const s = await api.snapshot('FIRST', '2'),
        same = await api.snapshot('FIRST', '2');
      assert.equal(s.member.version, same.member.version);
      assert.equal(s.offerings.version, same.offerings.version);
      bodyOverride = {
        ...snapshot,
        member: {
          ...member,
          eligibility: {
            NEW: member.eligibility.NEW,
            OTHER: { status: 'unknown', reason: null },
          },
        },
      };
      const ordered = await api.snapshot('FIRST', '2');
      bodyOverride = {
        ...snapshot,
        member: {
          ...member,
          eligibility: {
            OTHER: { status: 'unknown', reason: null },
            NEW: member.eligibility.NEW,
          },
        },
      };
      assert.equal(
        (await api.snapshot('FIRST', '2')).member.version,
        ordered.member.version,
      );
      bodyOverride = null;

      await pool.query(
        "UPDATE public.scheduler_semester SET registration_opens_at='2026-11-01T00:00Z',registration_closes_at='2026-12-01T00:00Z' WHERE id='2'",
      );
      await scheduler.overview(owner, true);
      assert.ok((await store.semester('2')).registrationOpensAt);
    },
  );
  await t.test(
    'shared course and department catalog uses the authenticated HTTP source',
    async () => {
      assert.deepEqual(await syncCatalog(pool, http), {
        departments: 1,
        courses: 1,
      });
      assert.ok(
        seen.every(
          (r) =>
            r.authorization === 'Bearer test-only-service-token' &&
            r.method === 'GET',
        ),
      );
    },
  );
  await t.test(
    'missing SIS endpoints preserve profile scheduler and catalog caches without any database fallback',
    async () => {
      const profile = await profiles.academics(owner),
        before = await store.snapshots(user, '2');
      status = 404;
      await assert.rejects(profiles.syncAcademics(owner), {
        status: 503,
        code: 'ACADEMICS_UNAVAILABLE',
      });
      await assert.rejects(scheduler.refresh(owner, '2'), {
        status: 503,
        code: 'ACADEMICS_UNAVAILABLE',
      });
      assert.deepEqual(await profiles.academics(owner), profile);
      assert.deepEqual(await store.snapshots(user, '2'), before);
      assert.equal((await scheduler.overview(owner, true)).semesters.length, 1);
      await assert.rejects(syncCatalog(pool, http));
      assert.equal(
        (
          await pool.query(
            'SELECT count(*) FROM public.academic_course WHERE active',
          )
        ).rows[0].count,
        '1',
      );
      status = 200;
    },
  );
  await t.test(
    'wrong owner wrong semester and malformed or incomplete payloads are rejected before caching',
    async () => {
      const profile = await profiles.academics(owner),
        before = await store.snapshots(user, '2');
      bodyOverride = { userId: 'SECOND', studentRecord: true, grades: [grade] };
      await assert.rejects(profiles.syncAcademics(owner), {
        status: 502,
        code: 'SIS_INVALID_RESPONSE',
      });
      bodyOverride = {
        userId: 'FIRST',
        studentRecord: true,
        grades: [{ ...grade, credits: '3' }],
      };
      await assert.rejects(api.results('FIRST'), {
        code: 'SIS_INVALID_RESPONSE',
      });
      for (const bad of [
        { ...snapshot, userId: 'SECOND' },
        { ...snapshot, semesterId: 3 },
        { ...snapshot, member: { ...member, actual: undefined } },
        {
          ...snapshot,
          offerings: {
            complete: true,
            courses: [{ ...offerings.courses[0], credits: '3' }],
          },
        },
      ]) {
        bodyOverride = bad;
        await assert.rejects(scheduler.refresh(owner, '2'), {
          status: 502,
          code: 'SIS_INVALID_RESPONSE',
        });
      }
      assert.deepEqual(await profiles.academics(owner), profile);
      assert.deepEqual(await store.snapshots(user, '2'), before);
      bodyOverride = null;
    },
  );
  await t.test(
    'empty academic records remain empty and real registered schedules remain authoritative',
    async () => {
      bodyOverride = { userId: 'FIRST', studentRecord: true, grades: [] };
      assert.equal((await api.results('FIRST')).reason, 'NO_GRADED_COURSES');
      bodyOverride = {
        userId: 'FIRST',
        studentRecord: true,
        grades: [{ ...grade, startsOn: null, endsOn: null }],
      };
      assert.equal((await api.results('FIRST')).summary.cgpa.average, 90);

      bodyOverride = { userId: 'FIRST', studentRecord: false, grades: [] };
      assert.equal((await api.results('FIRST')).reason, 'NO_STUDENT_RECORD');
      bodyOverride = { items: [] };
      assert.deepEqual(await api.semesters(), []);
      bodyOverride = {
        ...snapshot,
        member: {
          ...member,
          registration: 'registered',
          actual: [
            {
              courseId: 'NEW',
              title: 'Course fixture',
              credits: 3,
              components: offerings.courses[0].bundles[0].components,
            },
          ],
        },
      };
      await scheduler.refresh(owner, '2');
      assert.equal((await scheduler.read(user, '2')).actual[0].courseId, 'NEW');
      bodyOverride = null;
    },
  );
});
