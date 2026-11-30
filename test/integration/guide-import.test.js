import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import test from 'node:test';
import { readDatabaseConfig } from '../../dist/config/database.js';
import {
  createDatabasePool,
  verifyDatabase,
} from '../../dist/shared/database/pool.js';
import { runMigrations } from '../../dist/shared/database/migrations.js';
import { seedGuideStarter } from '../../dist/scripts/seed-guide.js';
import { importGuideDataset } from '../../dist/modules/guide/guide-importer.js';
import { loadGuideDataset } from '../../dist/modules/guide/guide-dataset.js';
import {
  guideDirectory,
  guideFixture,
} from '../support/guide-import-fixture.js';

function testConfig() {
  const env = process.env;
  // Never fall back to application PGDATABASE, DATABASE_URL or .env values.
  assert.match(
    env.GUIDE_IMPORT_TEST_DATABASE ?? '',
    /^balamandian_guide_import_test_[0-9a-f]{32}$/,
  );
  assert.equal(env.GUIDE_IMPORT_TEST_HOST, '127.0.0.1');
  assert.match(env.GUIDE_IMPORT_TEST_PORT ?? '', /^\d+$/);
  return readDatabaseConfig({
    PGHOST: env.GUIDE_IMPORT_TEST_HOST,
    PGPORT: env.GUIDE_IMPORT_TEST_PORT,
    PGDATABASE: env.GUIDE_IMPORT_TEST_DATABASE,
    PGUSER: env.GUIDE_IMPORT_TEST_USER,
    PGPASSWORD: env.GUIDE_IMPORT_TEST_PASSWORD,
  });
}

