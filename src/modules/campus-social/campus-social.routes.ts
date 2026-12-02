import { Router, json, type Response } from 'express';
import { authenticatedSession } from '../auth/auth.middleware.js';
import { body, invalid, text, uuid } from '../community/community.shared.js';
import { identifiers, selected } from '../messaging/messaging.policy.js';
import { jsonType, ProfileRateLimiter } from '../profile/profile.middleware.js';
import {
  campusAudiences,
  campusPlace,
  type CampusSocialRepository,
} from './campus-social.repository.js';

export function createCampusSocialRouter(repository: CampusSocialRepository) {
  const router = Router();
  const mutate = new ProfileRateLimiter(12, 60_000).middleware();
  const updates = new ProfileRateLimiter(12, 60_000).middleware();
  const payload = [
    jsonType,
    json({ limit: '4kb', strict: true, inflate: false }),
  ];
  const user = (res: Response) => authenticatedSession(res.locals).user.id;
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/', async (_req, res) => {
    res.json({ data: await repository.snapshot(user(res)) });
  });
  router.get('/audience', async (req, res) => {
    res.json({
      data: await repository.audience(user(res), text(req.query.q ?? '', 80)),
    });
  });
  router.put('/sharing', mutate, ...payload, async (req, res) => {
    const input = body(req.body, ['audience', 'recipients', 'minutes']);
    const minutes = input.minutes;
    if (minutes !== 15 && minutes !== 60 && minutes !== 480) invalid();
    res.json({
      data: await repository.enable(
        user(res),
        selected(input.audience, campusAudiences),
        identifiers(input.recipients, 30),
        minutes,
      ),
    });
  });
  router.patch('/sharing/:lease', updates, ...payload, async (req, res) => {
    const { placeId } = body(req.body, ['placeId']);
    res.json({
      data: await repository.publish(
        user(res),
        uuid(req.params.lease),
        placeId === null ? null : campusPlace(placeId, true).placeId,
      ),
    });
  });
  router.delete('/sharing', async (_req, res) => {
    res.json({ data: await repository.stop(user(res)) });
  });
  return router;
}
