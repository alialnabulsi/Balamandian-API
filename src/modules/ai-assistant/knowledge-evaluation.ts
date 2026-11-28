import { readFile } from 'node:fs/promises';
import type {
  KnowledgeEvidence,
  KnowledgeRetrieval,
} from './knowledge-retrieval.service.js';

interface EvaluationCase {
  readonly id: string;
  readonly question: string;
  readonly expected: readonly string[];
}

export async function loadKnowledgeEvaluation(
  caseId?: string,
): Promise<EvaluationCase[]> {
  const cases = JSON.parse(
    await readFile(
      new URL(
        '../../../test/fixtures/ai-retrieval-evaluation.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as EvaluationCase[];
  const selected = caseId ? cases.filter((item) => item.id === caseId) : cases;
  if (!selected.length) throw new Error('Unknown knowledge evaluation case.');
  return selected;
}

function latency(samples: readonly number[]) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (fraction: number) =>
    Number((sorted[Math.ceil(fraction * sorted.length) - 1] ?? 0).toFixed(3));
  return {
    samples: sorted.length,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
  };
}

export async function evaluateKnowledgeRetrieval(
  retrieval: KnowledgeRetrieval,
  cases: readonly EvaluationCase[],
  provider: 'none' | 'mock' | 'openai',
  signal?: AbortSignal,
) {
  const slugs = (items: readonly KnowledgeEvidence[]) => [
    ...new Set(items.map((item) => item.articleSlug)),
  ];
  type Retrieval = Awaited<ReturnType<KnowledgeRetrieval['retrieve']>>;
  const outcomes: {
    id: string;
    expected: readonly string[];
    embedding: Retrieval['embedding'];
    timings: Retrieval['timings'];
    lexical: string[];
    semantic: string[];
    hybrid: string[];
  }[] = [];
  for (const item of cases) {
    const result = await retrieval.retrieve({
      query: item.question,
      ...(signal ? { signal } : {}),
    });
    outcomes.push({
      id: item.id,
      expected: item.expected,
      embedding: result.embedding,
      lexical: slugs(result.lexicalEvidence),
      semantic: slugs(result.semanticEvidence),
      hybrid: slugs(result.evidence),
      timings: result.timings,
    });
  }
  const summarize = (mode: 'lexical' | 'semantic' | 'hybrid') => {
    const supported = outcomes.filter((item) => item.expected.length > 0);
    const unsupported = outcomes.filter((item) => item.expected.length === 0);
    const first = supported.map(
      (item) =>
        item[mode].findIndex((slug) => item.expected.includes(slug)) + 1,
    );
    const mean = (values: number[]) =>
      values.length
        ? Number(
            (
              values.reduce((sum, value) => sum + value, 0) / values.length
            ).toFixed(4),
          )
        : null;
    const hit = (k: number) =>
      mean(first.map((value) => (value > 0 && value <= k ? 1 : 0)));
    return {
      supported: supported.length,
      top1: hit(1),
      top3: hit(3),
      top5: hit(5),
      mrr: mean(first.map((value) => (value ? 1 / value : 0))),
      coverageAt5: mean(
        supported.map(
          (item) =>
            item.expected.filter((slug) =>
              item[mode].slice(0, 5).includes(slug),
            ).length / item.expected.length,
        ),
      ),
      unsupported: unsupported.length,
      unsupportedEmpty: unsupported.filter((item) => item[mode].length === 0)
        .length,
    };
  };
  const successful = outcomes.filter((item) => item.embedding === 'ok');
  return {
    provider,
    cases: outcomes.length,
    successfulEmbeddings: successful.length,
    lexical: summarize('lexical'),
    semantic: provider === 'none' ? null : summarize('semantic'),
    hybrid: provider === 'none' ? null : summarize('hybrid'),
    latency: {
      sql: latency(outcomes.map((item) => item.timings.sqlMs)),
      queryEmbedding: latency(
        successful.flatMap((item) => item.timings.queryEmbeddingMs ?? []),
      ),
      endToEnd: latency(outcomes.map((item) => item.timings.totalMs)),
    },
    outcomes,
  };
}
