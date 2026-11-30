import type { Request, Response } from 'express';

import { authenticatedSession } from '../auth/auth.middleware.js';
import type { MarketplaceService } from './marketplace.service.js';
import * as validators from './marketplace.validators.js';

export class MarketplaceController {
  constructor(private readonly service: MarketplaceService) {}

  categories = async (request: Request, response: Response) => {
    validators.emptyQuery(request.query);
    response.json({ data: await this.service.categories() });
  };

  places = async (request: Request, response: Response) => {
    const session = authenticatedSession(response.locals);
    response.json({
      data: await this.service.places(
        session.user.id,
        validators.places(request.query),
        session.sessionId,
      ),
    });
  };

  place = async (request: Request, response: Response) => {
    validators.emptyQuery(request.query);
    const session = authenticatedSession(response.locals);
    response.json({
      data: await this.service.place(
        session.user.id,
        validators.placeId(request.params.placeId),
        session.sessionId,
      ),
    });
  };

  posts = async (request: Request, response: Response) => {
    const session = authenticatedSession(response.locals);
    response.json({
      data: await this.service.posts(
        session.user.id,
        validators.posts(request.query),
        session.sessionId,
      ),
    });
  };

  favorite(value: boolean) {
    return async (request: Request, response: Response) => {
      validators.emptyQuery(request.query);
      response.json({
        data: await this.service.favorite(
          authenticatedSession(response.locals).user.id,
          validators.placeId(request.params.placeId),
          value,
        ),
      });
    };
  }

  rating(remove: boolean) {
    return async (request: Request, response: Response) => {
      validators.emptyQuery(request.query);
      response.json({
        data: await this.service.rating(
          authenticatedSession(response.locals).user.id,
          validators.placeId(request.params.placeId),
          remove ? null : validators.rating(request.body),
        ),
      });
    };
  }
}