async function protectedRelationships(pool, articleId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const owner = (
      await client.query(
        `INSERT INTO public.app_user(sis_user_id,institutional_email,email_verified_at)
      VALUES ($1,'guide-test@example.invalid',CURRENT_TIMESTAMP) RETURNING id`,
        [randomUUID()],
      )
    ).rows[0].id;
    const session = (
      await client.query(
        `INSERT INTO public.app_session(user_id,token_hash,expires_at)
      VALUES ($1,$2,CURRENT_TIMESTAMP+interval '1 day') RETURNING id`,
        [owner, randomUUID().replaceAll('-', '').repeat(2)],
      )
    ).rows[0].id;
    await client.query(
      'INSERT INTO public.guide_bookmark(user_id,article_id) VALUES ($1,$2)',
      [owner, articleId],
    );
    const conversation = (
      await client.query(
        "INSERT INTO public.ai_conversation(user_id,title) VALUES ($1,'Synthetic importer citation') RETURNING id",
        [owner],
      )
    ).rows[0].id;
    await client.query(
      "INSERT INTO public.ai_message(conversation_id,role,turn_no,attempt_no,body) VALUES ($1,'user',1,0,'Synthetic question')",
      [conversation],
    );
    const answer = (
      await client.query(
        "INSERT INTO public.ai_message(conversation_id,role,turn_no,attempt_no) VALUES ($1,'assistant',1,1) RETURNING id",
        [conversation],
      )
    ).rows[0].id;
    const generation = (
      await client.query(
        `INSERT INTO public.ai_generation(conversation_id,assistant_message_id,origin_session_id,request_key,request_hash,model,prompt_version,deadline_at)
      VALUES ($1,$2,$3,$4,$5,'synthetic-no-provider','test',CURRENT_TIMESTAMP+interval '1 minute') RETURNING id`,
        [conversation, answer, session, randomUUID(), 'a'.repeat(64)],
      )
    ).rows[0].id;
    await client.query(
      "UPDATE public.ai_message SET body='Synthetic cited answer' WHERE id=$1",
      [answer],
    );
    await client.query(
      "UPDATE public.ai_generation SET status='completed',finished_at=CURRENT_TIMESTAMP WHERE id=$1",
      [generation],
    );
    await client.query(
      `INSERT INTO public.ai_citation(assistant_message_id,ordinal,article_id,article_version,source_key,heading)
      VALUES ($1,1,$2,1,'uob-test','Synthetic heading')`,
      [answer, articleId],
    );
    const chunk = (
      await client.query(
        `INSERT INTO public.ai_article_chunk(article_id,article_version,chunker_version,ordinal,body,content_hash,locale)
      VALUES ($1,1,'synthetic-test',0,'Synthetic evidence',$2,'en') RETURNING id`,
        [articleId, 'b'.repeat(64)],
      )
    ).rows[0].id;
    await client.query(
      `INSERT INTO public.ai_article_index(article_id,article_version,chunker_version,profile_id)
      VALUES ($1,1,'synthetic-test','openai-text-embedding-3-small-1536')`,
      [articleId],
    );
    await client.query(
      `INSERT INTO public.ai_chunk_embedding(chunk_id,profile_id,dimensions,input_hash,embedding)
      VALUES ($1,'openai-text-embedding-3-small-1536',1536,$2,$3)`,
      [
        chunk,
        'c'.repeat(64),
        '[' + [1, ...Array(1535).fill(0)].join(',') + ']',
      ],
    );
    await client.query('COMMIT');
    return { owner, answer, chunk };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

test(
  'Guide importer isolated PostgreSQL lifecycle',
  { skip: !process.env.GUIDE_IMPORT_TEST_DATABASE },
  async (t) => {
    const config = testConfig();
    const pool = createDatabasePool(config);
    t.after(() => pool.end());
    await verifyDatabase(pool);
    const identity = (
      await pool.query(
        `SELECT current_database() AS database,host(inet_server_addr()) AS address,inet_server_port() AS port`,
      )
    ).rows[0];
    assert.equal(identity.database, config.database);
    assert.equal(identity.address, '127.0.0.1');
    assert.equal(identity.port, config.port);
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM pg_tables WHERE schemaname='public'",
        )
      ).rows[0].count,
      0,
      'Test target must be a newly created empty database',
    );
    t.diagnostic(
      `Verified isolated target ${identity.database} at ${identity.address}:${identity.port}; empty before migrations.`,
    );
    assert.equal((await runMigrations(pool)).length, 23);

    await t.test(
      'production drafts import only here and leave the eight starter publications effective',
      async () => {
        assert.equal(await seedGuideStarter(pool), 8);
        const before = (
          await pool.query(
            'SELECT article_id,version,record_hash FROM public.guide_published_article ORDER BY article_id',
          )
        ).rows;
        const loaded = await loadGuideDataset('data/guide/manifest.json');
        for (const a of loaded.articles)
          assert.equal(
            before.find((r) => r.article_id === a.id).record_hash,
            a.hash,
          );
        const result = await importGuideDataset(
          pool,
          'data/guide/production/manifest.json',
        );
        assert.equal(result.createdArticles, 56);
        assert.equal(result.insertedRevisions, 64);
        assert.equal(result.publicationActions.draft, 64);
        assert.equal(result.updatedSections, 3);
        assert.equal(result.createdSections, 5);
        const relocated = (
          await pool.query(`SELECT a.slug,s.slug AS section
          FROM public.guide_article_revision r JOIN public.guide_article a ON a.id=r.article_id
          JOIN public.guide_section s ON s.id=r.section_id
          WHERE a.slug IN ('registrar-services','student-forms') AND r.version=2 ORDER BY a.slug`)
        ).rows;
        assert.deepEqual(relocated, [
          { slug: 'registrar-services', section: 'registrar-documents' },
          { slug: 'student-forms', section: 'registrar-documents' },
        ]);
        assert.deepEqual(
          (
            await pool.query(
              'SELECT article_id,version,record_hash FROM public.guide_published_article ORDER BY article_id',
            )
          ).rows,
          before,
        );
        assert.equal(
          (
            await pool.query(
              'SELECT count(*)::int AS count FROM public.guide_article_revision',
            )
          ).rows[0].count,
          72,
        );
        assert.equal(
          (
            await importGuideDataset(
              pool,
              'data/guide/production/manifest.json',
            )
          ).unchangedRevisions,
          64,
        );
        assert.equal(await seedGuideStarter(pool), 0);
        // Seed preserves the curated section edits, unlike an explicit importer metadata update.
        assert.equal(
          (
            await pool.query(
              "SELECT labels->>'en' AS en FROM public.guide_section WHERE slug='academics'",
            )
          ).rows[0].en,
          'Academics & Registration',
        );
        const replay = await importGuideDataset(
          pool,
          'data/guide/manifest.json',
        );
        assert.equal(replay.unchangedRevisions, 8);
        assert.deepEqual(
          (
            await pool.query(
              'SELECT article_id,version,record_hash FROM public.guide_published_article ORDER BY article_id',
            )
          ).rows,
          before,
        );
      },
    );

    await t.test(
      'compiled CLI imports into the explicit isolated target and reports counts',
      async () => {
        const dirs = await guideDirectory(t, guideFixture('draft'));
        const child = spawnSync(
          process.execPath,
          ['dist/scripts/import-guide.js', '--import', '--manifest', dirs.path],
          {
            encoding: 'utf8',
            env: {
              ...process.env,
              PGHOST: config.host,
              PGPORT: String(config.port),
              PGDATABASE: config.database,
              PGUSER: config.user,
              PGPASSWORD: config.password,
            },
          },
        );
        assert.equal(child.status, 0, child.stderr);
        const result = JSON.parse(child.stdout);
        assert.equal(result.mode, 'import');
        assert.equal(result.createdArticles, 1);
        assert.equal(result.insertedRevisions, 1);
        assert.equal(result.publicationActions.draft, 1);
      },
    );

    const f = await guideDirectory(t);
    const a = f.manifest.articles[0];
    let relationships;
    const current = async () =>
      (
        await pool.query(
          'SELECT version FROM public.guide_published_article WHERE article_id=$1',
          [a.id],
        )
      ).rows.map((r) => r.version);
    await t.test(
      'valid new import and exact replay report useful counts',
      async () => {
        const first = await importGuideDataset(pool, f.path);
        assert.equal(first.createdSections, 1);
        assert.equal(first.createdArticles, 1);
        assert.equal(first.publicationActions.published, 1);
        const replay = await importGuideDataset(pool, f.path);
        assert.equal(replay.unchangedRevisions, 1);
        assert.equal(replay.insertedRevisions, 0);
        assert.equal(replay.unchangedSections, 1);
        assert.equal(replay.updatedSections, 0);
        assert.deepEqual(await current(), [1]);
        relationships = await protectedRelationships(pool, a.id);
        assert.equal(
          (
            await pool.query(
              'SELECT count(*)::int AS n FROM public.ai_current_article_chunk WHERE article_id=$1',
              [a.id],
            )
          ).rows[0].n,
          1,
        );
      },
    );
    await t.test(
      'same-version conflict and immutable article/section identities are rejected',
      async () => {
        for (const change of [
          { summary: 'different' },
          { slug: 'different' },
          { locale: 'ar' },
          { translationKey: 'backfill' },
        ]) {
          await f.save({ ...f.manifest, articles: [{ ...a, ...change }] });
          await assert.rejects(
            importGuideDataset(pool, f.path),
            /different canonical hash|immutable|different article UUID/,
          );
        }
        const renamed = JSON.parse(JSON.stringify(f.manifest));
        renamed.sections[0].slug = 'renamed';
        await f.save(renamed);
        await assert.rejects(
          importGuideDataset(pool, f.path),
          /immutable section/,
        );
        const collision = guideFixture();
        collision.articles[0].slug = a.slug;
        await f.save(collision);
        await assert.rejects(
          importGuideDataset(pool, f.path),
          /different article UUID/,
        );
        await f.save();
        assert.deepEqual(await current(), [1]);
      },
    );
    await t.test(
      'draft retains prior publication and later publish updates evidence without deleting history',
      async () => {
        await f.save({
          ...f.manifest,
          articles: [
            {
              ...a,
              version: 2,
              publication: 'draft',
              summary: 'Draft revision',
            },
          ],
        });
        await importGuideDataset(pool, f.path);
        assert.deepEqual(await current(), [1]);
        assert.equal(
          (
            await pool.query(
              'SELECT count(*)::int AS n FROM public.ai_current_article_chunk WHERE article_id=$1',
              [a.id],
            )
          ).rows[0].n,
          1,
        );
        await f.save({
          ...f.manifest,
          articles: [
            { ...a, version: 4, summary: 'Published higher revision' },
          ],
        });
        await importGuideDataset(pool, f.path);
        assert.deepEqual(await current(), [4]);
        assert.equal(
          (
            await pool.query(
              'SELECT count(*)::int AS n FROM public.ai_current_article_chunk WHERE article_id=$1',
              [a.id],
            )
          ).rows[0].n,
          0,
        );
        await f.save({ ...f.manifest, articles: [{ ...a, version: 3 }] });
        await assert.rejects(
          importGuideDataset(pool, f.path),
          /older revision/,
        );
        await f.save();
        assert.equal(
          (await importGuideDataset(pool, f.path)).unchangedRevisions,
          1,
        );
        assert.deepEqual(await current(), [4]);
      },
    );
    await t.test(
      'withdrawal and future/expired windows never revive an older publication',
      async () => {
        for (const [version, publication, window] of [
          [5, 'unpublished', {}],
          [6, 'published', { validFrom: '9998-01-01T00:00:00Z' }],
          [7, 'published', { validUntil: '2001-01-01T00:00:00Z' }],
        ]) {
          await f.save({
            ...f.manifest,
            articles: [{ ...a, version, publication, ...window }],
          });
          await importGuideDataset(pool, f.path);
          assert.deepEqual(await current(), []);
          const pointers = (
            await pool.query(
              'SELECT latest_version,published_version FROM public.guide_article WHERE id=$1',
              [a.id],
            )
          ).rows[0];
          assert.equal(pointers.latest_version, version);
          assert.equal(
            pointers.published_version,
            publication === 'unpublished' ? null : version,
          );
        }
        await f.save({ ...f.manifest, articles: [{ ...a, version: 8 }] });
        await importGuideDataset(pool, f.path);
        assert.deepEqual(await current(), [8]);
      },
    );
    await t.test(
      'bookmarks, citations, exact source rows, index rows, chunks and vectors survive revisions',
      async () => {
        const citation = (
          await pool.query(
            `SELECT c.article_version,s.url,s.locator FROM public.ai_citation c
      JOIN public.guide_article_source s ON(s.article_id,s.version,s.source_key)=(c.article_id,c.article_version,c.source_key)
      WHERE c.assistant_message_id=$1`,
            [relationships.answer],
          )
        ).rows;
        assert.deepEqual(citation, [
          {
            article_version: 1,
            url: a.sources[0].url,
            locator: a.sources[0].locator,
          },
        ]);
        assert.equal(
          (
            await pool.query(
              'SELECT count(*)::int AS n FROM public.guide_bookmark WHERE user_id=$1 AND article_id=$2',
              [relationships.owner, a.id],
            )
          ).rows[0].n,
          1,
        );
        assert.equal(
          (
            await pool.query(
              'SELECT count(*)::int AS n FROM public.ai_chunk_embedding WHERE chunk_id=$1',
              [relationships.chunk],
            )
          ).rows[0].n,
          1,
        );
        assert.equal(
          (
            await pool.query(
              'SELECT count(*)::int AS n FROM public.ai_article_index WHERE article_id=$1',
              [a.id],
            )
          ).rows[0].n,
          1,
        );
        assert.equal(
          (
            await pool.query(
              'SELECT count(*)::int AS n FROM public.guide_article_revision WHERE article_id=$1',
              [a.id],
            )
          ).rows[0].n,
          7,
        );
      },
    );
    await t.test(
      'section movement recomputes omitted descendants and preserves omitted metadata/articles',
      async () => {
        const root = guideFixture().sections[0];
        const child = guideFixture().sections[0];
        const leaf = guideFixture().sections[0];
        const destination = guideFixture().sections[0];
        child.parentId = root.id;
        leaf.parentId = child.id;
        const data = {
          schemaVersion: 1,
          sections: [leaf, child, root, destination],
          articles: [],
        };
        const dirs = await guideDirectory(t, data);
        await importGuideDataset(pool, dirs.path);
        const before = (
          await pool.query(
            'SELECT count(*)::int AS n FROM public.guide_article',
          )
        ).rows[0].n;
        // Omit leaf: only its derived depth may change when its ancestor moves.
        await dirs.save({
          schemaVersion: 1,
          sections: [destination, { ...root, parentId: destination.id }],
          articles: [],
        });
        const result = await importGuideDataset(pool, dirs.path);
        assert.equal(result.updatedSections, 3);
        const graph = (
          await pool.query(
            'SELECT id,parent_id,depth,labels FROM public.guide_section WHERE id=ANY($1::uuid[])',
            [data.sections.map((s) => s.id)],
          )
        ).rows;
        assert.equal(graph.find((s) => s.id === leaf.id).depth, 3);
        assert.equal(graph.find((s) => s.id === child.id).depth, 2);
        assert.deepEqual(
          graph.find((s) => s.id === leaf.id).labels,
          leaf.labels,
        );
        assert.equal(
          (
            await pool.query(
              'SELECT count(*)::int AS n FROM public.guide_article',
            )
          ).rows[0].n,
          before,
        );
        await dirs.save({
          schemaVersion: 1,
          sections: [
            { ...root, parentId: destination.id },
            { ...destination, parentId: root.id },
          ],
          articles: [],
        });
        await assert.rejects(importGuideDataset(pool, dirs.path), /cycle/);
      },
    );
    await t.test(
      'late database failure rolls back sections, identities, revisions, sources and pointers',
      async () => {
        const data = guideFixture();
        const second = {
          ...data.articles[0],
          id: randomUUID(),
          slug: 'rollback-' + randomUUID(),
          sources: [{ ...data.articles[0].sources[0], key: 'force-failure' }],
        };
        data.articles.push(second);
        const dirs = await guideDirectory(t, data);
        await pool.query(`CREATE FUNCTION public.guide_import_test_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.source_key='force-failure' THEN RAISE EXCEPTION 'synthetic rollback'; END IF; RETURN NEW; END $$`);
        await pool.query(
          'CREATE CONSTRAINT TRIGGER guide_import_test_failure AFTER INSERT ON public.guide_article_source DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.guide_import_test_failure()',
        );
        const snapshot = async () =>
          (
            await pool.query(`SELECT
      (SELECT count(*) FROM public.guide_section)::int AS sections,
      (SELECT count(*) FROM public.guide_article)::int AS articles,
      (SELECT count(*) FROM public.guide_article_revision)::int AS revisions,
      (SELECT count(*) FROM public.guide_article_source)::int AS sources`)
          ).rows[0];
        const before = await snapshot();
        try {
          await assert.rejects(importGuideDataset(pool, dirs.path), {
            code: 'P0001',
          });
          assert.deepEqual(await snapshot(), before);
        } finally {
          await pool.query(
            'DROP TRIGGER guide_import_test_failure ON public.guide_article_source',
          );
          await pool.query('DROP FUNCTION public.guide_import_test_failure()');
        }
        assert.deepEqual(await current(), [8]);
      },
    );
    await t.test(
      'Arabic UTF-8 and normalized canonical hash are stored exactly',
      async () => {
        const data = guideFixture('draft');
        data.articles[0].locale = 'ar';
        data.articles[0].title = 'دليل الطالب';
        const dirs = await guideDirectory(
          t,
          data,
          '## عنوان\r\n\r\nنص عربيّ.\r\n',
        );
        const loaded = (await loadGuideDataset(dirs.path)).articles[0];
        await importGuideDataset(pool, dirs.path);
        const stored = (
          await pool.query(
            'SELECT markdown,record_hash,search_text FROM public.guide_article_revision WHERE article_id=$1',
            [data.articles[0].id],
          )
        ).rows[0];
        assert.equal(stored.markdown, '## عنوان\n\nنص عربيّ.\n');
        assert.equal(stored.record_hash, loaded.hash);
        assert.match(stored.search_text, /نص عربيّ/);
      },
    );
    await t.test(
      'concurrent imports wait on the approved lock and produce one revision',
      async () => {
        const dirs = await guideDirectory(t);
        const holder = await pool.connect();
        await holder.query('BEGIN');
        await holder.query('SELECT pg_advisory_xact_lock(18022026,2)');
        const first = importGuideDataset(pool, dirs.path);
        const second = importGuideDataset(pool, dirs.path);
        // Capture rejections immediately while waiting to avoid unhandled promises on failure.
        const results = Promise.all([first, second]);
        results.catch(() => {});
        try {
          let waiting = 0;
          for (let attempt = 0; attempt < 100; attempt++) {
            waiting = (
              await holder.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory'
          AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND classid=18022026 AND objid=2 AND NOT granted`)
            ).rows[0].n;
            if (waiting === 2) break;
            await setTimeout(10);
          }
          assert.equal(
            waiting,
            2,
            'both importers must wait for the transaction lock',
          );
        } finally {
          await holder.query('COMMIT');
          holder.release();
        }
        const completed = await results;
        assert.deepEqual(
          completed.map((r) => r.insertedRevisions).sort(),
          [0, 1],
        );
        assert.deepEqual(
          completed.map((r) => r.unchangedRevisions).sort(),
          [0, 1],
        );
      },
    );
    await t.test(
      'stored hierarchy identities and manifest sources remain constraint protected',
      async () => {
        await assert.rejects(
          pool.query(
            'DELETE FROM public.guide_article_source WHERE article_id=$1 AND version=1',
            [a.id],
          ),
          { code: '23514' },
        );
        await assert.rejects(
          pool.query(
            "UPDATE public.guide_article_revision SET title='edit' WHERE article_id=$1",
            [a.id],
          ),
          { code: '23514' },
        );
        const migrated = (
          await pool.query(
            'SELECT count(*)::int AS n FROM public.schema_migrations',
          )
        ).rows[0].n;
        assert.equal(migrated, 23);
        const production = JSON.parse(
          await readFile('data/guide/production/manifest.json', 'utf8'),
        );
        assert.ok(production.articles.every((r) => r.publication === 'draft'));
        // Ensure the fixture file remains valid for any final inspection; no production file touched.
        await writeFile(
          join(f.directory, 'articles/body.md'),
          'Synthetic fixture remains local.\n',
        );
      },
    );
  },
);
