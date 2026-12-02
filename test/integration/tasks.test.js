import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, URL } from 'node:url';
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
import { createTaskDependencies } from '../../dist/modules/tasks/tasks.composition.js';
import { TaskRepository } from '../../dist/modules/tasks/tasks.repository.js';

const { fetch } = globalThis;

test('private tasks persist with roles and ownership in an isolated PostgreSQL 18 database', async (t) => {
  const config = readDatabaseConfig();
  const database = `balamandian_tasks_${randomUUID().replaceAll('-', '')}_test`;
  assert.match(database, /^balamandian_tasks_[a-f0-9]{32}_test$/);
  assert.notEqual(database, config.database);
  const admin = createDatabasePool(config);
  let pool, server;
  let created = false;
  t.after(async () => {
    try {
      if (server) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
      await pool?.end();
      if (
        created &&
        /^balamandian_tasks_[a-f0-9]{32}_test$/.test(database) &&
        database !== config.database
      ) {
        await admin.query(`DROP DATABASE "${database}"`);
      }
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

  // Reproduce an existing three-migration install before the additive upgrade.
  const migrationDirectory = await mkdtemp(join(tmpdir(), 'tasks-upgrade-'));
  try {
    for (const name of [
      '0001_authentication.sql',
      '0002_marketplace.sql',
      '0003_user_profile.sql',
    ]) {
      await copyFile(
        new URL(`../../database/migrations/${name}`, import.meta.url),
        join(migrationDirectory, name),
      );
    }
    await runMigrations(pool, pathToFileURL(`${migrationDirectory}/`));
  } finally {
    assert.equal(dirname(resolve(migrationDirectory)), resolve(tmpdir()));
    await rm(migrationDirectory, { recursive: true });
  }

  async function account(label, roles) {
    const id = (
      await pool.query(
        `INSERT INTO public.app_user(sis_user_id,institutional_email,email_verified_at)
       VALUES ($1,$2,CURRENT_TIMESTAMP) RETURNING id`,
        [label, `${label}@example.edu`],
      )
    ).rows[0].id;
    if (roles) {
      await pool.query(
        `INSERT INTO public.user_profile(user_id,username,first_name,last_name,roles,academic)
         VALUES ($1,$2,'Fictional','Member',$3,'{"campus":null,"admissionYear":null,"programs":[],"departments":[]}')`,
        [id, label, roles],
      );
    }
    const token = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO public.app_session(user_id,token_hash,expires_at)
       VALUES ($1,$2,CURRENT_TIMESTAMP+interval '1 day')`,
      [id, hashSessionToken(token)],
    );
    return { id, token };
  }
  const student = await account('student.one', ['student']);
  const second = await account('student.two', ['student']);
  const advisor = await account('advisor.one', ['advisor']);
  const mixed = await account('mixed.one', [
    'instructor',
    'advisor',
    'student',
  ]);
  const advisorStaff = await account('advisor.staff', ['staff', 'advisor']);
  const staff = await account('staff.one', ['staff']);
  const instructor = await account('instructor.one', ['instructor']);
  const legacy = await account('legacy.one', null);
  const historyBefore = (
    await pool.query(
      'SELECT version,name,checksum,applied_at FROM public.schema_migrations ORDER BY version',
    )
  ).rows;

  await t.test(
    'only the forward migration applies and preserves existing users/sessions/history',
    async () => {
      assert.deepEqual(await runMigrations(pool), [
        '0004_community.sql',
        '0005_community_visibility.sql',
        '0006_community_notification_dedup.sql',
        '0007_messaging.sql',
        '0008_messaging_receipts.sql',
        '0009_academic_spaces.sql',
        '0010_platform_moderation.sql',
        '0011_voice_calls.sql',
        '0012_tasks.sql',
        '0013_notes.sql',
        '0014_lost_found.sql',
        '0015_calendar.sql',
        '0016_scheduler.sql',
        '0017_academic_profile_cache.sql',
        '0018_guide_knowledge.sql',
        '0019_ai_conversations.sql',
        '0020_enable_vector.sql',
        '0021_ai_knowledge_index.sql',
        '0022_managed_media.sql',
        '0023_ai_spend_ledger.sql',
        '0024_campus_social.sql',
        '0025_demo_reservations.sql',
      ]);
      assert.deepEqual(await runMigrations(pool), []);
      const historyAfter = (
        await pool.query(
          'SELECT version,name,checksum,applied_at FROM public.schema_migrations ORDER BY version',
        )
      ).rows;
      assert.deepEqual(historyAfter.slice(0, 3), historyBefore);
      assert.equal(
        (await pool.query('SELECT count(*) FROM public.app_user')).rows[0]
          .count,
        '8',
      );
      assert.equal(
        (await pool.query('SELECT count(*) FROM public.app_session')).rows[0]
          .count,
        '8',
      );
      assert.equal(
        (await pool.query('SELECT count(*) FROM public.user_task')).rows[0]
          .count,
        '0',
      );
    },
  );

  let sisCalls = 0;
  const sis = {
    verify: async () => {
      throw Error('Not used');
    },
    member: async () => {
      sisCalls++;
      throw Error('Mock offline');
    },
  };
  const auth = new AuthService(
    new AuthRepository(pool),
    sis,
    {
      sendOtp: async () => {
        throw Error('No email');
      },
    },
    {
      otpSecret: randomBytes(32).toString('hex'),
      sessionLifetimeSeconds: 86400,
    },
  );
  const profile = new ProfileService(new ProfileRepository(pool), sis);
  const tasks = createTaskDependencies(pool, profile).service;
  server = createServer(
    createApp(
      auth,
      createMarketplaceDependencies(pool).service,
      profile,
      undefined,
      undefined,
      { tasks },
    ),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/tasks`;
  const request = async (path = '', owner = student, method = 'GET', body) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(owner ? { Authorization: `Bearer ${owner.token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return {
      status: response.status,
      data: response.status === 204 ? null : await response.json(),
    };
  };
  let first, next, done;

  await t.test(
    'empty planner is 0%; created task defaults, UUID, timestamps and account persistence',
    async () => {
      const empty = await request();
      assert.equal(empty.status, 200);
      assert.deepEqual(empty.data.data.items, []);
      assert.deepEqual(empty.data.data.progress, {
        totalTasks: 0,
        completedTasks: 0,
        percentage: 0,
      });
      const response = await request('', student, 'POST', {
        title: '  Read chapter  ',
      });
      assert.equal(response.status, 201);
      first = response.data.data;
      assert.match(first.id, /^[a-f0-9-]{36}$/);
      assert.equal(first.title, 'Read chapter');
      assert.equal(first.details, null);
      assert.equal(first.status, 'todo');
      assert.equal(first.createdAt, first.updatedAt);
      assert.ok(Number.isFinite(Date.parse(first.createdAt)));
      assert.deepEqual((await request(`/${first.id}`)).data.data, first);
      const freshPool = createDatabasePool({ ...config, database });
      try {
        assert.deepEqual(
          await new TaskRepository(freshPool).find(student.id, first.id),
          first,
        );
        const stored = (
          await freshPool.query(
            'SELECT user_id FROM public.user_task WHERE id=$1',
            [first.id],
          )
        ).rows[0];
        assert.equal(stored.user_id, student.id);
      } finally {
        await freshPool.end();
      }
      assert.equal('userId' in first, false);
      assert.equal(sisCalls, 0);
    },
  );

  await t.test(
    'partial edits preserve omitted fields, clear details, and move between all columns',
    async () => {
      let response = await request(`/${first.id}`, student, 'PATCH', {
        details: ' Draft\nReferences ',
      });
      assert.equal(response.status, 200);
      assert.equal(response.data.data.details, 'Draft\nReferences');
      assert.equal(response.data.data.title, first.title);
      for (const status of ['in_progress', 'done', 'todo', 'done']) {
        response = await request(`/${first.id}`, student, 'PATCH', { status });
        assert.equal(response.status, 200);
        assert.equal(response.data.data.status, status);
        assert.equal(response.data.data.details, 'Draft\nReferences');
        assert.equal(response.data.data.createdAt, first.createdAt);
        assert.ok(
          Date.parse(response.data.data.updatedAt) >=
            Date.parse(first.updatedAt),
        );
      }
      for (const details of [null, '', '   ']) {
        assert.equal(
          (await request(`/${first.id}`, student, 'PATCH', { details })).data
            .data.details,
          null,
        );
      }
      response = await request(`/${first.id}`, student, 'PATCH', {
        title: 'Updated',
        details: 'New details',
        status: 'todo',
      });
      assert.equal(response.data.data.title, 'Updated');
      assert.equal(response.data.data.details, 'New details');
      assert.equal(response.data.data.status, 'todo');
    },
  );

  await t.test(
    'deterministic order and progress cover all tasks independently of page',
    async () => {
      next = (
        await request('', student, 'POST', {
          title: 'Second',
          status: 'in_progress',
          details: 'Notes',
        })
      ).data.data;
      done = (
        await request('', student, 'POST', { title: 'Third', status: 'done' })
      ).data.data;
      // Force an equal timestamp to exercise the UUID tie-breaker in the isolated DB.
      await pool.query(
        'UPDATE public.user_task SET created_at=$1 WHERE user_id=$2',
        [first.createdAt, student.id],
      );
      const sorted = [first.id, next.id, done.id].sort();
      let result = (await request('?page=1&limit=1')).data.data;
      assert.deepEqual(
        result.items.map((task) => task.id),
        sorted.slice(0, 1),
      );
      assert.deepEqual(result.progress, {
        totalTasks: 3,
        completedTasks: 1,
        percentage: 33.33,
      });
      assert.equal(result.pagination.totalItems, 3);
      assert.equal(result.pagination.hasNextPage, true);
      result = (await request('?page=2&limit=1')).data.data;
      assert.equal(result.items[0].id, sorted[1]);
      result = (await request('?page=100&limit=1')).data.data;
      assert.deepEqual(result.items, []);
      assert.equal(result.progress.percentage, 33.33);
      await request(`/${next.id}`, student, 'PATCH', { status: 'done' });
      assert.deepEqual(
        (await request()).data.data.items.map((task) => task.id),
        sorted,
      );
      assert.equal((await request()).data.data.progress.percentage, 66.67);
    },
  );

  await t.test(
    'students, advisors and mixed roles can CRUD their own tasks',
    async () => {
      for (const owner of [second, advisor, mixed, advisorStaff]) {
        const response = await request('', owner, 'POST', {
          title: 'Private task',
        });
        assert.equal(response.status, 201);
        const task = response.data.data;
        assert.equal((await request(`/${task.id}`, owner)).status, 200);
        assert.equal((await request('', owner)).data.data.items.length, 1);
        assert.equal(
          (await request(`/${task.id}`, owner, 'PATCH', { status: 'done' }))
            .status,
          200,
        );
        assert.equal(
          (await request(`/${task.id}`, owner, 'DELETE')).status,
          204,
        );
        assert.equal((await request(`/${task.id}`, owner)).status, 404);
      }
    },
  );

  await t.test(
    'two-user isolation covers list, progress, single read, update and deletion',
    async () => {
      const own = (
        await request('', second, 'POST', { title: 'Second user only' })
      ).data.data;
      const list = (await request('', second)).data.data;
      assert.deepEqual(
        list.items.map((task) => task.id),
        [own.id],
      );
      assert.deepEqual(list.progress, {
        totalTasks: 1,
        completedTasks: 0,
        percentage: 0,
      });
      for (const [owner, target] of [
        [second, first],
        [student, own],
      ]) {
        for (const method of ['GET', 'PATCH', 'DELETE']) {
          const forbidden = await request(
            `/${target.id}`,
            owner,
            method,
            method === 'PATCH'
              ? { title: 'Stolen', status: 'done' }
              : undefined,
          );
          const absent = await request(
            `/${randomUUID()}`,
            owner,
            method,
            method === 'PATCH' ? { title: 'Missing' } : undefined,
          );
          assert.equal(forbidden.status, 404);
          assert.deepEqual(forbidden, absent);
          assert.equal(forbidden.data.error.code, 'TASK_NOT_FOUND');
        }
      }
      assert.equal(
        (await request(`/${own.id}`, second)).data.data.title,
        'Second user only',
      );
      assert.equal(
        (await request(`/${first.id}`, student)).data.data.title,
        'Updated',
      );
    },
  );

  await t.test(
    'unauthenticated/ineligible accounts cannot access any operation; profile errors fail closed',
    async () => {
      for (const [method, path, body] of [
        ['GET', '', undefined],
        ['GET', `/${first.id}`, undefined],
        ['POST', '', { title: 'Denied' }],
        ['PATCH', `/${first.id}`, { title: 'Denied' }],
        ['DELETE', `/${first.id}`, undefined],
      ]) {
        assert.equal((await request(path, null, method, body)).status, 401);
        for (const owner of [staff, instructor]) {
          const response = await request(path, owner, method, body);
          assert.equal(response.status, 403);
          assert.equal(response.data.error.code, 'TASKS_FORBIDDEN');
        }
      }
      assert.equal((await request('', legacy)).status, 503);
      assert.equal(sisCalls, 1);
      // Authoritative role changes take effect on the next request, with no task grants cached.
      await pool.query(
        "UPDATE public.user_profile SET roles=ARRAY['staff'] WHERE user_id=$1",
        [student.id],
      );
      assert.equal((await request()).status, 403);
      await pool.query(
        "UPDATE public.user_profile SET roles=ARRAY['student'] WHERE user_id=$1",
        [student.id],
      );
      assert.equal((await request()).status, 200);
      await pool.query(
        "UPDATE public.app_session SET created_at=CURRENT_TIMESTAMP-interval '2 days', expires_at=CURRENT_TIMESTAMP-interval '1 day' WHERE user_id=$1",
        [instructor.id],
      );
      assert.equal((await request('', instructor)).status, 401);
    },
  );

  await t.test(
    'invalid requests cannot set owners, identifiers, timestamps or unsupported fields',
    async () => {
      for (const input of [
        { title: '' },
        { title: ' ' },
        { title: 'x'.repeat(161) },
        { title: 'Task', details: 'x'.repeat(2001) },
        { title: 'Task', status: 'Done' },
        { title: 'Task', details: false },
        { title: 'Task', userId: second.id },
        { title: 'Task', createdAt: '2000-01-01' },
        { title: 'Task', id: randomUUID() },
      ]) {
        assert.equal((await request('', student, 'POST', input)).status, 400);
      }
      for (const input of [
        {},
        { status: null },
        { details: 5 },
        { title: null },
        { status: 'in progress' },
        { userId: second.id },
      ]) {
        assert.equal(
          (await request(`/${first.id}`, student, 'PATCH', input)).status,
          400,
        );
      }
      assert.equal((await request('/not-a-uuid')).status, 400);
      assert.equal((await request('?userId=other')).status, 400);
      assert.equal((await request('?limit=51')).status, 400);
      assert.equal((await request()).data.data.progress.totalTasks, 3);
      const unicode = await request('', second, 'POST', {
        title: '😀'.repeat(160),
        details: '😀'.repeat(2000),
      });
      assert.equal(unicode.status, 201);
    },
  );

  await t.test(
    'deletion persists, repeated deletion is unavailable, and FK cascades only that account',
    async () => {
      assert.equal(
        (await request(`/${first.id}`, student, 'DELETE')).status,
        204,
      );
      assert.equal((await request(`/${first.id}`)).status, 404);
      assert.equal(
        (await request(`/${first.id}`, student, 'DELETE')).status,
        404,
      );
      assert.equal(
        (
          await pool.query(
            'SELECT count(*) FROM public.user_task WHERE id=$1',
            [first.id],
          )
        ).rows[0].count,
        '0',
      );
      await pool.query('DELETE FROM public.app_user WHERE id=$1', [second.id]);
      assert.equal(
        (
          await pool.query(
            'SELECT count(*) FROM public.user_task WHERE user_id=$1',
            [second.id],
          )
        ).rows[0].count,
        '0',
      );
      assert.equal((await request()).data.data.progress.totalTasks, 2);
    },
  );
});
