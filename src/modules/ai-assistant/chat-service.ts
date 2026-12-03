import { HttpError } from '../../shared/http-error.js';
import {
  EmbeddingError,
  type EmbeddingProvider,
} from '../../integrations/openai/embeddings.js';
import {
  ResponseFailure,
  type GenerationProvider,
  type ResponseUsage,
} from '../../integrations/openai/response-stream.js';
import type { ChatConfig } from './chat-config.js';
import {
  buildPrompt,
  canonicalAnswer,
  insufficient,
  localAnswer,
  retrievalQuestion,
  safeProse,
  type CitationRef,
} from './chat-prompt.js';
import {
  needsInstitutionalEvidence,
  officialCampusAnswer,
  validateQuestion,
} from './chat-scope.js';
import type { ChatRepository, GenerationView, Job } from './chat-repository.js';
import type { KnowledgeRetrieval } from './knowledge-retrieval.service.js';
import type { Meter, Rates, SpendBudget } from './spend-budget.js';

export interface ChatProviders {
  embedding: {
    embedWithUsage(
      inputs: readonly string[],
      signal?: AbortSignal,
    ): Promise<{ vectors: number[][]; tokens: number | null }>;
  };
  responses: GenerationProvider;
  budget: SpendBudget;
}

interface Answer {
  body: string;
  citations: CitationRef[];
  evidence?: readonly CitationRef[];
}

class Stop extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export type Terminal =
  | {
      event: 'done';
      data: {
        generationId: string;
        status: 'completed';
        body: string;
        citations: GenerationView['citations'];
      };
    }
  | {
      event: 'error';
      data: {
        generationId: string;
        status: 'failed' | 'cancelled';
        code: string;
        message: string;
        body?: string;
      };
    };

export class ChatService {
  private readonly running = new Map<string, AbortController>();
  private closing = false;

  constructor(
    readonly repository: ChatRepository,
    private readonly config: ChatConfig,
    private readonly retrieve: (
      provider?: EmbeddingProvider,
    ) => Pick<KnowledgeRetrieval, 'retrieve'>,
    private readonly providers?: ChatProviders,
  ) {}

  async delete(owner: string, conversation: string) {
    for (const id of await this.repository.delete(owner, conversation))
      this.abort(id);
  }

  async cancel(owner: string, conversation: string, id: string) {
    const saved = await this.repository.cancel(owner, conversation, id);
    if (saved.status === 'cancelled') this.abort(id);
    return saved;
  }

  shutdown() {
    this.closing = true;
    for (const controller of this.running.values())
      controller.abort(new Stop('AI_SHUTDOWN'));
  }

  private abort(id: string) {
    this.running.get(id)?.abort(new Stop('AI_CANCELLED'));
  }

