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
import { MessagingRepository } from '../../dist/modules/messaging/messaging.repository.js';
import { MessagingGroups } from '../../dist/modules/messaging/messaging.groups.js';
import { MessagingPresence } from '../../dist/modules/messaging/messaging.presence.js';

const { fetch } = globalThis;

test(
  'messaging through bearer HTTP, PostgreSQL and private media',
  { skip: process.env.COMMUNITY_RETAIN_TEST_DB !== '1' },
  async (t) => {
    const config = readDatabaseConfig();
    const database = `balamandian_chat_${randomUUID().slice(0, 8)}_test`;
    assert.match(database, /^balamandian_chat_[a-f0-9]{8}_test$/);
    assert.notEqual(config.database, database);
    const admin = createDatabasePool(config);
    try {
      await admin.query(`CREATE DATABASE "${database}"`);
    } finally {
      await admin.end();
    }
    const pool = createDatabasePool({ ...config, database });
    const listener = createDatabasePool({ ...config, database, max: 1 });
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
    assert.equal(
      (await runMigrations(pool)).at(-1),
      '0008_messaging_receipts.sql',
    );
    assert.deepEqual(await runMigrations(pool), []);
    const sis = {
      verify: async () => assert.fail('No SIS fixture calls'),
      member: async () => assert.fail('No SIS fixture calls'),
    };
    const auth = new AuthService(
      new AuthRepository(pool),
      sis,
      { sendOtp: async () => assert.fail('No OTP fixture calls') },
      {
        otpSecret: randomBytes(32).toString('hex'),
        sessionLifetimeSeconds: 3600,
      },
    );
    const repo = new MessagingRepository(pool);
    const community = new CommunityRepository(pool);
    const media = new CommunityMedia(pool);
    const social = new CommunitySocial(pool);
    server = createServer(
      createApp(
        auth,
        createMarketplaceDependencies(pool).service,
        createProfileDependencies(pool, sis).service,
        { repository: community, media, social, notifications },
        {
          repository: repo,
          groups: new MessagingGroups(pool),
          presence: new MessagingPresence(),
          signals: notifications,
        },
      ),
    );
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    notifications.start();
    const user = async (name) => {
      const id = (
        await pool.query(
          `INSERT INTO public.app_user(sis_user_id,institutional_email,email_verified_at)
      VALUES($1,$2,now()) RETURNING id`,
          [name, `${name}@example.invalid`],
        )
      ).rows[0].id;
      await pool.query(
        `INSERT INTO public.user_profile(user_id,username,first_name,last_name,roles,academic)
      VALUES($1,$2,$2,'Fixture',ARRAY['student'],'{}')`,
        [id, name],
      );
      const token = randomBytes(32).toString('base64url');
      await pool.query(
        "INSERT INTO public.app_session(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 hour')",
        [id, hashSessionToken(token)],
      );
      return { id, token };
    };
    const [aya, rami, nour, lina] = await Promise.all(
      ['aya', 'rami', 'nour', 'lina'].map(user),
    );
    const api = async (
      who,
      path,
      {
        method = 'GET',
        body,
        status = 200,
        type = 'application/json',
        prefix = 'messaging',
      } = {},
    ) => {
      const res = await fetch(
        `http://127.0.0.1:${server.address().port}/api/v1/${prefix}/${path}`,
        {
          method,
          headers: {
            ...(who ? { Authorization: `Bearer ${who.token}` } : {}),
            ...(body === undefined ? {} : { 'Content-Type': type }),
          },
          body:
            body === undefined
              ? undefined
              : type === 'application/json'
                ? JSON.stringify(body)
                : body,
        },
      );
      assert.equal(
        res.status,
        status,
        `${method} ${path}: ${res.status === status ? '' : await res.text()}`,
      );
      if (res.headers.get('content-type')?.startsWith('image/'))
        return Buffer.from(await res.arrayBuffer());
      const json = await res.json();
      return status === 200 ? json.data : json.error;
    };
    const put = (who, path, body, status) =>
      api(who, path, { method: 'PUT', body, status });
    const patch = (who, path, body, status) =>
      api(who, path, { method: 'PATCH', body, status });
    const c = (id) => `conversations/${id}`;
    const send = (who, id, body, mid = randomUUID(), status = 200) =>
      put(who, `${c(id)}/messages/${mid}`, body, status);
    const file = await sharp({
      create: { width: 80, height: 90, channels: 3, background: 'navy' },
    })
      .png()
      .toBuffer();
    const upload = async (who) =>
      (
        await api(who, 'media', {
          prefix: 'community',
          method: 'POST',
          type: 'image/png',
          body: file,
        })
      ).id;
    const download = (who, id, status = 200) =>
      api(who, `media/${id}`, { prefix: 'community', status });
    let dm;

    await t.test(
      'unique directs, privacy, requests, durable retry and ordered history',
      async () => {
        await api(null, 'conversations', { status: 401 });
        await patch(nour, 'settings', { messages: 'nobody' });
        await put(aya, `direct/${nour.id}`, undefined, 403);
        const starts = await Promise.all([
          put(aya, `direct/${rami.id}`),
          put(aya, `direct/${rami.id}`),
        ]);
        assert.equal(starts[0].id, starts[1].id);
        dm = starts[0].id;
        await api(lina, `${c(dm)}/messages`, { status: 404 });
        const draft = await upload(aya);
        await send(aya, dm, { images: [draft] }, randomUUID(), 403);
        const first = await send(aya, dm, {
          text: 'Would you join our campus photo walk?',
        });
        assert.equal(first.seq, '1');
        await send(
          aya,
          dm,
          { text: 'Another request message' },
          randomUUID(),
          403,
        );
        assert.equal(
          (await api(rami, 'conversations?mode=requests')).items[0].id,
          dm,
        );
        await put(rami, `${c(dm)}/request`, { accept: true });
        assert.equal((await put(rami, `direct/${aya.id}`)).id, dm);
        const retryId = randomUUID(),
          payload = {
            text: 'Meet at the library',
            images: [draft],
            replyId: first.id,
          };
        const sends = await Promise.all([
          send(aya, dm, payload, retryId),
          send(aya, dm, payload, retryId),
        ]);
        assert.deepEqual(sends[0], sends[1]);
        assert.equal(sends[0].seq, '2');
        await send(aya, dm, { text: 'different payload' }, retryId, 400);
        assert.ok((await download(rami, draft)).length);
        await download(lina, draft, 404);
        await put(rami, `${c(dm)}/ack`, {
          seq: '2',
          read: false,
          messages: [retryId],
        });
        assert.equal((await api(aya, c(dm))).peerDelivered, '2');
        assert.equal((await api(aya, c(dm))).peerRead, '0');
        await put(rami, `${c(dm)}/ack`, {
          seq: '2',
          read: true,
          messages: [retryId],
        });
        assert.equal((await api(aya, c(dm))).peerRead, '2');
        const receipts = (await api(aya, `${c(dm)}/messages`)).items;
        assert.equal(receipts.find((m) => m.id === first.id).delivered, false);
        assert.equal(receipts.find((m) => m.id === retryId).read, true);
        await patch(rami, 'settings', { receipts: false });
        assert.equal((await api(aya, c(dm))).peerRead, '0');
        await patch(rami, `${c(dm)}/messages/${retryId}`, {
          action: 'react',
          value: '❤️',
        });
        await patch(aya, `${c(dm)}/messages/${retryId}`, {
          action: 'edit',
          value: 'Meet at the library entrance',
        });
        const history = await api(aya, `${c(dm)}/messages?q=entrance`);
        assert.equal(history.items[0].reply.id, first.id);
        assert.equal(history.items[0].reactions[0].count, 1);
        await patch(rami, `${c(dm)}/messages/${retryId}`, { action: 'hide' });
        await download(rami, draft, 404);
        await patch(aya, `${c(dm)}/messages/${retryId}`, { action: 'delete' });
        await download(aya, draft, 404);
        for (let i = 0; i < 25; i++)
          await send(aya, dm, { text: `Photo walk detail ${i}` });
        const head = await api(rami, `${c(dm)}/messages`);
        const tail = await api(rami, `${c(dm)}/messages?before=${head.next}`);
        assert.equal(head.items.length, 24);
        assert.ok(
          tail.items.every((row) => BigInt(row.seq) < BigInt(head.next)),
        );
        assert.equal(
          new Set([...head.items, ...tail.items].map((row) => row.id)).size,
          26,
        );
      },
    );

    await t.test(
      'conditional sync, foreground presence, typing and session revocation',
      async () => {
        const initial = await api(rami, `sync?thread=${dm}`);
        const waiting = api(
          rami,
          `sync?thread=${dm}&revision=${initial.revision}`,
        );
        await delay(130);
        await put(aya, `${c(dm)}/typing`, { active: true });
        assert.deepEqual((await waiting).typing, [aya.id]);
        assert.equal((await api(rami, `sync?thread=${dm}`)).online, false);
        await put(aya, 'presence', { visible: true });
        assert.equal((await api(rami, `sync?thread=${dm}`)).online, true);
        const earlier = await api(rami, 'sync');
        const waking = api(rami, `sync?revision=${earlier.revision}`);
        await delay(130);
        await send(aya, dm, { text: 'The workshop starts at 4:30.' });
        assert.notEqual((await waking).revision, earlier.revision);
        await put(aya, 'presence', { visible: false });
        await patch(aya, 'settings', { presence: false });
        assert.deepEqual((await api(rami, `sync?thread=${dm}`)).typing, []);
        await pool.query('DELETE FROM public.app_session WHERE token_hash=$1', [
          hashSessionToken(lina.token),
        ]);
        await api(lina, 'sync', { status: 401 });
      },
    );

    await t.test(
      'private groups, invitation consent, roles and removal visibility',
      async () => {
        const id = randomUUID(),
          icon = await upload(aya);
        await put(aya, `groups/${id}`, {
          title: 'Campus Photo Walk',
          description: 'Meet near the library.',
          image: icon,
          members: [rami.id, nour.id],
        });
        assert.equal(
          (await api(rami, 'conversations?mode=requests')).items[0].id,
          id,
        );
        await download(rami, icon, 404);
        const before = await send(aya, id, { text: 'Private before joining' });
        await put(rami, `groups/${id}/invitation`, { accept: true });
        await put(nour, `groups/${id}/invitation`, { accept: true });
        assert.ok((await download(rami, icon)).length);
        assert.ok(
          !(await api(rami, `${c(id)}/messages`)).items.some(
            (item) => item.id === before.id,
          ),
        );
        await patch(rami, `groups/${id}`, { sendPolicy: 'admins' }, 403);
        await put(aya, `groups/${id}/members/${rami.id}`, { action: 'admin' });
        await patch(rami, `groups/${id}`, { sendPolicy: 'admins' });
        await send(
          nour,
          id,
          { text: 'blocked by send policy' },
          randomUUID(),
          403,
        );
        const attached = await upload(rami);
        const groupPhoto = await send(rami, id, {
          text: 'The courtyard this evening',
          images: [attached],
        });
        await patch(rami, `${c(id)}/messages/${groupPhoto.id}`, {
          action: 'pin',
          value: true,
        });
        assert.equal(
          (await api(nour, `${c(id)}/messages?filter=pinned`)).items[0].id,
          groupPhoto.id,
        );
        await download(nour, attached);
        await put(
          aya,
          `groups/${id}/members/${aya.id}`,
          { action: 'leave' },
          403,
        );
        await put(aya, `groups/${id}/members/${rami.id}`, {
          action: 'transfer',
        });
        assert.equal((await api(rami, c(id))).role, 'owner');
        await put(rami, `groups/${id}/members/${nour.id}`, {
          action: 'remove',
        });
        await api(nour, c(id), { status: 404 });
        await download(nour, attached, 404);
        assert.equal(
          (await api(nour, `sync?thread=${id}`)).threadAvailable,
          false,
        );
        await api(aya, `${c(id)}/reports`, {
          method: 'POST',
          body: { kind: 'group', category: 'other' },
        });
        await api(rami, `${c(id)}/reports`, { status: 404 });
      },
    );

    await t.test(
      'shared references reauthorize, story replies and bilateral blocking',
      async () => {
        const post = randomUUID(),
          story = randomUUID();
        await community.publish(
          aya.id,
          post,
          'post',
          'Walk through campus',
          [await upload(aya)],
          false,
        );
        await social.settings(aya.id, { storyAudience: 'members' });
        await community.publish(
          aya.id,
          story,
          'story',
          'An evening at the library',
          [await upload(aya)],
          false,
        );
        const shared = await send(aya, dm, {
          referenceId: post,
          referenceKind: 'post',
        });
        const storyReply = await send(rami, dm, {
          text: 'Great photo!',
          referenceId: story,
          referenceKind: 'story',
        });
        const sharedActivity = async () =>
          (
            await api(rami, 'notifications', { prefix: 'community' })
          ).items.filter(
            (row) => row.kind === 'shared_post' && row.conversationId === dm,
          );
        assert.equal((await sharedActivity()).length, 1);
        await patch(rami, c(dm), { muted: true });
        await send(aya, dm, { referenceId: post, referenceKind: 'post' });
        assert.equal((await sharedActivity()).length, 1);
        const forwarded = await send(rami, dm, { forwardId: shared.id });
        await send(aya, dm, { forwardId: storyReply.id }, randomUUID(), 403);
        let items = (await api(rami, `${c(dm)}/messages?filter=shares`)).items;
        assert.equal(items.find((m) => m.id === forwarded.id).forwarded, true);
        assert.equal(
          items.find((m) => m.referenceKind === 'story').referenceId,
          story,
        );
        await social.settings(aya.id, { privateAccount: true });
        items = (await api(rami, `${c(dm)}/messages?filter=shares`)).items;
        assert.ok(items.every((m) => m.referenceId === null));
        await social.safety(aya.id, rami.id, 'block', false, false);
        await api(rami, c(dm), { status: 404 });
        await send(aya, dm, { text: 'blocked' }, randomUUID(), 404);
        await social.safety(aya.id, rami.id, 'unblock', false, false);
        assert.equal((await api(rami, c(dm))).id, dm);
      },
    );
  },
);
