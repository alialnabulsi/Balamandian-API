import { isIP } from 'node:net';
import process from 'node:process';
import { createSecureContext } from 'node:tls';

const loopback = new Set(['127.0.0.1', '::1', 'localhost']);
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function required(environment: NodeJS.ProcessEnv, name: string) {
  const value = environment[name];
  if (value === undefined || value.trim() === '' || value.includes('\0')) {
    throw new Error(`${name} must be configured and nonempty.`);
  }
  return value;
}

function integer(
  environment: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  maximum: number,
) {
  const raw = environment[name] ?? String(fallback);
  const value = Number(raw);
  if (
    !/^\d+$/.test(raw) ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > maximum
  ) {
    throw new Error(`${name} must be an integer from 1 to ${maximum}.`);
  }
  return value;
}

export function readDatabaseConfig(
  environment: NodeJS.ProcessEnv = process.env,
) {
  const production = environment.NODE_ENV === 'production';
  const host = production
    ? required(environment, 'PGHOST')
    : (environment.PGHOST ?? '127.0.0.1');
  const local = loopback.has(host);
  const mode = environment.DB_SSL_MODE ?? (local ? 'disable' : 'verify-full');
  if (
    (!local &&
      (host.length > 253 ||
        isIP(host) ||
        !host.includes('.') ||
        !host.split('.').every((label) => dnsLabel.test(label)))) ||
    (mode !== 'disable' && mode !== 'verify-full') ||
    ((production || !local) && mode !== 'verify-full') ||
    (production && local)
  ) {
    throw new Error(
      'Configure a PostgreSQL DNS host and verified TLS for remote connections.',
    );
  }
  const ca = environment.DB_TLS_CA_PEM;
  if (ca !== undefined) {
    try {
      if (mode !== 'verify-full' || !ca.includes('-----BEGIN CERTIFICATE-----'))
        throw new Error();
      createSecureContext({ ca });
    } catch {
      throw new Error(
        'DB_TLS_CA_PEM must contain a valid CA certificate for verified TLS.',
      );
    }
  }
  const ssl =
    mode === 'verify-full'
      ? {
          rejectUnauthorized: true,
          minVersion: 'TLSv1.2' as const,
          ...(ca === undefined ? {} : { ca }),
        }
      : false;

  const statementTimeout = integer(
    environment,
    'DB_STATEMENT_TIMEOUT_MS',
    10_000,
    120_000,
  );
  return {
    host,
    port: integer(environment, 'PGPORT', 5432, 65_535),
    database: required(environment, 'PGDATABASE'),
    user: required(environment, 'PGUSER'),
    password: required(environment, 'PGPASSWORD'),
    max: integer(environment, 'DB_POOL_MAX', 5, 20),
    connectionTimeoutMillis: integer(
      environment,
      'DB_CONNECTION_TIMEOUT_MS',
      5000,
      30_000,
    ),
    idleTimeoutMillis: 30_000,
    statement_timeout: statementTimeout,
    query_timeout: statementTimeout + 1000,
    lock_timeout: 5000,
    idle_in_transaction_session_timeout: 10_000,
    application_name: 'balamandian-api',
    keepAlive: true,
    keepAliveInitialDelayMillis: 30_000,
    ssl,
  };
}
