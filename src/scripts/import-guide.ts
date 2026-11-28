import type { Pool } from 'pg';
import { readDatabaseConfig } from '../config/database.js';
import { createDatabasePool, verifyDatabase } from '../shared/database/pool.js';
import { loadGuideDataset } from '../modules/guide/guide-dataset.js';
import { importGuideDataset } from '../modules/guide/guide-importer.js';
import { GuideDatasetError } from '../modules/guide/guide-import.types.js';

const usage =
  'Usage: node dist/scripts/import-guide.js (--validate | --import) --manifest <path>';

export async function runGuideImport(args: string[]): Promise<number> {
  if (args.length === 1 && args[0] === '--help') {
    console.info(usage);
    return 0;
  }
  const modes = args.filter((a) => a === '--validate' || a === '--import');
  const index = args.indexOf('--manifest');
  if (
    args.length !== 3 ||
    modes.length !== 1 ||
    index < 0 ||
    !args[index + 1] ||
    (index !== 0 && index !== 1) ||
    args[index + 1]!.startsWith('--')
  ) {
    console.error(usage);
    return 2;
  }
  // Accept either flag order without accepting stray/duplicate flags.
  const modeIndex = args.indexOf(modes[0]!);
  if (modeIndex === index || modeIndex === index + 1) {
    console.error(usage);
    return 2;
  }
  const manifest = args[index + 1]!;
  let pool: Pool | undefined;
  try {
    if (modes[0] === '--validate') {
      const dataset = await loadGuideDataset(manifest);
      console.info(
        JSON.stringify({
          mode: 'validate',
          sections: dataset.sections.length,
          articles: dataset.articles.length,
          sources: dataset.articles.reduce(
            (count, a) => count + a.sources.length,
            0,
          ),
          publications: Object.fromEntries(
            ['draft', 'published', 'unpublished'].map((p) => [
              p,
              dataset.articles.filter((a) => a.publication === p).length,
            ]),
          ),
        }),
      );
      console.info(
        'Structural validation only; sources were not fact-checked or fetched. No database connection.',
      );
    } else {
      // Validate before any database connection or private configuration is required.
      await loadGuideDataset(manifest);
      pool = createDatabasePool(readDatabaseConfig());
      await verifyDatabase(pool);
      const result = await importGuideDataset(pool, manifest);
      console.info(JSON.stringify({ mode: 'import', ...result }));
    }
    return 0;
  } catch (error) {
    if (error instanceof GuideDatasetError) {
      console.error(error.message);
      return 2;
    }
    // Driver/configuration/IO errors can contain credentials and SQL parameter data.
    console.error(
      'Guide import failed. Check private database configuration, PostgreSQL 18, migrations and identity conflicts. No successful import was reported.',
    );
    return 1;
  } finally {
    await pool?.end().catch(() => {
      console.error(
        'Guide importer could not close its database pool cleanly.',
      );
    });
  }
}

if (import.meta.main)
  process.exitCode = await runGuideImport(process.argv.slice(2));
