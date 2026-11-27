import { configureSemester } from '../modules/scheduler/scheduler.admin.js';
import { readFile } from 'node:fs/promises';
import { readDatabaseConfig } from '../config/database.js';
import { readAuthConfig } from '../config/auth.js';
import { createDatabasePool } from '../shared/database/pool.js';
import { createAuthDependencies } from '../modules/auth/auth.composition.js';
import { requireOperator } from '../shared/tools-access.js';
import {
  importPublished,
  unpublish,
} from '../modules/calendar/calendar.admin.js';
import { LostFoundRepository } from '../modules/lost-found/lost-found.repository.js';
import { uuid } from '../shared/tool-validation.js';
const pool = createDatabasePool(readDatabaseConfig());
try {
  const token = process.env.TOOLS_ADMIN_SESSION_TOKEN;
  if (!token) throw Error('A private operator session is required.');
  const actor = (
    await createAuthDependencies(pool, readAuthConfig()).service.authenticate(
      token,
    )
  ).user;
  const [command, arg, extra] = process.argv.slice(2);
  if (
    command === 'calendar-import' &&
    arg &&
    (extra === 'academic' || extra === 'university')
  ) {
    console.info({
      imported: await importPublished(
        pool,
        actor.id,
        JSON.parse(await readFile(arg, 'utf8')) as unknown,
        extra,
      ),
    });
  } else if (
    command === 'osa-transition' &&
    arg &&
    (extra === 'under_review' || extra === 'resolved')
  ) {
    requireOperator(actor.id, 'osa');
    const r = await new LostFoundRepository(pool).transition(
      actor.id,
      uuid(arg),
      extra,
      true,
    );
    console.info({ id: r.id, status: r.status });
  } else if (command === 'calendar-unpublish' && arg) {
    await unpublish(pool, actor.id, uuid(arg));
    console.info(
      'Published event removed; synchronized device reminders are removed on the next sync.',
    );
  } else if (command === 'semester-config' && arg) {
    console.info({
      semester: await configureSemester(
        pool,
        actor.id,
        JSON.parse(await readFile(arg, 'utf8')) as unknown,
      ),
    });
  } else
    throw Error(
      'Use calendar-import <file> academic|university or osa-transition <id> under_review|resolved.',
    );
} catch {
  console.error(
    'Administration failed. Check command, authorized operator session and input. No credentials are logged.',
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}
