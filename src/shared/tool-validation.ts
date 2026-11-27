import { HttpError } from './http-error.js';
export { taskId as uuid } from '../modules/tasks/tasks.validators.js';
export function invalid(message = 'Invalid request fields.'): never {
  throw new HttpError(400, 'VALIDATION_ERROR', message);
}
export function fields(value: unknown, allowed: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const f = value as Record<string, unknown>;
  if (Object.keys(f).some((k) => !allowed.includes(k))) invalid();
  return f;
}
export function text(
  value: unknown,
  max: number,
  required = false,
): string | null {
  if (value === undefined || value === null) {
    if (required) invalid();
    return null;
  }
  if (
    typeof value !== 'string' ||
    !value.isWellFormed() ||
    Array.from(value).length > max ||
    /[\p{Cc}&&[^\n]]/v.test(value)
  )
    invalid();
  if (required && /[\p{Cc}\u2028\u2029]/u.test(value)) invalid();
  const s = value.trim();
  if (required && !s) invalid();
  return s || null;
}
export function requestKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{32}$/.test(value)) invalid();
  return value;
}
export function missing(): never {
  throw new HttpError(404, 'RECORD_NOT_FOUND', 'This record is unavailable.');
}
export function conflict(
  message = 'The record changed. Reload before retrying.',
): never {
  throw new HttpError(409, 'CONFLICT', message);
}
