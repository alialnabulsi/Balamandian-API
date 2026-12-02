import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';

import { createApp } from '../../dist/app.js';
import { readDatabaseConfig } from '../../dist/config/database.js';
import { readDemoConfig } from '../../dist/config/demo.js';
import { AuthRepository } from '../../dist/modules/auth/auth.repository.js';
import { AuthService } from '../../dist/modules/auth/auth.service.js';
import { DemoRepository } from '../../dist/modules/demo/demo.repository.js';
import { createDemoRouter } from '../../dist/modules/demo/demo.routes.js';
import {
  demoVisitorHash,
  encryptDemoPassword,
} from '../../dist/modules/demo/demo.security.js';
import { DemoService } from '../../dist/modules/demo/demo.service.js';
import { createMarketplaceDependencies } from '../../dist/modules/marketplace/marketplace.composition.js';
import { createDatabasePool } from '../../dist/shared/database/pool.js';
import { runMigrations } from '../../dist/shared/database/migrations.js';
import { HttpError } from '../../dist/shared/http-error.js';

const website = 'https://balamandian.vercel.app';
const { fetch } = globalThis;
const apk = 'demo/fixture.apk';
const password = 'Synthetic demo password';
const visitor = () => `demo_${randomBytes(32).toString('hex')}`;

async function delayUntilLocked(pool, statement) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const {
      rows: [row],
    } = await pool.query(
      `
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
        AND wait_event_type = 'Lock' AND query LIKE $1
      ) AS blocked
    `,
      [statement],
    );
    if (row.blocked) return;
    await setTimeout(15);
  }
  assert.fail('The database statement did not wait for the reservation lock.');
}

