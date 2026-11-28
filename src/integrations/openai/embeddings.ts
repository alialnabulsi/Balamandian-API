import type { ReadableStream } from 'node:stream/web';
import { setTimeout as delay } from 'node:timers/promises';

export interface EmbeddingModel {
  readonly model: string;
  readonly dimensions: number;
}

export interface EmbeddingProvider {
  embed(inputs: readonly string[], signal?: AbortSignal): Promise<number[][]>;
}

const endpoint = 'https://api.openai.com/v1/embeddings';
const maximumBackoffMs = 5_000;

export class EmbeddingError extends Error {
  constructor(
    readonly code: string,
    readonly retryable = false,
    readonly retryAfterMs = 0,
  ) {
    super(code);
  }
}

export interface EmbeddingOptions {
  readonly apiKey: string;
  readonly concurrency: number;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly batchSize: number;
}

export function readEmbeddingOptions(env: NodeJS.ProcessEnv = process.env) {
  function integer(name: string, fallback: number, min: number, max: number) {
    const raw = env[name] ?? String(fallback);
    const value = Number(raw);
    if (
      !/^\d+$/.test(raw) ||
      !Number.isInteger(value) ||
      value < min ||
      value > max
    )
      throw new Error(
        `Invalid ${name}. Expected an integer from ${min} to ${max}.`,
      );
    return value;
  }

  return {
    apiKey: env.OPENAI_API_KEY?.trim() ?? '',
    batchSize: integer('AI_EMBEDDING_BATCH_SIZE', 16, 1, 64),
    concurrency: integer('AI_EMBEDDING_CONCURRENCY', 2, 1, 8),
    timeoutMs: integer('AI_EMBEDDING_TIMEOUT_MS', 15_000, 1, 30_000),
    maxRetries: integer('AI_EMBEDDING_MAX_RETRIES', 2, 0, 3),
  } satisfies EmbeddingOptions;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateEmbedding(
  value: unknown,
  dimensions: number,
): number[] {
  if (!Array.isArray(value) || value.length !== dimensions)
    throw new EmbeddingError('EMBEDDING_INVALID_RESPONSE');
  const vector: number[] = [];
  let nonzero = false;
  for (const element of value) {
    // pgvector stores single-precision components. Reject values that would
    // overflow, and vectors that would round to zero in the database.
    if (typeof element !== 'number' || !Number.isFinite(Math.fround(element)))
      throw new EmbeddingError('EMBEDDING_INVALID_RESPONSE');
    nonzero ||= Math.fround(element) !== 0;
    vector.push(element);
  }
  if (!nonzero) throw new EmbeddingError('EMBEDDING_INVALID_RESPONSE');
  return vector;
}

function decode(payload: unknown, profile: EmbeddingModel, count: number) {
  if (
    !record(payload) ||
    payload.model !== profile.model ||
    !Array.isArray(payload.data) ||
    payload.data.length !== count
  )
    throw new EmbeddingError('EMBEDDING_INVALID_RESPONSE');
  const vectors: number[][] = [];
  for (const row of payload.data as unknown[]) {
    if (
      !record(row) ||
      typeof row.index !== 'number' ||
      !Number.isInteger(row.index) ||
      row.index < 0 ||
      row.index >= count ||
      vectors[row.index]
    )
      throw new EmbeddingError('EMBEDDING_INVALID_RESPONSE');
    vectors[row.index] = validateEmbedding(row.embedding, profile.dimensions);
  }
  return vectors;
}

async function boundedJson(
  response: Response,
  maxBytes: number,
): Promise<unknown> {
  if (!response.body) throw new EmbeddingError('EMBEDDING_INVALID_RESPONSE');
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes)
        throw new EmbeddingError('EMBEDDING_INVALID_RESPONSE');
      chunks.push(value);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    } catch {
      throw new EmbeddingError('EMBEDDING_INVALID_RESPONSE');
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function retryAfter(header: string | null) {
  if (!header) return 0;
  const value = /^\d+(?:\.\d+)?$/.test(header.trim())
    ? Number(header) * 1000
    : Date.parse(header) - Date.now();
  return Number.isSafeInteger(Math.ceil(value)) && value > 0
    ? Math.min(Math.ceil(value), 2_147_483_647)
    : 0;
}

export class OpenAiEmbeddings implements EmbeddingProvider {
  private active = 0;
  private deferredUntil = 0;

  constructor(
    private readonly profile: EmbeddingModel,
    private readonly options: EmbeddingOptions,
    private readonly fetchRequest: typeof fetch = fetch,
    private readonly wait: (
      ms: number,
      signal?: AbortSignal,
    ) => Promise<unknown> = (ms, signal) => delay(ms, undefined, { signal }),
  ) {
    if (!options.apiKey || /[\r\n\0]/.test(options.apiKey))
      throw new EmbeddingError('EMBEDDING_KEY_REQUIRED');
  }

  async embed(inputs: readonly string[], signal?: AbortSignal) {
    return (await this.embedWithUsage(inputs, signal)).vectors;
  }

  async embedWithUsage(inputs: readonly string[], signal?: AbortSignal) {
    signal?.throwIfAborted();
    const bytes = inputs.map((input) => Buffer.byteLength(input));
    if (
      !inputs.length ||
      inputs.length > this.options.batchSize ||
      inputs.some((input) => !input.trim()) ||
      bytes.some((size) => size > 8_000) ||
      bytes.reduce((total, size) => total + size, 0) > 300_000
    )
      throw new EmbeddingError('EMBEDDING_INVALID_INPUT');
    if (this.active >= this.options.concurrency)
      throw new EmbeddingError('EMBEDDING_BUSY', true);
    this.active++;
    try {
      for (let attempt = 0; ; attempt++) {
        const deferredMs = this.deferredUntil - Date.now();
        if (deferredMs > 0)
          throw new EmbeddingError('EMBEDDING_RATE_LIMITED', true, deferredMs);
        try {
          return await this.request(inputs, signal);
        } catch (error) {
          signal?.throwIfAborted();
          if (
            error instanceof EmbeddingError &&
            error.retryable &&
            error.retryAfterMs >= maximumBackoffMs
          ) {
            this.deferredUntil = Math.max(
              this.deferredUntil,
              Date.now() + error.retryAfterMs,
            );
          }
          if (
            !(error instanceof EmbeddingError) ||
            !error.retryable ||
            attempt >= this.options.maxRetries ||
            error.retryAfterMs >= maximumBackoffMs
          )
            throw error;
          const backoff = Math.max(error.retryAfterMs, 250 * 2 ** attempt);
          await this.wait(backoff + Math.floor(Math.random() * 100), signal);
        }
      }
    } finally {
      this.active--;
    }
  }

  private async request(inputs: readonly string[], callerSignal?: AbortSignal) {
    const timeout = AbortSignal.timeout(this.options.timeoutMs);
    const signal = callerSignal
      ? AbortSignal.any([callerSignal, timeout])
      : timeout;
    let response: Response | undefined;
    try {
      response = await this.fetchRequest(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          input: inputs,
          model: this.profile.model,
          dimensions: this.profile.dimensions,
          encoding_format: 'float',
        }),
        signal,
      });
      if (response.status === 429) {
        const payload = await boundedJson(response, 16_384).catch(
          () => undefined,
        );
        const code =
          record(payload) && record(payload.error) ? payload.error.code : null;
        if (
          code === 'insufficient_quota' ||
          code === 'billing_hard_limit_reached'
        )
          throw new EmbeddingError('EMBEDDING_QUOTA');
        throw new EmbeddingError(
          'EMBEDDING_RATE_LIMITED',
          true,
          retryAfter(response.headers.get('retry-after')),
        );
      }
      if (response.status === 401 || response.status === 403)
        throw new EmbeddingError('EMBEDDING_UNAUTHORIZED');
      if (response.status === 408 || response.status >= 500)
        throw new EmbeddingError(
          'EMBEDDING_UNAVAILABLE',
          true,
          retryAfter(response.headers.get('retry-after')),
        );
      if (!response.ok) throw new EmbeddingError('EMBEDDING_REJECTED');
      const payload = await boundedJson(
        response,
        inputs.length * this.profile.dimensions * 32 + 4096,
      );
      const usage =
        record(payload) && record(payload.usage)
          ? payload.usage.prompt_tokens
          : null;
      return {
        vectors: decode(payload, this.profile, inputs.length),
        tokens:
          typeof usage === 'number' && Number.isSafeInteger(usage) && usage >= 0
            ? usage
            : null,
      };
    } catch (error) {
      callerSignal?.throwIfAborted();
      if (timeout.aborted) throw new EmbeddingError('EMBEDDING_TIMEOUT', true);
      if (error instanceof EmbeddingError) throw error;
      throw new EmbeddingError('EMBEDDING_UNAVAILABLE', true);
    } finally {
      if (response?.body && !response.body.locked)
        await response.body.cancel().catch(() => undefined);
    }
  }
}
