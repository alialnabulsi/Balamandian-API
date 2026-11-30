import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { URL } from 'node:url';
import test from 'node:test';
import { createApp } from '../dist/app.js';
import { readDatabaseConfig } from '../dist/config/database.js';
import { readServerConfig } from '../dist/config/server.js';
import {
  readMigrations,
  verifyMigrationHistory,
} from '../dist/shared/database/migrations.js';
import {
  databaseReadiness,
  verifyRuntimeRole,
} from '../dist/shared/database/pool.js';

const production = {
  NODE_ENV: 'production',
  PGHOST: 'database.example.test',
  PGDATABASE: 'balamandian_test',
  PGUSER: 'test_runtime_role',
  PGPASSWORD: 'test-only',
  PORT: '10000',
  TRUST_PROXY_HOPS: '1',
};

test('production requires an explicit port, single ingress and verified database TLS', () => {
  assert.deepEqual(readServerConfig(production), {
    host: '0.0.0.0',
    port: 10000,
    production: true,
    trustProxy: 1,
  });
  assert.deepEqual(readDatabaseConfig(production).ssl, {
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
  });
  for (const patch of [
    { HOST: '127.0.0.1' },
    { PORT: undefined },
    { TRUST_PROXY_HOPS: '2' },
    { TRUST_PROXY_HOPS: undefined },
  ])
    assert.throws(() => readServerConfig({ ...production, ...patch }));
  for (const patch of [
    { PGHOST: undefined },
    { PGHOST: 'localhost' },
    { PGHOST: 'postgres://private.example.test' },
    { PGHOST: '10.0.0.5' },
    { DB_SSL_MODE: 'disable' },
    { DB_SSL_MODE: 'require' },
    { DB_TLS_CA_PEM: 'private-invalid-pem' },
  ]) {
    assert.throws(() => readDatabaseConfig({ ...production, ...patch }), {
      message: /^(?!.*private-).+/,
    });
  }
  assert.equal(readServerConfig({}).trustProxy, false);
  assert.throws(() =>
    readDatabaseConfig({
      ...production,
      NODE_ENV: 'development',
      DB_SSL_MODE: 'disable',
    }),
  );
});

test('readiness is bounded, coalesces slow probes and stops during shutdown', async () => {
  const query = Promise.withResolvers();
  let checks = 0,
    serving = true;
  const probe = databaseReadiness(
    {
      query: () => {
        checks++;
        return query.promise;
      },
    },
    () => serving,
    5,
  );
  // Keep the test process alive while the production deadline timer is unref-ed.
  const [first, second] = await Promise.all([probe(), probe(), delay(10)]);
  assert.equal(first, false);
  assert.equal(second, false);
  assert.equal(checks, 1);
  query.resolve({});
  assert.equal(await probe(), true);
  serving = false;
  assert.equal(await probe(), false);
  const failed = databaseReadiness(
    {
      query: async () => {
        throw new Error('db failure');
      },
    },
    () => true,
  );
  assert.equal(await failed(), false);
});

test('startup requires positive confirmation of restricted runtime privileges', async () => {
  const pool = (rows) => ({ query: async () => ({ rows }) });
  await verifyRuntimeRole(pool([{ restricted: true }]));
  await assert.rejects(
    verifyRuntimeRole(pool([{ restricted: false }])),
    /restricted database runtime role/u,
  );
  await assert.rejects(
    verifyRuntimeRole(pool([])),
    /restricted database runtime role/u,
  );
});

test('production verifies the required migration prefix by version, name and checksum', async () => {
  const ledger = await readMigrations(
    new URL('../database/migrations/', import.meta.url),
  );
  const pool = (rows) => ({ query: async () => ({ rows }) });
  await verifyMigrationHistory(pool(ledger));
  await assert.rejects(
    verifyMigrationHistory(pool(ledger.slice(0, -1))),
    /missing required verified migrations/u,
  );
  const altered = [{ ...ledger[0], checksum: 'altered' }, ...ledger.slice(1)];
  await assert.rejects(
    verifyMigrationHistory(pool(altered)),
    /missing required verified migrations/u,
  );
});

test('the trusted ingress IP limits credentials across spoofed prefixes and IPv6 rotations', async (t) => {
  let ready = true;
  const app = createApp(
    { login: async () => ({}) },
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { trustProxy: 1, ready: async () => ready },
  );
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(
    () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const origin = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await globalThis.fetch(`${origin}/ready`)).status, 200);
  ready = false;
  assert.equal((await globalThis.fetch(`${origin}/ready`)).status, 503);
  assert.equal((await globalThis.fetch(`${origin}/health`)).status, 200);
  const login = async (id, ip) => {
    const response = await globalThis.fetch(`${origin}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': `198.51.100.${id}, ${ip}`,
      },
      body: JSON.stringify({
        identifier: `fixture-${id}`,
        password: 'fixture',
      }),
    });
    return {
      status: response.status,
      retry: response.headers.get('retry-after'),
    };
  };
  for (let id = 1; id <= 20; id++)
    assert.equal((await login(id, `2001:db8::${id}`)).status, 200);
  const limited = await login(21, '2001:0db8:0000:0000:1234::1');
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.retry) > 0);
  assert.equal((await login(22, '2001:db8:0:1::1')).status, 200);
});
