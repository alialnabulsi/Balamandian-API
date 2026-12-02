import { Router, type RequestHandler } from 'express';

import { HttpError } from '../../shared/http-error.js';
import { AuthRateLimiter } from '../auth/auth.middleware.js';
import { demoVisitorHash } from './demo.security.js';
import type { DemoService } from './demo.service.js';

function demoUnavailable() {
  return new HttpError(
    503,
    'DEMO_UNAVAILABLE',
    'The Android demo is currently unavailable.',
  );
}

export function createDemoRouter(
  websiteOrigin: string,
  service?: DemoService,
  limiter = new AuthRateLimiter(
    Date.now,
    'Too many demo requests. Try again later.',
  ),
) {
  const router = Router();
  router.use((request, response, next) => {
    const origin = request.get('Origin');
    response.vary('Origin').set('Referrer-Policy', 'no-referrer');
    if (origin && origin !== websiteOrigin)
      throw new HttpError(
        403,
        'DEMO_ORIGIN_FORBIDDEN',
        'This website is not allowed to request a demo.',
      );
    if (origin)
      response.set({
        'Access-Control-Allow-Origin': websiteOrigin,
        'Access-Control-Expose-Headers': 'Retry-After',
      });
    next();
  });

  router.options(
    ['/reserve', '/reservation', '/download'],
    (_request, response) => {
      response
        .set({
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization',
        })
        .status(204)
        .end();
    },
  );

  router.use(limiter.middleware('demo-ip', 900, 60_000));

  function route(
    action: (service: DemoService, visitor: Buffer) => Promise<object>,
  ): RequestHandler {
    return async (request, response) => {
      if (!service) throw demoUnavailable();
      const match = /^Bearer demo_([a-f0-9]{64})$/.exec(
        request.get('Authorization') ?? '',
      );
      if (!match?.[1])
        throw new HttpError(
          401,
          'DEMO_VISITOR_REQUIRED',
          'A valid demo visitor token is required.',
        );
      try {
        response.json({
          data: await action(service, demoVisitorHash(match[1])),
        });
      } catch (error) {
        if (error instanceof HttpError) throw error;
        console.error('Demo reservation request failed.');
        throw demoUnavailable();
      }
    };
  }

  router.post(
    '/reserve',
    limiter.middleware('demo-reserve-ip', 60, 60_000),
    route((demo, visitor) => demo.reserve(visitor)),
  );
  router.get(
    '/reservation',
    route((demo, visitor) => demo.status(visitor)),
  );
  router.get(
    '/download',
    limiter.middleware('demo-download-ip', 100, 60_000),
    route((demo, visitor) => demo.download(visitor)),
  );
  return router;
}
