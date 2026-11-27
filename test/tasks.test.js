import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { createApp } from '../dist/app.js';
import { TaskService } from '../dist/modules/tasks/tasks.service.js';
import { TaskRepository } from '../dist/modules/tasks/tasks.repository.js';
import { TaskRateLimiter } from '../dist/modules/tasks/tasks.middleware.js';
import * as validate from '../dist/modules/tasks/tasks.validators.js';
import { HttpError } from '../dist/shared/http-error.js';

const { fetch } = globalThis;
const invalid = { status: 400, code: 'VALIDATION_ERROR' };

test('task input defaults, Unicode limits, clearing details and strict patch fields', () => {
  assert.deepEqual(validate.create({ title: ' Read ' }), {
    title: 'Read',
    details: null,
    status: 'todo',
  });
  assert.deepEqual(validate.update({ details: null }), { details: null });
  assert.deepEqual(validate.update({ details: ' \n ' }), { details: null });
  assert.deepEqual(validate.update({ details: ' First\nSecond ' }), {
    details: 'First\nSecond',
  });
  assert.equal(
    validate.create({ title: '😀'.repeat(160), details: '😀'.repeat(2000) })
      .title.length,
    320,
  );
  for (const status of ['todo', 'in_progress', 'done']) {
    assert.equal(validate.create({ title: 'Task', status }).status, status);
    assert.deepEqual(validate.update({ status }), { status });
  }
  for (const value of [
    null,
    [],
    'title',
    {},
    { title: null },
    { title: 5 },
    { title: '' },
    { title: ' \n ' },
    { title: '\u00a0' },
    { title: 'x\0' },
    { title: '\ud800' },
    { title: 'x\t' },
    { title: 'x\n' },
    { title: 'x\u2028y' },
    { title: '😀'.repeat(161) },
    { title: 'ok', details: '😀'.repeat(2001) },
    { title: 'ok', details: 1 },
    { title: 'ok', details: 'x\0' },
    { title: 'ok', details: '\udfff' },
    { title: 'ok', details: 'x\t' },
    { title: 'ok', status: 'Done' },
    { title: 'ok', status: null },
    { title: 'ok', userId: randomUUID() },
    { title: 'ok', id: randomUUID() },
    { title: 'ok', createdAt: '2026-01-01' },
    { title: 'ok', updatedAt: '2026-01-01' },
    { title: 'ok', extra: true },
  ]) {
    assert.throws(() => validate.create(value), invalid);
  }
  for (const value of [
    null,
    [],
    {},
    { title: null },
    { title: '' },
    { title: 'a'.repeat(161) },
    { details: false },
    { status: 'in progress' },
    { status: '' },
    { userId: randomUUID() },
    { title: 'ok', roles: ['student'] },
    { updatedAt: 'now' },
    { title: undefined },
    { details: undefined },
  ]) {
    assert.throws(() => validate.update(value), invalid);
  }
});

test('task UUID and bounded pagination reject query pollution', () => {
  const id = randomUUID();
  assert.equal(validate.taskId(id.toUpperCase()), id);
  assert.deepEqual(validate.query({}, true), { page: 1, limit: 20 });
  assert.deepEqual(validate.query({ page: '2', limit: '50' }, true), {
    page: 2,
    limit: 50,
  });
  for (const value of [undefined, [], 'bad', randomUUID().replaceAll('-', '')])
    assert.throws(() => validate.taskId(value), invalid);
  for (const value of [
    { userId: id },
    { page: ['1', '2'] },
    { page: '0' },
    { page: '01' },
    { page: '1.5' },
    { page: '1e2' },
    { page: '1000001' },
    { limit: '51' },
    { limit: 20 },
    { status: 'done' },
  ]) {
    assert.throws(() => validate.query(value, true), invalid);
  }
  assert.throws(() => validate.query({ page: '1' }), invalid);
});

