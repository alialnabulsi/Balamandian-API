import { createTaskRouter } from './modules/tasks/tasks.routes.js';
import type { TaskService } from './modules/tasks/tasks.service.js';
import { createNotesRouter } from './modules/notes/notes.routes.js';
import type { NotesService } from './modules/notes/notes.service.js';
import { createLostFoundRouter } from './modules/lost-found/lost-found.routes.js';
import type { LostFoundService } from './modules/lost-found/lost-found.service.js';
import { createCalendarRouter } from './modules/calendar/calendar.routes.js';
import type { CalendarService } from './modules/calendar/calendar.service.js';
import { createSchedulerRouter } from './modules/scheduler/scheduler.routes.js';
import type { SchedulerService } from './modules/scheduler/scheduler.service.js';
import express, { type ErrorRequestHandler, type Router } from 'express';

import { sessionAuthentication } from './modules/auth/auth.middleware.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import type { AuthService } from './modules/auth/auth.service.js';
import { createMarketplaceRouter } from './modules/marketplace/marketplace.routes.js';
import type { MarketplaceService } from './modules/marketplace/marketplace.service.js';
import { HttpError } from './shared/http-error.js';
import { createProfileRouter } from './modules/profile/profile.routes.js';
import {
  createCommunityRouter,
  type CommunityServices,
} from './modules/community/community.routes.js';
import type { ProfileService } from './modules/profile/profile.service.js';
import {
  createMessagingRouter,
  type MessagingServices,
} from './modules/messaging/messaging.routes.js';

const errorHandler: ErrorRequestHandler = (
  error: unknown,
  _request,
  response,
  next,
) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  if (error instanceof HttpError) {
    if (error.retryAfterSeconds)
      response.set('Retry-After', String(error.retryAfterSeconds));
    if (error.status === 401) response.set('WWW-Authenticate', 'Bearer');
    response
      .status(error.status)
      .json({ error: { code: error.code, message: error.message } });
    return;
  }

  if (typeof error === 'object' && error !== null && 'type' in error) {
    const failures: Record<
      string,
      { status: number; code: string; message: string }
    > = {
      'entity.too.large': {
        status: 413,
        code: 'REQUEST_TOO_LARGE',
        message: 'Request body is too large.',
      },
      'entity.parse.failed': {
        status: 400,
        code: 'INVALID_JSON',
        message: 'Request body must be valid JSON.',
      },
      'encoding.unsupported': {
        status: 415,
        code: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Compressed request bodies are not supported.',
      },
      'charset.unsupported': {
        status: 415,
        code: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Use UTF-8 JSON.',
      },
      'request.aborted': {
        status: 400,
        code: 'INVALID_REQUEST',
        message: 'Request body was incomplete.',
      },
      'request.size.invalid': {
        status: 400,
        code: 'INVALID_REQUEST',
        message: 'Request body was incomplete.',
      },
    };
    const failure =
      typeof error.type === 'string' ? failures[error.type] : undefined;
    if (failure) {
      response
        .status(failure.status)
        .json({ error: { code: failure.code, message: failure.message } });
      return;
    }
  }

  console.error('Unhandled HTTP request error.');

  response.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' },
  });
};

export function createApp(
  authService: AuthService,
  marketplaceService: MarketplaceService,
  profileService?: ProfileService,
  community?: CommunityServices,
  messaging?: MessagingServices,
  tools?: {
    tasks?: TaskService;
    notes?: NotesService;
    lostFound?: LostFoundService;
    calendar?: CalendarService;
    scheduler?: SchedulerService;
  },
  knowledge?: { guide?: Router; ai?: Router },
  operations?: {
    trustProxy: false | 1;
    ready: () => Promise<boolean>;
  },
  demo?: Router,
) {
  const app = express();

  app.set('trust proxy', operations?.trustProxy ?? false);
  app.disable('x-powered-by');
  app.disable('etag');
  app.use((_request, response, next) => {
    response.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    next();
  });

  app.get('/health', (_request, response) => {
    response.json({ status: 'ok' });
  });
  if (operations)
    app.get('/ready', async (_request, response) => {
      const ready = await operations.ready();
      response.status(ready ? 200 : 503).json({
        status: ready ? 'ok' : 'unavailable',
      });
    });

  if (tools?.tasks)
    app.use('/api/v1/tasks', createTaskRouter(tools.tasks, authService));
  if (tools?.notes)
    app.use('/api/v1/notes', createNotesRouter(tools.notes, authService));
  if (tools?.lostFound)
    app.use(
      '/api/v1/lost-found',
      createLostFoundRouter(tools.lostFound, authService),
    );
  if (tools?.calendar)
    app.use(
      '/api/v1/calendar',
      createCalendarRouter(tools.calendar, authService),
    );
  if (tools?.scheduler)
    app.use(
      '/api/v1/scheduler',
      createSchedulerRouter(tools.scheduler, authService),
    );
  if (knowledge?.guide)
    app.use(
      '/api/v1/guide',
      sessionAuthentication(authService),
      knowledge.guide,
    );
  if (knowledge?.ai)
    app.use('/api/v1/ai', sessionAuthentication(authService), knowledge.ai);
  app.use('/api/v1/auth', createAuthRouter(authService));
  if (demo) app.use('/api/v1/demo', demo);
  if (community)
    app.use('/api/v1/community', createCommunityRouter(community, authService));
  if (messaging)
    app.use('/api/v1/messaging', createMessagingRouter(messaging, authService));
  if (profileService)
    app.use('/api/v1', createProfileRouter(profileService, authService));
  app.use(
    '/api/marketplace',
    createMarketplaceRouter(marketplaceService, authService),
  );

  app.use((_request, response) => {
    response.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Route not found.' },
    });
  });

  app.use(errorHandler);

  return app;
}
