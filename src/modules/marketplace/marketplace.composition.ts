import type { Pool } from 'pg';
import type { MarketplaceMedia } from './marketplace.media.js';

import { MarketplaceRepository } from './marketplace.repository.js';
import { MarketplaceService } from './marketplace.service.js';

export function createMarketplaceDependencies(
  pool: Pool,
  media?: MarketplaceMedia,
) {
  return {
    service: new MarketplaceService(
      new MarketplaceRepository(pool),
      undefined,
      media,
    ),
  };
}