  async execute(
    job: Job,
    connection: AbortSignal,
    started: () => Promise<void>,
    sendDelta: (text: string, signal: AbortSignal) => Promise<void>,
  ): Promise<Terminal> {
    const controller = new AbortController();
    this.running.set(job.generationId, controller);
    if (this.closing) controller.abort(new Stop('AI_SHUTDOWN'));
    const signal = AbortSignal.any([controller.signal, connection]);
    const timer = setTimeout(
      () => controller.abort(new Stop('AI_TIMEOUT')),
      Math.max(0, job.deadline.getTime() - Date.now()),
    );
    timer.unref();
    let checking = false;
    const monitor = setInterval(() => {
      if (checking || signal.aborted) return;
      checking = true;
      void this.check(job)
        .catch((error) => controller.abort(error))
        .finally(() => {
          checking = false;
        });
    }, 500);
    monitor.unref();
    let partial = '';
    try {
      connection.throwIfAborted();
      await started();
      signal.throwIfAborted();
      await this.check(job);
      await this.repository.validateContext(job);
      const answer = await this.answer(job, signal, sendDelta, (text) => {
        partial = text;
      });
      signal.throwIfAborted();
      const saved = await this.repository.finish(
        job,
        answer.body,
        answer.citations,
        answer.evidence ?? [],
      );
      if (saved.body === null) throw new Error('Completed answer is missing.');
      return {
        event: 'done',
        data: {
          generationId: job.generationId,
          status: 'completed',
          body: saved.body,
          citations: saved.citations,
        },
      };
    } catch (caught) {
      const reason: unknown = signal.aborted ? signal.reason : caught;
      let code =
        reason instanceof Stop ||
        reason instanceof HttpError ||
        reason instanceof ResponseFailure
          ? reason.code
          : 'AI_GENERATION_FAILED';
      if (connection.aborted) code = 'AI_CANCELLED';
      const cancelled = [
        'AI_CANCELLED',
        'AI_SHUTDOWN',
        'UNAUTHENTICATED',
      ].includes(code);
      const draft =
        [
          'AI_CANCELLED',
          'AI_TIMEOUT',
          'AI_PROVIDER_INCOMPLETE',
          'AI_PROVIDER_INVALID',
          'AI_PROVIDER_UNAVAILABLE',
        ].includes(code) &&
        partial.trim() &&
        safeProse(partial)
          ? partial.trim()
          : null;
      const status = await this.repository.fail(
        job,
        cancelled ? 'cancelled' : 'failed',
        cancelled ? null : code,
        draft,
      );
      const savedDraft = draft
        ? (
            await this.repository.get(
              job.owner,
              job.conversationId,
              job.generationId,
            )
          ).body
        : null;
      const finalStatus =
        status === 'cancelled' || status === undefined ? 'cancelled' : 'failed';
      if (finalStatus === 'cancelled' && !cancelled) code = 'AI_CANCELLED';
      const message =
        {
          AI_TIMEOUT:
            'The assistant did not finish in time. You can regenerate the answer.',
          AI_SOURCE_CHANGED:
            'Guide evidence changed. Please regenerate the answer.',
          AI_CANCELLED: 'The assistant request was cancelled.',
          AI_SHUTDOWN: 'The assistant is shutting down.',
          UNAUTHENTICATED: 'Your application session ended.',
          RATE_LIMITED: 'The assistant usage limit has been reached.',
          AI_BUDGET_UNAVAILABLE: 'The assistant spending guard is unavailable.',
          AI_UNAVAILABLE: 'Answer generation is currently unavailable.',
          AI_PROVIDER_INCOMPLETE:
            'The assistant stopped before finishing. You can regenerate the answer.',
          AI_REQUEST_DISALLOWED:
            'Ask about university life or an academic topic. Private records and internal instructions are unavailable.',
        }[code] ??
        'The assistant could not finish this answer. You can regenerate it.';
      return {
        event: 'error',
        data: {
          generationId: job.generationId,
          status: finalStatus,
          code,
          message,
          ...(savedDraft ? { body: savedDraft } : {}),
        },
      };
    } finally {
      clearTimeout(timer);
      clearInterval(monitor);
      this.running.delete(job.generationId);
    }
  }

  private async check(job: Job) {
    const state = await this.repository.state(job);
    if (!state || state.status === 'cancelled') throw new Stop('AI_CANCELLED');
    if (!state.inTime) throw new Stop('AI_TIMEOUT');
    if (!state.sessionValid) throw new Stop('UNAUTHENTICATED');
    if (state.status !== 'streaming') throw new Stop('AI_GENERATION_ENDED');
  }

