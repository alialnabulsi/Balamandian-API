import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';

import type { readDatabaseConfig } from '../../config/database.js';

export function createDatabasePool(
  config: ReturnType<typeof readDatabaseConfig>,
) {
  const pool = new Pool(config);
  pool.on('error', () => {
    // Database error objects may contain connection details or future query data.
    console.error('Unexpected error on an idle database connection.');
  });
  return pool;
}

export async function verifyDatabase(pool: Pool) {
  const result = await pool.query<{ server_version_num: string }>(
    'SHOW server_version_num',
  );
  const version = Number(result.rows[0]?.server_version_num);
  if (!Number.isInteger(version) || version < 180_000 || version >= 190_000) {
    throw new Error('A PostgreSQL 18 server is required.');
  }
}

export async function verifyVectorExtension(pool: Pool) {
  const { rows } = await pool.query<{ ready: boolean }>(`
    SELECT CASE WHEN extversion ~ '^[0-9]+[.][0-9]+[.][0-9]+$'
      THEN string_to_array(extversion, '.')::integer[] >= ARRAY[0,8,1]
      ELSE false END AS ready
    FROM pg_extension WHERE extname='vector' AND extnamespace='public'::regnamespace
  `);
  if (rows[0]?.ready !== true)
    throw new Error('Production requires pgvector 0.8.1 or newer in public.');
}

export async function verifyRuntimeRole(pool: Pool) {
  const { rows } = await pool.query<{ restricted: boolean }>(`
    SELECT NOT (
      rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication
      OR has_database_privilege(current_database(), 'CREATE')
      OR has_schema_privilege('public', 'CREATE')
      OR has_schema_privilege('moderation', 'USAGE')
      OR has_table_privilege('public.schema_migrations', 'INSERT, UPDATE, DELETE, TRUNCATE')
      OR EXISTS (
        SELECT 1 FROM pg_roles inherited
        WHERE pg_has_role(inherited.oid, 'MEMBER')
          AND (inherited.rolsuper OR inherited.rolcreatedb OR inherited.rolcreaterole
            OR inherited.rolbypassrls OR inherited.rolreplication
            OR inherited.rolname IN (
              'pg_read_all_data', 'pg_write_all_data', 'pg_read_server_files',
              'pg_write_server_files', 'pg_execute_server_program', 'pg_maintain'
            ))
      )
      OR EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname IN ('public','moderation') AND pg_has_role(c.relowner, 'MEMBER')
      )
    ) AS restricted
    FROM pg_roles WHERE rolname=current_user
  `);
  if (rows[0]?.restricted !== true) {
    throw new Error(
      'Production must use a separate, restricted database runtime role.',
    );
  }
}

export function databaseReadiness(
  pool: Pool,
  isServing: () => boolean,
  timeoutMs = 2000,
) {
  let pending: Promise<boolean> | undefined;
  return async () => {
    if (!isServing()) return false;
    pending ??= pool
      .query('SELECT 1')
      .then(
        () => true,
        () => false,
      )
      .finally(() => {
        pending = undefined;
      });
    const timer = new AbortController();
    try {
      const healthy = await Promise.race([
        pending,
        delay(timeoutMs, false, { signal: timer.signal, ref: false }),
      ]);
      return healthy && isServing();
    } finally {
      timer.abort();
    }
  };
}
