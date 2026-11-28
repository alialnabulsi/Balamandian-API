import process from 'node:process';
import { readDatabaseConfig } from '../config/database.js';
import {
  EmbeddingError,
  OpenAiEmbeddings,
  readEmbeddingOptions,
} from '../integrations/openai/embeddings.js';
import { chunkerVersion } from '../modules/ai-assistant/knowledge-chunker.js';
import {
  evaluateKnowledgeRetrieval,
  loadKnowledgeEvaluation,
} from '../modules/ai-assistant/knowledge-evaluation.js';
import { KnowledgeIndexRepository } from '../modules/ai-assistant/knowledge-index.repository.js';
import { KnowledgeIndexer } from '../modules/ai-assistant/knowledge-index.service.js';
import { KnowledgeRetrievalRepository } from '../modules/ai-assistant/knowledge-retrieval.repository.js';
import { KnowledgeRetrieval } from '../modules/ai-assistant/knowledge-retrieval.service.js';
import { loadEmbeddingProfile } from '../modules/ai-assistant/knowledge.types.js';
import { createDatabasePool, verifyDatabase } from '../shared/database/pool.js';

function parseArguments(args: string[]) {
  const mode = args[0] && !args[0].startsWith('--') ? args.shift() : 'index';
  const articleId = args
    .find((arg) => arg.startsWith('--article='))
    ?.slice('--article='.length);
  const caseId = args
    .find((arg) => arg.startsWith('--case='))
    ?.slice('--case='.length);
  const live = args.includes('--live');
  const retryFailed = args.includes('--retry-failed');
  const flags = [
    ...(live ? ['--live'] : []),
    ...(retryFailed ? ['--retry-failed'] : []),
    ...(articleId ? [`--article=${articleId}`] : []),
    ...(caseId ? [`--case=${caseId}`] : []),
  ];
  if (
    !['index', 'status', 'evaluate'].includes(mode ?? '') ||
    args.length !== flags.length ||
    args.some((arg) => !flags.includes(arg)) ||
    (mode === 'status' && args.length > 0) ||
    (mode !== 'index' && (articleId || retryFailed)) ||
    (mode !== 'evaluate' && caseId) ||
    (articleId &&
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(articleId))
  )
    throw new Error(
      'Usage: index-guide [index [--article=UUID] [--retry-failed] | status | evaluate [--case=ID]] [--live]',
    );
  return { mode, articleId, caseId, live, retryFailed };
}

async function main() {
  const args = parseArguments(process.argv.slice(2));
  const options =
    args.mode === 'index' || args.live ? readEmbeddingOptions() : undefined;
  const pool = createDatabasePool(readDatabaseConfig());
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    await verifyDatabase(pool);
    const profile = await loadEmbeddingProfile(pool);
    const repository = new KnowledgeIndexRepository(pool, profile);
    if (args.mode === 'status') {
      const articles = await repository.status();
      const counts: Record<string, number> = {
        pending: 0,
        ready: 0,
        failed: 0,
        indexing: 0,
        'expired-lease': 0,
      };
      for (const article of articles)
        counts[article.state] = (counts[article.state] ?? 0) + 1;
      console.log(
        JSON.stringify(
          { profile: profile.id, chunkerVersion, counts, articles },
          null,
          2,
        ),
      );
      return;
    }
    const provider =
      args.live && options ? new OpenAiEmbeddings(profile, options) : undefined;
    if (args.mode === 'evaluate') {
      const retrieval = new KnowledgeRetrieval(
        new KnowledgeRetrievalRepository(pool),
        profile,
        provider,
      );
      const cases = await loadKnowledgeEvaluation(args.caseId);
      const report = await evaluateKnowledgeRetrieval(
        retrieval,
        cases,
        provider ? 'openai' : 'none',
        controller.signal,
      );
      console.log(JSON.stringify(report, null, 2));
      if (provider && report.successfulEmbeddings !== report.cases)
        process.exitCode = 1;
      return;
    }
    if (!options) throw new Error('Missing indexing options.');
    const results = await new KnowledgeIndexer(
      repository,
      profile,
      provider,
    ).run({
      batchSize: options.batchSize,
      concurrency: options.concurrency,
      retryFailed: args.retryFailed,
      ...(args.articleId ? { articleId: args.articleId } : {}),
      signal: controller.signal,
    });
    console.log(
      JSON.stringify(
        {
          profile: profile.id,
          chunkerVersion,
          mode: provider ? 'openai' : 'local-only',
          results,
        },
        null,
        2,
      ),
    );
    if (
      (args.articleId && !results.length) ||
      results.some((result) => result.outcome === 'failed')
    )
      process.exitCode = 1;
  } catch (error) {
    if (!controller.signal.aborted) throw error;
    console.error(
      'Guide indexing or evaluation cancelled. Saved batches were retained.',
    );
    process.exitCode = 130;
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    await pool.end();
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof EmbeddingError) console.error(error.code);
  else
    console.error(
      'Guide knowledge command failed. Check arguments, PostgreSQL setup and configuration.',
    );
  process.exitCode = 1;
}
