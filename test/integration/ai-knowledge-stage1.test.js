import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { URL } from 'node:url';
import { readDatabaseConfig } from '../../dist/config/database.js';
import { EmbeddingError } from '../../dist/integrations/openai/embeddings.js';
import {
  chunkPublishedArticle,
  chunkerVersion,
} from '../../dist/modules/ai-assistant/knowledge-chunker.js';
import {
  evaluateKnowledgeRetrieval,
  loadKnowledgeEvaluation,
} from '../../dist/modules/ai-assistant/knowledge-evaluation.js';
import { KnowledgeIndexRepository } from '../../dist/modules/ai-assistant/knowledge-index.repository.js';
import { KnowledgeIndexer } from '../../dist/modules/ai-assistant/knowledge-index.service.js';
import { KnowledgeRetrievalRepository } from '../../dist/modules/ai-assistant/knowledge-retrieval.repository.js';
import { KnowledgeRetrieval } from '../../dist/modules/ai-assistant/knowledge-retrieval.service.js';
import { loadEmbeddingProfile } from '../../dist/modules/ai-assistant/knowledge.types.js';
import { seedGuideStarter } from '../../dist/scripts/seed-guide.js';
import { runMigrations } from '../../dist/shared/database/migrations.js';
import {
  createDatabasePool,
  verifyDatabase,
} from '../../dist/shared/database/pool.js';

const syntheticId = '30da0077-8a8f-4acd-a6a2-2217e7b58ee8';
const options = { batchSize: 1, concurrency: 1, articleId: syntheticId };
const stops = new Set(
  'a an and are at about by can did do does earn find for from had has have how i in is it me my of on or that the their this to use was what when where which who will with you your أين كيف في من هل على عن'.split(
    ' ',
  ),
);

// Hashed bag of words tests retrieval mechanics only. It neither translates
// nor represents passages or queries using OpenAI model quality.
function mockVector(text) {
  const vector = Array(1536).fill(0);
  const tokens = new Set(
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [],
  );
  for (const token of tokens) {
    if (stops.has(token)) continue;
    const bucket =
      createHash('sha256').update(token).digest().readUInt32LE(0) % 1536;
    vector[bucket] = 1;
  }
  if (vector.every((value) => !value)) vector[0] = 1;
  return vector;
}
const mock = { embed: async (inputs) => inputs.map(mockVector) };

async function disposableDatabase(t) {
  const config = readDatabaseConfig();
  const admin = createDatabasePool(config);
  const database = `balamandian_ai_stage1_${randomUUID().replaceAll('-', '')}_test`;
  assert.match(database, /^balamandian_ai_stage1_[a-f0-9]{32}_test$/);
  assert.notEqual(database, config.database);
  try {
    await admin.query(`CREATE DATABASE "${database}"`);
  } catch (error) {
    await admin.end();
    throw error;
  }
  const pool = createDatabasePool({ ...config, database, max: 1 });
  t.after(async () => {
    try {
      await pool.end();
      await admin.query(`DROP DATABASE "${database}"`);
    } finally {
      await admin.end();
    }
  });
  await verifyDatabase(pool);
  await runMigrations(pool);
  return pool;
}

