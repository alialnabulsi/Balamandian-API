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
import { readServerConfig } from './config/server.js';
import { createAuthDependencies } from './modules/auth/auth.composition.js';
import { createMarketplaceDependencies } from './modules/marketplace/marketplace.composition.js';
import { createTaskDependencies } from './modules/tasks/tasks.composition.js';
import { createNotesDependencies } from './modules/notes/notes.composition.js';
import { createProfileDependencies } from './modules/profile/profile.composition.js';
import { SisAdapter } from './integrations/sis/sis.adapter.js';
import { createDatabasePool, verifyDatabase } from './shared/database/pool.js';
import { CommunityRepository } from './modules/community/community.repository.js';
import {
  CommunityMedia,
  configuredStorage,
} from './modules/community/community.media.js';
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

async function startServer() {
  const { host, port } = readServerConfig();
  const authConfig = readAuthConfig();
  const pool = createDatabasePool(readDatabaseConfig());
  const sisAcademics = new SisAcademicsAdapter(new SisAdapter(authConfig));
  const auth = createAuthDependencies(pool, authConfig);
  const marketplace = createMarketplaceDependencies(pool);
  const profile = createProfileDependencies(
    pool,
    new SisAdapter(authConfig),
    sisAcademics,
  );
  const tasks = createTaskDependencies(pool, profile.service);
  const notes = createNotesDependencies(pool, profile.service);
  const media = new CommunityMedia(
    pool,
    configuredStorage(),
    process.env.COMMUNITY_MEDIA_DRIVER === 'r2',
  );
  const calls = new CallingRepository(pool);
  const academics = new AcademicItems(pool, media);
  const listenerPool = createDatabasePool({ ...readDatabaseConfig(), max: 1 });
  const notifications = new CommunityNotifications(pool, listenerPool);
  const community = {
    repository: new CommunityRepository(pool),
    media,
    social: new CommunitySocial(pool),
    notifications,
  };
  let cleanup: NodeJS.Timeout | undefined;
  let callMaintenance: NodeJS.Timeout | undefined;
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
        calling: { repository: calls, ice: callingIce() },
      },
      {
        tasks: tasks.service,
        notes: notes.service,
        lostFound: new LostFoundService(
          new LostFoundRepository(pool),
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
    ),
  );
  let shutdownPromise: Promise<void> | undefined;

  function shutdown(): Promise<void> {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      ai.shutdown();
      clearInterval(cleanup);
      clearInterval(callMaintenance);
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
        await Promise.all([pool.end(), listenerPool.end()]);
        console.info('HTTP server and database pool stopped.');
      } catch {
        console.error('Database pool shutdown failed.');
        process.exitCode = 1;
      } finally {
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

  // Install before the initial connection check so startup can also be interrupted.
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  server.once('error', () => {
    console.error('HTTP server failed.');
    process.exitCode = 1;
    void shutdown();
  });

  server.once('listening', () => {
    const address = host.includes(':') ? `[${host}]` : host;
    console.info(`Balamandian API listening on http://${address}:${port}`);
  });

  try {
    await verifyDatabase(pool);
    await media.verifyStorage();
    if (!shutdownPromise) {
      notifications.start();
      cleanup = setInterval(() => {
        void media
          .cleanup()
          .catch(() => console.error('Community media cleanup will retry.'));
        void academics
          .maintain()
          .catch(() => console.error('Academic item maintenance will retry.'));
      }, 60_000);
      cleanup.unref();
      let sweeping = false;
      callMaintenance = setInterval(() => {
        if (sweeping) return;
        sweeping = true;
        void calls
          .maintain()
          .catch(() => console.error('Call maintenance will retry.'))
          .finally(() => {
            sweeping = false;
          });
      }, 5000);
      callMaintenance.unref();
      server.listen(port, host);
    }
  } catch {
    if (shutdownPromise) {
      await shutdownPromise;
      return;
    }
    await shutdown();
    throw new Error('Database initialization failed.');
  }
}

startServer().catch(() => {
  console.error(
    'API startup failed. Check server/database/SIS/Resend configuration and local PostgreSQL 18 availability.',
  );
  process.exitCode = 1;
});