  private async answer(
    job: Job,
    signal: AbortSignal,
    delta: (text: string, signal: AbortSignal) => Promise<void>,
    savePartial: (text: string) => void,
  ): Promise<Answer> {
    validateQuestion(job.text);
    const greeting = localAnswer(job.text, job.locale);
    if (greeting) return { body: greeting, citations: [] };
    // Reject a question that cannot fit even without retrieval before reserving
    // an embedding call for it.
    buildPrompt(this.config, job.text, job.locale, [], []);
    const history = await this.repository.context(job);
    const query = retrievalQuestion(job.text, history);
    const institutional =
      !!job.contextArticleId || needsInstitutionalEvidence(query);
    const campusAnswer = officialCampusAnswer(job.text, job.locale);
    if (campusAnswer) return { body: campusAnswer, citations: [] };
    const providers = this.providers;
    let blocked: HttpError | Stop | undefined;
    const embedding = providers
      ? {
          embed: async (inputs: readonly string[]) => {
            try {
              const input = inputs.reduce(
                (count, text) => count + Buffer.byteLength(text, 'utf8') + 32,
                0,
              );
              const result = await this.call(
                job,
                'embedding',
                { input, output: 0 },
                { input: 20, output: 0 },
                signal,
                async () => {
                  const result = await providers.embedding.embedWithUsage(
                    inputs,
                    signal,
                  );
                  return {
                    value: result.vectors,
                    usage:
                      result.tokens === null
                        ? null
                        : { input: result.tokens, output: 0, cached: null },
                    requestId: null,
                  };
                },
              );
              return result;
            } catch (error) {
              if (error instanceof HttpError || error instanceof Stop)
                blocked = error;
              if (
                error instanceof EmbeddingError &&
                ['EMBEDDING_UNAUTHORIZED', 'EMBEDDING_QUOTA'].includes(
                  error.code,
                )
              )
                blocked = new Stop(
                  error.code === 'EMBEDDING_QUOTA'
                    ? 'AI_PROVIDER_LIMIT'
                    : 'AI_PROVIDER_AUTH',
                );
              throw error;
            }
          },
        }
      : undefined;
    const result = await this.retrieve(embedding).retrieve({
      query,
      signal,
      ...(job.contextArticleId
        ? { contextArticleId: job.contextArticleId }
        : {}),
    });
    if (blocked) throw blocked;
    if (institutional && !result.evidence.length)
      return { body: insufficient(job.locale), citations: [] };
    if (!providers) throw new Stop('AI_UNAVAILABLE');
    const prompt = buildPrompt(
      this.config,
      job.text,
      job.locale,
      history,
      result.evidence,
      institutional,
    );
    if (institutional && !prompt.labels.size)
      return { body: insufficient(job.locale), citations: [] };
    let provisional = '';
    let withhold = false;
    const raw = await this.call(
      job,
      'response',
      { input: prompt.inputBound, output: this.config.maxOutput },
      this.config.rates,
      signal,
      async () => {
        const generated = await providers.responses.generate(
          prompt.body,
          signal,
          async (text) => {
            provisional += text;
            withhold ||= !safeProse(provisional);
            if (!withhold) {
              if (!institutional && !prompt.labels.size)
                savePartial(provisional);
              await delta(text, signal);
            }
          },
        );
        return {
          value: generated.body,
          usage: generated.usage,
          requestId: generated.requestId,
        };
      },
    );
    return {
      ...canonicalAnswer(raw, prompt.labels, job.locale, institutional),
      evidence: [...prompt.labels.values()],
    };
  }

  private async call<T>(
    job: Job,
    kind: 'embedding' | 'response',
    bound: Meter,
    rates: Rates,
    signal: AbortSignal,
    dispatch: () => Promise<{
      value: T;
      usage: ResponseUsage | null;
      requestId: string | null;
    }>,
  ) {
    const providers = this.providers;
    if (!providers) throw new Stop('AI_UNAVAILABLE');
    signal.throwIfAborted();
    await this.repository.validateContext(job);
    const reserved = bound.input + bound.output;
    await this.repository.reserveTokens(job, reserved);
    let usage: ResponseUsage | null = null,
      requestId: string | null = null;
    let journaled = false,
      dispatched = false;
    let settlementProof: string | undefined;
    const id = `${job.generationId}:${kind}`;
    try {
      signal.throwIfAborted();
      const proof = await providers.budget.reserve(id, bound, rates);
      if (typeof proof === 'string') settlementProof = proof;
      journaled = true;
      await this.check(job);
      signal.throwIfAborted();
      dispatched = true;
      const result = await dispatch();
      usage = result.usage;
      requestId = result.requestId;
      if (usage && (usage.input > bound.input || usage.output > bound.output))
        throw new Stop('AI_BUDGET_UNAVAILABLE');
      return result.value;
    } catch (error) {
      if (error instanceof ResponseFailure) {
        usage = error.usage;
        requestId = error.requestId;
      }
      throw error;
    } finally {
      try {
        if (journaled && (!dispatched || usage))
          await providers.budget.settle(
            id,
            usage ?? { input: 0, output: 0 },
            settlementProof,
          );
      } finally {
        const used = usage
          ? usage.input + usage.output
          : dispatched
            ? reserved
            : 0;
        await this.repository.settleTokens(
          job,
          reserved,
          used,
          kind === 'embedding'
            ? { kind, tokens: usage?.input ?? null }
            : { kind, usage, requestId },
        );
      }
    }
  }
}
