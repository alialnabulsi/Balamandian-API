import { Router, type ErrorRequestHandler } from 'express';
import { HttpError } from '../../shared/http-error.js';
import { GuideController } from './guide.controller.js';
import type { GuideService } from './guide.service.js';
import { guideRequestShape } from './guide.validators.js';

// Session authentication belongs to createApp's existing knowledge.guide mount.
export function createGuideRouter(service: GuideService) {
  const router = Router();
  const controller = new GuideController(service);
  router.use(guideRequestShape);
  router.get('/sections', controller.roots);
  router.get('/sections/:sectionId', controller.section);
  router.get('/articles/:articleId', controller.article);
  router.get('/search', controller.search);
  router.get('/bookmarks', controller.bookmarks);
  router.put('/bookmarks/:articleId', controller.saveBookmark);
  router.delete('/bookmarks/:articleId', controller.removeBookmark);
  const malformedPath: ErrorRequestHandler = (
    error: unknown,
    _req,
    _res,
    next,
  ) => {
    next(
      error instanceof URIError
        ? new HttpError(400, 'INVALID_REQUEST', 'Invalid Guide request.')
        : error,
    );
  };
  router.use(malformedPath);
  return router;
}
