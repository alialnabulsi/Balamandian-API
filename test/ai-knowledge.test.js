import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import {
  OpenAiEmbeddings,
  readEmbeddingOptions,
  validateEmbedding,
} from '../dist/integrations/openai/embeddings.js';
import {
  chunkPublishedArticle,
  estimateKnowledgeTokens,
} from '../dist/modules/ai-assistant/knowledge-chunker.js';
import { KnowledgeRetrieval } from '../dist/modules/ai-assistant/knowledge-retrieval.service.js';
import { initialEmbeddingProfile } from '../dist/modules/ai-assistant/knowledge.types.js';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const article = {
  articleId: 'fictional-article',
  version: 1,
  title: 'Example student guide',
  locale: 'en',
};

test('chunker keeps headings, lists, table rows and Unicode boundaries with stable hashes', () => {
  const rows = Array.from(
    { length: 90 },
    (_, i) =>
      `| Row ${i} | Information item for a partly filled campus register |`,
  );
  const paragraph = 'فقرة عن التسجيل للطلاب خلال الفصل الدراسي. '.repeat(150);
  const markdown = `# Overview\n\n- First item\n- Second item\n\n## Schedules\n\n| Schedule | Description |\n| --- | --- |\n${rows.join('\n')}\n\n# التسجيل\n\n${paragraph}\n\n${'🙂'.repeat(640)}`;
  const chunks = chunkPublishedArticle({ ...article, markdown });
  assert.deepEqual(
    chunks,
    chunkPublishedArticle({
      ...article,
      markdown: markdown.replaceAll('\n', '\r\n'),
    }),
  );
  assert.equal(chunks[0].body, '- First item\n- Second item');
  const tables = chunks.filter((chunk) =>
    chunk.headingPath.includes('Schedules'),
  );
  assert.ok(tables.length > 1);
  assert.ok(
    tables.every((chunk) =>
      chunk.body.startsWith('| Schedule | Description |\n| --- | --- |'),
    ),
  );
  assert.deepEqual(
    tables.flatMap((chunk) => chunk.body.split('\n').slice(2)),
    rows,
  );
  assert.ok(
    chunks.filter((chunk) => chunk.headingPath[0] === 'التسجيل').length > 2,
  );
  for (const [index, chunk] of chunks.entries()) {
    assert.equal(chunk.ordinal, index);
    assert.equal(chunk.contentHash, hash(chunk.body));
    assert.equal(chunk.inputHash, hash(chunk.embeddingInput));
    assert.ok(chunk.embeddingInput.startsWith(article.title));
    assert.ok(estimateKnowledgeTokens(chunk.embeddingInput) <= 420);
    assert.ok(chunk.body.isWellFormed());
  }
  assert.deepEqual(
    chunkPublishedArticle({
      ...article,
      markdown: '# Empty\n\n---\n\n<!-- private editor note -->',
    }),
    [],
  );
});

const model = { model: 'embedding-test', dimensions: 3 };
const options = {
  apiKey: 'fixture-key',
  concurrency: 1,
  timeoutMs: 1_000,
  maxRetries: 2,
  batchSize: 4,
};
const json = (data, status = 200, headers = {}) =>
  new globalThis.Response(JSON.stringify(data), { status, headers });
const good = (vectors) =>
  json({
    model: model.model,
    data: vectors.map((embedding, index) => ({ index, embedding })).reverse(),
  });

test('OpenAI adapter batches and reorders validated vectors, honours Retry-After and avoids permanent retries', async () => {
  const sent = [];
  const waits = [];
  const provider = new OpenAiEmbeddings(
    model,
    options,
    async (url, request) => {
      assert.equal(url, 'https://api.openai.com/v1/embeddings');
      assert.equal(request.redirect, 'error');
      assert.equal(request.headers.Authorization, 'Bearer fixture-key');
      sent.push(JSON.parse(request.body));
      return sent.length === 1
        ? json({ error: { code: 'rate_limit_exceeded' } }, 429, {
            'Retry-After': '1',
          })
        : good([
            [1, 0, 0],
            [0, 1, 0],
          ]);
    },
    async (ms) => waits.push(ms),
  );
  assert.deepEqual(await provider.embed(['A', 'ب']), [
    [1, 0, 0],
    [0, 1, 0],
  ]);
  assert.deepEqual(sent, [
    {
      input: ['A', 'ب'],
      model: model.model,
      dimensions: 3,
      encoding_format: 'float',
    },
    sent[0],
  ]);
  assert.ok(waits[0] >= 1000);
  for (const [status, payload, code, headers] of [
    [
      401,
      { error: { message: 'private upstream text' } },
      'EMBEDDING_UNAUTHORIZED',
      {},
    ],
    [
      400,
      { error: { message: 'private upstream text' } },
      'EMBEDDING_REJECTED',
      {},
    ],
    [429, { error: { code: 'insufficient_quota' } }, 'EMBEDDING_QUOTA', {}],
    [429, {}, 'EMBEDDING_RATE_LIMITED', { 'Retry-After': '60' }],
  ]) {
    let calls = 0;
    const failure = new OpenAiEmbeddings(model, options, async () => {
      calls++;
      return json(payload, status, headers);
    });
    await assert.rejects(failure.embed(['A']), { code, message: code });
    assert.equal(calls, 1);
  }
  assert.throws(
    () => readEmbeddingOptions({ AI_EMBEDDING_MAX_RETRIES: '5' }),
    /AI_EMBEDDING_MAX_RETRIES/,
  );
  assert.equal(readEmbeddingOptions({}).apiKey, '');
});

