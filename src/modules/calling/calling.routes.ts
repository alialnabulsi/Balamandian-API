import { createHmac } from 'node:crypto';
import { Router, json, type Response } from 'express';
import type { AuthService } from '../auth/auth.service.js';
import { authenticatedSession } from '../auth/auth.middleware.js';
import { body, invalid, text, uuid } from '../community/community.shared.js';
import type { CommunityNotifications } from '../community/community.notifications.js';
import {
  identifiers,
  selected,
  sequence,
} from '../messaging/messaging.policy.js';
import { jsonType, ProfileRateLimiter } from '../profile/profile.middleware.js';
import type { CallingRepository } from './calling.repository.js';

export function callingIce(env = process.env) {
  const urls = (env.VOICE_ICE_URLS ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  if (
    urls.length > 8 ||
    urls.some(
      (v) =>
        !/^(stun|stuns|turn|turns):[\w.\-:[\]]+(?:\?transport=(udp|tcp))?$/.test(
          v,
        ),
    )
  )
    throw new Error('VOICE_ICE_URLS must contain valid STUN or TURN URLs.');
  const stun = urls.filter((v) => v.startsWith('stun'));
  const turn = urls.filter((v) => v.startsWith('turn'));
  const secret = env.VOICE_TURN_SECRET;
  if (turn.length && (!secret || Buffer.byteLength(secret) < 32))
    throw new Error(
      'Configure a private VOICE_TURN_SECRET of at least 32 bytes.',
    );
  return (viewer: string) => {
    const username = `${Math.floor(Date.now() / 1000) + 600}:${viewer}`;
    return [
      ...(stun.length ? [{ urls: stun }] : []),
      ...(turn.length
        ? [
            {
              urls: turn,
              username,
              credential: createHmac('sha1', secret!)
                .update(username)
                .digest('base64'),
            },
          ]
        : []),
    ];
  };
}

const parser = [
  jsonType,
  json({ limit: '20kb', strict: true, inflate: false }),
];
const optUuid = (v: unknown) => (v == null ? null : uuid(v));
const actor = (res: Response) => {
  const session = authenticatedSession(res.locals);
  return { user: session.user.id, session: session.sessionId };
};

function audioPayload(kind: 'offer' | 'answer' | 'candidate', value: unknown) {
  if (kind === 'candidate') {
    const v = body(value, ['candidate', 'mid', 'line']);
    const candidate = text(v.candidate, 1500, 10);
    if (
      !candidate.startsWith('candidate:') ||
      /[\r\n]/.test(candidate) ||
      v.line !== 0
    )
      invalid('Invalid audio ICE candidate.');
    return { candidate, mid: v.mid == null ? null : text(v.mid, 32), line: 0 };
  }
  const v = body(value, ['sdp']);
  const sdp = v.sdp;
  if (
    typeof sdp !== 'string' ||
    sdp.length < 16 ||
    sdp.length > 12000 ||
    /[\p{Cc}&&[^\r\n\t]]/v.test(sdp)
  )
    invalid('Invalid audio description.');
  const streams = sdp.split(/\r?\n/).filter((line) => line.startsWith('m='));
  if (
    streams.length !== 1 ||
    !streams[0]?.startsWith('m=audio ') ||
    !/^a=fingerprint:sha-256 /m.test(sdp)
  )
    invalid('Only encrypted audio negotiation is supported.');
  // JSON preserves the original CRLF-terminated SDP expected by libwebrtc.
  return { sdp };
}

export type CallingServices = {
  repository: CallingRepository;
  ice: ReturnType<typeof callingIce>;
};

export function createCallingRouter(
  { repository: repo, ice }: CallingServices,
  signals: CommunityNotifications,
  auth: AuthService,
) {
  const router = Router();
  const control = new ProfileRateLimiter(50, 60_000).middleware();
  const signalLimit = new ProfileRateLimiter(200, 60_000).middleware();
  router.get('/sync', async (req, res) => {
    const viewer = actor(res);
    const known = optUuid(req.query.call);
    const cursor = sequence(req.query.after ?? '0');
    const revision = req.query.revision ?? '';
    if (
      typeof revision !== 'string' ||
      !/^(?:[a-f0-9]{32}|empty)?$/.test(revision)
    )
      invalid();
    if (known) await repo.heartbeat(viewer);
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const result = await signals.waitForChange(
      viewer.user,
      revision,
      controller.signal,
      () => repo.snapshot(viewer, known, cursor),
      known ? 4000 : 10000,
    );
    if (controller.signal.aborted) return;
    await auth.authenticate(req.headers.authorization!.slice(7));
    res.set('Cache-Control', 'no-store').json({ data: result });
  });
  router.get('/history/:thread', async (req, res) => {
    res.json({
      data: await repo.history(
        actor(res).user,
        uuid(req.params.thread),
        optUuid(req.query.before),
      ),
    });
  });
  router.put('/start/:thread/:id', control, ...parser, async (req, res) => {
    const v = body(req.body, ['invite']);
    const viewer = actor(res);
    res.json({
      data: await repo.start(
        viewer,
        uuid(req.params.thread),
        uuid(req.params.id),
        identifiers(v.invite ?? [], 3),
      ),
    });
  });
  router.put('/:id/state', control, ...parser, async (req, res) => {
    const v = body(req.body, ['action', 'invite']);
    res.json({
      data: await repo.action(
        actor(res),
        uuid(req.params.id),
        selected(v.action, [
          'join',
          'decline',
          'leave',
          'restart',
          'connected',
          'fail',
          'invite',
        ]),
        identifiers(v.invite ?? [], 3),
      ),
    });
  });
  router.get('/:id/ice', async (req, res) => {
    const viewer = actor(res);
    const id = uuid(req.params.id);
    const { call } = await repo.snapshot(viewer, id, '0');
    if (call?.id !== id || call.state !== 'joined' || call.endedAt)
      invalid('Join the active call first.');
    res
      .set('Cache-Control', 'no-store')
      .json({ data: { servers: ice(viewer.user) } });
  });
  router.put(
    '/:id/signals/:operation',
    signalLimit,
    ...parser,
    async (req, res) => {
      const v = body(req.body, [
        'to',
        'fromEpoch',
        'toEpoch',
        'kind',
        'payload',
      ]);
      const kind = selected(v.kind, ['offer', 'answer', 'candidate']);
      res.json({
        data: await repo.signal(
          actor(res),
          uuid(req.params.id),
          uuid(req.params.operation),
          {
            to: uuid(v.to),
            fromEpoch: uuid(v.fromEpoch),
            toEpoch: uuid(v.toEpoch),
            kind,
            payload: audioPayload(kind, v.payload),
          },
        ),
      });
    },
  );
  return router;
}
