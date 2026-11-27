import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, copyFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL, pathToFileURL } from 'node:url';
import test from 'node:test';
import { readDatabaseConfig } from '../../dist/config/database.js';
import { createDatabasePool } from '../../dist/shared/database/pool.js';
import { runMigrations } from '../../dist/shared/database/migrations.js';
const canonical = new URL('../../database/migrations/', import.meta.url);
for (const legacy of [false, true])
  test(`Tools migration upgrade preserves ${legacy ? 'original Tools' : 'accepted Community'} history and data`, async (t) => {
    const config = readDatabaseConfig(),
      database = `balamandian_upgrade_${randomUUID().replaceAll('-', '')}_test`;
    const admin = createDatabasePool(config);
    let pool,
      created = false;
    const folder = await mkdtemp(join(tmpdir(), 'tools-migration-'));
    t.after(async () => {
      await pool?.end();
      if (
        created &&
        /^balamandian_upgrade_[a-f0-9]{32}_test$/.test(database) &&
        database !== config.database
      )
        await admin.query(`DROP DATABASE "${database}"`);
      await admin.end();
      await rm(folder, { recursive: true });
    });
    await admin.query(`CREATE DATABASE "${database}"`);
    created = true;
    pool = createDatabasePool({ ...config, database });
    for (const name of (await readdir(canonical)).filter(
      (n) =>
        /^\d{4}_.+\.sql$/.test(n) && Number(n.slice(0, 4)) <= (legacy ? 3 : 11),
    ))
      await copyFile(new URL(name, canonical), join(folder, name));
    if (legacy) {
      const dir = new URL('../../database/legacy-tools/', import.meta.url);
      for (const name of await readdir(dir))
        if (name.endsWith('.sql'))
          await copyFile(new URL(name, dir), join(folder, name));
    }
    await runMigrations(pool, pathToFileURL(folder + '/'));
    const history = (
      await pool.query(
        'SELECT * FROM public.schema_migrations ORDER BY version',
      )
    ).rows;
    const user = (
      await pool.query(
        "INSERT INTO public.app_user(sis_user_id,institutional_email,email_verified_at) VALUES('upgrade.member','upgrade@example.edu',CURRENT_TIMESTAMP) RETURNING id",
      )
    ).rows[0].id;
    await pool.query(
      "INSERT INTO public.app_session(user_id,token_hash,expires_at) VALUES($1,$2,CURRENT_TIMESTAMP+interval '1 day')",
      [user, 'a'.repeat(64)],
    );
    let tasks, events;
    if (legacy) {
      await pool.query(
        "INSERT INTO public.user_task(user_id,title,status) VALUES($1,'Preserved task','done')",
        [user],
      );
      tasks = (await pool.query('SELECT * FROM public.user_task')).rows;
      events = (
        await pool.query('SELECT * FROM public.calendar_event ORDER BY id')
      ).rows;
    } else
      await pool.query(
        "INSERT INTO public.community_entry(author_id,kind,caption) VALUES($1,'post','Preserved accepted post')",
        [user],
      );
    const applied = await runMigrations(pool);
    assert.equal(applied.at(-1), '0017_academic_profile_cache.sql');
    assert.deepEqual(await runMigrations(pool), []);
    assert.equal(
      (await pool.query('SELECT count(*) FROM public.app_session')).rows[0]
        .count,
      '1',
    );
    if (legacy) {
      assert.deepEqual(
        (
          await pool.query(
            'SELECT * FROM tools_legacy_checkpoint.schema_migrations ORDER BY version',
          )
        ).rows,
        history,
      );
      assert.deepEqual(
        (await pool.query('SELECT * FROM public.user_task')).rows,
        tasks,
      );
      assert.deepEqual(
        (await pool.query('SELECT * FROM public.calendar_event ORDER BY id'))
          .rows,
        events,
      );
    } else {
      assert.deepEqual(
        (
          await pool.query(
            'SELECT * FROM public.schema_migrations WHERE version<=11 ORDER BY version',
          )
        ).rows,
        history,
      );
      assert.equal(
        (await pool.query('SELECT caption FROM public.community_entry')).rows[0]
          .caption,
        'Preserved accepted post',
      );
    }
  });
