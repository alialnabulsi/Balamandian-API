import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { URL } from 'node:url';
import { Pool } from 'pg';
import { SisAdapter } from '../dist/integrations/sis/sis.adapter.js';
import { SisAcademicsAdapter } from '../dist/integrations/sis/sis.academics.js';
import { CommunityMedia } from '../dist/modules/community/community.media.js';
import { decryptDemoPassword } from '../dist/modules/demo/demo.security.js';
import { runExpo } from '../dist/scripts/expo/run.js';
import { ManagedMedia } from '../dist/shared/managed-media.js';

test(
  'Expo provisioning, tracked storage retries, public visibility and SIS compatibility',
  {
    skip:
      !process.env.EXPO_APP_TEST_URL ||
      !process.env.EXPO_SIS_TEST_URL ||
      !process.env.EXPO_FIXTURE_MEMBER_KEY ||
      !process.env.EXPO_FIXTURE_MANIFEST,
  },
  async (t) => {
    const appUrl = new URL(process.env.EXPO_APP_TEST_URL);
    const sisUrl = new URL(process.env.EXPO_SIS_TEST_URL);
    assert.equal(appUrl.hostname, '127.0.0.1');
    assert.equal(sisUrl.hostname, '127.0.0.1');
    assert.match(appUrl.pathname, /^\/expo_app_fixture(?:_[a-z0-9]+)?$/);
    assert.notEqual(appUrl.href, sisUrl.href);
    process.env.DATABASE_URL = sisUrl.href;
    process.env.DB_SSL = 'false';
    const serviceKey = randomBytes(32).toString('base64url');
    process.env.SIS_SERVICE_API_KEY = serviceKey;
    const requireSis = createRequire(resolve('../SIS-API/package.json'));
    const server = requireSis('./src/app.js').listen(0, '127.0.0.1');
    await once(server, 'listening');
    const pool = new Pool({ connectionString: appUrl.href });
    t.after(async () => {
      await new Promise((done) => server.close(done));
      await requireSis('./src/config/database.js').closePool();
      await pool.end();
    });
    const source = new SisAdapter({
      sisBaseUrl: 'http://127.0.0.1:' + server.address().port,
      sisServiceKey: serviceKey,
      sisTimeoutMs: 5000,
    });
    const keys = new Map();
    let injectFailure = false;
    const storage = {
      async put(key, bytes) {
        assert(
          !keys.has(key),
          'Storage put should not overwrite a seeded key.',
        );
        keys.set(key, bytes);
        if (injectFailure) {
          injectFailure = false;
          throw Error('simulated uncertain upload');
        }
      },
      async hasDownloadObject(key) {
        return keys.has(key);
      },
      async get(key) {
        assert(keys.has(key));
        return keys.get(key);
      },
      async remove() {
        assert.fail('Tracked retries use the existing cleanup lifecycle.');
      },
    };
    const options = {
      database: appUrl.pathname.slice(1),
      dryRun: true,
      demoKey: randomBytes(32),
      memberKey: Buffer.from(process.env.EXPO_FIXTURE_MEMBER_KEY, 'base64url'),
      identitiesPath: process.env.EXPO_FIXTURE_MANIFEST,
      mediaRoot: resolve('../Expo-Seed-Media'),
      storyBatch: 'opening',
    };
    const run = () => runExpo(pool, source, storage, options);
    const scalar = async (query) =>
      Object.values((await pool.query(query)).rows[0])[0];
    assert.equal(await scalar('SELECT count(*)::int FROM app_user'), 0);
    const planned = await run();
    assert.equal(planned.accounts, 236);
    assert.equal(planned.publicEntries, 150);
    assert.equal(await scalar('SELECT count(*)::int FROM app_user'), 0);
    assert.equal(
      await scalar('SELECT is_called FROM demo_queue_position_seq'),
      false,
    );
    assert.equal(keys.size, 0);

    options.dryRun = false;
    injectFailure = true;
    await assert.rejects(run, /simulated uncertain upload/);
    assert.equal(await scalar('SELECT count(*)::int FROM demo_account'), 0);
    assert(
      await scalar(
        "SELECT count(*)::int FROM media_object WHERE state='staged'",
      ),
    );
    const applied = await run();
    assert.equal(applied.objects.length, keys.size);
    assert(applied.uploaded < keys.size);
    assert.equal(await scalar('SELECT count(*)::int FROM demo_account'), 150);
    const {
      rows: [trial],
    } = await pool.query(
      'SELECT d.*,u.sis_user_id FROM demo_account d JOIN app_user u ON u.id=d.user_id ORDER BY queue_position LIMIT 1',
    );
    assert.equal(trial.sis_user_id, 'EXPOS001');
    const password = decryptDemoPassword(
      options.demoKey,
      trial.user_id,
      trial.encrypted_password,
    );
    assert.equal(
      (await source.verify({ identifier: trial.sis_user_id, password })).userId,
      trial.sis_user_id,
    );
    await pool.query(
      "INSERT INTO demo_reservation(user_id,visitor_hash,reserved_at,expires_at,used_at) VALUES($1,$2,now()-interval '1 minute',now()+interval '4 minutes',now())",
      [trial.user_id, randomBytes(32)],
    );
    const {
      rows: [visibility],
    } = await pool.query(
      "SELECT count(*) FILTER (WHERE kind='post')::int AS posts, count(*) FILTER (WHERE kind='story')::int AS stories FROM community_entry e WHERE public.community_entry_visible($1,e)",
      [trial.user_id],
    );
    assert.deepEqual(visibility, { posts: 52, stories: 20 });
    assert.equal(
      await scalar(
        'SELECT count(*)::int FROM chat_member m JOIN demo_account d ON d.user_id=m.user_id',
      ),
      0,
    );
    assert.equal(
      await scalar(
        "SELECT count(*)::int FROM academic_item WHERE kind='resource' AND file_data IS NOT NULL",
      ),
      20,
    );
    const {
      rows: [community],
    } = await pool.query(
      "SELECT m.id FROM community_media m JOIN community_entry e ON e.id=m.entry_id WHERE e.kind='post' LIMIT 1",
    );
    assert(
      (
        await new CommunityMedia(pool, storage).read(
          trial.user_id,
          community.id,
          true,
        )
      ).length,
    );
    const {
      rows: [avatar],
    } = await pool.query('SELECT user_id,object_id FROM user_avatar LIMIT 1');
    assert(
      (
        await new ManagedMedia(pool, storage).read(
          avatar.object_id,
          'avatar',
          avatar.user_id,
        )
      ).length,
    );

    const academic = new SisAcademicsAdapter(source);
    assert.equal(
      (await academic.results(trial.sis_user_id)).calculation,
      'numeric_enrollments',
    );
    const terms = await academic.semesters();
    const fall = terms.find(({ label }) => label === 'Fall 2026');
    const snapshot = await academic.snapshot(trial.sis_user_id, fall.id);
    assert.equal(snapshot.member.data.registration, 'registered');

    const repeated = await run();
    assert.equal(repeated.uploaded, 0);
    assert(Object.values(repeated.inserted).every((count) => count === 0));
    assert.equal(
      await scalar(
        'SELECT count(*)::int FROM demo_reservation WHERE used_at IS NOT NULL',
      ),
      1,
    );
    const {
      rows: [after],
    } = await pool.query(
      'SELECT encrypted_password,queue_position FROM demo_account WHERE user_id=$1',
      [trial.user_id],
    );
    assert(after.encrypted_password.equals(trial.encrypted_password));
    assert.equal(after.queue_position, trial.queue_position);
  },
);
