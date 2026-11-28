import type { RequestHandler } from 'express';
import { HttpError } from '../../shared/http-error.js';
import type { GuideLocale } from './guide.types.js';

export function invalidGuideRequest(): never {
  throw new HttpError(400, 'INVALID_REQUEST', 'Invalid Guide request.');
}
export function guideId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
  )
    invalidGuideRequest();
  return value.toLowerCase();
}
export function guideQuery(
  value: unknown,
  allowed: string[],
): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    invalidGuideRequest();
  const result: Record<string, string> = {};
  for (const [key, field] of Object.entries(value)) {
    if (!allowed.includes(key) || typeof field !== 'string')
      invalidGuideRequest();
    result[key] = field;
  }
  return result;
}
export function guideLocale(value: string | undefined): GuideLocale {
  if (value === undefined) return 'en';
  if (value !== 'en' && value !== 'ar') invalidGuideRequest();
  return value;
}
export function guideSearchQuery(value: string | undefined): string {
  if (
    !value ||
    !value.isWellFormed() ||
    /\p{Cc}/u.test(value) ||
    Array.from(value).length > 500
  )
    invalidGuideRequest();
  const q = value.trim();
  if (!q) invalidGuideRequest();
  return q;
}
export const guideRequestShape: RequestHandler = (req, _res, next) => {
  if (
    req.headers['transfer-encoding'] !== undefined ||
    (req.headers['content-length'] !== undefined &&
      req.headers['content-length'] !== '0')
  )
    invalidGuideRequest();
  try {
    decodeURIComponent(req.url);
  } catch {
    invalidGuideRequest();
  }
  next();
};
