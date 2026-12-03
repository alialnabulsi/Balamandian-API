import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readDatabaseConfig } from '../config/database.js';
import { readMediaConfig, R2Storage } from '../integrations/storage/r2.js';
import { SisAdapter } from '../integrations/sis/sis.adapter.js';
import { createDatabasePool } from '../shared/database/pool.js';
import { ExpoError, requireExpo } from './expo/identity.js';
import { runExpo } from './expo/run.js';

function configuration() {
  const [mode, ...extra] = process.argv.slice(2);
  requireExpo(
    (mode === '--dry-run' || mode === '--apply') && !extra.length,
    'Use npm run seed:expo -- --dry-run or npm run seed:expo -- --apply.',
  );
  const env = process.env;
  requireExpo(
    (env.DEMO_ENABLED ?? 'false') === 'false',
    'Keep DEMO_ENABLED=false when running the seeder.',
  );
  const db = readDatabaseConfig();
  requireExpo(
    db.database && env.EXPO_SEED_CONFIRM === db.database,
    'Set EXPO_SEED_CONFIRM to the exact application database name.',
  );
  const member = env.EXPO_MEMBER_MANIFEST_KEY;
  const demo = env.DEMO_CREDENTIALS_KEY;
  requireExpo(
    member &&
      /^[A-Za-z0-9_-]{43}$/.test(member) &&
      Buffer.from(member, 'base64url').toString('base64url') === member,
    'EXPO_MEMBER_MANIFEST_KEY must be the derived 32-byte base64url member key.',
  );
  requireExpo(
    demo && /^[a-f0-9]{64}$/i.test(demo),
    'DEMO_CREDENTIALS_KEY must be the existing 32-byte hex key.',
  );
  const url = URL.parse(env.SIS_BASE_URL ?? '');
  const serviceKey = env.SIS_SERVICE_API_KEY;
  const timeout = Number(env.SIS_TIMEOUT_MS ?? 5000);
  requireExpo(
    url &&
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === '/' &&
      serviceKey &&
      serviceKey.trim() &&
      Number.isInteger(timeout) &&
      timeout >= 1 &&
      timeout <= 15000,
    'Configure the existing HTTPS SIS origin, service key and valid timeout.',
  );
  const media = readMediaConfig();
  requireExpo(
    media.driver === 'r2' && media.r2,
    'Configure the existing private R2 driver and credentials.',
  );
  const storyBatch = env.EXPO_STORY_BATCH ?? 'opening';
  requireExpo(
    /^[a-z0-9-]{1,40}$/.test(storyBatch),
    'EXPO_STORY_BATCH must be a simple lowercase batch name.',
  );
  return {
    db,
    media: media.r2,
    source: new SisAdapter({
      sisBaseUrl: url.origin,
      sisServiceKey: serviceKey,
      sisTimeoutMs: timeout,
    }),
    options: {
      database: db.database,
      dryRun: mode === '--dry-run',
      memberKey: Buffer.from(member, 'base64url'),
      demoKey: Buffer.from(demo, 'hex'),
      identitiesPath: resolve(
        env.EXPO_MEMBER_MANIFEST ??
          '../SIS-API/.expo-private/expo-2026/identities.json',
      ),
      mediaRoot: resolve(env.EXPO_MEDIA_ROOT ?? '../Expo-Seed-Media'),
      storyBatch,
    },
  };
}

async function main() {
  const { db, media, source, options } = configuration();
  const pool = createDatabasePool(db);
  const storage = new R2Storage(media);
  const manifest = resolve(
    '.expo-private',
    'media-' + Buffer.from(options.database).toString('hex') + '.json',
  );
  try {
    await storage.verify();
    const { objects, ...summary } = await runExpo(pool, source, storage, {
      ...options,
      async publishInventory(objects) {
        let previous: typeof objects = [];
        try {
          previous = JSON.parse(
            await readFile(manifest, 'utf8'),
          ) as typeof objects;
          requireExpo(
            Array.isArray(previous),
            'The existing media inventory is invalid.',
          );
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        const byKey = new Map(
          [...previous, ...objects].map((object) => [object.key, object]),
        );
        await mkdir(dirname(manifest), { recursive: true, mode: 0o700 });
        const temporary = manifest + '.' + randomUUID() + '.tmp';
        try {
          await writeFile(
            temporary,
            JSON.stringify([...byKey.values()], null, 2) + '\n',
            { flag: 'wx', mode: 0o600 },
          );
          await rename(temporary, manifest);
        } catch {
          throw new ExpoError(
            'The media inventory could not be published. Retry to reuse the tracked media reservations.',
          );
        } finally {
          await rm(temporary, { force: true }).catch(() => {});
        }
      },
    });
    console.info(
      JSON.stringify(
        {
          mode: options.dryRun ? 'dry-run' : 'apply',
          ...summary,
          plannedObjects: objects.length,
        },
        null,
        2,
      ),
    );
  } finally {
    storage.close();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(
    error instanceof ExpoError
      ? error.message
      : 'Expo seed failed. Check the database, SIS manifest and service, local media and R2 configuration.',
  );
  process.exitCode = 1;
});
