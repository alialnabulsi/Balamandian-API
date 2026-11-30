import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';
import { URL, pathToFileURL } from 'node:url';
import { readDatabaseConfig } from '../../dist/config/database.js';
import { seedGuideStarter } from '../../dist/scripts/seed-guide.js';
import {
  readMigrations,
  runMigrations,
} from '../../dist/shared/database/migrations.js';
import {
  createDatabasePool,
  verifyDatabase,
} from '../../dist/shared/database/pool.js';

const canonical = new URL('../../database/migrations/', import.meta.url);
const articleId = '30da0077-8a8f-4acd-a6a2-2217e7b58ee8';
const sectionId = '809482c3-4947-43b3-8c16-db7ec913da6f';
const profileId = 'openai-text-embedding-3-small-1536';
const hash = 'a'.repeat(64);
const basisVector = JSON.stringify([1, ...Array(1535).fill(0)]);

async function isolatedDatabase(t) {
  const config = readDatabaseConfig();
  const admin = createDatabasePool(config);
  const database = `balamandian_guide_ai_${randomUUID().replaceAll('-', '')}_test`;
  assert.match(database, /^balamandian_guide_ai_[0-9a-f]{32}_test$/);
  assert.notEqual(database, config.database);
  await admin.query(`CREATE DATABASE "${database}"`);
  const pool = createDatabasePool({ ...config, database });
  t.after(async () => {
    try {
      await pool.end();
      await admin.query(`DROP DATABASE "${database}"`);
    } finally {
      await admin.end();
    }
  });
  await verifyDatabase(pool);
  return pool;
}

async function ledger(pool) {
  return (
    await pool.query(
      'SELECT version, name, checksum FROM public.schema_migrations ORDER BY version',
    )
  ).rows;
}

async function account(pool, name) {
  const owner = (
    await pool.query(
      `INSERT INTO public.app_user (sis_user_id, institutional_email, email_verified_at)
    VALUES ($1, $2, CURRENT_TIMESTAMP) RETURNING id`,
      [name, `${name}@example.invalid`],
    )
  ).rows[0].id;
  const session = (
    await pool.query(
      `INSERT INTO public.app_session (user_id, token_hash, expires_at)
    VALUES ($1, $2, CURRENT_TIMESTAMP + interval '1 day') RETURNING id`,
      [owner, randomBytes(32).toString('hex')],
    )
  ).rows[0].id;
  return { owner, session };
}

async function transaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function appendRevision(pool, version, publication, interval = {}) {
  await transaction(pool, async (client) => {
    await client.query(
      `INSERT INTO public.guide_article_revision
      (article_id, version, locale, section_id, title, summary, markdown, search_text,
      verified_on, publication, source_count, record_hash, valid_from, valid_until)
      SELECT article_id, $2, locale, section_id, title, summary, markdown, search_text,
      verified_on, $3, source_count, record_hash, $4, $5 FROM public.guide_article_revision
      WHERE article_id = $1 AND version = 1`,
      [
        articleId,
        version,
        publication,
        interval.from ?? null,
        interval.until ?? null,
      ],
    );
    await client.query(
      `INSERT INTO public.guide_article_source (article_id, version, source_key, url, label)
      SELECT article_id, $2, source_key, url, label FROM public.guide_article_source
      WHERE article_id = $1 AND version = 1`,
      [articleId, version],
    );
    await client.query(
      `UPDATE public.guide_article SET latest_version = $2, published_version =
      CASE $3 WHEN 'published' THEN $2 WHEN 'unpublished' THEN NULL ELSE published_version END
      WHERE id = $1`,
      [articleId, version, publication],
    );
  });
}

