import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { Readable } from 'node:stream';
import test from 'node:test';
import { URL } from 'node:url';
import { S3ServiceException } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { createApp } from '../dist/app.js';
import { R2Storage, readMediaConfig } from '../dist/integrations/storage/r2.js';
import { AcademicItems } from '../dist/modules/academic/academic.items.js';
import { CommunityMedia } from '../dist/modules/community/community.media.js';

const credentials = {
  R2_ACCOUNT_ID: 'a'.repeat(32),
  R2_BUCKET: 'private-test-bucket',
  R2_ACCESS_KEY_ID: 'fixture-id',
  R2_SECRET_ACCESS_KEY: 'fixture-secret',
};
const owner = '00000000-0000-4000-8000-000000000001';
const mediaId = '00000000-0000-4000-8000-000000000002';
const original = `community/${mediaId}/image.webp`;
const preview = `community/${mediaId}/preview.webp`;

test('storage config preserves local and mixed modes and rejects partial R2 setup', () => {
  assert.deepEqual(readMediaConfig({}), { driver: 'postgres' });
  assert.equal(
    readMediaConfig({ ...credentials, NODE_ENV: 'production' }).driver,
    'r2',
  );
  assert.throws(
    () => readMediaConfig({ NODE_ENV: 'production' }),
    /private R2 bucket/u,
  );
  assert.equal(readMediaConfig(credentials).driver, 'postgres');
  assert.equal(
    readMediaConfig({ ...credentials, COMMUNITY_MEDIA_DRIVER: 'r2' }).driver,
    'r2',
  );
  assert.throws(
    () => readMediaConfig({ COMMUNITY_MEDIA_DRIVER: 'r2' }),
    /private R2 bucket/u,
  );
  assert.throws(
    () => readMediaConfig({ R2_ACCOUNT_ID: credentials.R2_ACCOUNT_ID }),
    /private R2 bucket/u,
  );
  assert.throws(
    () => readMediaConfig({ COMMUNITY_MEDIA_DRIVER: 'unknown' }),
    /COMMUNITY_MEDIA_DRIVER/u,
  );
});

test('private S3 adapter probes the bucket, reads bounded bytes and never requests an ACL', async () => {
  const bytes = Buffer.from('test bytes');
  const commands = [];
  let nextBody;
  const storage = new R2Storage(readMediaConfig(credentials).r2, {
    async send(command, options) {
      commands.push([command.constructor.name, command.input]);
      assert.ok(options.abortSignal);
      return command.constructor.name === 'GetObjectCommand' ? nextBody : {};
    },
    destroy() {},
  });
  await storage.verify();
  await storage.put(original, bytes, 'image/webp');
  nextBody = { Body: Readable.from([bytes]), ContentLength: bytes.length };
  assert.deepEqual(await storage.get(original), bytes);
  nextBody = { Body: Readable.from([bytes]), ContentLength: bytes.length };
  await assert.rejects(storage.get(original, 3), /stored object size/u);
  assert.equal(nextBody.Body.destroyed, true);
  nextBody = {
    Body: Readable.from([bytes, bytes]),
    ContentLength: bytes.length,
  };
  await assert.rejects(storage.get(original), /stored object size/u);
  await storage.remove(original);
  assert.deepEqual(
    commands.map(([name]) => name),
    [
      'HeadBucketCommand',
      'PutObjectCommand',
      'GetObjectCommand',
      'GetObjectCommand',
      'GetObjectCommand',
      'DeleteObjectCommand',
    ],
  );
  assert.ok(
    commands.every(
      ([, input]) => input.Bucket === credentials.R2_BUCKET && !input.ACL,
    ),
  );
  assert.equal(commands[1][1].ContentType, 'image/webp');
  assert.equal(commands[1][1].ContentLength, bytes.length);
});

