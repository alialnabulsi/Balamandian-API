import { json, raw, Router, type Response } from 'express';
import type { AuthService } from '../auth/auth.service.js';
import {
  authenticatedSession,
  sessionAuthentication,
} from '../auth/auth.middleware.js';
import {
  ProfileRateLimiter,
  avatarType,
  jsonType,
} from '../profile/profile.middleware.js';
import { HttpError } from '../../shared/http-error.js';
import { body, invalid, missing, text, uuid } from './community.shared.js';
import {
  maxUpload,
  mediaTypes,
  type CommunityMedia,
} from './community.media.js';
import type { CommunityRepository } from './community.repository.js';
import {
  defaults,
  type CommunitySocial,
  type Preferences,
} from './community.social.js';
import type { CommunityNotifications } from './community.notifications.js';

export interface CommunityServices {
  repository: CommunityRepository;
  media: CommunityMedia;
  social: CommunitySocial;
  notifications: CommunityNotifications;
}

const actor = (res: Response) => authenticatedSession(res.locals).user.id;
const send = (res: Response, data: unknown) => res.json({ data });
const before = (value: unknown) => (value === undefined ? null : uuid(value));
const boolean = (value: unknown) => {
  if (typeof value !== 'boolean') invalid();
  return value;
};
const payload = [
  jsonType,
  json({ limit: '12kb', strict: true, inflate: false }),
];