test('fresh and upgraded databases agree on checksums and starter data, and failed DDL rolls back', async (t) => {
  const fresh = await isolatedDatabase(t);
  const upgrade = await isolatedDatabase(t);
  const files = await readMigrations(canonical);
  const expected = files.map(({ version, name, checksum }) => ({
    version,
    name,
    checksum,
  }));
  assert.deepEqual(
    expected.map(({ version }) => version),
    Array.from({ length: 23 }, (_, i) => i + 1),
  );
  assert.equal((await runMigrations(fresh)).length, 23);
  assert.deepEqual(await ledger(fresh), expected);
  assert.deepEqual(await runMigrations(fresh), []);

  const folder = await mkdtemp(join(tmpdir(), 'guide-ai-migrations-'));
  t.after(() => rm(folder, { recursive: true }));
  const copy = pathToFileURL(folder + sep);
  for (const { name } of files.slice(0, 17))
    await copyFile(new URL(name, canonical), new URL(name, copy));
  assert.equal((await runMigrations(upgrade, copy)).length, 17);
  const oldLedger = await ledger(upgrade);
  const retained = await account(upgrade, 'retained-user');

  for (const { name } of files.slice(17))
    await copyFile(new URL(name, canonical), new URL(name, copy));
  await writeFile(new URL('0024_expected_failure.sql', copy), 'SELECT 1 / 0;');
  await assert.rejects(runMigrations(upgrade, copy), { code: '22012' });
  assert.deepEqual(await ledger(upgrade), oldLedger);
  assert.deepEqual(
    (
      await upgrade.query(`SELECT to_regclass('public.guide_article') AS guide,
    EXISTS (SELECT FROM pg_extension WHERE extname='vector') AS vector`)
    ).rows,
    [{ guide: null, vector: false }],
  );
  assert.equal((await runMigrations(upgrade)).length, 6);
  assert.deepEqual(await ledger(upgrade), expected);
  assert.deepEqual(await runMigrations(upgrade), []);
  assert.equal(
    (
      await upgrade.query(
        'SELECT user_id FROM public.app_session WHERE id=$1',
        [retained.session],
      )
    ).rows[0].user_id,
    retained.owner,
  );

  assert.deepEqual(
    (
      await Promise.all([seedGuideStarter(fresh), seedGuideStarter(fresh)])
    ).sort(),
    [0, 8],
  );
  assert.equal(await seedGuideStarter(upgrade), 8);
  const inventory =
    'SELECT article_id, version, record_hash FROM public.guide_published_article ORDER BY article_id';
  assert.deepEqual(
    (await upgrade.query(inventory)).rows,
    (await fresh.query(inventory)).rows,
  );
  assert.equal(
    (
      await fresh.query(`SELECT slug FROM public.guide_published_article WHERE locale='ar'
    AND search_vector @@ websearch_to_tsquery(public.guide_search_config(locale), public.guide_normalize_search('التَّقويم'))`)
    ).rows[0].slug,
    'academic-calendar-ar',
  );
});

