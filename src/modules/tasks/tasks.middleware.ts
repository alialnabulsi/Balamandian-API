import type { RequestHandler } from 'express';
import { authenticatedSession } from '../auth/auth.middleware.js';
import { HttpError } from '../../shared/http-error.js';

export class TaskRateLimiter {
  private readonly buckets = new Map<
    string,
    { count: number; expires: number }
  >();
  constructor(private readonly now: () => number = Date.now) {}

  middleware(): RequestHandler {
    return (_req, res, next) => {
      const now = this.now();
      if (this.buckets.size >= 10000) {
        for (const [key, bucket] of this.buckets) {
          if (bucket.expires <= now) this.buckets.delete(key);
        }
      }
      const id = authenticatedSession(res.locals).user.id;
      let bucket = this.buckets.get(id);
      if (!bucket || bucket.expires <= now) {
        if (!bucket && this.buckets.size >= 10000) this.limited(60);
        bucket = { count: 0, expires: now + 900000 };
        this.buckets.set(id, bucket);
      }
      if (bucket.count >= 60)
        this.limited(Math.ceil((bucket.expires - now) / 1000));
      bucket.count++;
      next();
    };
  }

  private limited(seconds: number): never {
    throw new HttpError(
      429,
      'RATE_LIMITED',
      'Too many task changes. Try again later.',
      Math.max(1, seconds),
    );
  }
}

export const jsonType: RequestHandler = (req, _res, next) => {
  if (
    !req.is('application/json') ||
    (req.headers['content-encoding'] !== undefined &&
      req.headers['content-encoding'].toLowerCase() !== 'identity')
  ) {
    throw new HttpError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Use uncompressed application/json.',
    );
  }
  next();
};

export const noBody: RequestHandler = (req, _res, next) => {
  if (
    req.headers['transfer-encoding'] !== undefined ||
    (req.headers['content-length'] !== undefined &&
      req.headers['content-length'] !== '0')
  ) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'This task request does not accept a body.',
    );
  }
  next();
};
