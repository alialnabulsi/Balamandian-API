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
import { CampusSocialRepository } from '../../dist/modules/campus-social/campus-social.repository.js';
import { AcademicSpaces } from '../../dist/modules/academic/academic.spaces.js';
import { AcademicItems } from '../../dist/modules/academic/academic.items.js';
import { syncCatalog } from '../../dist/modules/academic/academic.catalog.js';
import { CallingRepository } from '../../dist/modules/calling/calling.repository.js';
import { callingIce } from '../../dist/modules/calling/calling.routes.js';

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
      '0025_demo_reservations.sql',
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
    const academics = new AcademicItems(pool, media);
    const calls = new CallingRepository(pool);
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
          academic: { spaces: new AcademicSpaces(pool), items: academics },
          calling: { repository: calls, ice: callingIce({}) },
          campus: new CampusSocialRepository(pool),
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
      if (
        res.headers.has('content-disposition') ||
        res.headers.get('content-type')?.startsWith('image/')
      )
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
      'campus sharing and campus cards obey real bearer, follow and chat policy',
      async () => {
        const [owner, friend, unrelated] = await Promise.all(
          ['mapowner', 'mapfriend', 'mapstranger'].map(user),
        );
        const placeId = 'uob-survey-b09-place';
        await api(null, 'campus', { status: 401 });
        assert.deepEqual(await api(owner, 'campus'), {
          sharing: null,
          friends: [],
        });
        await pool.query(
          'INSERT INTO public.user_follow(follower_id,following_id) VALUES($1,$2),($2,$1)',
          [owner.id, friend.id],
        );
        assert.equal(
          (await api(owner, 'campus/audience')).members[0].member.id,
          friend.id,
        );
        await put(
          owner,
          'campus/sharing',
          { audience: 'selected', recipients: [unrelated.id], minutes: 15 },
          400,
        );
        let lease = await put(owner, 'campus/sharing', {
          audience: 'selected',
          recipients: [friend.id],
          minutes: 15,
        });
        const path = () => `campus/sharing/${lease.id}`;
        await patch(owner, path(), { placeId, latitude: 34.36 }, 400);
        await patch(owner, path(), { placeId: 'invalid-place' }, 400);
        await patch(friend, path(), { placeId }, 404);
        await patch(owner, path(), { placeId });
        const [shown] = (await api(friend, 'campus')).friends;
        assert.equal(shown.member.id, owner.id);
        assert.equal(shown.placeId, placeId);
        assert.deepEqual(Object.keys(shown).sort(), [
          'member',
          'placeId',
          'updatedAt',
          'visibleUntil',
        ]);
        assert.equal((await api(unrelated, 'campus')).friends.length, 0);
        await pool.query(
          'DELETE FROM public.user_follow WHERE follower_id=$1 AND following_id=$2',
          [owner.id, friend.id],
        );
        assert.equal((await api(friend, 'campus')).friends.length, 0);
        lease = await put(owner, 'campus/sharing', {
          audience: 'approved',
          recipients: [friend.id],
          minutes: 60,
        });
        await patch(owner, path(), { placeId });
        assert.equal((await api(friend, 'campus')).friends.length, 1);
        await pool.query(
          `UPDATE public.campus_location_share SET updated_at=now()-interval '2 minutes' WHERE user_id=$1`,
          [owner.id],
        );
        assert.equal((await api(friend, 'campus')).friends.length, 0);
        await patch(owner, path(), { placeId });
        await api(owner, 'campus/sharing', { method: 'DELETE' });
        await patch(owner, path(), { placeId }, 404);
        assert.equal((await api(friend, 'campus')).friends.length, 0);
        lease = await put(owner, 'campus/sharing', {
          audience: 'approved',
          recipients: [friend.id],
          minutes: 480,
        });
        await patch(owner, path(), { placeId });
        await pool.query(
          `UPDATE public.campus_location_share SET expires_at=now()-interval '1 second' WHERE user_id=$1`,
          [owner.id],
        );
        assert.equal((await api(friend, 'campus')).friends.length, 0);
        await new CampusSocialRepository(pool).prune();
        assert.equal(
          (
            await pool.query(
              'SELECT 1 FROM public.campus_location_share WHERE user_id=$1',
              [owner.id],
            )
          ).rowCount,
          0,
        );

        await pool.query(
          'INSERT INTO public.user_follow(follower_id,following_id) VALUES($1,$2)',
          [owner.id, friend.id],
        );
        const { id: thread } = await api(owner, `direct/${friend.id}`, {
          method: 'PUT',
        });
        const card = { campus: { kind: 'place', placeId } };
        const sentPlace = await send(owner, thread, card);
        const readMessage = async (id) =>
          (await api(friend, `${c(thread)}/messages`)).items.find(
            (message) => message.id === id,
          );
        const placeMessage = await readMessage(sentPlace.id);
        assert.equal(placeMessage.campus.placeId, placeId);
        assert.equal(placeMessage.campus.category, 'Library');
        const { id: pending } = await api(owner, `direct/${unrelated.id}`, {
          method: 'PUT',
        });
        await send(
          owner,
          pending,
          { ...card, text: 'Campus' },
          randomUUID(),
          403,
        );
        const invitation = {
          campus: { kind: 'meetup', placeId },
          text: 'See you there',
        };
        const id = randomUUID();
        assert.deepEqual(
          await send(owner, thread, invitation, id),
          await send(owner, thread, invitation, id),
        );
        assert.equal((await readMessage(id)).campus.state, 'pending');
        const answer = (who, mid, action, status) =>
          patch(who, `${c(thread)}/messages/${mid}/meetup`, { action }, status);
        await answer(owner, id, 'accepted', 403);
        await answer(unrelated, id, 'accepted', 404);
        await answer(friend, id, 'accepted');
        assert.equal((await answer(owner, id, 'canceled')).state, 'canceled');
        const second = randomUUID();
        await send(owner, thread, invitation, second);
        assert.equal(
          (await answer(friend, second, 'declined')).state,
          'declined',
        );
        const history = await api(friend, `${c(thread)}/messages`);
        assert.equal(
          history.items.find((message) => message.id === second).campus.state,
          'declined',
        );
        lease = await put(owner, 'campus/sharing', {
          audience: 'mutual',
          recipients: [],
          minutes: 15,
        });
        await patch(owner, path(), { placeId });
        assert.equal((await api(friend, 'campus')).friends.length, 1);
        await api(friend, `relationships/${owner.id}/block`, {
          prefix: 'community',
          method: 'PUT',
        });
        assert.equal((await api(friend, 'campus')).friends.length, 0);
        await api(friend, `${c(thread)}/messages`, { status: 404 });
      },
    );

    await t.test(
      'group voice reserves four places and invalidates removed members',
      async () => {
        const owner = await user('voiceowner');
        const members = await Promise.all(
          ['voicealpha', 'voicebravo', 'voicecharlie', 'voicedelta'].map(user),
        );
        const thread = randomUUID();
        await put(owner, 'groups/' + thread, {
          title: 'Study group practice',
          members: members.map((m) => m.id),
        });
        for (const member of members)
          await put(member, 'groups/' + thread + '/invitation', {
            accept: true,
          });
        const id = randomUUID(),
          state = 'calls/' + id + '/state';
        await put(owner, 'calls/start/' + thread + '/' + id, {
          invite: members.slice(0, 3).map((m) => m.id),
        });
        await put(members[3], state, { action: 'join' }, 409);
        await put(members[0], state, { action: 'join' });
        await put(members[1], state, { action: 'decline' });
        await put(members[3], state, { action: 'join' });
        await put(owner, 'groups/' + thread + '/members/' + members[0].id, {
          action: 'remove',
        });
        assert.equal(
          (await api(members[0], 'calls/sync?call=' + id)).call,
          null,
        );
        await put(members[0], state, { action: 'join' }, 404);
        await calls.maintain();
        assert.equal(
          (
            await pool.query(
              'SELECT state FROM voice_participant WHERE call_id=$1 AND user_id=$2',
              [id, members[0].id],
            )
          ).rows[0].state,
          'revoked',
        );
      },
    );

    await t.test(
      'voice consent, private audio signaling, media acknowledgements and durable history',
      async () => {
        const first = await user('callfirst'),
          second = await user('callsecond'),
          outsider = await user('calloutsider');
        const thread = (await put(first, 'direct/' + second.id, {})).id;
        const id = randomUUID(),
          start = 'calls/start/' + thread + '/' + id,
          state = 'calls/' + id + '/state';
        await put(first, start, {}, 404);
        await send(first, thread, { text: 'May I call?' });
        await put(second, c(thread) + '/request', { accept: true });
        await patch(second, 'settings', { calling: 'nobody' });
        await put(first, start, {}, 403);
        await patch(second, 'settings', { calling: 'directs' });
        assert.equal((await put(first, start, {})).id, id);
        assert.equal((await put(first, start, {})).id, id);
        assert.equal((await api(second, 'calls/sync')).call.state, 'invited');
        assert.equal((await api(outsider, 'calls/sync?call=' + id)).call, null);
        await put(outsider, state, { action: 'join' }, 404);
        await api(second, 'calls/' + id + '/ice', { status: 400 });
        await put(second, state, { action: 'join' });
        const a = (await api(first, 'calls/sync?call=' + id)).call;
        const b = (await api(second, 'calls/sync?call=' + id)).call;
        const offer = {
          to: second.id,
          fromEpoch: a.epoch,
          toEpoch: b.epoch,
          kind: 'offer',
          payload: {
            sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:sha-256 AA:BB\r\n',
          },
        };
        const signal = 'calls/' + id + '/signals/';
        const path = signal + randomUUID();
        await put(
          first,
          path,
          {
            ...offer,
            payload: {
              sdp: offer.payload.sdp + 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\n',
            },
          },
          400,
        );
        await put(first, path, offer);
        await put(first, path, offer);
        const relay = await api(second, 'calls/sync?call=' + id);
        assert.equal(relay.signals.length, 1);
        assert.equal(relay.signals[0].payload.sdp, offer.payload.sdp);
        assert.equal(
          (await api(first, 'calls/sync?call=' + id)).signals.length,
          0,
        );
        await put(second, state, { action: 'restart' });
        await put(first, signal + randomUUID(), offer, 404);
        await put(first, state, { action: 'connected' });
        assert.equal(
          (await api(first, 'calls/history/' + thread)).items[0].connectedAt,
          null,
        );
        await put(second, state, { action: 'connected' });
        await put(second, state, { action: 'leave' });
        const history = (await api(first, 'calls/history/' + thread)).items[0];
        assert.ok(history.connectedAt);
        assert.equal(history.endReason, 'ended');
        assert.ok(
          (await api(first, c(thread) + '/messages')).items.some((m) =>
            m.systemEvent?.startsWith('Audio call'),
          ),
        );
        const missedId = randomUUID();
        await put(first, 'calls/start/' + thread + '/' + missedId, {});
        await pool.query(
          "UPDATE public.voice_participant SET updated_at=now()-interval '36 seconds' WHERE call_id=$1 AND user_id=$2",
          [missedId, second.id],
        );
        await calls.maintain();
        assert.equal(
          (await api(second, 'calls/history/' + thread)).items[0].endReason,
          'missed',
        );
        assert.equal(
          (
            await pool.query(
              "SELECT 1 FROM public.community_notification WHERE recipient_id=$1 AND kind='missed_call'",
              [second.id],
            )
          ).rowCount,
          1,
        );
      },
    );

    await t.test(
      'official spaces use SIS catalog, public membership and distinct announcement authorization',
      async () => {
        const catalog = {
          catalog: async (kind) => ({
            next: null,
            items:
              kind === 'departments'
                ? [
                    {
                      id: 42,
                      code: 'CS',
                      name: 'Computer Science',
                      faculty: 'SCI',
                    },
                  ]
                : [
                    {
                      code: 'CS201',
                      name: 'Data Structures',
                      departmentIds: [42],
                    },
                  ],
          }),
        };
        assert.deepEqual(await syncCatalog(pool, catalog), {
          departments: 1,
          courses: 1,
        });
        await assert.rejects(
          syncCatalog(pool, {
            catalog: async () => ({ next: null, items: [] }),
          }),
        );
        const courses = await api(aya, 'academic/courses?q=Computer');
        assert.equal(courses.items[0].code, 'CS201');
        const official = (
          await pool.query(
            "SELECT moderation.channel(42,'Computer Science','Official lab news','Provisioned test channel') AS id",
          )
        ).rows[0].id;
        await pool.query(
          "SELECT moderation.channel_role($1,$2,true,'Assign test publisher')",
          [official, rami.id],
        );
        const visitor = await user('lecturer');
        await pool.query(
          "UPDATE public.user_profile SET roles=ARRAY['instructor'] WHERE user_id=$1",
          [visitor.id],
        );
        const found = await api(
          visitor,
          'academic/spaces?kind=channel&q=Computer',
        );
        assert.equal(found.items[0].id, official);
        assert.equal(found.items[0].audioEligible, false);
        await put(
          rami,
          'calls/start/' + official + '/' + randomUUID(),
          {},
          404,
        );
        await api(rami, 'calls/history/' + official, { status: 404 });
        assert.equal(found.items[0].joined, false);
        for (const path of [
          'channel',
          'channel_role',
          'reports',
          'decide',
          'account',
        ]) {
          const response = await fetch(
            `http://127.0.0.1:${server.address().port}/api/v1/moderation/${path}`,
            {
              method: path === 'reports' ? 'GET' : 'POST',
              headers: { Authorization: `Bearer ${visitor.token}` },
            },
          );
          assert.equal(response.status, 404);
          await response.body?.cancel();
        }
        await api(visitor, `${c(official)}/messages`, { status: 404 });
        assert.equal(
          (await put(visitor, `academic/spaces/${official}/join`, {})).id,
          official,
        );
        assert.equal((await api(visitor, c(official))).role, 'member');
        await send(
          visitor,
          official,
          { text: 'Cannot publish', section: 'announcement' },
          randomUUID(),
          403,
        );
        const announcement = await send(rami, official, {
          text: 'Open lab at the library',
          section: 'announcement',
        });
        assert.equal(
          (await api(visitor, `${c(official)}/messages?section=announcement`))
            .items[0].id,
          announcement.id,
        );
        await patch(
          visitor,
          `${c(official)}/messages/${announcement.id}`,
          { action: 'pin', value: true },
          403,
        );
        await patch(rami, `${c(official)}/messages/${announcement.id}`, {
          action: 'pin',
          value: true,
        });
        const discussion = await send(visitor, official, {
          text: 'Will there be a review?',
        });
        assert.deepEqual(
          (
            await api(rami, `${c(official)}/messages?section=discussion`)
          ).items.map((v) => v.id),
          [discussion.id],
        );
        await put(visitor, `${c(official)}/ack`, {
          seq: announcement.seq,
          read: true,
          messages: [announcement.id],
          section: 'announcement',
        });
        assert.equal(
          (await api(visitor, c(official))).announcementReadSeq,
          announcement.seq,
        );
        assert.equal((await api(visitor, c(official))).readSeq, '0');
        await patch(rami, `groups/${official}`, { sendPolicy: 'locked' });
        await send(
          rami,
          official,
          { text: 'Locked for admins as well' },
          randomUUID(),
          403,
        );
        await send(rami, official, {
          text: 'Announcement remains available',
          section: 'announcement',
        });
        await put(
          rami,
          `groups/${official}/members/${visitor.id}`,
          { action: 'admin' },
          403,
        );
        await pool.query(
          "SELECT moderation.channel_role($1,$2,false,'Revoke test publisher')",
          [official, rami.id],
        );
        await send(
          rami,
          official,
          { text: 'Revoked', section: 'announcement' },
          randomUUID(),
          403,
        );
        await put(visitor, `groups/${official}/members/${visitor.id}`, {
          action: 'leave',
        });
        await api(visitor, `${c(official)}/messages`, { status: 404 });
        const acl =
          await pool.query(`SELECT count(*)::int AS grants FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        CROSS JOIN LATERAL aclexplode(p.proacl) acl WHERE n.nspname='moderation' AND acl.grantee=0`);
        assert.equal(acl.rows[0].grants, 0);
        const audit = await pool.query(
          `SELECT action FROM moderation.audit WHERE subject=$1 AND operator=session_user`,
          [official],
        );
        assert.ok(
          audit.rows.some((row) => row.action === 'channel.configuration'),
        );
        assert.ok(audit.rows.some((row) => row.action === 'channel.role'));
      },
    );

    await t.test(
      'study entry policy, resource visibility, resolved questions and opt-in reminders',
      async () => {
        const room = randomUUID();
        const viewer = await user('researcher');
        await pool.query(
          "UPDATE public.user_profile SET roles=ARRAY['staff'] WHERE user_id=$1",
          [viewer.id],
        );
        const create = (member, id, course, status = 200) =>
          put(
            member,
            `academic/rooms/${id}`,
            { title: 'CS201 Lab', course, description: 'Study together' },
            status,
          );
        await create(viewer, room, 'CS201', 403);
        await create(aya, room, 'UNKNOWN', 400);
        await create(aya, room, 'CS201');
        await create(nour, randomUUID(), 'CS201');
        const results = await api(
          viewer,
          'academic/spaces?kind=study&q=Computer%20Science',
        );
        assert.equal(results.items.length, 2);
        const prefix = `academic/rooms/${room}`;
        const resource = randomUUID();
        const path = `${prefix}/resources/${resource}`;
        const bytes = Buffer.from('Practice breadth-first search.');
        await api(aya, `${path}?filename=Guide.txt`, {
          method: 'PUT',
          body: bytes,
          type: 'text/plain',
        });
        await api(aya, `${path}?filename=Guide.txt`, {
          method: 'PUT',
          body: bytes,
          type: 'text/plain',
        });
        await api(aya, `${prefix}/resources/${randomUUID()}?filename=Bad.pdf`, {
          method: 'PUT',
          body: bytes,
          type: 'application/pdf',
          status: 400,
        });
        await api(viewer, path, { status: 404 });
        await put(viewer, `academic/spaces/${room}/join`, {});
        assert.deepEqual(await api(viewer, path), bytes);
        const question = randomUUID(),
          answer = randomUUID(),
          session = randomUUID();
        await put(viewer, `${prefix}/items/${question}`, {
          kind: 'question',
          title: 'Graph traversal',
          body: 'When should we mark a vertex visited?',
        });
        await put(aya, `${prefix}/items/${answer}`, {
          kind: 'answer',
          parent: question,
          body: 'When it enters the queue.',
        });
        await patch(viewer, `${prefix}/items/${question}`, {
          action: 'resolve',
          value: answer,
        });
        const questions = await api(aya, `${prefix}/items?kind=question`);
        assert.equal(questions.items[0].resolvedId, answer);
        assert.equal(questions.items[0].answerCount, 1);
        await put(aya, `${prefix}/items/${session}`, {
          kind: 'session',
          title: 'Review next assignment',
          startsAt: new Date(Date.now() + 900000).toISOString(),
        });
        await patch(viewer, `${prefix}/items/${session}`, {
          action: 'remind',
          value: true,
        });
        await academics.maintain();
        await academics.maintain();
        const reminder = await pool.query(
          "SELECT 1 FROM public.community_notification WHERE kind='academic_reminder' AND recipient_id=$1 AND conversation_id=$2",
          [viewer.id, room],
        );
        assert.equal(reminder.rowCount, 1);
        const report = await api(viewer, `${c(room)}/reports`, {
          method: 'POST',
          body: {
            kind: 'academic_resource',
            subject: resource,
            category: 'other',
            note: 'Review this fixture',
          },
        });
        assert.ok(report.id);
        await pool.query(
          "SELECT moderation.decide($1,'remove','Retained test')",
          [report.id],
        );
        await api(viewer, path, { status: 404 });
        await put(aya, `groups/${room}/members/${viewer.id}`, {
          action: 'remove',
        });
        await put(viewer, `academic/spaces/${room}/join`, {}, 403);
        await pool.query(
          "SELECT moderation.account($1,true,'Retained test account restriction')",
          [viewer.id],
        );
        await api(viewer, 'academic/capabilities', { status: 401 });
      },
    );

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