test('Guide publication, generation ownership, and durable citations survive index retirement', async (t) => {
  const pool = await isolatedDatabase(t);
  await runMigrations(pool);
  await pool.query(
    await readFile(
      new URL('../fixtures/guide-ai.sql', import.meta.url),
      'utf8',
    ),
  );
  const current = () =>
    pool.query(
      'SELECT version FROM public.guide_published_article WHERE article_id=$1',
      [articleId],
    );
  const vector = (
    await pool.query(
      `SELECT vector_dims($1::vector) AS dimensions,
    $1::vector <=> $1::vector AS distance FROM pg_extension WHERE extname='vector'`,
      [basisVector],
    )
  ).rows[0];
  assert.deepEqual(vector, { dimensions: 1536, distance: 0 });
  assert.equal((await current()).rows[0].version, 1);
  await assert.rejects(
    pool.query(
      'UPDATE public.guide_section SET parent_id=id, depth=1 WHERE id=$1',
      [sectionId],
    ),
    { code: '23503' },
  );
  await assert.rejects(
    pool.query(
      'UPDATE public.guide_article_revision SET markdown=$2 WHERE article_id=$1',
      [articleId, 'edited'],
    ),
    { code: '23514' },
  );
  await assert.rejects(
    pool.query('DELETE FROM public.guide_article_source WHERE article_id=$1', [
      articleId,
    ]),
    { code: '23514' },
  );
  await assert.rejects(
    pool.query(
      `INSERT INTO public.guide_article_source(article_id, version, source_key, url, label)
    VALUES ($1,1,'late','https://example.invalid','Late source')`,
      [articleId],
    ),
    { code: '23514' },
  );
  await assert.rejects(
    pool.query(
      'UPDATE public.guide_article SET published_version=NULL WHERE id=$1',
      [articleId],
    ),
    { code: '23514' },
  );

  const { owner, session } = await account(pool, 'first-user');
  const other = await account(pool, 'other-user');
  await pool.query(
    'INSERT INTO public.guide_bookmark(user_id, article_id) VALUES ($1,$2), ($3,$2)',
    [owner, articleId, other.owner],
  );
  await assert.rejects(
    pool.query(
      'INSERT INTO public.guide_bookmark(user_id, article_id) VALUES ($1,$2)',
      [owner, articleId],
    ),
    { code: '23505' },
  );
  const conversation = (
    await pool.query(
      `INSERT INTO public.ai_conversation(user_id,title) VALUES ($1,'Test conversation') RETURNING id`,
      [owner],
    )
  ).rows[0].id;
  await assert.rejects(
    pool.query('UPDATE public.ai_conversation SET user_id=$2 WHERE id=$1', [
      conversation,
      other.owner,
    ]),
    { code: '23514' },
  );
  await assert.rejects(
    pool.query(
      `INSERT INTO public.ai_message(conversation_id,role,turn_no,attempt_no) VALUES ($1,'assistant',1,1)`,
      [conversation],
    ),
    { code: '23503' },
  );
  const userMessage = (
    await pool.query(
      `INSERT INTO public.ai_message(conversation_id,role,turn_no,attempt_no,body)
    VALUES ($1,'user',1,0,'What is available?') RETURNING id`,
      [conversation],
    )
  ).rows[0].id;
  const assistant = async (attempt) =>
    (
      await pool.query(
        `INSERT INTO public.ai_message(conversation_id,role,turn_no,attempt_no)
    VALUES ($1,'assistant',1,$2) RETURNING id`,
        [conversation, attempt],
      )
    ).rows[0].id;
  const answer = await assistant(1);
  const alternative = await assistant(2);
  const generation = (message, origin, key) =>
    pool.query(
      `INSERT INTO public.ai_generation
    (conversation_id,assistant_message_id,origin_session_id,request_key,request_hash,model,prompt_version,deadline_at)
    VALUES ($1,$2,$3,$4,$5,'fictional-model','1', CURRENT_TIMESTAMP+interval '1 minute') RETURNING id`,
      [conversation, message, origin, key, hash],
    );
  const requestKey = randomUUID();
  await assert.rejects(generation(answer, other.session, requestKey), {
    code: '23514',
  });
  await assert.rejects(generation(userMessage, session, requestKey), {
    code: '23503',
  });
  const generationId = (await generation(answer, session, requestKey)).rows[0]
    .id;
  await assert.rejects(generation(alternative, session, randomUUID()), {
    code: '23505',
  });
  const finish = `UPDATE public.ai_generation SET status='completed', finished_at=CURRENT_TIMESTAMP WHERE id=$1`;
  await assert.rejects(pool.query(finish, [generationId]), { code: '23514' });
  const citation = `INSERT INTO public.ai_citation(assistant_message_id,ordinal,article_id,article_version,source_key)
    VALUES ($1,1,$2,1,$3)`;
  await assert.rejects(
    pool.query(citation, [answer, articleId, 'synthetic-source']),
    { code: '23514' },
  );
  await transaction(pool, async (client) => {
    await client.query(
      "UPDATE public.ai_message SET body='Grounded fixture' WHERE id=$1",
      [answer],
    );
    await client.query(finish, [generationId]);
    await client.query(citation, [answer, articleId, 'synthetic-source']);
  });
  await assert.rejects(generation(alternative, session, requestKey), {
    code: '23505',
  });
  await generation(alternative, session, randomUUID());
  await pool.query(
    `UPDATE public.ai_generation SET status='cancelled', finished_at=CURRENT_TIMESTAMP WHERE assistant_message_id=$1`,
    [alternative],
  );
  await assert.rejects(
    pool.query(
      `UPDATE public.ai_generation SET status='cancelled' WHERE id=$1`,
      [generationId],
    ),
    { code: '23514' },
  );
  await pool.query(
    'INSERT INTO public.ai_feedback(assistant_message_id,vote) VALUES ($1,1)',
    [answer],
  );
  await pool.query(
    `INSERT INTO public.ai_usage_window(user_id,window_kind,window_start,requests) VALUES ($1,'day',CURRENT_DATE,1)`,
    [owner],
  );

  const chunkId = (
    await pool.query(
      `INSERT INTO public.ai_article_chunk(article_id,article_version,chunker_version,ordinal,body,content_hash,locale)
    VALUES ($1,1,'1',0,'Grounded fixture',$2,'en') RETURNING id`,
      [articleId, hash],
    )
  ).rows[0].id;
  const embedding = `INSERT INTO public.ai_chunk_embedding(chunk_id,profile_id,dimensions,input_hash,embedding) VALUES ($1,$2,1536,$3,$4)`;
  await assert.rejects(
    pool.query(embedding, [chunkId, profileId, hash, '[1,0]']),
    { code: '23514' },
  );
  await assert.rejects(
    pool.query(embedding, [
      chunkId,
      profileId,
      hash,
      JSON.stringify(Array(1536).fill(0)),
    ]),
    { code: '23514' },
  );
  await pool.query(embedding, [chunkId, profileId, hash, basisVector]);
  const currentChunks = () =>
    pool.query(
      'SELECT id FROM public.ai_current_article_chunk WHERE article_id=$1',
      [articleId],
    );
  assert.equal((await currentChunks()).rows[0].id, chunkId);

  await appendRevision(pool, 2, 'draft');
  assert.equal((await current()).rows[0].version, 1);
  await appendRevision(pool, 3, 'published');
  assert.equal((await current()).rows[0].version, 3);
  assert.equal((await currentChunks()).rowCount, 0);
  await appendRevision(pool, 4, 'published', { from: '2099-01-01T00:00:00Z' });
  assert.equal((await current()).rowCount, 0);
  await appendRevision(pool, 5, 'published', { until: '2000-01-01T00:00:00Z' });
  assert.equal((await current()).rowCount, 0);
  await appendRevision(pool, 6, 'published');
  await appendRevision(pool, 7, 'unpublished');
  assert.equal((await current()).rowCount, 0);
  assert.equal((await currentChunks()).rowCount, 0);
  await pool.query('DELETE FROM public.ai_article_chunk WHERE id=$1', [
    chunkId,
  ]);
  assert.equal(
    (
      await pool.query(
        'SELECT FROM public.ai_chunk_embedding WHERE chunk_id=$1',
        [chunkId],
      )
    ).rowCount,
    0,
  );
  assert.equal(
    (
      await pool.query(
        `SELECT s.label FROM public.ai_citation c JOIN public.guide_article_source s
    ON (s.article_id,s.version,s.source_key)=(c.article_id,c.article_version,c.source_key)
    WHERE c.assistant_message_id=$1`,
        [answer],
      )
    ).rows[0].label,
    'Synthetic test source',
  );
  await pool.query('DELETE FROM public.ai_conversation WHERE id=$1', [
    conversation,
  ]);
  assert.equal(
    (
      await pool.query(
        'SELECT FROM public.ai_citation WHERE assistant_message_id=$1',
        [answer],
      )
    ).rowCount,
    0,
  );
  assert.equal(
    (
      await pool.query('SELECT FROM public.ai_usage_window WHERE user_id=$1', [
        owner,
      ])
    ).rowCount,
    1,
  );
  await pool.query('DELETE FROM public.app_user WHERE id=$1', [owner]);
  assert.equal(
    (
      await pool.query(
        'SELECT user_id FROM public.guide_bookmark WHERE article_id=$1',
        [articleId],
      )
    ).rows[0].user_id,
    other.owner,
  );
});
