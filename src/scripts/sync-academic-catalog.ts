import {
  createSisAcademicPool,
  SisAcademicsAdapter,
} from '../integrations/sis/sis.academics.js';
import { readAuthConfig } from '../config/auth.js';
import { readDatabaseConfig } from '../config/database.js';
import { SisAdapter } from '../integrations/sis/sis.adapter.js';
import { syncCatalog } from '../modules/academic/academic.catalog.js';
import { createDatabasePool } from '../shared/database/pool.js';

const pool = createDatabasePool(readDatabaseConfig());
const sisPool = createSisAcademicPool();
try {
  const config = readAuthConfig();
  const [flag, address, ...extra] = process.argv.slice(2);
  if (flag !== undefined) {
    if (flag !== '--local-sis' || !address || extra.length)
      throw new Error('Invalid catalog refresh arguments.');
    const url = new URL(address);
    if (
      url.protocol !== 'http:' ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    )
      throw new Error('The local SIS catalog needs a loopback HTTP origin.');
    config.sisBaseUrl = url.origin;
  }
  const result = await syncCatalog(
    pool,
    sisPool && flag === undefined
      ? new SisAcademicsAdapter(sisPool)
      : new SisAdapter(config),
  );
  console.info(
    `Refreshed ${result.departments} departments and ${result.courses} courses.`,
  );
} catch {
  console.error(
    'Catalog refresh failed. Verify SIS catalog records, the configured read-only reader or HTTP source, and application migrations. The previous catalog was preserved.',
  );
  process.exitCode = 1;
} finally {
  await Promise.all([pool.end(), sisPool?.end()]);
}
