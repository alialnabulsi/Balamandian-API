import type { Pool } from 'pg';

import type { DemoConfig } from '../../config/demo.js';
import type { R2Storage } from '../../integrations/storage/r2.js';
import { DemoRepository } from './demo.repository.js';
import { createDemoRouter } from './demo.routes.js';
import { DemoService } from './demo.service.js';

export function createDemoDependencies(
  pool: Pool,
  config: DemoConfig,
  storage?: R2Storage,
) {
  if (!config.enabled) return createDemoRouter(config.websiteOrigin);
  if (!storage)
    throw new Error('The Android demo requires the private R2 bucket.');
  const service = new DemoService(
    new DemoRepository(pool),
    config.credentialsKey,
    {
      storage,
      key: config.apkObjectKey,
    },
  );
  return createDemoRouter(config.websiteOrigin, service);
}
