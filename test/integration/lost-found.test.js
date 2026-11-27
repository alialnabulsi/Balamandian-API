import process from 'node:process';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import sharp from 'sharp';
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
import { LostFoundService } from '../../dist/modules/lost-found/lost-found.service.js';
import { LostFoundRepository } from '../../dist/modules/lost-found/lost-found.repository.js';
const { fetch } = globalThis;
test('Lost & Found private lifecycle and uploads in isolated PostgreSQL', async (t) => {
  const config = readDatabaseConfig(),
    database = `balamandian_lostfound_${randomUUID().replaceAll('-', '')}_test`;
  assert.match(database, /^balamandian_lostfound_[a-f0-9]{32}_test$/);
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
        /^balamandian_lostfound_[a-f0-9]{32}_test$/.test(database) &&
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
      { lostFound: lost },
    ),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/lost-found`;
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

  await t.test(
    'title only, eligible roles, idempotency, ownership, withdrawals and atomic pending events',
    async () => {
      const body = {
        type: 'found',
        title: 'Keys',
        submissionKey: 'a'.repeat(32),
      };
      const first = await req('', 'POST', body);
      assert.equal(first.status, 201);
      const id = first.data.data.id;
      assert.equal((await req('', 'POST', body)).data.data.id, id);
      assert.equal(
        (await req('', 'POST', { ...body, title: 'Different' })).status,
        409,
      );
      assert.equal((await req(`/${id}`, 'GET', undefined, two)).status, 404);
      assert.equal(
        (await req(`/${id}/withdraw`, 'POST', undefined, two)).status,
        404,
      );
      assert.equal(
        (await req('', 'GET', undefined, two)).data.data.items.length,
        0,
      );
      for (const who of [two, mixed])
        assert.equal((await req('', 'GET', undefined, who)).status, 200);
      assert.equal((await req('', 'GET', undefined, staff)).status, 403);
      assert.equal((await req('', 'GET', undefined, null)).status, 401);
      for (const invalid of [
        { ...body, title: ' ' },
        { ...body, status: 'resolved' },
        { ...body, type: 'other' },
        { ...body, uploadIds: [randomUUID()], submissionKey: '9'.repeat(32) },
      ])
        assert.equal((await req('', 'POST', invalid)).status, 400);
      assert.equal(
        (await req(`/${id}/withdraw`, 'POST')).data.data.status,
        'withdrawn',
      );
      assert.equal((await req(`/${id}/withdraw`, 'POST')).status, 200);
      const events = (
        await pool.query(
          'SELECT kind,delivery_state FROM public.lost_found_event WHERE report_id=$1 ORDER BY created_at',
          [id],
        )
      ).rows;
      assert.deepEqual(
        events.map((e) => e.kind),
        ['submitted', 'withdrawn'],
      );
      assert.ok(events.every((e) => e.delivery_state === 'pending'));
      assert.equal((await req(`/${id}`)).data.data.title, 'Keys');
    },
  );
  await t.test(
    'private normalized uploads, ownership references and orphan cleanup',
    async () => {
      const image = await sharp({
        create: { width: 4, height: 4, channels: 3, background: 'red' },
      })
        .png()
        .toBuffer();
      const headers = {
        'Content-Type': 'image/png',
        'Idempotency-Key': 'b'.repeat(32),
        'X-Filename': 'keys.png',
      };
      const uploaded = await req('/uploads', 'POST', image, one, headers);
      assert.equal(uploaded.status, 201);
      const u = uploaded.data.data;
      assert.equal(
        (await req('/uploads', 'POST', image, one, headers)).data.data.id,
        u.id,
      );
      assert.equal(
        (await req(`/uploads/${u.id}`, 'GET', undefined, two)).status,
        404,
      );
      assert.equal(
        (
          await req(
            '',
            'POST',
            {
              type: 'lost',
              title: 'Private',
              submissionKey: 'c'.repeat(32),
              uploadIds: [u.id],
            },
            two,
          )
        ).status,
        400,
      );
      const r = await req('', 'POST', {
        type: 'lost',
        title: 'Private',
        description: 'An identifying mark',
        submissionKey: 'd'.repeat(32),
        uploadIds: [u.id],
      });
      assert.equal(r.status, 201);
      assert.equal(
        (await req(`/${r.data.data.id}`)).data.data.uploads[0].id,
        u.id,
      );
      assert.equal((await req(`/uploads/${u.id}`)).status, 200);
      assert.equal((await req(`/uploads/${u.id}`, 'DELETE')).status, 404);
      const unused = (
        await req('/uploads', 'POST', image, one, {
          ...headers,
          'Idempotency-Key': 'e'.repeat(32),
        })
      ).data.data;
      await pool.query(
        "UPDATE public.lost_found_upload SET created_at=CURRENT_TIMESTAMP-interval '25 hours' WHERE id=$1",
        [unused.id],
      );
      await req('', 'POST', {
        type: 'found',
        title: 'Orphan cleanup',
        submissionKey: 'f'.repeat(32),
      });
      assert.equal((await req(`/uploads/${unused.id}`)).status, 404);
    },
  );
  await t.test(
    'institutional staff has no OSA permissions; explicit allowlist only',
    async () => {
      assert.throws(
        () => lost.process({ id: one.id }, randomUUID(), 'resolved'),
        (e) => e.status === 403,
      );
      const report = (
        await req('', 'POST', {
          type: 'lost',
          title: 'Queue',
          submissionKey: '1'.repeat(32),
        })
      ).data.data;
      process.env.TOOLS_OSA_REVIEWER_IDS = two.id;
      try {
        assert.equal(
          (await lost.process({ id: two.id }, report.id, 'under_review'))
            .status,
          'under_review',
        );
        assert.equal(
          (await lost.process({ id: two.id }, report.id, 'resolved')).status,
          'resolved',
        );
        assert.equal((await req(`/${report.id}/withdraw`, 'POST')).status, 409);
      } finally {
        delete process.env.TOOLS_OSA_REVIEWER_IDS;
      }
    },
  );
});