test('private APK downloads are presigned without requesting the bytes from R2', async () => {
  const key = 'demo/expo-v1.apk';
  const config = readMediaConfig(credentials).r2;
  const storage = new R2Storage(config);
  try {
    const url = new URL(await storage.signDownload(key, 30));
    assert.equal(url.protocol, 'https:');
    assert.equal(
      url.hostname,
      `${credentials.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    );
    assert.equal(url.pathname, `/${credentials.R2_BUCKET}/${key}`);
    assert.equal(url.searchParams.get('X-Amz-Expires'), '30');
    assert.match(url.searchParams.get('X-Amz-Signature'), /^[a-f0-9]{64}$/u);
    assert.ok(!url.href.includes(credentials.R2_SECRET_ACCESS_KEY));
  } finally {
    storage.close();
  }

  const missing = new R2Storage(config, {
    async send(command, options) {
      assert.equal(command.constructor.name, 'HeadObjectCommand');
      assert.equal(command.input.Key, key);
      assert.ok(options.abortSignal);
      throw new S3ServiceException({
        name: 'NotFound',
        $fault: 'client',
        $metadata: { httpStatusCode: 404 },
      });
    },
  });
  assert.equal(await missing.hasDownloadObject(key), false);
});

test('media HTTP authorization rejects inaccessible reads before or after fetching private bytes', async (t) => {
  const image = Buffer.from('private bytes');
  let access = false,
    provider = 'r2',
    getCalls = 0,
    revoke = false;
  const media = new CommunityMedia(
    {
      async query(sql, params) {
        assert.match(sql, /community_entry_visible.*|chat_message_visible/su);
        assert.deepEqual(params, [owner, mediaId]);
        const row = {
          provider,
          content: provider === 'postgres' ? image : null,
        };
        return { rows: access ? [row] : [], rowCount: access ? 1 : 0 };
      },
    },
    {
      async get(key) {
        assert.equal(key, preview);
        getCalls++;
        if (revoke) access = false;
        return image;
      },
    },
    false,
  );
  const app = createApp(
    { authenticate: async () => ({ user: { id: owner } }) },
    {},
    undefined,
    { media, repository: {}, social: {}, notifications: {} },
  );
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(
    () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const url = `http://127.0.0.1:${server.address().port}/api/v1/community/media/${mediaId}`;
  const authorized = () =>
    globalThis.fetch(url, {
      headers: { Authorization: `Bearer ${'b'.repeat(43)}` },
    });
  assert.equal((await globalThis.fetch(url)).status, 401);
  assert.equal((await authorized()).status, 404);
  assert.equal(getCalls, 0);
  access = true;
  const allowed = await authorized();
  assert.equal(allowed.headers.get('content-type'), 'image/webp');
  assert.deepEqual(Buffer.from(await allowed.arrayBuffer()), image);
  revoke = true;
  assert.equal((await authorized()).status, 404);
  assert.equal(getCalls, 2);
  access = true;
  provider = 'postgres';
  assert.deepEqual(
    Buffer.from(await (await authorized()).arrayBuffer()),
    image,
  );
  assert.equal(getCalls, 2);
});

test('a failed preview write stays unreadable and repeated cleanup deletes both keys before its row', async () => {
  const bytes = await sharp({
    create: { width: 8, height: 8, channels: 3, background: 'green' },
  })
    .png()
    .toBuffer();
  const deleted = [];
  let pending = true,
    discard = false,
    failDelete = true;
  const pool = {
    async connect() {
      return { query: pool.query, release() {} };
    },
    async query(sql) {
      if (sql.includes('SELECT id FROM public.app_user'))
        return { rowCount: 1 };
      if (sql.includes('OFFSET 23')) return { rowCount: 0 };
      if (sql.startsWith('INSERT INTO public.community_media'))
        return { rows: [{ id: mediaId }] };
      if (
        sql.startsWith(
          'UPDATE public.community_media SET owner_id=NULL WHERE id=$2',
        )
      )
        discard = true;
      if (sql.includes('SET ready=true'))
        assert.fail('failed upload must not become ready');
      if (sql.startsWith('SELECT id,provider FROM public.community_media'))
        return { rows: pending ? [{ id: mediaId, provider: 'r2' }] : [] };
      if (sql.startsWith('DELETE FROM public.community_media')) pending = false;
      return { rowCount: 1 };
    },
  };
  const media = new CommunityMedia(pool, {
    async put(key) {
      if (key === preview) throw new Error('write failed');
    },
    async remove(key) {
      deleted.push(key);
      if (failDelete && key === preview) throw new Error('delete failed');
    },
  });
  await assert.rejects(media.upload(owner, bytes, 'image/png'), {
    code: 'MEDIA_UNAVAILABLE',
  });
  assert.ok(discard);
  await media.cleanup();
  assert.ok(pending);
  failDelete = false;
  await media.cleanup();
  assert.equal(pending, false);
  assert.deepEqual(deleted, [original, preview, original, preview]);
});

test('orphan reconciliation skips referenced, recent and old-format academic keys', async () => {
  const key = (value) =>
    `academic/staged/00000000-0000-4000-8000-00000000000${value}`;
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
  const deleted = [];
  const media = new CommunityMedia(
    {
      async query(sql, params) {
        assert.match(sql, /SELECT file_key FROM public\.academic_item/u);
        assert.deepEqual(params, [[key(1), key(2)]]);
        return { rows: [{ file_key: key(2) }] };
      },
    },
    {
      async list(prefix) {
        assert.equal(prefix, 'academic/staged/');
        return {
          objects: [
            { key: key(1), modified: old },
            { key: key(2), modified: old },
            { key: key(3), modified: new Date() },
            { key: key(4).replace('staged/', ''), modified: old },
          ],
        };
      },
      async remove(value) {
        deleted.push(value);
      },
    },
    false,
  );
  await media.cleanupUnreferencedDocuments();
  assert.deepEqual(deleted, [key(1)]);
});

test('academic upload releases the DB during R2 PUT and rechecks access before publishing', async () => {
  let inTransaction = false;
  let visible = true;
  let put = 0;
  const pool = {
    async connect() {
      return {
        async query(sql) {
          if (sql === 'BEGIN') inTransaction = true;
          if (sql === 'COMMIT' || sql === 'ROLLBACK') inTransaction = false;
          if (sql.includes('SELECT c.*,m.role,m.first_seq')) {
            return {
              rows: visible
                ? [{ kind: 'study', send_policy: 'members', role: 'member' }]
                : [],
            };
          }
          if (sql.includes('INSERT INTO public.academic_item'))
            assert.fail('the resource must not be published after revocation');
          return { rows: [], rowCount: 0 };
        },
        release() {
          assert.equal(inTransaction, false);
        },
      };
    },
  };
  const media = new CommunityMedia(pool, {
    async put(key) {
      assert.equal(inTransaction, false);
      assert.match(key, /^academic\/staged\//u);
      put++;
      visible = false;
    },
  });
  const academic = new AcademicItems(pool, media);
  const upload = () =>
    academic.upload(
      owner,
      mediaId,
      owner,
      'notes.txt',
      'text/plain',
      Buffer.from('fixture'),
      'Notes',
      '',
    );
  await assert.rejects(upload(), { status: 404 });
  assert.equal(put, 1);
  await assert.rejects(upload(), { status: 404 });
  assert.equal(put, 1);
});