test('eligibility uses authoritative owner roles, denies others and propagates profile recovery errors', async () => {
  let roles = ['student'];
  let unavailable = false;
  const service = new TaskService(
    {},
    {
      own: async () => {
        if (unavailable)
          throw new HttpError(503, 'PROFILE_UNAVAILABLE', 'Retry.');
        return { roles: ['student'], account: { institutionalRoles: roles } };
      },
    },
  );
  for (roles of [
    ['student'],
    ['advisor'],
    ['staff', 'advisor'],
    ['advisor', 'student'],
  ])
    await service.requireEligible({ id: randomUUID() });
  for (roles of [[], ['staff'], ['instructor']]) {
    await assert.rejects(service.requireEligible({ id: randomUUID() }), {
      status: 403,
      code: 'TASKS_FORBIDDEN',
    });
  }
  unavailable = true;
  await assert.rejects(service.requireEligible({ id: randomUUID() }), {
    status: 503,
    code: 'PROFILE_UNAVAILABLE',
  });
});

test('progress is global, rounded to two decimals, with empty and out-of-range pages', async () => {
  let rows = { items: [], total: 0, completed: 0 };
  const service = new TaskService({ list: async () => rows }, {});
  assert.deepEqual(
    (await service.list('owner', { page: 1, limit: 20 })).progress,
    { totalTasks: 0, completedTasks: 0, percentage: 0 },
  );
  rows = { items: [], total: 3, completed: 1 };
  const result = await service.list('owner', { page: 100, limit: 1 });
  assert.deepEqual(result.progress, {
    totalTasks: 3,
    completedTasks: 1,
    percentage: 33.33,
  });
  assert.equal(result.pagination.totalItems, 3);
  assert.equal(result.pagination.hasNextPage, false);
  for (const method of ['find', 'update', 'delete']) {
    const missing = new TaskService(
      { [method]: async () => (method === 'delete' ? false : undefined) },
      {},
    );
    await assert.rejects(missing[method]('owner', randomUUID(), {}), {
      status: 404,
      code: 'TASK_NOT_FOUND',
    });
  }
});

test('task repository uses owner-scoped statements and maps only public DTO fields', async () => {
  const calls = [];
  const row = {
    id: randomUUID(),
    title: 'Read',
    details: null,
    status: 'todo',
    created_at: new Date('2026-01-01T00:00:00Z'),
    updated_at: new Date('2026-01-01T00:00:00Z'),
    user_id: 'private-owner',
  };
  const repository = new TaskRepository({
    query: async (sql, values) => {
      calls.push({ sql, values });
      return { rows: [{ ...row, total: '3', completed: '1' }], rowCount: 1 };
    },
  });
  const dto = await repository.create(
    'owner',
    validate.create({ title: 'Read' }),
  );
  assert.deepEqual(Object.keys(dto), [
    'id',
    'title',
    'details',
    'status',
    'createdAt',
    'updatedAt',
  ]);
  assert.equal(dto.createdAt, '2026-01-01T00:00:00.000Z');
  await repository.find('owner', row.id);
  await repository.update('owner', row.id, { details: null });
  await repository.delete('owner', row.id);
  assert.deepEqual(calls[2].values, ['owner', row.id, null, true, null, null]);
  for (const call of calls.slice(1)) {
    assert.match(call.sql, /WHERE user_id=\$1 AND id=\$2/);
    assert.equal(call.values[0], 'owner');
  }
  const page = await repository.list('owner', { page: 2, limit: 20 });
  assert.equal(page.total, 3);
  assert.equal(page.completed, 1);
  assert.deepEqual(calls.at(-1).values, ['owner', 20, 20]);
  assert.match(calls.at(-1).sql, /ORDER BY created_at ASC, id ASC/);
});

