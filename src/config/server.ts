import { isIP } from 'node:net';
import process from 'node:process';

export function readServerConfig(environment: NodeJS.ProcessEnv = process.env) {
  const production = environment.NODE_ENV === 'production';
  if (environment.RENDER === 'true' && !production)
    throw new Error('Render services require NODE_ENV=production.');
  const host = environment.HOST ?? (production ? '0.0.0.0' : '127.0.0.1');
  const rawPort = environment.PORT ?? (production ? '' : '3000');
  const port = Number(rawPort);

  if (isIP(host) === 0) {
    throw new Error('HOST must be an IPv4 or IPv6 address.');
  }
  if (production && host !== '0.0.0.0' && host !== '::') {
    throw new Error('Production must bind to a platform-accessible address.');
  }

  if (
    !/^\d+$/.test(rawPort) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }

  const hops = environment.TRUST_PROXY_HOPS ?? '0';
  if ((hops !== '0' && hops !== '1') || (production && hops !== '1')) {
    throw new Error(
      'Production requires TRUST_PROXY_HOPS=1 on a verified single-ingress deployment.',
    );
  }
  return {
    host,
    port,
    production,
    trustProxy: hops === '1' ? (1 as const) : (false as const),
  };
}
