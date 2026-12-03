import type { Pool } from 'pg';
import type { SisAdapter } from '../../integrations/sis/sis.adapter.js';
import {
  readCatalog,
  writeCatalog,
} from '../../modules/academic/academic.catalog.js';
import { academicContent, insertRows, planContent } from './content.js';
import {
  digest,
  identities,
  provision,
  queue,
  requireExpo,
} from './identity.js';
import { mediaInventory, uploadImages, type SeedStorage } from './media.js';

export type MediaInventoryRecord = {
  key: string;
  owner: string | null;
  reference: string;
  sha256: string;
  size: number;
};

export async function runExpo(
  pool: Pool,
  source: Pick<SisAdapter, 'member' | 'catalog'>,
  storage: SeedStorage,
  options: {
    database: string;
    dryRun: boolean;
    memberKey: Buffer;
    demoKey: Buffer;
    identitiesPath: string;
    mediaRoot: string;
    storyBatch: string;
    publishInventory?: (objects: MediaInventoryRecord[]) => Promise<void>;
  },
) {
  const db = await pool.connect();
  let locked = false;
  try {
    const {
      rows: [target],
    } = await db.query<{ name: string; ready: boolean }>(
      "SELECT current_database() AS name, to_regclass('public.demo_account') IS NOT NULL AND " +
        "to_regclass('public.media_object') IS NOT NULL AND to_regclass('public.academic_item') IS NOT NULL AS ready",
    );
    requireExpo(
      target?.name === options.database && target.ready,
      'Target database or required application migrations do not match.',
    );
    const lock = await db.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext('balamandian expo application seed v1')) AS locked",
    );
    locked = lock.rows[0]!.locked;
    requireExpo(locked, 'An Expo seed is already running for this database.');

    const [accounts, catalog, inventory] = await Promise.all([
      identities(options.identitiesPath, options.memberKey, source),
      readCatalog(source),
      mediaInventory(options.mediaRoot),
    ]);
    await db.query('BEGIN');
    await provision(db, accounts);
    const plan = await planContent(db, accounts, inventory, options.storyBatch);
    const uploads = plan.attachments.flatMap(
      (attachment) => attachment.uploads,
    );

    if (!options.dryRun) {
      // Commit reservations before external I/O so an interruption leaves tracked objects.
      await db.query('COMMIT');
      await db.query('BEGIN');
      await db.query("SET LOCAL idle_in_transaction_session_timeout = '120s'");
    }
    const publicEntries = await queue(
      db,
      accounts,
      options.demoKey,
      options.dryRun,
    );
    const catalogCounts = await writeCatalog(db, catalog);
    const content = await insertRows(db, plan.tables);
    Object.assign(
      content,
      await insertRows(db, await academicContent(db, accounts)),
    );
    for (const attachment of plan.attachments) await attachment.attach(db);
    // The attachment writes above hold the reservation rows until all objects are verified.
    const uploaded = options.dryRun ? 0 : await uploadImages(storage, uploads);
    const objects = uploads.map(({ bytes, ...object }) => ({
      ...object,
      sha256: digest(bytes),
      size: bytes.length,
    }));
    if (!options.dryRun && objects.length)
      await options.publishInventory?.(objects);
    await db.query(options.dryRun ? 'ROLLBACK' : 'COMMIT');
    return {
      publicEntries,
      accounts: accounts.length,
      catalog: catalogCounts,
      inserted: content,
      files: inventory.files,
      uniqueImages: inventory.unique,
      uploaded,
      objects,
    };
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    try {
      if (locked)
        await db.query(
          "SELECT pg_advisory_unlock(hashtext('balamandian expo application seed v1'))",
        );
      db.release();
    } catch {
      db.release(true);
    }
  }
}
