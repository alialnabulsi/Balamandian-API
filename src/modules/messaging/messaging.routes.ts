import { createHash } from 'node:crypto';
import { Router, json, type Response } from 'express';
import type { AuthService } from '../auth/auth.service.js';
import {
  authenticatedSession,
  sessionAuthentication,
} from '../auth/auth.middleware.js';
import { ProfileRateLimiter, jsonType } from '../profile/profile.middleware.js';
import { body, invalid, text, uuid } from '../community/community.shared.js';
import type { CommunityNotifications } from '../community/community.notifications.js';
import { HttpError } from '../../shared/http-error.js';
import { createCampusSocialRouter } from '../campus-social/campus-social.routes.js';
import {
  campusPlace,
  type CampusSocialRepository,
} from '../campus-social/campus-social.repository.js';
import {
  audiences,
  categories,
  flag,
  identifiers,
  policies,
  reactions,
  restricted,
  sections,
  selected,
  sequence,
} from './messaging.policy.js';
import type { MessagingRepository } from './messaging.repository.js';
import type { MessagingGroups } from './messaging.groups.js';
import type { MessagingPresence } from './messaging.presence.js';
import {
  createCallingRouter,
  type CallingServices,
} from '../calling/calling.routes.js';
import {
  createAcademicRouter,
  type AcademicServices,
} from '../academic/academic.routes.js';

export interface MessagingServices {
  repository: MessagingRepository;
  groups: MessagingGroups;
  presence: MessagingPresence;
  signals: CommunityNotifications;
  academic?: AcademicServices;
  calling?: CallingServices;
  campus?: CampusSocialRepository;
}

const payload = [
  jsonType,
  json({ limit: '24kb', strict: true, inflate: false }),
];
const actor = (res: Response) => authenticatedSession(res.locals).user.id;
const send = (res: Response, data: unknown) => res.json({ data });
const optUuid = (value: unknown) =>
  value === undefined || value === null ? null : uuid(value);
const optText = (value: unknown, max: number) =>
  value === undefined ? '' : text(value, max);
const optional = <T>(value: unknown, convert: (value: unknown) => T) =>
  value === undefined ? undefined : convert(value);
const infoKeys = ['title', 'description', 'image'];

