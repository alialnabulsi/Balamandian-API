import { json, Router } from 'express';

import {
  authenticatedSession,
  sessionAuthentication,
} from '../auth/auth.middleware.js';
import { emptyQuery } from './marketplace.validators.js';
import { ProfileRateLimiter } from '../profile/profile.middleware.js';
import type { AuthService } from '../auth/auth.service.js';
import { MarketplaceController } from './marketplace.controller.js';
import {
  MarketplaceRateLimiter,
  noBody,
  ratingContentType,
} from './marketplace.middleware.js';
import type { MarketplaceService } from './marketplace.service.js';

export function createMarketplaceRouter(
  service: MarketplaceService,
  authService: AuthService,
  limiter = new MarketplaceRateLimiter(),
) {
  const router = Router();
  const controller = new MarketplaceController(service);
  const mutation = limiter.middleware();
  const media = service.media;
  if (media)
    router.get('/media/:id', async (req, res) => {
      res.set('Referrer-Policy', 'no-referrer');
      const bytes = await media.download(req.params.id, req.query);
      res.type('image/webp').send(bytes);
    });
  router.use(sessionAuthentication(authService));
  if (media)
    router.get(
      '/media/:id/refresh',
      new ProfileRateLimiter(120, 60_000).middleware(),
      async (req, res) => {
        emptyQuery(req.query);
        res.json({
          data: await media.refresh(
            req.params.id,
            authenticatedSession(res.locals).sessionId,
          ),
        });
      },
    );
  router.get('/categories', controller.categories);
  router.get('/places', controller.places);
  router.get('/places/:placeId', controller.place);
  router.get('/posts', controller.posts);
  router.put(
    '/places/:placeId/favorite',
    mutation,
    noBody,
    controller.favorite(true),
  );
  router.delete(
    '/places/:placeId/favorite',
    mutation,
    noBody,
    controller.favorite(false),
  );
  router.put(
    '/places/:placeId/rating',
    mutation,
    ratingContentType,
    json({ limit: '8kb', strict: true, inflate: false }),
    controller.rating(false),
  );
  router.delete(
    '/places/:placeId/rating',
    mutation,
    noBody,
    controller.rating(true),
  );
  return router;
}