async function revision(
  pool,
  version,
  publication,
  markdown,
  applicability = null,
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO public.guide_article_revision
      (article_id,version,locale,section_id,title,summary,markdown,search_text,verified_on,publication,source_count,record_hash,valid_from,valid_until)
      SELECT article_id,$2,locale,section_id,title,summary,$4,$4,verified_on,$3,source_count,$5,
        CASE WHEN $6='future' THEN CURRENT_TIMESTAMP+interval '1 day' END,
        CASE WHEN $6='expired' THEN CURRENT_TIMESTAMP-interval '1 day' END
      FROM public.guide_article_revision WHERE article_id=$1 AND version=1`,
      [
        syntheticId,
        version,
        publication,
        markdown,
        createHash('sha256').update(String(version)).digest('hex'),
        applicability,
      ],
    );
    await client.query(
      `INSERT INTO public.guide_article_source(article_id,version,source_key,url,label)
      SELECT article_id,$2,source_key,url,label FROM public.guide_article_source WHERE article_id=$1 AND version=1`,
      [syntheticId, version],
    );
    await client.query(
      `UPDATE public.guide_article SET latest_version=$2,
      published_version=CASE $3 WHEN 'published' THEN $2 WHEN 'unpublished' THEN NULL ELSE published_version END
      WHERE id=$1`,
      [syntheticId, version, publication],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

test('Stage 1 PostgreSQL indexing, retrieval and reproducible starter evaluation', async (t) => {
  const pool = await disposableDatabase(t);
  assert.equal(await seedGuideStarter(pool), 8);
  const profile = await loadEmbeddingProfile(pool);
  const index = new KnowledgeIndexRepository(pool, profile);
  const repository = new KnowledgeRetrievalRepository(pool);
  const lexical = new KnowledgeRetrieval(repository, profile);

  await t.test(
    'prepare complete lexical chunk sets without a key and replay without rewriting chunks',
    async () => {
      const indexer = new KnowledgeIndexer(index, profile);
      const result = await indexer.run({ batchSize: 4, concurrency: 2 });
      assert.equal(result.length, 8);
      assert.ok(
        result.every(
          (item) => item.outcome === 'pending' && item.embedded === 0,
        ),
      );
      const before = (
        await pool.query('SELECT id FROM public.ai_article_chunk ORDER BY id')
      ).rows;
      assert.ok(before.length >= 8);
      assert.deepEqual(
        await indexer.run({ batchSize: 4, concurrency: 1 }),
        result,
      );
      assert.deepEqual(
        (await pool.query('SELECT id FROM public.ai_article_chunk ORDER BY id'))
          .rows,
        before,
      );
      assert.ok(
        (await index.status()).every(
          (item) =>
            item.state === 'pending' &&
            item.chunks > 0 &&
            item.embeddings === 0,
        ),
      );
      for (const [query, slug] of [
        ['Office of the Registrar transcript', 'registrar-services'],
        ['التَّقويم الأكاديمي', 'academic-calendar-ar'],
        ['OSA', 'student-affairs'],
      ]) {
        const hit = (await lexical.retrieve({ query })).evidence[0];
        assert.equal(hit.articleSlug, slug);
        assert.equal(hit.version, 1);
        assert.ok(
          hit.sources.every(
            (source) =>
              source.key &&
              source.url.startsWith('https://www.balamand.edu.lb/'),
          ),
        );
      }
      const mixed = await lexical.retrieve({
        query: 'التقويم الأكاديمي academic calendar',
      });
      assert.ok(mixed.evidence.some((hit) => hit.locale === 'ar'));
      assert.ok(mixed.evidence.some((hit) => hit.locale === 'en'));
      const paraphrase = await lexical.retrieve({
        query: 'كيف أعرف مواعيد حذف المقررات والعطل في السنة التي أدرس فيها؟',
      });
      assert.equal(paraphrase.evidence[0]?.articleSlug, 'academic-calendar-ar');
      assert.deepEqual(
        (await lexical.retrieve({ query: 'paleolithic whales in Europa' }))
          .evidence,
        [],
      );
    },
  );

  await t.test(
    'mocked embeddings persist once and all channels can be evaluated independently',
    async () => {
      let calls = 0;
      const provider = {
        embed: async (inputs) => {
          calls++;
          assert.equal(
            (await pool.query('SELECT 1 AS clear')).rows[0].clear,
            1,
          );
          return mock.embed(inputs);
        },
      };
      const indexer = new KnowledgeIndexer(index, profile, provider);
      const first = await indexer.run({ batchSize: 4, concurrency: 2 });
      assert.ok(
        first.every((item) => item.outcome === 'ready' && item.embedded > 0),
      );
      const totalCalls = calls;
      assert.ok(
        (await indexer.run({ batchSize: 4, concurrency: 2 })).every(
          (item) => item.outcome === 'unchanged',
        ),
      );
      assert.equal(calls, totalCalls);
      assert.ok(
        (await index.status()).every(
          (item) => item.state === 'ready' && item.chunks === item.embeddings,
        ),
      );
      const clock = new KnowledgeRetrieval(repository, profile, mock);
      const cases = await loadKnowledgeEvaluation();
      await clock.retrieve({ query: cases[0].question });
      const report = await evaluateKnowledgeRetrieval(clock, cases, 'mock');
      assert.equal(report.cases, 13);
      assert.equal(report.successfulEmbeddings, report.cases);
      assert.ok(report.lexical.top5 >= 0.7);
      const { outcomes, ...metrics } = report;
      t.diagnostic(
        `MOCK_EVALUATION ${JSON.stringify({ ...metrics, unsupportedOutcomes: outcomes.filter((item) => !item.expected.length).map(({ id, lexical, semantic, hybrid }) => ({ id, lexical, semantic, hybrid })) })}`,
      );
      const fallback = new KnowledgeRetrieval(repository, profile, {
        embed: async () => {
          throw new EmbeddingError('EMBEDDING_TIMEOUT', true);
        },
      });
      assert.deepEqual(
        (await fallback.retrieve({ query: 'academic calendar registration' }))
          .evidence,
        (await lexical.retrieve({ query: 'academic calendar registration' }))
          .evidence,
      );
      const exact = (
        await pool.query(
          `SELECT c.body,e.embedding::text AS vector,c.id FROM public.ai_chunk_embedding e
      JOIN public.ai_current_article_chunk c ON c.id=e.chunk_id WHERE e.profile_id=$1 ORDER BY c.article_id,c.ordinal LIMIT 1`,
          [profile.id],
        )
      ).rows[0];
      const exactRetrieval = new KnowledgeRetrieval(repository, profile, {
        embed: async () => [JSON.parse(exact.vector)],
      });
      const result = await exactRetrieval.retrieve({
        query: 'knowledge retrieval smoke case',
      });
      assert.equal(result.semanticEvidence[0].chunkId, exact.id);
      assert.equal(result.semanticEvidence[0].ranking.cosineDistance, 0);
      const otherVersion = new KnowledgeRetrieval(repository, profile, mock, {
        chunkerVersion: 'other-version',
      });
      assert.deepEqual(
        (
          await otherVersion.retrieve({
            query: 'academic calendar registration',
          })
        ).evidence,
        [],
      );
    },
  );

  await t.test(
    'leases recover, partial failures resume, same input is reused, and publication gates both channels',
    async (subtest) => {
      const database = (await pool.query('SELECT current_database() AS name'))
        .rows[0].name;
      const peerPool = createDatabasePool({
        ...readDatabaseConfig(),
        database,
        max: 1,
      });
      subtest.after(() => peerPool.end());
      const peer = new KnowledgeIndexRepository(peerPool, profile);
      await pool.query(
        await readFile(
          new URL('../fixtures/guide-ai.sql', import.meta.url),
          'utf8',
        ),
      );
      const text =
        '# Test observatory\n\nNebula beacon observatory protocol.\n\n## Check-in\n\nTelemetry badge confirmation.\n\n## Safety desk\n\nRadiometry schedule at the quarantine station.';
      await revision(pool, 2, 'published', text);
      const [current] = await index.listPublished(syntheticId);
      const chunks = chunkPublishedArticle(current);
      assert.equal(chunks.length, 3);
      const args = { embed: true, retryFailed: false, leaseMs: 180_000 };
      const concurrent = await Promise.all([
        index.prepare(current, chunks, args),
        peer.prepare(current, chunks, args),
      ]);
      const claims = concurrent.filter((item) => item.outcome === 'leased');
      assert.equal(claims.length, 1);
      const lease = claims[0].lease;
      assert.equal(
        (await index.prepare(current, chunks, args)).outcome,
        'busy',
      );
      await pool.query(
        `UPDATE public.ai_article_index SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE article_id=$1`,
        [syntheticId],
      );
      assert.equal(
        (await index.status()).find((item) => item.articleId === syntheticId)
          .state,
        'expired-lease',
      );
      const next = await index.prepare(current, chunks, args);
      assert.equal(next.outcome, 'leased');
      assert.notEqual(next.lease.token, lease.token);
      assert.equal(await index.renew(lease), false);
      assert.equal(await index.release(next.lease), true);

      const transmitted = [];
      let fail = true;
      const partial = new KnowledgeIndexer(index, profile, {
        embed: async (inputs) => {
          transmitted.push(inputs[0]);
          if (fail && transmitted.length === 2)
            throw new EmbeddingError('EMBEDDING_RATE_LIMITED', true, 60_000);
          return mock.embed(inputs);
        },
      });
      const [failure] = await partial.run(options);
      assert.equal(failure.outcome, 'failed');
      assert.equal(failure.embedded, 1);
      const stopped = (await index.status()).find(
        (item) => item.articleId === syntheticId,
      );
      assert.equal(stopped.embeddings, 1);
      assert.equal(stopped.failureCode, 'EMBEDDING_RATE_LIMITED');
      assert.ok(stopped.retryAt.getTime() > Date.now() + 45_000);
      assert.equal((await partial.run(options))[0].outcome, 'deferred');
      assert.equal(
        (await lexical.retrieve({ query: 'Telemetry badge confirmation' }))
          .evidence[0].articleId,
        syntheticId,
      );
      await pool.query(
        `UPDATE public.ai_article_index SET retry_at=clock_timestamp()-interval '1 second' WHERE article_id=$1`,
        [syntheticId],
      );
      fail = false;
      assert.equal((await partial.run(options))[0].embedded, 2);
      assert.equal(
        transmitted.filter((value) => value === transmitted[0]).length,
        1,
      );

      await revision(pool, 3, 'draft', text);
      assert.equal((await partial.run(options))[0].version, 2);
      assert.equal((await partial.run(options))[0].outcome, 'unchanged');
      await revision(pool, 4, 'published', text);
      const [reused] = await partial.run(options);
      assert.deepEqual(
        {
          version: reused.version,
          reused: reused.reused,
          embedded: reused.embedded,
        },
        { version: 4, reused: 3, embedded: 0 },
      );
      const retrieval = new KnowledgeRetrieval(repository, profile, mock);
      const result = await retrieval.retrieve({
        query: 'Nebula beacon observatory protocol',
      });
      assert.ok(
        result.evidence.some(
          (item) => item.articleId === syntheticId && item.version === 4,
        ),
      );
      assert.ok(
        result.evidence.every(
          (item) => item.articleId !== syntheticId || item.version === 4,
        ),
      );
      await pool.query(
        `DELETE FROM public.ai_article_chunk WHERE article_id=$1 AND article_version=4 AND ordinal=2`,
        [syntheticId],
      );
      assert.equal(
        (await index.status()).find((item) => item.articleId === syntheticId)
          .state,
        'pending',
      );
      assert.equal((await partial.run(options))[0].reused, 1);
      for (const [version, applicability] of [
        [5, 'future'],
        [6, 'expired'],
      ]) {
        await revision(pool, version, 'published', text, applicability);
        assert.deepEqual(await partial.run(options), []);
        const hidden = await retrieval.retrieve({
          query: 'Nebula beacon observatory protocol',
        });
        assert.ok(
          [...hidden.semanticEvidence, ...hidden.lexicalEvidence].every(
            (item) => item.articleId !== syntheticId,
          ),
        );
      }

      await revision(
        pool,
        7,
        'published',
        `${text}\n\n## Archive\n\nUnsupported records desk checkpoint.`,
      );
      const during = new KnowledgeIndexer(index, profile, {
        embed: async (inputs) => {
          await revision(pool, 8, 'unpublished', text);
          return mock.embed(inputs);
        },
      });
      const [superseded] = await during.run(options);
      assert.equal(superseded.outcome, 'lease-lost');
      assert.equal(superseded.embedded, 0);
      assert.deepEqual(await index.listPublished(syntheticId), []);
      assert.equal(
        (
          await pool.query(
            'SELECT count(*)::int AS count FROM public.ai_current_article_chunk WHERE article_id=$1 AND chunker_version=$2',
            [syntheticId, chunkerVersion],
          )
        ).rows[0].count,
        0,
      );
      assert.ok(
        (
          await pool.query(
            'SELECT count(*)::int AS count FROM public.ai_article_chunk WHERE article_id=$1',
            [syntheticId],
          )
        ).rows[0].count > 0,
      );
    },
  );
});
