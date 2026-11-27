import type { Pool, PoolClient } from 'pg';
import { HttpError } from '../../shared/http-error.js';

export function missing(): never {
  throw new HttpError(
    404,
    'COMMUNITY_NOT_FOUND',
    'This content is unavailable.',
  );
}

export function invalid(
  message = 'Check the information and try again.',
): never {
  throw new HttpError(400, 'VALIDATION_ERROR', message);
}

export function uuid(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
  )
    invalid();
  return value.toLowerCase();
}

export function body(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const fields = value as Record<string, unknown>;
  if (Object.keys(fields).some((key) => !keys.includes(key))) invalid();
  return fields;
}

export function text(value: unknown, maximum: number, minimum = 0) {
  if (typeof value !== 'string' || /[\p{Cc}&&[^\n\t]]/v.test(value)) invalid();
  const result = value.trim();
  const length = [...result].length;
  if (length < minimum || length > maximum)
    invalid(`Enter ${minimum} to ${maximum} characters.`);
  return result;
}

export async function transaction<T>(
  pool: Pool,
  run: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const db = await pool.connect();
  let broken = false;
  try {
    await db.query('BEGIN');
    const result = await run(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await db.query('ROLLBACK');
    } catch {
      broken = true;
    }
    throw error;
  } finally {
    db.release(broken);
  }
}

export async function lockMembers(db: PoolClient, ...users: string[]) {
  const ids = [...new Set(users)];
  const result = await db.query(
    `SELECT id FROM public.app_user WHERE id=ANY($1::uuid[]) AND status='active'
     AND email_verified_at IS NOT NULL ORDER BY id FOR UPDATE`,
    [ids],
  );
  if (result.rowCount !== ids.length) missing();
}

export async function notify(
  db: PoolClient,
  recipient: string,
  actor: string,
  kind: string,
  entry: string | null,
  key: string,
) {
  await db.query('SELECT public.community_notify($1,$2,$3,$4,$5)', [
    recipient,
    actor,
    kind,
    entry,
    key,
  ]);
}

export const identity = (p: string, a: string) => `jsonb_build_object(
  'id',${p}.user_id,'displayName',${p}.first_name || ' ' || ${p}.last_name,
  'username',${p}.username,'verified',true,'roles',ARRAY(SELECT role FROM unnest(${p}.roles) role
    WHERE role IN ('student','instructor','advisor','staff')),
  'avatarPath',CASE WHEN ${a}.version IS NOT NULL THEN '/api/v1/users/' || ${p}.user_id || '/avatar?v=' || ${a}.version END)`;
