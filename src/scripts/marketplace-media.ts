import { open } from 'node:fs/promises';
import { readDatabaseConfig } from '../config/database.js';
import { R2Storage, readMediaConfig } from '../integrations/storage/r2.js';
import { maxUpload } from '../modules/community/community.media.js';
import {
  publishMarketplaceImage,
  removeMarketplaceImage,
} from '../modules/marketplace/marketplace.media-admin.js';
import { createDatabasePool, verifyDatabase } from '../shared/database/pool.js';
import { ManagedMedia } from '../shared/managed-media.js';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

async function main() {
  const [action, kind, id, path, place, order, ...extra] =
    process.argv.slice(2);
  if (
    (action !== 'put' && action !== 'remove') ||
    (kind !== 'cover' && kind !== 'gallery' && kind !== 'post') ||
    !id ||
    !uuid.test(id) ||
    extra.length ||
    (action === 'put' ? !path : path !== undefined) ||
    (action === 'put' && kind === 'gallery'
      ? !place || !uuid.test(place) || !order || !/^\d{1,9}$/.test(order)
      : place !== undefined || order !== undefined)
  )
    throw new Error('Invalid media command.');

  const config = readMediaConfig();
  if (config.driver !== 'r2' || !config.r2)
    throw new Error('Private R2 is required.');
  const pool = createDatabasePool(readDatabaseConfig());
  const objects = new R2Storage(config.r2);
  const media = new ManagedMedia(pool, objects, true);
  try {
    await verifyDatabase(pool);
    if (action === 'remove') {
      await removeMarketplaceImage(pool, kind, id);
      return;
    }

    const file = await open(path!, 'r');
    let bytes: Buffer;
    try {
      const stat = await file.stat();
      const { size } = stat;
      if (!stat.isFile() || !size || size > maxUpload)
        throw new Error('Invalid image size.');
      const buffer = Buffer.alloc(size + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== size) throw new Error('File changed during read.');
      bytes = buffer.subarray(0, size);
    } finally {
      await file.close();
    }
    const type = /\.png$/i.test(path!)
      ? 'image/png'
      : /\.webp$/i.test(path!)
        ? 'image/webp'
        : 'image/jpeg';
    await publishMarketplaceImage(
      pool,
      media,
      kind === 'gallery'
        ? { kind, id, place: place!, order: Number(order) }
        : { kind, id },
      bytes,
      type,
    );
  } finally {
    objects.close();
    await pool.end();
  }
}

try {
  await main();
  console.info('Marketplace media operation complete.');
} catch {
  console.error(
    'Marketplace media operation failed. Check action, target, file, database and private storage configuration.',
  );
  process.exitCode = 1;
}
