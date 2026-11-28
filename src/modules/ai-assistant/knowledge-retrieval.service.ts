import { performance } from 'node:perf_hooks';
import {
  validateEmbedding,
  type EmbeddingProvider,
} from '../../integrations/openai/embeddings.js';
import {
  chunkerVersion,
  estimateKnowledgeTokens,
} from './knowledge-chunker.js';
import type {
  KnowledgeRetrievalRepository,
  RankedChunk,
} from './knowledge-retrieval.repository.js';
import type { EmbeddingProfile } from './knowledge.types.js';

export interface RetrievalOptions {
  readonly chunkerVersion: string;
  readonly semanticLimit: number;
  readonly lexicalLimit: number;
  readonly maximumCosineDistance: number;
  readonly maximumEvidence: number;
  readonly maximumEvidenceTokens: number;
  readonly maximumPerArticle: number;
  readonly reciprocalRankK: number;
}

const defaults: RetrievalOptions = {
  chunkerVersion,
  semanticLimit: 20,
  lexicalLimit: 20,
  maximumCosineDistance: 0.55,
  maximumEvidence: 5,
  maximumEvidenceTokens: 1800,
  maximumPerArticle: 2,
  reciprocalRankK: 60,
};

// The Arabic configuration can retain these question and connective words.
// Keep them in the exact query, but exclude them from relaxed overlap scoring.
const arabicFunctionWords = new Set([
  'أين',
  'اين',
  'أي',
  'اي',
  'كيف',
  'متى',
  'هل',
  'ما',
  'ماذا',
  'في',
  'فيها',
  'فيه',
  'من',
  'عن',
  'على',
  'إلى',
  'الى',
  'الذي',
  'التي',
  'الذين',
  'هذا',
  'هذه',
  'ذلك',
]);
const semanticDistanceWindow = 0.12;

export interface KnowledgeEvidence extends Omit<
  RankedChunk,
  'channel' | 'value' | 'rank'
> {
  readonly ranking: {
    readonly score: number;
    readonly lexicalRank: number | null;
    readonly semanticRank: number | null;
    readonly lexicalScore: number | null;
    readonly cosineDistance: number | null;
    readonly contextPreferred: boolean;
  };
}

interface RankedEvidence {
  chunk: RankedChunk;
  lexicalRank: number | null;
  semanticRank: number | null;
  lexicalScore: number | null;
  cosineDistance: number | null;
  score: number;
  contextPreferred: boolean;
}

function rank(
  candidates: readonly RankedChunk[],
  options: RetrievalOptions,
  contextArticleId?: string,
) {
  const byId = new Map<string, RankedEvidence>();
  for (const candidate of candidates) {
    const item = byId.get(candidate.chunkId) ?? {
      chunk: candidate,
      lexicalRank: null,
      semanticRank: null,
      lexicalScore: null,
      cosineDistance: null,
      score: 0,
      contextPreferred: candidate.articleId === contextArticleId,
    };
    if (candidate.channel === 'lexical' && item.lexicalRank === null) {
      item.lexicalRank = candidate.rank;
      item.lexicalScore = candidate.value;
      item.score += 1 / (options.reciprocalRankK + candidate.rank);
    }
    if (candidate.channel === 'semantic' && item.semanticRank === null) {
      item.semanticRank = candidate.rank;
      item.cosineDistance = candidate.value;
      item.score += 1 / (options.reciprocalRankK + candidate.rank);
    }
    byId.set(candidate.chunkId, item);
  }
  const ranked = [...byId.values()];
  // Context can break close races among eligible candidates, never add a candidate.
  for (const item of ranked) if (item.contextPreferred) item.score += 0.001;
  return ranked.sort(
    (a, b) =>
      b.score - a.score ||
      (a.cosineDistance ?? Infinity) - (b.cosineDistance ?? Infinity) ||
      (b.lexicalScore ?? 0) - (a.lexicalScore ?? 0) ||
      a.chunk.articleId.localeCompare(b.chunk.articleId) ||
      a.chunk.ordinal - b.chunk.ordinal ||
      a.chunk.chunkId.localeCompare(b.chunk.chunkId),
  );
}

function selectEvidence(
  ranked: readonly RankedEvidence[],
  options: RetrievalOptions,
) {
  const evidence: KnowledgeEvidence[] = [];
  const counts = new Map<string, number>();
  const selected = new Set<string>();
  let tokens = 0;
  // Give different articles the first pass before filling remaining evidence slots.
  for (let pass = 1; pass <= options.maximumPerArticle; pass++) {
    for (const { chunk, ...ranking } of ranked) {
      if (evidence.length >= options.maximumEvidence) return evidence;
      const count = counts.get(chunk.articleId) ?? 0;
      if (count >= pass || selected.has(chunk.contentHash)) continue;
      const cost = estimateKnowledgeTokens(
        [chunk.title, ...chunk.headingPath, chunk.body].join('\n'),
      );
      if (tokens + cost > options.maximumEvidenceTokens) continue;
      evidence.push({
        articleId: chunk.articleId,
        articleSlug: chunk.articleSlug,
        version: chunk.version,
        title: chunk.title,
        chunkId: chunk.chunkId,
        ordinal: chunk.ordinal,
        locale: chunk.locale,
        headingPath: chunk.headingPath,
        body: chunk.body,
        contentHash: chunk.contentHash,
        sources: chunk.sources,
        ranking,
      });
      selected.add(chunk.contentHash);
      counts.set(chunk.articleId, count + 1);
      tokens += cost;
    }
  }
  return evidence;
}