test('task mutation limiter is per user, resets, and bounds memory', () => {
  let now = 0;
  const limiter = new TaskRateLimiter(() => now).middleware();
  const call = (id) =>
    limiter({}, { locals: { auth: { user: { id } } } }, () => {});
  for (let i = 0; i < 60; i++) call('one');
  assert.throws(() => call('one'), {
    status: 429,
    code: 'RATE_LIMITED',
    retryAfterSeconds: 900,
  });
  call('two');
  now = 900001;
  call('one');
  for (let i = 0; i < 9999; i++) call(`owner${i}`);
  assert.throws(() => call('overflow'), { status: 429 });
  now += 900001;
  call('overflow');
});

test('tasks HTTP authenticates and checks eligibility before parsing, bounds bodies and preserves envelopes', async (t) => {
  let roles = ['student'];
  let profileFailure = false;
  const owner = randomUUID();
  const token = 'A'.repeat(43);
  const auth = {
    authenticate: async (value) => {
      if (value !== token)
        throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in.');
      return { user: { id: owner } };
    },
  };
  let creates = 0;
  const tasks = new TaskService(
    {
      create: async (id, input) => {
        assert.equal(id, owner);
        creates++;
        return { ...input, id: randomUUID() };
      },
      list: async () => ({ items: [], total: 0, completed: 0 }),
      find: async () => undefined,
      update: async () => undefined,
      delete: async () => false,
    },
    {
      own: async () => {
        if (profileFailure)
          throw new HttpError(503, 'PROFILE_UNAVAILABLE', 'Retry.');
        return { account: { institutionalRoles: roles } };
      },
    },
  );
  const server = createServer(
    createApp(auth, {}, undefined, undefined, undefined, { tasks }),
  );
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const request = (
    path = '',
    method = 'GET',
    body,
    authorized = true,
    headers = {},
  ) =>
    fetch(`http://127.0.0.1:${server.address().port}/api/v1/tasks${path}`, {
      method,
      headers: {
        ...(authorized ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body } : {}),
    });
  for (const [method, path] of [
    ['GET', ''],
    ['POST', ''],
    ['GET', '/bad'],
    ['PATCH', '/bad'],
    ['DELETE', '/bad'],
  ]) {
    const unauth = await request(
      path,
      method,
      method === 'POST' || method === 'PATCH' ? '{' : undefined,
      false,
    );
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get('www-authenticate'), 'Bearer');
    roles = ['staff'];
    assert.equal(
      (
        await request(
          path,
          method,
          method === 'POST' || method === 'PATCH' ? '{' : undefined,
        )
      ).status,
      403,
    );
  }
  roles = ['student'];
  profileFailure = true;
  assert.equal((await request()).status, 503);
  profileFailure = false;
  for (const [path, method, body, code] of [
    ['', 'POST', '{', 'INVALID_JSON'],
    ['', 'POST', '[]', 'VALIDATION_ERROR'],
    [
      '',
      'POST',
      JSON.stringify({ title: 'x'.repeat(17000) }),
      'REQUEST_TOO_LARGE',
    ],
    ['?owner=other', 'GET', undefined, 'VALIDATION_ERROR'],
    ['?page=1&page=2', 'GET', undefined, 'VALIDATION_ERROR'],
    ['/bad', 'GET', undefined, 'VALIDATION_ERROR'],
    [`/${randomUUID()}`, 'DELETE', '{}', 'VALIDATION_ERROR'],
  ]) {
    const response = await request(path, method, body);
    assert.equal((await response.json()).error.code, code);
  }
  assert.equal(
    (await request('', 'POST', '{}', true, { 'Content-Type': 'text/plain' }))
      .status,
    415,
  );
  assert.equal(
    (await request('', 'POST', '{}', true, { 'Content-Encoding': 'gzip' }))
      .status,
    415,
  );
  assert.equal(creates, 0);
  const created = await request('', 'POST', JSON.stringify({ title: 'Read' }));
  assert.equal(created.status, 201);
  assert.equal((await created.json()).data.status, 'todo');
  assert.equal(created.headers.get('cache-control'), 'no-store');
  assert.equal(created.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await request(`/${randomUUID()}`)).status, 404);
});
