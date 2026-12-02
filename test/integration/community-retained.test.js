import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import process from 'node:process';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { createApp } from '../../dist/app.js';
import { readDatabaseConfig } from '../../dist/config/database.js';
import { createDatabasePool } from '../../dist/shared/database/pool.js';
import { runMigrations } from '../../dist/shared/database/migrations.js';
import { AuthRepository } from '../../dist/modules/auth/auth.repository.js';
import { AuthService } from '../../dist/modules/auth/auth.service.js';
import { hashSessionToken } from '../../dist/modules/auth/auth.security.js';
import { createMarketplaceDependencies } from '../../dist/modules/marketplace/marketplace.composition.js';
import { createProfileDependencies } from '../../dist/modules/profile/profile.composition.js';
import { CommunityRepository } from '../../dist/modules/community/community.repository.js';
import { CommunitySocial } from '../../dist/modules/community/community.social.js';
import { CommunityNotifications } from '../../dist/modules/community/community.notifications.js';
import { CommunityMedia } from '../../dist/modules/community/community.media.js';

const { fetch } = globalThis;

test(
  'community through the HTTP app, bearer sessions and PostgreSQL',
  { skip: process.env.COMMUNITY_RETAIN_TEST_DB !== '1' },
  async (t) => {
    const config = readDatabaseConfig();
    const database = `balamandian_community_${randomUUID().slice(0, 8)}_test`;
    assert.match(database, /^balamandian_community_[a-f0-9]{8}_test$/);
    assert.notEqual(database, config.database);
    const admin = createDatabasePool(config);
    try {
      await admin.query(`CREATE DATABASE "${database}"`);
    } finally {
      await admin.end();
    }
    const pool = createDatabasePool({ ...config, database });
    const listener = createDatabasePool({ ...config, database, max: 1 });
    const repository = new CommunityRepository(pool);
    const media = new CommunityMedia(pool);
    const social = new CommunitySocial(pool);
    const notifications = new CommunityNotifications(pool, listener);
    let server;
    t.after(async () => {
      notifications.close();
      if (server) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
      await Promise.all([pool.end(), listener.end()]);
      t.diagnostic(`Retained isolated fixture database ${database}`);
    });
    assert.deepEqual(await runMigrations(pool), [
      '0001_authentication.sql',
      '0002_marketplace.sql',
      '0003_user_profile.sql',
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
    const sis = {
      verify: async () => {
        throw Error('No SIS calls expected');
      },
      member: async () => {
        throw Error('No SIS calls expected');
      },
    };
    const auth = new AuthService(
      new AuthRepository(pool),
      sis,
      {
        sendOtp: async () => {
          throw Error('No email expected');
        },
      },
      {
        otpSecret: randomBytes(32).toString('hex'),
        sessionLifetimeSeconds: 3600,
      },
    );
    const profile = createProfileDependencies(pool, sis).service;
    const seed = async (name) => {
      const user = (
        await pool.query(
          `INSERT INTO public.app_user(sis_user_id,institutional_email,email_verified_at) VALUES($1,$2,now()) RETURNING id`,
          [name, `${name}@example.invalid`],
        )
      ).rows[0];
      await pool.query(
        `INSERT INTO public.user_profile(user_id,username,first_name,last_name,roles,academic) VALUES($1,$2,$3,'Fixture',ARRAY['student'],'{}')`,
        [user.id, name, name],
      );
      const token = randomBytes(32).toString('base64url');
      await pool.query(
        `INSERT INTO public.app_session(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 hour')`,
        [user.id, hashSessionToken(token)],
      );
      return { id: user.id, token };
    };
    const author = await seed('author'),
      reader = await seed('reader'),
      other = await seed('other');
    server = createServer(
      createApp(auth, createMarketplaceDependencies(pool).service, profile, {
        repository,
        media,
        social,
        notifications,
      }),
    );
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    notifications.start();
    const visit = async (
      user,
      path,
      {
        method = 'GET',
        body,
        status = 200,
        type = 'application/json',
        raw = false,
      } = {},
    ) => {
      const response = await fetch(
        `http://127.0.0.1:${server.address().port}/api/v1${path}`,
        {
          method,
          headers: {
            ...(user && { Authorization: `Bearer ${user.token}` }),
            ...(body !== undefined && { 'Content-Type': type }),
          },
          body:
            body === undefined
              ? undefined
              : type === 'application/json'
                ? JSON.stringify(body)
                : body,
        },
      );
      if (response.status !== status)
        assert.fail(
          `${method} ${path}: ${response.status} expected ${status}. ${await response.text()}`,
        );
      if (raw) {
        assert.equal(response.headers.get('cache-control'), 'no-store');
        return Buffer.from(await response.arrayBuffer());
      }
      return (await response.json()).data;
    };
    const community = (user, path, options) =>
      visit(user, `/community${path}`, options);
    const png = await sharp({
      create: { width: 96, height: 96, channels: 3, background: 'navy' },
    })
      .png()
      .toBuffer();
    const upload = async (user) =>
      (
        await community(user, '/media', {
          method: 'POST',
          body: png,
          type: 'image/png',
        })
      ).id;
    const publish = (user, id, kind, images, caption = 'Campus photo') =>
      community(user, `/entries/${id}`, {
        method: 'PUT',
        body: { kind, caption, media: images },
      });
    const post = randomUUID();
    let image;

    await t.test(
      'switching writes to PostgreSQL retains private object reads',
      async () => {
        const saved = new Map();
        const objects = {
          async put(key, bytes) {
            saved.set(key, bytes);
          },
          async get(key) {
            assert.ok(saved.has(key));
            return saved.get(key);
          },
          async remove(key) {
            saved.delete(key);
          },
        };
        await media.verifyStorage();
        const previously = new CommunityMedia(pool, objects);
        const remoteImage = await previously.upload(
          author.id,
          png,
          'image/png',
        );
        const document = await previously.storeDocument(
          Buffer.from('fixture'),
          'application/pdf',
        );
        await assert.rejects(
          () => media.verifyStorage(),
          /Retain the private R2/,
        );
        const mixed = new CommunityMedia(pool, objects, false);
        await mixed.verifyStorage();
        const localImage = await mixed.upload(author.id, png, 'image/png');
        assert.deepEqual(
          await mixed.read(author.id, remoteImage.id, false),
          await mixed.read(author.id, localImage.id, false),
        );
        await assert.rejects(
          () => mixed.read(reader.id, remoteImage.id, false),
          { status: 404 },
        );
        assert.deepEqual(
          await mixed.readDocument(document.key),
          Buffer.from('fixture'),
        );
        assert.deepEqual(
          await mixed.storeDocument(Buffer.from('local'), 'application/pdf'),
          { key: null, bytes: Buffer.from('local') },
        );
      },
    );

    await t.test(
      'authenticated publishing, retry, isolated drafts, ranking, profile and saved media',
      async () => {
        await community(null, '/feed', { status: 401 });
        await community(author, '/media', {
          method: 'POST',
          body: png,
          type: 'image/jpeg',
          status: 422,
        });
        image = await upload(author);
        await community(reader, `/media/${image}`, { status: 404 });
        await community(reader, `/entries/${randomUUID()}`, {
          method: 'PUT',
          body: { kind: 'post', caption: 'Wrong owner', media: [image] },
          status: 400,
        });
        assert.equal(
          (
            await publish(
              author,
              post,
              'post',
              [image],
              'A campus photo for @reader',
            )
          ).id,
          post,
        );
        assert.equal((await publish(author, post, 'post', [image])).id, post);
        assert.ok(
          (await community(reader, '/feed')).items.some(
            (item) => item.id === post,
          ),
        );
        assert.equal(
          (await community(reader, '/feed?mode=following')).items.length,
          0,
        );
        assert.equal(
          (await visit(reader, `/users/${author.id}/profile`)).postsCount,
          1,
        );
        assert.equal(
          (
            await sharp(
              await community(reader, `/media/${image}`, { raw: true }),
            ).metadata()
          ).format,
          'webp',
        );
        await community(reader, `/entries/${post}/save`, { method: 'PUT' });
        assert.equal((await community(reader, '/saved')).items[0].id, post);
        assert.equal((await community(other, '/saved')).items.length, 0);
      },
    );

    await t.test(
      'real-time activity, duplicate likes, threaded discussion and confidential reports',
      async () => {
        const inbox = await community(author, '/notifications');
        const sync = community(
          author,
          `/notifications/sync?revision=${inbox.revision}`,
        );
        await delay(350);
        await Promise.all(
          Array.from({ length: 3 }, () =>
            community(reader, `/entries/${post}/like`, { method: 'PUT' }),
          ),
        );
        const event = await sync;
        assert.equal(event.unread, 1);
        assert.equal(event.items[0].kind, 'like');
        assert.equal(event.items[0].events, 1);
        assert.deepEqual(event.items[0].preview, {
          id: image,
          width: 96,
          height: 96,
        });
        await community(reader, `/entries/${post}/like`, { method: 'DELETE' });
        await community(reader, `/entries/${post}/like`, { method: 'PUT' });
        const afterToggle = await community(author, '/notifications');
        assert.equal(afterToggle.items[0].events, 1);
        assert.equal(afterToggle.revision, event.revision);
        assert.equal(
          (await community(reader, `/entries/${post}`)).likeCount,
          1,
        );
        const root = randomUUID(),
          reply = randomUUID();
        await community(reader, `/entries/${post}/comments/${root}`, {
          method: 'PUT',
          body: { text: 'Great photo @other' },
        });
        await community(author, `/entries/${post}/comments/${reply}`, {
          method: 'PUT',
          body: { text: 'Thanks for stopping by.', parentId: root },
        });
        assert.equal(
          (await community(reader, `/entries/${post}/comments`)).items[0]
            .replyCount,
          1,
        );
        assert.equal(
          (await community(reader, `/entries/${post}/comments?parent=${root}`))
            .items[0].id,
          reply,
        );
        await community(other, `/entries/${post}/comments/${reply}`, {
          method: 'DELETE',
          status: 404,
        });
        await community(other, `/entries/${post}/comments/${root}/like`, {
          method: 'PUT',
        });
        assert.equal(
          (await community(other, '/notifications')).items[0].kind,
          'mention',
        );
        for (let i = 0; i < 2; i++)
          await community(other, '/reports', {
            method: 'POST',
            body: {
              kind: 'comment',
              id: root,
              category: 'other',
              explanation: 'Fixture report',
            },
          });
        const reports = await pool.query(
          `SELECT state,evidence FROM public.community_report WHERE reporter_id=$1`,
          [other.id],
        );
        assert.equal(reports.rowCount, 1);
        assert.equal(reports.rows[0].state, 'pending');
        assert.match(reports.rows[0].evidence.body, /Great photo/);
        await community(author, '/notifications/read-all', { method: 'PUT' });
        assert.equal((await community(author, '/notifications')).unread, 0);
      },
    );

    await t.test(
      'privacy transitions, follow requests, blocks, mutes and direct access',
      async () => {
        const beforePolicy = await community(reader, '/notifications');
        await community(author, '/settings', {
          method: 'PATCH',
          body: { privateAccount: true },
        });
        const afterPolicy = await community(
          reader,
          `/notifications/sync?revision=${beforePolicy.revision}`,
        );
        assert.notEqual(afterPolicy.visibility, beforePolicy.visibility);
        await community(reader, `/entries/${post}`, { status: 404 });
        await community(reader, `/media/${image}`, { status: 404 });
        assert.equal((await community(reader, '/saved')).items.length, 0);
        assert.ok(
          (await community(reader, '/notifications')).items.every(
            (activity) => activity.preview?.id !== image,
          ),
        );
        assert.equal((await community(reader, '/feed')).items.length, 0);
        const requested = await visit(reader, `/users/${author.id}/follow`, {
          method: 'PUT',
        });
        assert.equal(requested.followRequested, true);
        assert.equal(requested.isFollowing, false);
        assert.equal(
          (await community(author, '/requests')).items[0].id,
          reader.id,
        );
        await community(author, `/requests/${reader.id}`, {
          method: 'PUT',
          body: { accept: true },
        });
        assert.equal(
          (await community(reader, '/feed?mode=following')).items[0].id,
          post,
        );
        await community(reader, `/relationships/${author.id}/mute`, {
          method: 'PUT',
          body: { posts: true, stories: true },
        });
        assert.equal(
          (await community(reader, '/feed?mode=following')).items.length,
          0,
        );
        assert.equal((await community(reader, `/entries/${post}`)).id, post);
        await community(reader, `/relationships/${author.id}/mute`, {
          method: 'PUT',
          body: { posts: false, stories: false },
        });
        await community(author, `/relationships/${reader.id}/block`, {
          method: 'PUT',
        });
        await visit(reader, `/users/${author.id}/profile`, { status: 404 });
        await community(reader, `/entries/${post}`, { status: 404 });
        await community(reader, `/media/${image}`, { status: 404 });
        assert.equal((await community(reader, '/saved')).items.length, 0);
        await community(author, `/relationships/${reader.id}/block`, {
          method: 'DELETE',
        });
        await community(reader, `/entries/${post}`, { status: 404 });
        assert.equal(
          (await visit(reader, `/users/${author.id}/profile`)).isFollowing,
          false,
        );
        await community(author, '/settings', {
          method: 'PATCH',
          body: { privateAccount: false },
        });
        assert.equal((await community(reader, `/entries/${post}`)).id, post);
      },
    );

    await t.test(
      'story expiry and viewers, ordered post edits and archived content',
      async () => {
        await visit(reader, `/users/${author.id}/follow`, { method: 'PUT' });
        const story = randomUUID(),
          storyMedia = await upload(author);
        const published = await publish(
          author,
          story,
          'story',
          [storyMedia],
          'Campus at dusk',
        );
        assert.ok(
          Date.parse(published.expiresAt) - Date.parse(published.createdAt) >=
            86_399_000,
        );
        assert.equal((await community(reader, '/stories'))[0].id, story);
        await community(reader, `/entries/${story}/seen`, { method: 'PUT' });
        await community(reader, `/entries/${story}/like`, { method: 'PUT' });
        assert.equal(
          (await community(author, `/stories/${story}/viewers`)).items[0].liked,
          true,
        );
        assert.equal(
          (await community(other, `/stories/${story}/viewers`)).items.length,
          0,
        );
        await pool.query(
          `UPDATE public.community_entry SET expires_at=now()-interval '25 hours' WHERE id=$1`,
          [story],
        );
        await community(reader, `/entries/${story}`, { status: 404 });
        await community(reader, `/media/${storyMedia}`, { status: 404 });
        await media.cleanup();
        assert.equal(
          (
            await pool.query(
              'SELECT 1 FROM public.community_media WHERE id=$1',
              [storyMedia],
            )
          ).rowCount,
          0,
        );
        const second = await upload(author);
        await community(author, `/entries/${post}`, {
          method: 'PATCH',
          body: {
            kind: 'post',
            caption: 'Edited photo',
            media: [second, image],
          },
        });
        const reversed = await community(author, `/entries/${post}`, {
          method: 'PATCH',
          body: {
            kind: 'post',
            caption: 'Edited photo',
            media: [image, second],
          },
        });
        assert.deepEqual(
          reversed.media.map((v) => v.id),
          [image, second],
        );
        await community(author, `/entries/${post}/archive`, { method: 'PUT' });
        await community(reader, `/entries/${post}`, { status: 404 });
        assert.equal((await community(author, '/archive')).items[0].id, post);
        await community(author, `/entries/${post}/archive`, {
          method: 'DELETE',
        });
        assert.equal(
          (await community(reader, `/entries/${post}`)).caption,
          'Edited photo',
        );
      },
    );

    await t.test(
      'ranked and chronological cursors stay stable across new and hidden posts',
      async () => {
        const publisher = await seed('pagingauthor');
        const observer = await seed('pagingreader');
        await visit(observer, `/users/${publisher.id}/follow`, {
          method: 'PUT',
        });
        const ids = Array.from({ length: 22 }, () => randomUUID());
        await pool.query(
          `INSERT INTO public.community_entry (id,author_id,kind,created_at)
         SELECT id,$2,'post',now()-position*interval '1 hour'
         FROM unnest($1::uuid[]) WITH ORDINALITY AS source(id,position)`,
          [ids, publisher.id],
        );
        const ranked = await community(observer, '/feed');
        const following = await community(observer, '/feed?mode=following');
        assert.equal(ranked.items.length, 18);
        assert.deepEqual(
          following.items.map((row) => row.id),
          ids.slice(0, 18),
        );
        assert.ok(ranked.next && following.next);
        const rankedPath = `/feed?cursor=${ranked.next}`;
        const followingPath = `/feed?mode=following&cursor=${following.next}`;
        const rankedTail = await community(observer, rankedPath);
        assert.equal(rankedTail.next, null);
        assert.equal(
          new Set([...ranked.items, ...rankedTail.items].map((row) => row.id))
            .size,
          23,
        );
        await community(other, rankedPath, { status: 400 });

        await publish(publisher, randomUUID(), 'post', [
          await upload(publisher),
        ]);
        const hidden = rankedTail.items[0].id;
        await community(observer, `/entries/${hidden}/hide`, { method: 'PUT' });
        assert.deepEqual(
          (await community(observer, rankedPath)).items.map((row) => row.id),
          rankedTail.items.slice(1).map((row) => row.id),
        );
        assert.deepEqual(
          (await community(observer, followingPath)).items.map((row) => row.id),
          ids.slice(18).filter((id) => id !== hidden),
        );
      },
    );
  },
);