export class KnowledgeRetrieval {
  private readonly options: RetrievalOptions;

  constructor(
    private readonly repository: KnowledgeRetrievalRepository,
    private readonly profile: EmbeddingProfile,
    private readonly provider?: EmbeddingProvider,
    options: Partial<RetrievalOptions> = {},
  ) {
    this.options = { ...defaults, ...options };
    const {
      chunkerVersion: version,
      semanticLimit,
      lexicalLimit,
      maximumCosineDistance,
      maximumEvidence,
      maximumEvidenceTokens,
      maximumPerArticle,
      reciprocalRankK,
    } = this.options;
    if (
      !version.trim() ||
      ![
        semanticLimit,
        lexicalLimit,
        maximumEvidence,
        maximumPerArticle,
        reciprocalRankK,
      ].every((n) => Number.isInteger(n) && n > 0 && n <= 100) ||
      !Number.isInteger(maximumEvidenceTokens) ||
      maximumEvidenceTokens < 1 ||
      maximumEvidenceTokens > 20_000 ||
      !(maximumCosineDistance > 0 && maximumCosineDistance < 1)
    )
      throw new RangeError('Invalid knowledge retrieval options.');
  }

  async retrieve(request: {
    query: string;
    contextArticleId?: string;
    signal?: AbortSignal;
  }) {
    const started = performance.now();
    const { contextArticleId, signal } = request;
    signal?.throwIfAborted();
    if (request.query.length > 2000)
      throw new RangeError('Knowledge queries are limited to 2000 characters.');
    const query = request.query.normalize('NFKC').trim().replace(/\s+/gu, ' ');
    const words = [
      ...new Set(
        query.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [],
      ),
    ].slice(0, 24);
    if (!words.length)
      return {
        evidence: [],
        lexicalEvidence: [],
        semanticEvidence: [],
        embedding: 'skipped' as const,
        timings: {
          queryEmbeddingMs: null,
          sqlMs: 0,
          totalMs: performance.now() - started,
        },
      };
    const arabic = words.filter(
      (word) =>
        /\p{Script=Arabic}|^\p{N}+$/u.test(word) &&
        !arabicFunctionWords.has(word.replace(/\p{M}|\u0640/gu, '')),
    );
    const english = words.filter((word) => !/\p{Script=Arabic}/u.test(word));
    let embedding: 'ok' | 'failed' | 'disabled' = 'disabled';
    let queryEmbeddingMs: number | null = null;
    let vector: number[] | null = null;
    if (this.provider) {
      const begin = performance.now();
      try {
        const vectors = await this.provider.embed([query], signal);
        if (vectors.length !== 1)
          throw new Error('Unexpected query embedding count.');
        vector = validateEmbedding(vectors[0], this.profile.dimensions);
        embedding = 'ok';
      } catch {
        signal?.throwIfAborted();
        embedding = 'failed';
      } finally {
        queryEmbeddingMs = performance.now() - begin;
      }
    }
    signal?.throwIfAborted();
    const sqlStarted = performance.now();
    const candidates = await this.repository.candidates({
      text: query,
      english,
      arabic,
      vector,
      acronym: /^[a-z]{2,8}$/i.test(query) ? query.toLowerCase() : null,
      chunkerVersion: this.options.chunkerVersion,
      profileId: this.profile.id,
      semanticLimit: this.options.semanticLimit,
      lexicalLimit: this.options.lexicalLimit,
      maximumCosineDistance: this.options.maximumCosineDistance,
    });
    const sqlMs = performance.now() - sqlStarted;
    signal?.throwIfAborted();
    const select = (rows: RankedChunk[]) =>
      selectEvidence(rank(rows, this.options, contextArticleId), this.options);
    const lexical = candidates.filter((row) => row.channel === 'lexical');
    const semantic = candidates.filter((row) => row.channel === 'semantic');
    // An absolute cutoff admits distant trailing matches on queries with a
    // strong lead. Keep the local neighborhood before fusion and diversification.
    const bestDistance = Math.min(...semantic.map((row) => row.value));
    const nearby = semantic.filter(
      (row) => row.value <= bestDistance + semanticDistanceWindow,
    );
    const lexicalEvidence = select(lexical);
    const semanticEvidence = select(nearby);
    return {
      evidence: vector ? select([...lexical, ...nearby]) : lexicalEvidence,
      lexicalEvidence,
      semanticEvidence,
      embedding,
      timings: {
        queryEmbeddingMs,
        sqlMs,
        totalMs: performance.now() - started,
      },
    };
  }
}
