import {
  EmbeddingError,
  validateEmbedding,
  type EmbeddingProvider,
} from '../../integrations/openai/embeddings.js';
import { chunkPublishedArticle } from './knowledge-chunker.js';
import type {
  EmbeddingTarget,
  KnowledgeIndexRepository,
} from './knowledge-index.repository.js';
import type { EmbeddingProfile } from './knowledge.types.js';

interface IndexOptions {
  readonly batchSize: number;
  readonly concurrency: number;
  readonly retryFailed?: boolean;
  readonly articleId?: string;
  readonly signal?: AbortSignal;
}

interface IndexResult {
  readonly articleId: string;
  readonly version: number;
  readonly outcome: string;
  readonly reused: number;
  readonly embedded: number;
  readonly failureCode?: string;
}

// The adapter caps each request at four 30-second attempts plus three short backoffs.
const leaseMs = 180_000;

export class KnowledgeIndexer {
  constructor(
    private readonly repository: KnowledgeIndexRepository,
    private readonly profile: EmbeddingProfile,
    private readonly provider?: EmbeddingProvider,
  ) {}

  async run(options: IndexOptions): Promise<IndexResult[]> {
    const { signal, batchSize, concurrency } = options;
    if (
      !Number.isInteger(batchSize) ||
      batchSize < 1 ||
      batchSize > 64 ||
      !Number.isInteger(concurrency) ||
      concurrency < 1 ||
      concurrency > 8
    )
      throw new RangeError('Invalid indexing batch size or concurrency.');
    signal?.throwIfAborted();
    const articles = await this.repository.listPublished(options.articleId);
    let next = 0;
    let providerBlocked = false;
    const results: IndexResult[] = [];
    const workers = Array.from(
      { length: Math.min(concurrency, articles.length) },
      async () => {
        while (!signal?.aborted) {
          const article = articles[next++];
          if (!article) return;
          const provider = providerBlocked ? undefined : this.provider;
          const prepared = await this.repository.prepare(
            article,
            chunkPublishedArticle(article),
            {
              embed: provider !== undefined,
              retryFailed: options.retryFailed ?? false,
              leaseMs,
            },
          );
          const identity = {
            articleId: article.articleId,
            version: article.version,
            reused: prepared.reused,
          };
          if (prepared.outcome !== 'leased' || !provider) {
            results.push({
              ...identity,
              outcome: prepared.outcome,
              embedded: 0,
            });
            continue;
          }
          const lease = prepared.lease;
          const byHash = new Map<string, EmbeddingTarget[]>();
          for (const target of lease.missing) {
            const same = byHash.get(target.inputHash);
            if (same) same.push(target);
            else byHash.set(target.inputHash, [target]);
          }
          const groups = [...byHash.values()];
          let embedded = 0;
          let owned = true;
          try {
            for (let start = 0; start < groups.length; start += batchSize) {
              signal?.throwIfAborted();
              if (providerBlocked) break;
              if (!(await this.repository.renew(lease))) {
                owned = false;
                break;
              }
              const batch = groups.slice(start, start + batchSize);
              const inputs = batch.map(([target]) => {
                if (!target) throw new Error('Missing embedding target.');
                return target.embeddingInput;
              });
              const vectors = await provider.embed(inputs, signal);
              signal?.throwIfAborted();
              if (vectors.length !== batch.length)
                throw new EmbeddingError('EMBEDDING_INVALID_RESPONSE');
              const writes = batch.flatMap((targets, index) => {
                const vector = validateEmbedding(
                  vectors[index],
                  this.profile.dimensions,
                );
                return targets.map(({ id, inputHash }) => ({
                  id,
                  inputHash,
                  vector,
                }));
              });
              if (!(await this.repository.saveBatch(lease, writes))) {
                owned = false;
                break;
              }
              embedded += vectors.length;
            }
            let outcome = 'lease-lost';
            if (owned) {
              if (providerBlocked && embedded < groups.length)
                outcome = (await this.repository.release(lease))
                  ? 'pending'
                  : 'lease-lost';
              else outcome = await this.repository.complete(lease);
            }
            results.push({ ...identity, outcome, embedded });
          } catch (error) {
            if (signal?.aborted) {
              await this.repository.release(lease);
              return;
            }
            if (!(error instanceof EmbeddingError)) {
              await this.repository.release(lease, {
                code: 'INDEX_WRITE_FAILED',
                retryMs: 30_000,
              });
              throw error;
            }
            if (
              [
                'EMBEDDING_UNAUTHORIZED',
                'EMBEDDING_QUOTA',
                'EMBEDDING_KEY_REQUIRED',
              ].includes(error.code)
            )
              providerBlocked = true;
            const owned = await this.repository.release(lease, {
              code: error.code,
              retryMs: error.retryable
                ? Math.max(15_000, error.retryAfterMs)
                : null,
            });
            results.push({
              ...identity,
              outcome: owned ? 'failed' : 'lease-lost',
              embedded,
              failureCode: error.code,
            });
          }
        }
      },
    );
    const settled = await Promise.allSettled(workers);
    signal?.throwIfAborted();
    const failed = settled.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
    return results.sort((a, b) => a.articleId.localeCompare(b.articleId));
  }
}
