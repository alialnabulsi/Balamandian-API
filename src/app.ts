import type { SchedulerService } from './modules/scheduler/scheduler.service.js';
import { createSchedulerRouter } from './modules/scheduler/scheduler.routes.js';
import type { CalendarService } from './modules/calendar/calendar.service.js';
import { createCalendarRouter } from './modules/calendar/calendar.routes.js';
import express, { type ErrorRequestHandler } from 'express';

import { createAuthRouter } from './modules/auth/auth.routes.js';
import type { AuthService } from './modules/auth/auth.service.js';
import { createMarketplaceRouter } from './modules/marketplace/marketplace.routes.js';
import type { MarketplaceService } from './modules/marketplace/marketplace.service.js';
import { HttpError } from './shared/http-error.js';
import { createProfileRouter } from './modules/profile/profile.routes.js';
import type { ProfileService } from './modules/profile/profile.service.js';
import { createTaskRouter } from './modules/tasks/tasks.routes.js';
import type { TaskService } from './modules/tasks/tasks.service.js';
import type { NotesService } from './modules/notes/notes.service.js';
import { createNotesRouter } from './modules/notes/notes.routes.js';

import type { LostFoundService } from './modules/lost-found/lost-found.service.js';
import { createLostFoundRouter } from './modules/lost-found/lost-found.routes.js';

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
  taskService?: TaskService,
  notesService?: NotesService,
  lostFoundService?: LostFoundService,
  calendarService?: CalendarService,
  schedulerService?: SchedulerService,
) {
  const app = express();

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

  if (lostFoundService)
    app.use(
      '/api/v1/lost-found',
      createLostFoundRouter(lostFoundService, authService),
    );
  if (calendarService)
    app.use(
      '/api/v1/calendar',
      createCalendarRouter(calendarService, authService),
    );
  if (schedulerService)
    app.use(
      '/api/v1/scheduler',
      createSchedulerRouter(schedulerService, authService),
    );
  app.use('/api/v1/auth', createAuthRouter(authService));
  if (notesService)
    app.use('/api/v1/notes', createNotesRouter(notesService, authService));
  if (taskService)
    app.use('/api/v1/tasks', createTaskRouter(taskService, authService));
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