test('OpenAI adapter rejects malformed batches and enforces cancellation, deadlines and concurrency', async () => {
  for (const value of [
    [1, 0],
    [1, NaN, 0],
    [Infinity, 0, 0],
    [0, 0, 0],
    [1e-80, 0, 0],
    [1e100, 0, 0],
  ])
    assert.throws(() => validateEmbedding(value, 3), {
      code: 'EMBEDDING_INVALID_RESPONSE',
    });
  const duplicates = new OpenAiEmbeddings(model, options, async () =>
    json({
      model: model.model,
      data: [
        { index: 0, embedding: [1, 0, 0] },
        { index: 0, embedding: [1, 0, 0] },
      ],
    }),
  );
  await assert.rejects(duplicates.embed(['A', 'B']), {
    code: 'EMBEDDING_INVALID_RESPONSE',
  });
  const slow = new OpenAiEmbeddings(
    model,
    { ...options, timeoutMs: 10, maxRetries: 0 },
    async (_url, { signal }) => {
      await sleep(500, undefined, { signal });
      return good([[1, 0, 0]]);
    },
  );
  const inFlight = slow.embed(['A']);
  await assert.rejects(slow.embed(['B']), { code: 'EMBEDDING_BUSY' });
  await assert.rejects(inFlight, { code: 'EMBEDDING_TIMEOUT' });
  const caller = new globalThis.AbortController();
  const cancelled = slow.embed(['A'], caller.signal);
  caller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
});

test('hybrid fusion deduplicates and diversifies, boosts eligible context and reports lexical fallback', async () => {
  const chunk = (articleId, ordinal, channel, rank) => ({
    articleId,
    ordinal,
    channel,
    rank,
    chunkId: `${articleId}-${ordinal}`,
    articleSlug: articleId,
    version: 1,
    title: articleId,
    locale: 'en',
    headingPath: [],
    body: `Body ${articleId} ${ordinal}`,
    contentHash: `${articleId}-${ordinal}`,
    value: channel === 'semantic' ? 0.15 : 2,
    sources: [],
  });
  const rows = [
    chunk('b', 0, 'lexical', 1),
    chunk('a', 0, 'lexical', 2),
    chunk('a', 1, 'lexical', 3),
    chunk('a', 0, 'semantic', 1),
    chunk('a', 1, 'semantic', 2),
    chunk('b', 0, 'semantic', 3),
    chunk('c', 0, 'semantic', 4),
    { ...chunk('weak-tail', 0, 'semantic', 5), value: 0.45 },
  ];
  const repository = {
    candidates: async ({ vector, text }) =>
      text === 'unknown'
        ? []
        : vector
          ? rows
          : rows.filter((row) => row.channel === 'lexical'),
  };
  const goodProvider = { embed: async () => [[1, ...Array(1535).fill(0)]] };
  const retrieval = new KnowledgeRetrieval(
    repository,
    initialEmbeddingProfile,
    goodProvider,
  );
  const result = await retrieval.retrieve({ query: 'Evidence' });
  assert.deepEqual(
    result.evidence.map((item) => item.chunkId),
    ['a-0', 'b-0', 'c-0', 'a-1'],
  );
  assert.equal(result.evidence[0].ranking.score, 1 / 62 + 1 / 61);
  const boosted = await retrieval.retrieve({
    query: 'Evidence',
    contextArticleId: 'b',
  });
  assert.equal(boosted.evidence[0].articleId, 'b');
  assert.equal(boosted.evidence[0].ranking.contextPreferred, true);
  assert.deepEqual(
    (await retrieval.retrieve({ query: 'unknown', contextArticleId: 'b' }))
      .evidence,
    [],
  );
  assert.deepEqual((await retrieval.retrieve({ query: '  ؟  ' })).evidence, []);
  const failed = new KnowledgeRetrieval(repository, initialEmbeddingProfile, {
    embed: () => Promise.reject(new Error('network')),
  });
  const fallback = await failed.retrieve({ query: 'Evidence' });
  assert.equal(fallback.embedding, 'failed');
  assert.deepEqual(fallback.evidence, fallback.lexicalEvidence);
  assert.deepEqual(fallback.semanticEvidence, []);
});
