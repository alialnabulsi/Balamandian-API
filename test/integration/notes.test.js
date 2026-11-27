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
import { createNotesDependencies } from '../../dist/modules/notes/notes.composition.js';
const { fetch } = globalThis;
test('private notes, nested folders, revisions and binary attachments in isolated PostgreSQL', async (t) => {
  const config = readDatabaseConfig(),
    database = `balamandian_notes_${randomUUID().replaceAll('-', '')}_test`;
  assert.match(database, /^balamandian_notes_[a-f0-9]{32}_test$/);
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
        /^balamandian_notes_[a-f0-9]{32}_test$/.test(database) &&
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
    notes = createNotesDependencies(pool, profile).service;
  server = createServer(
    createApp(
      auth,
      createMarketplaceDependencies(pool).service,
      profile,
      undefined,
      undefined,
      { notes },
    ),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/notes`;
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
  async function createFolder(name, parentId = null) {
    return (await req('/folders', 'POST', { name, parentId })).data.data;
  }
  async function createNote(folderId) {
    return (await req('', 'POST', folderId ? { folderId } : {})).data.data;
  }
  let playground, root, child, note;
  await t.test(
    'Playground is idempotent and permanently protected; student/advisor mixed eligibility',
    async () => {
      const results = await Promise.all([
        req('/folders'),
        req('/folders'),
        req('/folders'),
      ]);
      playground = results[0].data.data[0];
      assert.ok(playground.playground);
      assert.equal(results[1].data.data[0].id, playground.id);
      for (const method of ['PATCH', 'DELETE'])
        assert.equal(
          (
            await req(
              `/folders/${playground.id}`,
              method,
              method === 'PATCH' ? { name: 'other' } : undefined,
            )
          ).status,
          400,
        );
      assert.equal((await req('/folders', 'GET', undefined, null)).status, 401);
      assert.equal(
        (await req('/folders', 'GET', undefined, staff)).status,
        403,
      );
      for (const who of [two, mixed])
        assert.equal(
          (await req('/folders', 'GET', undefined, who)).status,
          200,
        );
    },
  );
  await t.test(
    'nested hierarchy rejects cross-owner destinations, self/descendant cycles, concurrent opposing moves',
    async () => {
      root = await createFolder('Root');
      child = await createFolder('Child', root.id);
      const deep = await createFolder('Deep', child.id);
      for (const parentId of [root.id, deep.id])
        assert.equal(
          (await req(`/folders/${root.id}`, 'PATCH', { parentId })).status,
          400,
        );
      const other = (await req('/folders', 'POST', { name: 'Other' }, two)).data
        .data;
      assert.equal(
        (await req(`/folders/${root.id}`, 'PATCH', { parentId: other.id }))
          .status,
        404,
      );
      const a = await createFolder('A'),
        b = await createFolder('B');
      const moved = await Promise.all([
        req(`/folders/${a.id}`, 'PATCH', { parentId: b.id }),
        req(`/folders/${b.id}`, 'PATCH', { parentId: a.id }),
      ]);
      assert.deepEqual(moved.map((x) => x.status).sort(), [200, 400]);
      const rename = await req(`/folders/${child.id}`, 'PATCH', {
        name: 'Renamed',
      });
      assert.equal(rename.data.data.parentId, root.id);
    },
  );
  await t.test(
    'notes default to Playground, formatting and editable drawing round trip, revision conflicts preserve stored content',
    async () => {
      note = await createNote();
      assert.equal(note.folderId, playground.id);
      assert.equal(note.title, 'Untitled note');
      const doc = {
        version: 1,
        blocks: [
          {
            id: 'a'.repeat(32),
            type: 'numbered',
            text: 'Study',
            bold: true,
            italic: true,
            underline: true,
          },
          {
            id: 'b'.repeat(32),
            type: 'drawing',
            strokes: [
              {
                color: 3,
                width: 0.004,
                points: [
                  { x: 0.2, y: 0.7 },
                  { x: 0.4, y: 0.8 },
                ],
              },
            ],
          },
        ],
      };
      const saved = await req(`/${note.id}`, 'PATCH', {
        revision: note.revision,
        title: 'Nested Topic',
        folderId: child.id,
        document: doc,
      });
      assert.equal(saved.status, 200);
      note = saved.data.data;
      assert.deepEqual((await req(`/${note.id}`)).data.data.document, doc);
      assert.equal(
        (await req(`/${note.id}`, 'PATCH', { revision: 1, title: 'Stale' }))
          .status,
        409,
      );
      const found = (await req('?search=nEsTeD')).data.data;
      assert.equal(found.items[0].folderId, child.id);
      assert.equal(
        (await req(`?folderId=${playground.id}`)).data.data.total,
        0,
      );
      for (const method of ['GET', 'PATCH', 'DELETE'])
        assert.equal(
          (
            await req(
              `/${note.id}`,
              method,
              method === 'PATCH'
                ? { revision: note.revision, title: 'Steal' }
                : undefined,
              two,
              method === 'DELETE' ? { 'If-Match': `"${note.revision}"` } : {},
            )
          ).status,
          404,
        );
      assert.equal(
        (
          await req(`/${note.id}`, 'PATCH', {
            revision: note.revision,
            userId: two.id,
          })
        ).status,
        400,
      );
    },
  );
  await t.test(
    'images are decoded and private, upload retries idempotent, references bound to owner and note, removal atomic',
    async () => {
      const image = await sharp({
          create: { width: 4, height: 4, channels: 3, background: 'red' },
        })
          .png()
          .toBuffer(),
        key = 'c'.repeat(32);
      const upload = () =>
        req(`/${note.id}/attachments`, 'POST', image, one, {
          'Content-Type': 'image/png',
          'X-Upload-Id': key,
          'X-Filename': 'photo.png',
        });
      const a = (await upload()).data.data;
      assert.equal((await upload()).data.data.id, a.id);
      assert.equal(a.mediaType, 'image/webp');
      assert.equal(
        (
          await req(`/${note.id}/attachments`, 'POST', image, two, {
            'Content-Type': 'image/png',
            'X-Upload-Id': '9'.repeat(32),
            'X-Filename': 'steal.png',
          })
        ).status,
        404,
      );
      assert.equal(
        (await req(`/${note.id}/attachments/${a.id}`, 'DELETE', undefined, two))
          .status,
        404,
      );
      assert.equal(
        (await req(`/${note.id}/attachments/${a.id}`, 'GET', undefined, two))
          .status,
        404,
      );
      const bytes = (await req(`/${note.id}/attachments/${a.id}`)).data;
      assert.equal((await sharp(bytes).metadata()).format, 'webp');
      const otherNote = await createNote();
      assert.equal(
        (
          await req(`/${otherNote.id}`, 'PATCH', {
            revision: 1,
            document: {
              version: 1,
              blocks: [
                { id: 'e'.repeat(32), type: 'attachment', attachmentId: a.id },
              ],
            },
          })
        ).status,
        404,
      );
      let doc = {
        version: 1,
        blocks: [
          ...note.document.blocks,
          { id: 'd'.repeat(32), type: 'attachment', attachmentId: a.id },
        ],
      };
      note = (
        await req(`/${note.id}`, 'PATCH', {
          revision: note.revision,
          document: doc,
        })
      ).data.data;
      assert.equal(
        (await req(`/${note.id}/attachments/${a.id}`, 'DELETE')).status,
        409,
      );
      await pool.query(
        `UPDATE public.note_attachment SET created_at=CURRENT_TIMESTAMP-interval '2 days' WHERE id=$1`,
        [a.id],
      );
      await req('/folders');
      assert.equal((await req(`/${note.id}/attachments/${a.id}`)).status, 200);
      doc = {
        version: 1,
        blocks: note.document.blocks.filter((b) => b.type !== 'attachment'),
      };
      note = (
        await req(`/${note.id}`, 'PATCH', {
          revision: note.revision,
          document: doc,
        })
      ).data.data;
      assert.equal((await req(`/${note.id}/attachments/${a.id}`)).status, 404);
      assert.equal(
        (
          await req(
            `/${note.id}/attachments`,
            'POST',
            Buffer.from('bad'),
            one,
            { 'Content-Type': 'image/png', 'X-Upload-Id': 'e'.repeat(32) },
          )
        ).status,
        400,
      );
      assert.equal(
        (
          await req(
            `/${note.id}/attachments`,
            'POST',
            Buffer.from('bad'),
            one,
            {
              'Content-Type': 'application/pdf',
              'X-Upload-Id': 'e'.repeat(32),
            },
          )
        ).status,
        400,
      );
      const pdf = Buffer.from(
        '%PDF-1.4\n1 0 obj\n<<>>\nendobj\nstartxref\n0\n%%EOF',
      );
      const p = (
        await req(`/${note.id}/attachments`, 'POST', pdf, one, {
          'Content-Type': 'application/pdf',
          'X-Upload-Id': 'f'.repeat(32),
          'X-Filename': 'lecture.pdf',
        })
      ).data.data;
      assert.equal(p.mediaType, 'application/pdf');
      assert.ok(
        (await req(`/${note.id}/attachments/${p.id}`)).data.equals(pdf),
      );
      await pool.query(
        `UPDATE public.note_attachment SET created_at=CURRENT_TIMESTAMP-interval '2 days' WHERE id=$1`,
        [p.id],
      );
      await req('/folders');
      assert.equal((await req(`/${note.id}/attachments/${p.id}`)).status, 404);
    },
  );
  await t.test(
    'folder deletion atomically reparents direct children and notes, preserving descendants and revisions',
    async () => {
      const direct = await createNote(root.id),
        nested = await createNote(child.id);
      await req(`/folders/${root.id}`, 'DELETE');
      const all = (await req('/folders')).data.data;
      assert.equal(all.find((f) => f.id === child.id).parentId, null);
      assert.equal(
        (await req(`/${direct.id}`)).data.data.folderId,
        playground.id,
      );
      assert.equal((await req(`/${nested.id}`)).data.data.folderId, child.id);
      assert.equal(
        (await req(`/${direct.id}`, 'PATCH', { revision: 1, title: 'old' }))
          .status,
        409,
      );
      const parent = await createFolder('Parent'),
        sub = await createFolder('Sub', parent.id),
        inside = await createNote(sub.id);
      await req(`/folders/${sub.id}`, 'DELETE');
      assert.equal((await req(`/${inside.id}`)).data.data.folderId, parent.id);
    },
  );
  await t.test(
    'deletion cannot be undone by stale autosave and cascades private files',
    async () => {
      const pdf = Buffer.from('%PDF-1.4\nstartxref\n0\n%%EOF');
      await req(`/${note.id}/attachments`, 'POST', pdf, one, {
        'Content-Type': 'application/pdf',
        'X-Upload-Id': '1'.repeat(32),
      });
      assert.equal(
        (
          await req(`/${note.id}`, 'DELETE', undefined, one, {
            'If-Match': `"${note.revision}"`,
          })
        ).status,
        204,
      );
      assert.equal(
        (
          await req(`/${note.id}`, 'PATCH', {
            revision: note.revision,
            title: 'Late',
          })
        ).status,
        404,
      );
      assert.equal(
        (
          await pool.query(
            'SELECT count(*) FROM public.note_attachment WHERE note_id=$1',
            [note.id],
          )
        ).rows[0].count,
        '0',
      );
    },
  );
});
