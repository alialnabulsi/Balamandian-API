import { SchedulerService } from './modules/scheduler/scheduler.service.js';
import { SchedulerRepository } from './modules/scheduler/scheduler.repository.js';
import { SisAcademicsAdapter } from './integrations/sis/sis.academics.js';
import { SisScheduleAdapter } from './integrations/sis/sis.schedule.js';
import { CalendarService } from './modules/calendar/calendar.service.js';
import { CalendarRepository } from './modules/calendar/calendar.repository.js';
import { LostFoundService } from './modules/lost-found/lost-found.service.js';
import { LostFoundRepository } from './modules/lost-found/lost-found.repository.js';
import { createServer } from 'node:http';
import process from 'node:process';

import { createApp } from './app.js';
import { readAuthConfig } from './config/auth.js';
import { readDatabaseConfig } from './config/database.js';
import { readDemoConfig } from './config/demo.js';
import { readServerConfig } from './config/server.js';
import { createAuthDependencies } from './modules/auth/auth.composition.js';
import { createDemoDependencies } from './modules/demo/demo.composition.js';
import { createMarketplaceDependencies } from './modules/marketplace/marketplace.composition.js';
import { createTaskDependencies } from './modules/tasks/tasks.composition.js';
import { createNotesDependencies } from './modules/notes/notes.composition.js';
import { createProfileDependencies } from './modules/profile/profile.composition.js';
import { SisAdapter } from './integrations/sis/sis.adapter.js';
import {
  createDatabasePool,
  databaseReadiness,
  verifyDatabase,
  verifyRuntimeRole,
  verifyVectorExtension,
} from './shared/database/pool.js';
import { verifyMigrationHistory } from './shared/database/migrations.js';
import { R2Storage, readMediaConfig } from './integrations/storage/r2.js';
import { ManagedMedia } from './shared/managed-media.js';
import {
  MarketplaceMedia,
  readMarketplaceMediaConfig,
} from './modules/marketplace/marketplace.media.js';
import { CommunityRepository } from './modules/community/community.repository.js';
import { CommunityMedia } from './modules/community/community.media.js';
import { CommunitySocial } from './modules/community/community.social.js';
import { CommunityNotifications } from './modules/community/community.notifications.js';
import { MessagingRepository } from './modules/messaging/messaging.repository.js';
import { MessagingGroups } from './modules/messaging/messaging.groups.js';
import { MessagingPresence } from './modules/messaging/messaging.presence.js';
import { AcademicSpaces } from './modules/academic/academic.spaces.js';
import { AcademicItems } from './modules/academic/academic.items.js';
import { CallingRepository } from './modules/calling/calling.repository.js';
import { callingIce } from './modules/calling/calling.routes.js';
import { createGuideDependencies } from './modules/guide/guide.composition.js';
import { composeChat } from './modules/ai-assistant/chat-composition.js';
import { CampusSocialRepository } from './modules/campus-social/campus-social.repository.js';