export function createCommunityRouter(
  { repository: repo, media, social, notifications }: CommunityServices,
  auth: AuthService,
) {
  const router = Router();
  const mutation = new ProfileRateLimiter(100, 60_000).middleware();
  const upload = new ProfileRateLimiter(24, 60_000).middleware();
  const seen = new ProfileRateLimiter(90, 60_000).middleware();
  router.use(
    sessionAuthentication(auth),
    new ProfileRateLimiter(420, 60_000).middleware(),
  );

  router.get('/feed', async (req, res) => {
    const { mode = 'for-you', cursor } = req.query;
    if (mode === 'for-you') {
      if (
        cursor !== undefined &&
        (typeof cursor !== 'string' || cursor.length > 45)
      )
        invalid();
      send(res, await repo.feed.personalized(actor(res), cursor));
    } else if (mode === 'following')
      send(res, await repo.feed.list(actor(res), mode, before(cursor), null));
    else invalid();
  });
  for (const mode of ['saved', 'archive', 'profile'] as const) {
    router.get(
      mode === 'profile' ? '/profiles/:id/posts' : `/${mode}`,
      async (req, res) => {
        send(
          res,
          await repo.feed.list(
            actor(res),
            mode,
            before(req.query.cursor),
            mode === 'profile'
              ? uuid('id' in req.params ? req.params.id : null)
              : null,
          ),
        );
      },
    );
  }
  router.get('/stories', async (_req, res) => {
    send(res, await repo.feed.stories(actor(res)));
  });
  router.get('/profiles/:id/stories', async (req, res) => {
    send(res, await repo.feed.stories(actor(res), uuid(req.params.id)));
  });
  router.get('/entries/:id', async (req, res) => {
    const result = await repo.feed.detail(actor(res), uuid(req.params.id));
    if (!result) missing();
    send(res, result);
  });
  for (const method of ['put', 'patch'] as const)
    router[method]('/entries/:id', mutation, ...payload, async (req, res) => {
      const input = body(req.body, ['kind', 'caption', 'media']);
      const { kind } = input;
      if (kind !== 'post' && kind !== 'story') invalid();
      const caption = text(input.caption, kind === 'story' ? 160 : 2200);
      if (
        !Array.isArray(input.media) ||
        !input.media.length ||
        input.media.length > (kind === 'story' ? 1 : 6)
      )
        invalid(
          'Choose one to six images for a post or one image for a story.',
        );
      const ids = input.media.map(uuid);
      if (new Set(ids).size !== ids.length) invalid();
      send(
        res,
        await repo.publish(
          actor(res),
          uuid(req.params.id),
          kind,
          caption,
          ids,
          method === 'patch',
        ),
      );
    });
  router.delete('/entries/:id', mutation, async (req, res) => {
    send(res, await repo.lifecycle(actor(res), uuid(req.params.id), 'delete'));
  });
  router.put('/entries/:id/archive', mutation, async (req, res) => {
    send(res, await repo.lifecycle(actor(res), uuid(req.params.id), 'archive'));
  });
  router.delete('/entries/:id/archive', mutation, async (req, res) => {
    send(res, await repo.lifecycle(actor(res), uuid(req.params.id), 'restore'));
  });
  for (const action of ['like', 'save', 'seen', 'hide'] as const) {
    router.put(
      `/entries/:id/${action}`,
      action === 'seen' ? seen : mutation,
      async (req, res) => {
        send(
          res,
          await repo.interact(actor(res), uuid(req.params.id), action, true),
        );
      },
    );
    if (action !== 'seen')
      router.delete(`/entries/:id/${action}`, mutation, async (req, res) => {
        send(
          res,
          await repo.interact(actor(res), uuid(req.params.id), action, false),
        );
      });
  }
  router.get('/stories/:id/viewers', async (req, res) => {
    send(
      res,
      await repo.viewers(
        actor(res),
        uuid(req.params.id),
        before(req.query.cursor),
      ),
    );
  });

  router.get('/entries/:id/comments', async (req, res) => {
    send(
      res,
      await repo.comments(
        actor(res),
        uuid(req.params.id),
        before(req.query.parent),
        before(req.query.cursor),
      ),
    );
  });
  router.put(
    '/entries/:id/comments/:commentId',
    mutation,
    ...payload,
    async (req, res) => {
      const input = body(req.body, ['text', 'parentId']);
      send(
        res,
        await repo.addComment(
          actor(res),
          uuid(req.params.id),
          uuid(req.params.commentId),
          text(input.text, 1000, 1),
          input.parentId == null ? null : uuid(input.parentId),
        ),
      );
    },
  );
  router.delete(
    '/entries/:id/comments/:commentId',
    mutation,
    async (req, res) => {
      send(
        res,
        await repo.commentAction(
          actor(res),
          uuid(req.params.id),
          uuid(req.params.commentId),
          'delete',
        ),
      );
    },
  );
  for (const method of ['put', 'delete'] as const)
    router[method](
      '/entries/:id/comments/:commentId/like',
      mutation,
      async (req, res) => {
        send(
          res,
          await repo.commentAction(
            actor(res),
            uuid(req.params.id),
            uuid(req.params.commentId),
            method === 'put' ? 'like' : 'unlike',
          ),
        );
      },
    );

  router.post(
    '/media',
    upload,
    avatarType,
    raw({ type: mediaTypes, limit: maxUpload, inflate: false }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body) || !req.body.length)
        invalid('Choose an image to upload.');
      send(
        res,
        await media.upload(
          actor(res),
          req.body,
          String(req.headers['content-type']).split(';')[0]!.toLowerCase(),
        ),
      );
    },
  );
  router.get('/media/:id', async (req, res) => {
    const bytes = await media.read(
      actor(res),
      uuid(req.params.id),
      req.query.size !== 'full',
    );
    res.type('image/webp').send(bytes);
  });
  router.delete('/media/:id', mutation, async (req, res) => {
    await media.discard(actor(res), uuid(req.params.id));
    send(res, { ok: true });
  });

  router.get('/settings', async (_req, res) => {
    send(res, await social.preferences(actor(res)));
  });
  router.patch('/settings', mutation, ...payload, async (req, res) => {
    const input = body(req.body, Object.keys(defaults));
    const patch: Partial<Preferences> = {};
    for (const [key, value] of Object.entries(input)) {
      if (key === 'storyAudience') {
        if (value !== 'members' && value !== 'followers') invalid();
        patch.storyAudience = value;
      } else
        patch[key as Exclude<keyof Preferences, 'storyAudience'>] =
          boolean(value);
    }
    send(res, await social.settings(actor(res), patch));
  });
  router.get('/relationships/:id', async (req, res) => {
    send(res, await social.relation(actor(res), uuid(req.params.id)));
  });
  router.put('/relationships/:id/block', mutation, async (req, res) => {
    send(
      res,
      await social.safety(
        actor(res),
        uuid(req.params.id),
        'block',
        false,
        false,
      ),
    );
  });
  router.delete('/relationships/:id/block', mutation, async (req, res) => {
    send(
      res,
      await social.safety(
        actor(res),
        uuid(req.params.id),
        'unblock',
        false,
        false,
      ),
    );
  });
  router.put(
    '/relationships/:id/mute',
    mutation,
    ...payload,
    async (req, res) => {
      const input = body(req.body, ['posts', 'stories']);
      send(
        res,
        await social.safety(
          actor(res),
          uuid(req.params.id),
          'mute',
          boolean(input.posts),
          boolean(input.stories),
        ),
      );
    },
  );
  for (const kind of ['requests', 'blocked', 'muted'] as const)
    router.get(`/${kind}`, async (req, res) => {
      send(
        res,
        await social.relationships(actor(res), kind, before(req.query.cursor)),
      );
    });
  router.put('/requests/:id', mutation, ...payload, async (req, res) => {
    const input = body(req.body, ['accept']);
    send(
      res,
      await social.resolve(
        actor(res),
        uuid(req.params.id),
        boolean(input.accept),
      ),
    );
  });
  router.post('/reports', mutation, ...payload, async (req, res) => {
    const input = body(req.body, ['kind', 'id', 'category', 'explanation']);
    const { kind, category } = input;
    if (
      kind !== 'post' &&
      kind !== 'story' &&
      kind !== 'comment' &&
      kind !== 'profile'
    )
      invalid();
    if (
      category !== 'harassment' &&
      category !== 'spam' &&
      category !== 'unsafe' &&
      category !== 'privacy' &&
      category !== 'other'
    )
      invalid();
    send(
      res,
      await repo.report(
        actor(res),
        kind,
        uuid(input.id),
        category,
        text(input.explanation ?? '', 500),
      ),
    );
  });

  router.get('/notifications', async (req, res) => {
    send(res, await notifications.inbox(actor(res), before(req.query.cursor)));
  });
  router.get('/notifications/sync', async (req, res) => {
    const { revision } = req.query;
    if (typeof revision !== 'string' || !/^[a-f0-9]{32}$/.test(revision))
      invalid();
    const signal = new AbortController();
    res.once('close', () => signal.abort());
    const result = await notifications.sync(
      actor(res),
      revision,
      signal.signal,
    );
    if (signal.signal.aborted) return;
    const token = req.headers.authorization?.slice(7);
    if (!token)
      throw new HttpError(401, 'UNAUTHENTICATED', 'Your session has expired.');
    await auth.authenticate(token);
    send(res, result);
  });
  router.put('/notifications/read-all', mutation, async (_req, res) => {
    send(res, await notifications.read(actor(res), null));
  });
  router.put('/notifications/:id/read', mutation, async (req, res) => {
    send(res, await notifications.read(actor(res), uuid(req.params.id)));
  });
  return router;
}
