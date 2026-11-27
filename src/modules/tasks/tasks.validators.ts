import { HttpError } from '../../shared/http-error.js';
import type {
  CreateTask,
  UpdateTask,
  TaskPageOptions,
  TaskStatus,
} from './tasks.types.js';

function invalid(): never {
  throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid task request fields.');
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

export function taskId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
      value,
    )
  )
    invalid();
  return value.toLowerCase();
}

export function query(value: unknown, paginated = false): TaskPageOptions {
  const fields = object(value);
  for (const [key, field] of Object.entries(fields)) {
    if (
      !paginated ||
      !['page', 'limit'].includes(key) ||
      typeof field !== 'string'
    )
      invalid();
  }
  const integer = (value: unknown, fallback: number, maximum: number) => {
    if (value === undefined) return fallback;
    if (
      typeof value !== 'string' ||
      !/^[1-9][0-9]*$/.test(value) ||
      !Number.isSafeInteger(Number(value)) ||
      Number(value) > maximum
    )
      invalid();
    return Number(value);
  };
  return {
    page: integer(fields.page, 1, 1000000),
    limit: integer(fields.limit, 20, 50),
  };
}

function title(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.isWellFormed() ||
    Array.from(value).length > 160 ||
    /[\p{Cc}\u2028\u2029]/u.test(value) ||
    value.trim() === ''
  )
    invalid();
  return value.trim();
}

function details(value: unknown): string | null {
  if (value === null) return null;
  if (
    typeof value !== 'string' ||
    !value.isWellFormed() ||
    Array.from(value).length > 2000 ||
    /[\p{Cc}&&[^\n]]/v.test(value)
  )
    invalid();
  return value.trim() || null;
}

function status(value: unknown): TaskStatus {
  if (value !== 'todo' && value !== 'in_progress' && value !== 'done')
    invalid();
  return value;
}

function fields(value: unknown) {
  const result = object(value);
  if (
    Object.keys(result).some(
      (key) => !['title', 'details', 'status'].includes(key),
    )
  )
    invalid();
  return result;
}

export function create(value: unknown): CreateTask {
  const input = fields(value);
  return {
    title: title(input.title),
    details: Object.hasOwn(input, 'details') ? details(input.details) : null,
    status: Object.hasOwn(input, 'status') ? status(input.status) : 'todo',
  };
}

export function update(value: unknown): UpdateTask {
  const input = fields(value);
  if (Object.keys(input).length === 0) invalid();
  return {
    ...(Object.hasOwn(input, 'title') ? { title: title(input.title) } : {}),
    ...(Object.hasOwn(input, 'details')
      ? { details: details(input.details) }
      : {}),
    ...(Object.hasOwn(input, 'status') ? { status: status(input.status) } : {}),
  };
}