async function startServer() {
  const { host, port, production, trustProxy } = readServerConfig();
  const authConfig = readAuthConfig();
  const databaseConfig = readDatabaseConfig();
  const demoConfig = readDemoConfig();
  const mediaConfig = readMediaConfig();
  const marketplaceConfig = mediaConfig.r2
    ? readMarketplaceMediaConfig(process.env)
    : undefined;
  const ice = callingIce();
  const objects = mediaConfig.r2 ? new R2Storage(mediaConfig.r2) : undefined;
  const pool = createDatabasePool(databaseConfig);
  const sisAcademics = new SisAcademicsAdapter(new SisAdapter(authConfig));
  const auth = createAuthDependencies(pool, authConfig, demoConfig.enabled);
  const demo = createDemoDependencies(pool, demoConfig, objects);
  const managedMedia = new ManagedMedia(
    pool,
    objects,
    mediaConfig.driver === 'r2',
  );
  const marketplace = createMarketplaceDependencies(
    pool,
    marketplaceConfig
      ? new MarketplaceMedia(pool, managedMedia, marketplaceConfig)
      : undefined,
  );
  const profile = createProfileDependencies(
    pool,
    new SisAdapter(authConfig),
    sisAcademics,
    managedMedia,
  );
  const tasks = createTaskDependencies(pool, profile.service);
  const notes = createNotesDependencies(pool, profile.service, managedMedia);
  const media = new CommunityMedia(pool, objects, mediaConfig.driver === 'r2');
  const calls = new CallingRepository(pool);
  const campus = new CampusSocialRepository(pool);
  const academics = new AcademicItems(pool, media);
  const listenerPool = createDatabasePool({ ...databaseConfig, max: 1 });
  const notifications = new CommunityNotifications(pool, listenerPool);
  const community = {
    repository: new CommunityRepository(pool),
    media,
    social: new CommunitySocial(pool),
    notifications,
  };
  const intervals: NodeJS.Timeout[] = [];
  const maintenance = new Set<Promise<void>>();
  let serving = false;
  const ai = composeChat(pool);
  const server = createServer(
    { headersTimeout: 10_000, requestTimeout: 30_000 },
    createApp(
      auth.service,
      marketplace.service,
      profile.service,
      community,
      {
        repository: new MessagingRepository(pool),
        groups: new MessagingGroups(pool),
        presence: new MessagingPresence(),
        signals: notifications,
        academic: { spaces: new AcademicSpaces(pool), items: academics },
        calling: { repository: calls, ice },
        campus,
      },
      {
        tasks: tasks.service,
        notes: notes.service,
        lostFound: new LostFoundService(
          new LostFoundRepository(pool, managedMedia),
          profile.service,
        ),
        calendar: new CalendarService(
          new CalendarRepository(pool),
          profile.service,
        ),
        scheduler: new SchedulerService(
          new SchedulerRepository(pool),
          profile.service,
          new SisScheduleAdapter(sisAcademics, true),
        ),
      },
      {
        // Guide composition slot.
        guide: createGuideDependencies(pool).router,
        // AI Assistant composition slot.
        ai: ai.router,
      },
      { trustProxy, ready: databaseReadiness(pool, () => serving) },
      demo,
    ),
  );
  let shutdownPromise: Promise<void> | undefined;

  function shutdown(): Promise<void> {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      serving = false;
      ai.shutdown();
      for (const interval of intervals) clearInterval(interval);
      notifications.close();
      console.info('Stopping HTTP server and database pool.');

      const deadline = setTimeout(() => {
        console.error(
          'Shutdown exceeded 10 seconds; forcing process termination.',
        );
        server.closeAllConnections();
        process.exit(1);
      }, 10_000);
      deadline.unref();

      try {
        // Drain HTTP work before closing the pool that request handlers will use.
        await new Promise<void>((resolve) => {
          server.close((error) => {
            if (
              error &&
              !('code' in error && error.code === 'ERR_SERVER_NOT_RUNNING')
            ) {
              console.error('HTTP shutdown failed.');
              process.exitCode = 1;
            }
            resolve();
          });
        });
        await Promise.allSettled(maintenance);
        await Promise.all([pool.end(), listenerPool.end()]);
        console.info('HTTP server and database pool stopped.');
      } catch {
        console.error('Database pool shutdown failed.');
        process.exitCode = 1;
      } finally {
        objects?.close();
        clearTimeout(deadline);
        process.off('SIGINT', handleSignal);
        process.off('SIGTERM', handleSignal);
      }
    })();
    return shutdownPromise;
  }

  function handleSignal() {
    void shutdown();
  }

  function schedule(
    run: () => Promise<void>,
    every: number,
    errorMessage: string,
  ) {
    let active = false;
    const interval = setInterval(() => {
      if (active) return;
      active = true;
      const job = run()
        .catch(() => console.error(errorMessage))
        .finally(() => {
          active = false;
          maintenance.delete(job);
        });
      maintenance.add(job);
    }, every);
    intervals.push(interval.unref());
  }

  // Install before the initial connection check so startup can also be interrupted.
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  server.once('error', () => {
    console.error('HTTP server failed.');
    process.exitCode = 1;
    void shutdown();
  });

  server.once('listening', () => {
    serving = !shutdownPromise;
    const address = host.includes(':') ? `[${host}]` : host;
    console.info(`Balamandian API listening on http://${address}:${port}`);
  });

  try {
    await verifyDatabase(pool);
    if (production) {
      await verifyMigrationHistory(pool);
      await verifyVectorExtension(pool);
      await verifyRuntimeRole(pool);
    }
    await media.verifyStorage();
    await managedMedia.verifyStorage();
    await objects?.verify();
    if (!shutdownPromise) {
      notifications.start();
      schedule(
        () => media.cleanup(),
        60_000,
        'Community media cleanup will retry.',
      );
      schedule(
        () => academics.maintain(),
        60_000,
        'Academic item maintenance will retry.',
      );
      if (objects) {
        schedule(
          () => media.cleanupUnreferencedDocuments(),
          300_000,
          'Academic object reconciliation will retry.',
        );
        schedule(
          () => managedMedia.cleanup(),
          60_000,
          'Managed media cleanup will retry.',
        );
      }
      schedule(() => calls.maintain(), 5000, 'Call maintenance will retry.');
      schedule(
        () => campus.prune(),
        60_000,
        'Campus sharing cleanup will retry.',
      );
      server.listen(port, host);
    }
  } catch {
    if (shutdownPromise) {
      await shutdownPromise;
      return;
    }
    await shutdown();
    throw new Error('Startup verification failed.');
  }
}

startServer().catch(() => {
  console.error(
    'API startup failed. Check server, database, migration, media, SIS and Resend configuration.',
  );
  process.exitCode = 1;
});