test('expo reservations and existing login on isolated PostgreSQL', async (t) => {
  const config = readDatabaseConfig();
  assert.ok(
    ['127.0.0.1', 'localhost', '::1'].includes(config.host),
    'Use a local PostgreSQL test server.',
  );
  const database = `balamandian_expo_${randomUUID().replaceAll('-', '')}_test`;
  const admin = createDatabasePool(config);
  let pool;
  let created = false;
  t.after(async () => {
    try {
      await pool?.end();
      if (created) await admin.query(`DROP DATABASE "${database}"`);
    } finally {
      await admin.end();
    }
  });
  await admin.query(`CREATE DATABASE "${database}"`);
  created = true;
  pool = createDatabasePool({ ...config, database });
  assert.equal(
    (await runMigrations(pool)).at(-1),
    '0025_demo_reservations.sql',
  );

  const key = randomBytes(32);
  const repository = new DemoRepository(pool);
  let apkAvailable = true;
  let headChecks = 0;
  let onHead;
  const service = new DemoService(repository, key, {
    key: apk,
    storage: {
      async hasDownloadObject(objectKey) {
        assert.equal(objectKey, apk);
        headChecks += 1;
        await onHead?.();
        return apkAvailable;
      },
      async signDownload(objectKey, expiresIn) {
        assert.equal(objectKey, apk);
        assert.ok(expiresIn >= 1 && expiresIn <= 60);
        return 'https://fixture.example.invalid/demo/fixture.apk?signature=fixture';
      },
    },
  });
  const sis = {
    async verify(input) {
      if (input.password !== password)
        throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid credentials.');
      return {
        userId: input.identifier,
        email: `${input.identifier.toLowerCase()}@example.invalid`,
        firstName: 'Expo',
        lastName: 'Fixture',
        roles: ['student'],
        academic: {
          campus: null,
          admissionYear: null,
          programs: [],
          departments: [],
        },
      };
    },
  };
  function auth(enabled) {
    return new AuthService(
      new AuthRepository(pool, enabled),
      sis,
      { sendOtp: assert.fail },
      {
        otpSecret: key.toString('hex'),
        sessionLifetimeSeconds: 600,
      },
    );
  }
  const marketplace = createMarketplaceDependencies(pool).service;

  async function serve(enabled) {
    const router = createDemoRouter(website, enabled ? service : undefined);
    const app = createApp(
      auth(enabled),
      marketplace,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      router,
    );
    const server = createServer(app);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(
      () =>
        new Promise((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        ),
    );
    const origin = `http://127.0.0.1:${server.address().port}`;
    return async function request(route, options) {
      const response = await fetch(`${origin}/api/v1/${route}`, options);
      return {
        response,
        body: response.status === 204 ? null : await response.json(),
      };
    };
  }

  const call = await serve(true);
  const disabled = await serve(readDemoConfig({}).enabled);
  const api = (route, token, method = 'GET') =>
    call(`demo/${route}`, {
      method,
      headers: { Origin: website, Authorization: `Bearer ${token}` },
    });
  function login(identifier, submitted = password, server = call) {
    return server('auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password: submitted }),
    });
  }
  async function account(identifier, enrolled = true) {
    const {
      rows: [{ id }],
    } = await pool.query(
      `
      INSERT INTO public.app_user (sis_user_id, institutional_email, email_verified_at)
      VALUES ($1, $2, clock_timestamp()) RETURNING id
    `,
      [identifier, `${identifier.toLowerCase()}@example.invalid`],
    );
    if (enrolled) {
      await pool.query(
        'INSERT INTO public.demo_account (user_id, encrypted_password) VALUES ($1, $2)',
        [id, encryptDemoPassword(key, id, password)],
      );
    }
    return id;
  }
  async function expire(userId, db = pool) {
    await db.query(
      `
      WITH cutoff AS MATERIALIZED (SELECT clock_timestamp() AS expires)
      UPDATE public.demo_reservation SET expires_at = cutoff.expires,
        reserved_at = cutoff.expires - interval '5 minutes'
      FROM cutoff WHERE user_id = $1 AND released_at IS NULL
    `,
      [userId],
    );
  }
  async function sessionCount(userId) {
    const {
      rows: [{ count }],
    } = await pool.query(
      'SELECT count(*) FROM public.app_session WHERE user_id = $1',
      [userId],
    );
    return Number(count);
  }

  await t.test(
    'empty pool, strict CORS, visitor token and disabled API',
    async () => {
      const token = visitor();
      assert.equal(
        (await disabled('demo/reservation', { headers: { Origin: website } }))
          .body.error.code,
        'DEMO_UNAVAILABLE',
      );
      assert.equal(
        (await api('reservation', 'invalid')).body.error.code,
        'DEMO_VISITOR_REQUIRED',
      );
      const preflight = await call('demo/reserve', {
        method: 'OPTIONS',
        headers: {
          Origin: website,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'authorization',
        },
      });
      assert.equal(preflight.response.status, 204);
      assert.equal(
        preflight.response.headers.get('Access-Control-Allow-Origin'),
        website,
      );
      assert.equal(
        preflight.response.headers.get('Access-Control-Allow-Headers'),
        'Authorization',
      );
      const denied = await call('demo/reservation', {
        headers: { Origin: 'https://other.example.invalid' },
      });
      assert.equal(denied.response.status, 403);
      assert.equal(
        denied.response.headers.get('Access-Control-Allow-Origin'),
        null,
      );
      const none = await api('reservation', token);
      assert.equal(none.body.data.status, 'none');
      assert.equal(none.response.headers.get('Cache-Control'), 'no-store');
      const empty = await api('reserve', token, 'POST');
      assert.equal(empty.response.status, 409);
      assert.equal(empty.body.error.code, 'DEMO_POOL_EMPTY');
      assert.equal((await api('download', token)).response.status, 403);
      assert.equal(headChecks, 0);
    },
  );

  const first = await account('EXPO001');
  const second = await account('EXPO002');
  await account('EXPO003');
  const normal = await account('NORMAL001', false);
  const originalVisitor = visitor();
  const concurrentVisitors = [visitor(), visitor()];

  await t.test(
    'FIFO, simultaneous duplicate clicks, visitor recovery and concurrent allocation',
    async () => {
      assert.equal(
        (await login('EXPO001')).body.error.code,
        'DEMO_RESERVATION_REQUIRED',
      );
      const duplicates = await Promise.all(
        Array.from({ length: 5 }, () =>
          api('reserve', originalVisitor, 'POST'),
        ),
      );
      const initial = duplicates[0].body.data;
      assert.ok(
        duplicates.every(
          ({ response, body }) =>
            response.status === 200 &&
            body.data.credentials.sisId === 'EXPO001' &&
            body.data.reservedAt === initial.reservedAt &&
            body.data.expiresAt === initial.expiresAt,
        ),
      );
      assert.equal(initial.credentials.password, password);
      assert.equal(
        Date.parse(initial.expiresAt) - Date.parse(initial.reservedAt),
        300_000,
      );
      assert.ok(initial.remainingMs > 0 && initial.remainingMs <= 300_000);
      const recovery = await api('reservation', originalVisitor);
      assert.equal(recovery.body.data.expiresAt, initial.expiresAt);
      assert.deepEqual(recovery.body.data.credentials, initial.credentials);
      const other = await Promise.all(
        concurrentVisitors.map((token) => api('reserve', token, 'POST')),
      );
      assert.deepEqual(
        other.map(({ body }) => body.data.credentials.sisId).sort(),
        ['EXPO002', 'EXPO003'],
      );
      assert.equal(
        (await api('reserve', visitor(), 'POST')).body.error.code,
        'DEMO_POOL_EMPTY',
      );
    },
  );

  await t.test(
    'expiry is checked after the reservation row lock and expired credentials disappear',
    async () => {
      const lock = await pool.connect();
      const mark = await lock.query('BEGIN');
      assert.equal(mark.command, 'BEGIN');
      let waiting;
      try {
        await lock.query(
          'SELECT 1 FROM public.demo_reservation WHERE user_id = $1 FOR UPDATE',
          [first],
        );
        waiting = login('EXPO001');
        await delayUntilLocked(
          pool,
          '%FROM public.demo_reservation%FOR UPDATE%',
        );
        await expire(first, lock);
        await lock.query('COMMIT');
      } finally {
        await lock.query('ROLLBACK');
        lock.release();
      }
      assert.equal(
        (await waiting).body.error.code,
        'DEMO_RESERVATION_REQUIRED',
      );
      assert.equal(await sessionCount(first), 0);
      const expired = (await api('reservation', originalVisitor)).body.data;
      assert.equal(expired.status, 'expired');
      assert.equal(expired.remainingMs, 0);
      assert.equal(expired.credentials, null);
      assert.equal(
        (await api('download', originalVisitor)).response.status,
        410,
      );
    },
  );

  const laterVisitor = visitor();
  await t.test(
    'expired accounts go behind already queued accounts and keep the same password',
    async () => {
      await account('EXPO004');
      const firstNew = (await api('reserve', visitor(), 'POST')).body.data;
      assert.equal(firstNew.credentials.sisId, 'EXPO004');
      const reissued = (await api('reserve', laterVisitor, 'POST')).body.data;
      assert.deepEqual(reissued.credentials, { sisId: 'EXPO001', password });
      assert.equal(
        (await api('reservation', originalVisitor)).body.data.status,
        'expired',
      );
    },
  );

  await t.test(
    'download retries, missing object and expiration during the R2 check',
    async () => {
      apkAvailable = false;
      assert.equal(
        (await api('download', laterVisitor)).body.error.code,
        'DEMO_APK_UNAVAILABLE',
      );
      apkAvailable = true;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const { response, body } = await api('download', laterVisitor);
        assert.equal(response.status, 200);
        assert.match(body.data.url, /^https:/);
        assert.equal(body.data.expiresIn, 60);
      }
      const { rows } = await pool.query(
        `SELECT visitor_hash FROM public.demo_reservation WHERE user_id = $1 AND released_at IS NULL`,
        [second],
      );
      const secondVisitor = concurrentVisitors.find((token) =>
        rows[0].visitor_hash.equals(demoVisitorHash(token.slice(5))),
      );
      assert.ok(secondVisitor);
      onHead = () => expire(second);
      try {
        assert.equal(
          (await api('download', secondVisitor)).response.status,
          410,
        );
      } finally {
        onHead = undefined;
      }
    },
  );

  await t.test(
    'failed credentials and failed session inserts leave the reservation intact',
    async () => {
      assert.equal((await login('EXPO001', 'wrong')).response.status, 401);
      assert.equal(
        (await api('reservation', laterVisitor)).body.data.status,
        'reserved',
      );
      await pool.query(
        `ALTER TABLE public.app_session ADD CONSTRAINT demo_test_reject_session CHECK (user_id <> '${first}')`,
      );
      try {
        assert.equal((await login('EXPO001')).response.status, 500);
        assert.equal(
          (await api('reservation', laterVisitor)).body.data.status,
          'reserved',
        );
        assert.equal(await sessionCount(first), 0);
      } finally {
        await pool.query(
          'ALTER TABLE public.app_session DROP CONSTRAINT demo_test_reject_session',
        );
      }
    },
  );

  await t.test(
    'successful login consumes only once, subsequent logins work and disabling blocks demo sessions',
    async () => {
      const firstLogin = await login('EXPO001');
      assert.equal(firstLogin.response.status, 200);
      const used = (await api('reservation', laterVisitor)).body.data;
      assert.equal(used.status, 'used');
      assert.ok(Date.parse(used.usedAt) < Date.parse(used.expiresAt));
      assert.equal(used.remainingMs, 0);
      assert.equal(
        (await api('reserve', laterVisitor, 'POST')).body.data.usedAt,
        used.usedAt,
      );
      assert.equal((await api('download', laterVisitor)).response.status, 200);
      assert.equal((await login('EXPO001')).response.status, 200);
      assert.equal(await sessionCount(first), 2);
      assert.equal(
        (await login('EXPO001', password, disabled)).body.error.code,
        'ACCOUNT_DISABLED',
      );
      const token = firstLogin.body.data.session.token;
      assert.equal(
        (
          await disabled('auth/me', {
            headers: { Authorization: `Bearer ${token}` },
          })
        ).response.status,
        401,
      );
      assert.equal(
        (await login('NORMAL001', password, disabled)).response.status,
        200,
      );
      assert.equal((await login('NORMAL001')).response.status, 200);
      assert.equal(await sessionCount(normal), 2);
      assert.equal(
        (await api('reserve', originalVisitor, 'POST')).body.data.credentials
          .sisId,
        'EXPO002',
      );
      assert.equal(
        (await api('reserve', visitor(), 'POST')).body.error.code,
        'DEMO_POOL_EMPTY',
      );
    },
  );

  await t.test(
    'a reserve waiting for a timely login recovers the used account',
    async () => {
      const userId = await account('EXPO005');
      await account('EXPO006');
      const token = visitor();
      await api('reserve', token, 'POST');
      await pool.query(
        `
      WITH cutoff AS MATERIALIZED (SELECT clock_timestamp() + interval '1 second' AS expires)
      UPDATE public.demo_reservation SET expires_at = cutoff.expires,
        reserved_at = cutoff.expires - interval '5 minutes'
      FROM cutoff WHERE user_id = $1 AND released_at IS NULL
    `,
        [userId],
      );

      const prepared = Promise.withResolvers();
      const finish = Promise.withResolvers();
      const transaction = new AuthRepository(pool, true).withIdentity(
        'EXPO005',
        async (tx) => {
          const now = new Date();
          await tx.createLoginSession(userId, {
            tokenHash: randomBytes(32).toString('hex'),
            createdAt: now,
            expiresAt: new Date(now.getTime() + 60_000),
          });
          prepared.resolve();
          await finish.promise;
        },
      );

      let retry;
      try {
        await Promise.race([transaction, prepared.promise]);
        await setTimeout(1100);
        retry = api('reserve', token, 'POST');
        await delayUntilLocked(
          pool,
          '%UPDATE public.demo_reservation%released_at%',
        );
      } finally {
        finish.resolve();
        await transaction;
      }
      const { response, body } = await retry;
      assert.equal(response.status, 200);
      assert.equal(body.data.status, 'used');
      assert.equal(body.data.credentials.sisId, 'EXPO005');
      assert.equal(
        (await api('reserve', visitor(), 'POST')).body.data.credentials.sisId,
        'EXPO006',
      );
    },
  );

  await t.test('public reserve rate limit provides Retry-After', async () => {
    const retries = await Promise.all(
      Array.from({ length: 60 }, () => api('reserve', laterVisitor, 'POST')),
    );
    const limited = retries.find(({ response }) => response.status === 429);
    assert.equal(limited.body.error.code, 'RATE_LIMITED');
    assert.ok(Number(limited.response.headers.get('Retry-After')) > 0);
  });
});
