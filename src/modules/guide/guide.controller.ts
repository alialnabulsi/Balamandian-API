import type { RequestHandler } from 'express';
import { authenticatedSession } from '../auth/auth.middleware.js';
import type { GuideService } from './guide.service.js';
import {
  guideId,
  guideLocale,
  guideQuery,
  guideSearchQuery,
} from './guide.validators.js';

export class GuideController {
  constructor(private readonly service: GuideService) {}
  roots: RequestHandler = async (req, res) => {
    const query = guideQuery(req.query, ['locale']);
    res.json({ data: await this.service.roots(guideLocale(query.locale)) });
  };
  section: RequestHandler = async (req, res) => {
    const query = guideQuery(req.query, ['locale', 'articleCursor']);
    res.json({
      data: await this.service.section(
        authenticatedSession(res.locals).user.id,
        guideId(req.params.sectionId),
        guideLocale(query.locale),
        query.articleCursor,
      ),
    });
  };
  article: RequestHandler = async (req, res) => {
    guideQuery(req.query, []);
    res.json({
      data: await this.service.article(guideId(req.params.articleId)),
    });
  };
  search: RequestHandler = async (req, res) => {
    const query = guideQuery(req.query, ['q', 'locale', 'cursor']);
    res.json({
      data: await this.service.search(
        authenticatedSession(res.locals).user.id,
        guideSearchQuery(query.q),
        guideLocale(query.locale),
        query.cursor,
      ),
    });
  };
  bookmarks: RequestHandler = async (req, res) => {
    const query = guideQuery(req.query, ['cursor']);
    res.json({
      data: await this.service.bookmarks(
        authenticatedSession(res.locals).user.id,
        query.cursor,
      ),
    });
  };
  saveBookmark: RequestHandler = async (req, res) => {
    guideQuery(req.query, []);
    await this.service.saveBookmark(
      authenticatedSession(res.locals).user.id,
      guideId(req.params.articleId),
    );
    res.status(204).end();
  };
  removeBookmark: RequestHandler = async (req, res) => {
    guideQuery(req.query, []);
    await this.service.removeBookmark(
      authenticatedSession(res.locals).user.id,
      guideId(req.params.articleId),
    );
    res.status(204).end();
  };
}
