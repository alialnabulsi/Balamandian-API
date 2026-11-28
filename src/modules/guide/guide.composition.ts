import type { Pool } from 'pg';
import { GuideCursors } from './guide.cursors.js';
import { GuideRepository } from './guide.repository.js';
import { createGuideRouter } from './guide.routes.js';
import { GuideService } from './guide.service.js';

export function createGuideDependencies(pool: Pool) {
  const service = new GuideService(
    new GuideRepository(pool),
    new GuideCursors(),
  );
  return { service, router: createGuideRouter(service) };
}