export function createMessagingRouter(
  {
    repository: repo,
    groups,
    presence,
    signals,
    academic,
    calling,
    campus,
  }: MessagingServices,
  auth: AuthService,
) {
  const router = Router();
  const mutation = new ProfileRateLimiter(110, 60_000).middleware();
  const invitations = new ProfileRateLimiter(24, 60_000).middleware();
  const typing = new ProfileRateLimiter(80, 60_000).middleware();
  router.use(
    sessionAuthentication(auth),
    new ProfileRateLimiter(380, 60_000).middleware(),
  );
  if (academic) router.use('/academic', createAcademicRouter(academic));
  if (calling)
    router.use('/calls', createCallingRouter(calling, signals, auth));
  if (campus) router.use('/campus', createCampusSocialRouter(campus));
  router.get('/conversations', async (req, res) => {
    send(
      res,
      await repo.queries.conversations(
        actor(res),
        selected(req.query.mode ?? 'inbox', ['inbox', 'archived', 'requests']),
        optUuid(req.query.cursor),
        optText(req.query.q, 100),
        req.query.kind === undefined
          ? null
          : selected(req.query.kind, ['direct', 'group', 'channel', 'study']),
      ),
    );
  });
  router.get('/conversations/:id', async (req, res) =>
    send(res, await repo.queries.thread(actor(res), uuid(req.params.id))),
  );
  router.get('/conversations/:id/members', async (req, res) =>
    send(res, await repo.queries.members(actor(res), uuid(req.params.id))),
  );
  router.get('/conversations/:id/messages', async (req, res) => {
    send(
      res,
      await repo.queries.messages(
        actor(res),
        uuid(req.params.id),
        req.query.before === undefined ? null : sequence(req.query.before),
        optText(req.query.q, 100),
        req.query.filter === undefined
          ? null
          : selected(req.query.filter, ['images', 'shares', 'links', 'pinned']),
        req.query.anchor === undefined ? null : sequence(req.query.anchor),
        req.query.section === undefined
          ? null
          : selected(req.query.section, sections),
      ),
    );
  });
  router.put('/direct/:peer', invitations, async (req, res) =>
    send(res, await repo.direct(actor(res), uuid(req.params.peer))),
  );
  router.put('/groups/:id', invitations, ...payload, async (req, res) => {
    const input = body(req.body, [...infoKeys, 'members']);
    send(
      res,
      await groups.create(
        actor(res),
        uuid(req.params.id),
        {
          title: text(input.title, 80, 2),
          description: optText(input.description, 420),
          image: optUuid(input.image),
        },
        identifiers(input.members ?? [], 49),
      ),
    );
  });
  router.patch('/groups/:id', mutation, ...payload, async (req, res) => {
    const input = body(req.body, [
      ...infoKeys,
      'sendPolicy',
      'invitePolicy',
      'editPolicy',
      'pinPolicy',
    ]);
    send(
      res,
      await groups.configure(actor(res), uuid(req.params.id), {
        ...('title' in input ? { title: text(input.title, 80, 2) } : {}),
        ...('description' in input
          ? { description: text(input.description, 420) }
          : {}),
        ...('image' in input ? { image: optUuid(input.image) } : {}),
        ...('sendPolicy' in input
          ? { sendPolicy: selected(input.sendPolicy, [...policies, 'locked']) }
          : {}),
        ...('invitePolicy' in input
          ? { invitePolicy: selected(input.invitePolicy, policies) }
          : {}),
        ...('editPolicy' in input
          ? { editPolicy: selected(input.editPolicy, policies) }
          : {}),
        ...('pinPolicy' in input
          ? { pinPolicy: selected(input.pinPolicy, policies) }
          : {}),
      }),
    );
  });
  router.put(
    '/groups/:id/invitations',
    invitations,
    ...payload,
    async (req, res) => {
      const input = body(req.body, ['members']);
      send(
        res,
        await groups.invite(
          actor(res),
          uuid(req.params.id),
          identifiers(input.members, 49),
        ),
      );
    },
  );
  router.put(
    '/groups/:id/invitation',
    mutation,
    ...payload,
    async (req, res) => {
      send(
        res,
        await groups.respond(
          actor(res),
          uuid(req.params.id),
          flag(body(req.body, ['accept']).accept),
        ),
      );
    },
  );
  router.put(
    '/groups/:id/members/:member',
    mutation,
    ...payload,
    async (req, res) => {
      const input = body(req.body, ['action']);
      send(
        res,
        await groups.manage(
          actor(res),
          uuid(req.params.id),
          uuid(req.params.member),
          selected(input.action, [
            'remove',
            'admin',
            'member',
            'transfer',
            'leave',
            'close',
          ]),
        ),
      );
    },
  );
  router.put(
    '/conversations/:id/request',
    mutation,
    ...payload,
    async (req, res) => {
      send(
        res,
        await repo.request(
          actor(res),
          uuid(req.params.id),
          flag(body(req.body, ['accept']).accept),
        ),
      );
    },
  );
  router.patch('/conversations/:id', mutation, ...payload, async (req, res) => {
    const input = body(req.body, [
      'pinned',
      'archived',
      'muted',
      'markedUnread',
    ]);
    const settings = Object.fromEntries(
      Object.entries(input).map(([key, value]) => [key, flag(value)]),
    );
    send(res, await repo.configure(actor(res), uuid(req.params.id), settings));
  });
  router.put('/conversations/:id/ack', ...payload, async (req, res) => {
    const input = body(req.body, ['seq', 'read', 'messages', 'section']);
    send(
      res,
      await repo.acknowledge(
        actor(res),
        uuid(req.params.id),
        sequence(input.seq),
        flag(input.read),
        identifiers(input.messages, 24),
        input.section === undefined
          ? undefined
          : selected(input.section, sections),
      ),
    );
  });
  router.put(
    '/conversations/:id/messages/:message',
    mutation,
    ...payload,
    async (req, res) => {
      const input = body(req.body, [
        'text',
        'images',
        'replyId',
        'referenceId',
        'referenceKind',
        'forwardId',
        'section',
        'campus',
      ]);
      const referenceId = optUuid(input.referenceId);
      if (!referenceId && input.referenceKind != null) invalid();
      let campusCard;
      if (input.campus !== undefined) {
        const card = body(input.campus, ['placeId', 'kind', 'time']);
        const kind = selected(card.kind, ['place', 'meetup']);
        const time = card.time == null ? null : text(card.time, 35, 1);
        if (
          time !== null &&
          (kind !== 'meetup' ||
            !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(time) ||
            !Number.isFinite(Date.parse(time)))
        )
          invalid('Choose a valid meeting time.');
        campusCard = { ...campusPlace(card.placeId), kind, time };
      }
      send(
        res,
        await repo.send(
          actor(res),
          uuid(req.params.id),
          uuid(req.params.message),
          {
            text: optText(input.text, 4000),
            images: identifiers(input.images ?? [], 6),
            replyId: optUuid(input.replyId),
            referenceId,
            referenceKind: referenceId
              ? selected(input.referenceKind, ['post', 'story'])
              : null,
            forwardId: optUuid(input.forwardId),
            ...(campusCard ? { campus: campusCard } : {}),
            ...(input.section === undefined || input.section === 'discussion'
              ? {}
              : { section: selected(input.section, sections) }),
          },
        ),
      );
    },
  );
  router.patch(
    '/conversations/:id/messages/:message/meetup',
    mutation,
    ...payload,
    async (req, res) => {
      send(
        res,
        await repo.respondToMeetup(
          actor(res),
          uuid(req.params.id),
          uuid(req.params.message),
          selected(body(req.body, ['action']).action, [
            'accepted',
            'declined',
            'canceled',
          ]),
        ),
      );
    },
  );
  router.patch(
    '/conversations/:id/messages/:message',
    mutation,
    ...payload,
    async (req, res) => {
      const input = body(req.body, ['action', 'value']);
      const action = selected(input.action, [
        'edit',
        'delete',
        'hide',
        'react',
        'pin',
      ]);
      const value =
        action === 'edit'
          ? text(input.value, 4000, 1)
          : action === 'pin'
            ? flag(input.value)
            : action === 'react' && input.value !== null
              ? selected(input.value, reactions)
              : null;
      send(
        res,
        await repo.messageAction(
          actor(res),
          uuid(req.params.id),
          uuid(req.params.message),
          action,
          value,
        ),
      );
    },
  );
  router.post(
    '/conversations/:id/reports',
    mutationsForReports(),
    ...payload,
    async (req, res) => {
      const input = body(req.body, ['kind', 'subject', 'category', 'note']);
      send(
        res,
        await repo.report(
          actor(res),
          uuid(req.params.id),
          selected(input.kind, [
            'message',
            'group',
            'message_request',
            'group_invitation',
            'channel',
            'study',
            'announcement',
            'academic_item',
            'academic_resource',
          ]),
          optUuid(input.subject),
          selected(input.category, categories),
          optText(input.note, 500),
        ),
      );
    },
  );
  router.get('/settings', async (_req, res) =>
    send(res, await repo.queries.preferences(actor(res))),
  );
  router.patch('/settings', mutation, ...payload, async (req, res) => {
    const input = body(req.body, [
      'messages',
      'invitations',
      'presence',
      'receipts',
      'notifications',
      'calling',
    ]);
    send(
      res,
      await repo.changePrivacy(actor(res), {
        messages: optional(input.messages, (v) => selected(v, audiences)),
        invitations: optional(input.invitations, (v) => selected(v, audiences)),
        presence: optional(input.presence, flag),
        receipts: optional(input.receipts, flag),
        notifications: optional(input.notifications, flag),
        calling: optional(input.calling, (v) =>
          selected(v, ['everyone', 'directs', 'nobody']),
        ),
      }),
    );
  });
  router.put('/presence', typing, ...payload, (req, res) => {
    const session = authenticatedSession(res.locals);
    const visible = flag(body(req.body, ['visible']).visible);
    presence.heartbeat(
      session.sessionId,
      session.user.id,
      session.expiresAt,
      visible,
    );
    send(res, { ok: true });
  });
  router.put(
    '/conversations/:id/typing',
    typing,
    ...payload,
    async (req, res) => {
      const session = authenticatedSession(res.locals);
      const id = uuid(req.params.id);
      const active = flag(body(req.body, ['active']).active);
      const thread = await repo.queries.thread(session.user.id, id);
      const prefs = await repo.queries.preferences(session.user.id);
      if (
        thread.state !== 'active' ||
        thread.requestState !== 'accepted' ||
        (thread.sendPolicy === 'admins' && thread.role === 'member')
      )
        restricted('Typing is unavailable in this conversation.');
      if (
        prefs.presence &&
        presence.typing(session.sessionId, id, session.user.id, active)
      ) {
        const members = await repo.queries.members(session.user.id, id);
        for (const row of members)
          if (row.state === 'active') signals.wake(row.identity.id);
      }
      send(res, { ok: true });
    },
  );
  router.get('/sync', async (req, res) => {
    const session = authenticatedSession(res.locals);
    const viewer = session.user.id;
    const id = optUuid(req.query.thread);
    const version = req.query.revision ?? '';
    if (typeof version !== 'string' || !/^([a-f0-9]{32})?$/.test(version))
      invalid();
    presence.heartbeat(session.sessionId, viewer, session.expiresAt);
    const snapshot = async () => {
      const summary = await repo.queries.summary(viewer);
      if (!id)
        return {
          ...summary,
          version: summary.revision,
          threadVersion: null,
          threadAvailable: true,
          typing: [],
          online: false,
          lastSeen: null,
        };
      try {
        const thread = await repo.queries.thread(viewer, id);
        const prefs = await repo.queries.preferences(viewer);
        const accessible =
          prefs.presence &&
          thread.state === 'active' &&
          thread.requestState === 'accepted'
            ? await repo.queries.presenceMembers(viewer, id)
            : new Set<string>();
        const typers = presence.typingUsers(id, accessible);
        const peer = thread.peer;
        const status =
          peer && accessible.has(peer.id)
            ? presence.status(peer.id)
            : { online: false, lastSeen: null };
        const revision = createHash('md5')
          .update(JSON.stringify([summary.revision, typers, status]))
          .digest('hex');
        return {
          ...summary,
          version: summary.revision,
          threadVersion: thread.version,
          revision,
          threadAvailable: true,
          typing: typers,
          ...status,
        };
      } catch (error) {
        if (!(error instanceof HttpError) || error.status !== 404) throw error;
        return {
          ...summary,
          version: summary.revision,
          threadVersion: null,
          threadAvailable: false,
          typing: [],
          online: false,
          lastSeen: null,
        };
      }
    };
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const current = await signals.waitForChange(
      viewer,
      version,
      controller.signal,
      snapshot,
      id ? 6000 : 12000,
    );
    if (controller.signal.aborted) return;
    await auth.authenticate(req.headers.authorization!.slice(7));
    send(res, current);
  });
  return router;
}

function mutationsForReports() {
  return new ProfileRateLimiter(12, 60_000).middleware();
}
