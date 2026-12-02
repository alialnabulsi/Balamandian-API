import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { URL, pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import sharp from 'sharp';
import { createApp } from '../../dist/app.js';
import { LostFoundRepository } from '../../dist/modules/lost-found/lost-found.repository.js';
import {
  MarketplaceMedia,
  readMarketplaceMediaConfig,
} from '../../dist/modules/marketplace/marketplace.media.js';
import {
  publishMarketplaceImage,
  removeMarketplaceImage,
} from '../../dist/modules/marketplace/marketplace.media-admin.js';
import { MarketplaceRepository } from '../../dist/modules/marketplace/marketplace.repository.js';
import { MarketplaceService } from '../../dist/modules/marketplace/marketplace.service.js';
import { NotesRepository } from '../../dist/modules/notes/notes.repository.js';
import { ProfileRepository } from '../../dist/modules/profile/profile.repository.js';
import {
  runMigrations,
  readMigrations,
} from '../../dist/shared/database/migrations.js';
import { verifyRuntimeRole } from '../../dist/shared/database/pool.js';
import { ManagedMedia } from '../../dist/shared/managed-media.js';

const port = Number(process.env.MANAGED_MEDIA_SCRATCH_PORT);
const fixture = Buffer.from('fictional media bytes');
const legacyUrl = 'https://images.example.invalid/legacy.webp';

test(
  '0022 upgrade preserves legacy media and serves managed media using the restricted role',
  { skip: !port },
  async (t) => {
    assert.ok(Number.isInteger(port) && port >= 49152 && port <= 65535);
    const database =
      process.env.MANAGED_MEDIA_SCRATCH_DATABASE ?? 'managed_media_scratch';
    assert.match(database, /^managed_media_scratch(?:_[a-f0-9]{8})?$/u);
    const config = {
      host: '127.0.0.1',
      port,
      database,
      user: 'managed_media_scratch',
      ssl: false,
    };
    const admin = new Pool(config);
    t.after(() => admin.end());
    const {
      rows: [identity],
    } =
      await admin.query(`SELECT current_database() AS db,current_user AS actor,
    inet_server_port() AS port, to_regclass('public.app_user') AS app`);
    assert.deepEqual(identity, {
      db: config.database,
      actor: config.user,
      port,
      app: null,
    });

    const dir = new URL('../../database/migrations/', import.meta.url);
    const base = await mkdtemp(join(tmpdir(), 'media-upgrade-fixture-'));
    const oldDirectory = pathToFileURL(base + sep);
    const oldFiles = (await readMigrations(dir)).filter(
      (file) => file.version <= 21,
    );
    t.after(async () => {
      for (const { name } of oldFiles)
        await rm(new URL(name, oldDirectory), { force: true });
      await rmdir(base);
    });
    for (const { name } of oldFiles)
      await copyFile(new URL(name, dir), new URL(name, oldDirectory));
    assert.equal((await runMigrations(admin, oldDirectory)).length, 21);
    const owner = randomUUID(),
      outsider = randomUUID(),
      session = randomUUID();
    const folder = randomUUID(),
      note = randomUUID(),
      attachment = randomUUID(),
      lostId = randomUUID();
    const category = randomUUID(),
      place = randomUUID(),
      gallery = randomUUID(),
      post = randomUUID();
    await admin.query(
      `INSERT INTO public.app_user(id,sis_user_id,institutional_email,email_verified_at)
    VALUES($1,'fixture-owner','owner@example.invalid',now()),($2,'fixture-other','other@example.invalid',now())`,
      [owner, outsider],
    );
    await admin.query(
      `INSERT INTO public.user_profile(user_id,username,first_name,last_name,roles,academic)
    VALUES($1,'fixture.owner','Fixture','Owner',ARRAY['student'],'{}')`,
      [owner],
    );
    await admin.query(
      "INSERT INTO public.app_session(id,user_id,token_hash,expires_at) VALUES($1,$2,repeat('a',64),now()+interval '1 hour')",
      [session, owner],
    );
    await admin.query(
      'INSERT INTO public.user_avatar(user_id,content) VALUES($1,$2)',
      [owner, fixture],
    );
    await admin.query(
      "INSERT INTO public.note_folder(id,user_id,name) VALUES($1,$2,'Fixture')",
      [folder, owner],
    );
    await admin.query(
      'INSERT INTO public.personal_note(id,user_id,folder_id) VALUES($1,$2,$3)',
      [note, owner, folder],
    );
    await admin.query(
      `INSERT INTO public.note_attachment(id,user_id,note_id,upload_key,original_hash,filename,media_type,bytes)
    VALUES($1,$2,$3,repeat('a',32),'hash','legacy.webp','image/webp',$4)`,
      [attachment, owner, note, fixture],
    );
    await admin.query(
      `INSERT INTO public.lost_found_upload(id,user_id,upload_key,content_hash,filename,media_type,bytes)
    VALUES($1,$2,repeat('c',32),'hash','legacy.webp','image/webp',$3)`,
      [lostId, owner, fixture],
    );
    await admin.query(
      "INSERT INTO public.marketplace_category(id,name,slug,icon_key) VALUES($1,'Fixture','fixture','shop')",
      [category],
    );
    await admin.query(
      `INSERT INTO public.marketplace_place(id,category_id,name,slug,description,address,cover_image_url)
    VALUES($1,$2,'Fixture place','fixture-place','Fixture','Fixture',$3)`,
      [place, category, legacyUrl],
    );
    await admin.query(
      'INSERT INTO public.marketplace_place_image(id,place_id,image_url) VALUES($1,$2,$3)',
      [gallery, place, legacyUrl],
    );
    await admin.query(
      "INSERT INTO public.marketplace_place_post(id,place_id,post_type,title,body,image_url) VALUES($1,$2,'news','Fixture','Fixture',$3)",
      [post, place, legacyUrl],
    );

    const before = (
      await admin.query(
        'SELECT version,name,checksum FROM public.schema_migrations ORDER BY version',
      )
    ).rows;
    assert.deepEqual(await runMigrations(admin), [
      '0022_managed_media.sql',
      '0023_ai_spend_ledger.sql',
      '0024_campus_social.sql',
      '0025_demo_reservations.sql',
    ]);
    assert.deepEqual(await runMigrations(admin), []);
    assert.deepEqual(
      (
        await admin.query(
          'SELECT version,name,checksum FROM public.schema_migrations WHERE version<=21 ORDER BY version',
        )
      ).rows,
      before,
    );
    await admin.query(
      `DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='balamandian_runtime') THEN
          CREATE ROLE balamandian_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        END IF;
      END $$`,
    );
    const grants = spawnSync('psql', [
      '-X',
      '-w',
      '-h',
      config.host,
      '-p',
      String(port),
      '-U',
      config.user,
      '-d',
      config.database,
      '-f',
      'database/roles/production-runtime.sql',
    ]);
    assert.equal(grants.status, 0, grants.stderr?.toString());
    const runtime = new Pool({ ...config, user: 'balamandian_runtime' });
    t.after(() => runtime.end());
    await verifyRuntimeRole(runtime);

    const bucket = new Map();
    let reads = 0,
      failDelete = false,
      failPut = false;
    const objects = {
      async put(key, bytes) {
        bucket.set(key, bytes);
        if (failPut) throw new Error('Ambiguous provider response');
      },
      async get(key, limit) {
        reads++;
        const bytes = bucket.get(key);
        assert.ok(bytes && bytes.length <= limit);
        return bytes;
      },
      async remove(key) {
        if (failDelete) throw new Error('Provider unavailable');
        bucket.delete(key);
      },
    };
    const media = new ManagedMedia(runtime, objects, true);
    const profiles = new ProfileRepository(runtime, media);
    const notes = new NotesRepository(runtime, media);
    const lost = new LostFoundRepository(runtime, media);
    const market = new MarketplaceRepository(runtime);

    await t.test(
      'existing data and local PostgreSQL writes retain the old format',
      async () => {
        assert.deepEqual(await profiles.avatar(owner), fixture);
        assert.deepEqual(
          (await notes.attachment(owner, note, attachment)).bytes,
          fixture,
        );
        assert.deepEqual((await lost.download(owner, lostId)).bytes, fixture);
        const detail = await market.place(owner, place);
        assert.equal(detail.coverImageUrl, legacyUrl);
        assert.equal(detail.images[0].imageUrl, legacyUrl);
        assert.equal(
          (await market.posts(owner, { page: 1, limit: 20 }, new Date()))
            .items[0].imageUrl,
          legacyUrl,
        );
        const local = new ProfileRepository(runtime);
        await local.setAvatar(owner, fixture);
        assert.deepEqual(await local.avatar(owner), fixture);
        assert.equal(bucket.size, 0);
      },
    );

    await t.test(
      'avatars, Notes and Lost & Found store private objects and preserve ownership and idempotency',
      async () => {
        await profiles.setAvatar(owner, fixture);
        assert.deepEqual(await profiles.avatar(owner), fixture);
        await admin.query(
          'INSERT INTO public.community_block(owner_id,target_id) VALUES($1,$2)',
          [owner, outsider],
        );
        let counted = reads;
        assert.equal(await profiles.avatar(owner, outsider), undefined);
        assert.equal(reads, counted);
        const uploaded = await notes.upload(
          owner,
          note,
          'b'.repeat(32),
          'hash',
          'test.webp',
          'image/webp',
          fixture,
        );
        assert.deepEqual(
          await notes.upload(
            owner,
            note,
            'b'.repeat(32),
            'hash',
            'test.webp',
            'image/webp',
            fixture,
          ),
          uploaded,
        );
        assert.deepEqual(
          (await notes.attachment(owner, note, uploaded.id)).bytes,
          fixture,
        );
        const file = {
          key: 'd'.repeat(32),
          hash: 'hash',
          filename: 'file.webp',
          mediaType: 'image/webp',
          bytes: fixture,
        };
        const reportFile = await lost.upload(owner, file);
        assert.deepEqual(await lost.upload(owner, file), reportFile);
        assert.deepEqual(
          (await lost.download(owner, reportFile.id)).bytes,
          fixture,
        );
        counted = reads;
        await assert.rejects(notes.attachment(outsider, note, uploaded.id), {
          status: 404,
        });
        await assert.rejects(lost.download(outsider, reportFile.id), {
          status: 404,
        });
        assert.equal(reads, counted);
        assert.equal(bucket.size, 3);
        await notes.deleteAttachment(owner, note, uploaded.id);
        await admin.query(
          "UPDATE public.lost_found_upload SET created_at=now()-interval '25 hours' WHERE id=$1",
          [reportFile.id],
        );
        await lost.upload(owner, { ...file, key: 'e'.repeat(32) });
        await profiles.setAvatar(owner, null);
        failDelete = true;
        await assert.rejects(media.cleanup());
        failDelete = false;
        await media.cleanup();
        assert.equal(bucket.size, 1);
        await assert.rejects(lost.download(owner, reportFile.id), {
          status: 404,
        });
        failPut = true;
        await assert.rejects(profiles.setAvatar(owner, fixture), {
          code: 'MEDIA_UNAVAILABLE',
        });
        failPut = false;
        assert.equal(await profiles.avatar(owner), undefined);
        await admin.query(
          "UPDATE public.media_object SET created_at=now()-interval '25 hours' WHERE state='staged'",
        );
        await media.cleanup();
        assert.equal(bucket.size, 1);
      },
    );

    await t.test(
      'Marketplace signs covers, gallery and live posts, refreshes expiry and rejects tampering or revoked access',
      async () => {
        const png = await sharp({
          create: { width: 12, height: 8, channels: 3, background: 'navy' },
        })
          .png()
          .toBuffer();
        await assert.rejects(
          publishMarketplaceImage(
            admin,
            media,
            { kind: 'cover', id: place },
            png,
            'image/jpeg',
          ),
          { code: 'INVALID_IMAGE' },
        );
        await publishMarketplaceImage(
          admin,
          media,
          { kind: 'cover', id: place },
          png,
          'image/png',
        );
        await publishMarketplaceImage(
          admin,
          media,
          { kind: 'gallery', id: gallery, place, order: 0 },
          png,
          'image/png',
        );
        await publishMarketplaceImage(
          admin,
          media,
          { kind: 'post', id: post },
          png,
          'image/png',
        );
        let now = Date.now();
        const signing = new MarketplaceMedia(
          runtime,
          media,
          readMarketplaceMediaConfig({
            MARKETPLACE_MEDIA_ORIGIN: 'https://api.example.invalid',
            MARKETPLACE_MEDIA_SIGNING_KEY: 'a'.repeat(64),
          }),
          () => now,
        );
        const auth = {
          authenticate: async () => ({
            user: { id: owner },
            sessionId: session,
          }),
        };
        const app = createApp(
          auth,
          new MarketplaceService(market, undefined, signing),
        );
        const server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        t.after(
          () =>
            new Promise((resolve, reject) =>
              server.close((error) => (error ? reject(error) : resolve())),
            ),
        );
        const origin = `http://127.0.0.1:${server.address().port}`;
        const headers = { Authorization: `Bearer ${'a'.repeat(43)}` };
        const getSigned = (url) => {
          const link = new URL(url);
          assert.equal(link.origin, 'https://api.example.invalid');
          return globalThis.fetch(origin + link.pathname + link.search);
        };
        const detail = (
          await (
            await globalThis.fetch(
              `${origin}/api/marketplace/places/${place}`,
              { headers },
            )
          ).json()
        ).data;
        const posts = (
          await (
            await globalThis.fetch(`${origin}/api/marketplace/posts`, {
              headers,
            })
          ).json()
        ).data.items;
        for (const url of [
          detail.coverImageUrl,
          detail.images[0].imageUrl,
          posts[0].imageUrl,
        ]) {
          const response = await getSigned(url);
          assert.equal(response.status, 200);
          assert.equal(response.headers.get('cache-control'), 'no-store');
          assert.equal(
            (await sharp(Buffer.from(await response.arrayBuffer())).metadata())
              .format,
            'webp',
          );
        }
        const expired = new URL(posts[0].imageUrl);
        now += 301_000;
        assert.equal((await getSigned(expired.href)).status, 410);
        const endpoint = origin + expired.pathname + '/refresh';
        assert.equal((await globalThis.fetch(endpoint)).status, 401);
        const renewed = (
          await (await globalThis.fetch(endpoint, { headers })).json()
        ).data.imageUrl;
        assert.equal((await getSigned(renewed)).status, 200);
        const modified = new URL(renewed);
        modified.searchParams.set('s', randomUUID());
        assert.equal((await getSigned(modified.href)).status, 404);
        await admin.query(
          'UPDATE public.marketplace_place_post SET archived_at=now() WHERE id=$1',
          [post],
        );
        assert.equal((await getSigned(renewed)).status, 404);
        assert.equal(
          (await globalThis.fetch(endpoint, { headers })).status,
          404,
        );
        const cover = (
          await (
            await globalThis.fetch(
              `${origin}/api/marketplace/places/${place}`,
              { headers },
            )
          ).json()
        ).data.coverImageUrl;
        await admin.query(
          'UPDATE public.app_session SET revoked_at=now() WHERE id=$1',
          [session],
        );
        assert.equal((await getSigned(cover)).status, 404);
        await removeMarketplaceImage(admin, 'cover', place);
        await removeMarketplaceImage(admin, 'gallery', gallery);
        await removeMarketplaceImage(admin, 'post', post);
        await media.cleanup();
        assert.equal(bucket.size, 1);
      },
    );
  },
);
