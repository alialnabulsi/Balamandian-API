import { request } from 'node:https';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';

// A reservation authorizes one wire attempt. Explicit HTTPS prevents
// transport-level retries and redirects in addition to application retries.
export const singleOpenAiPost: typeof fetch = async (url, init) => {
  if (
    typeof url !== 'string' ||
    ![
      'https://api.openai.com/v1/responses',
      'https://api.openai.com/v1/embeddings',
    ].includes(url) ||
    init?.method !== 'POST' ||
    typeof init.body !== 'string' ||
    !init.signal
  )
    throw new Error('Invalid OpenAI dispatch.');
  const { body, signal } = init;
  const headers = Object.fromEntries(new Headers(init.headers).entries());
  return new Promise<Response>((resolve, reject) => {
    const wire = request(
      url,
      {
        method: 'POST',
        headers: {
          ...headers,
          'content-length': Buffer.byteLength(body),
          connection: 'close',
        },
        agent: false,
        signal,
      },
      (reply) => {
        const safeHeaders = new Headers();
        for (const [key, value] of Object.entries(reply.headers)) {
          if (typeof value === 'string') safeHeaders.set(key, value);
        }
        const status = reply.statusCode ?? 502;
        if (status === 204 || status === 205 || status === 304) {
          reply.resume();
          resolve(new Response(null, { status, headers: safeHeaders }));
          return;
        }
        resolve(
          new Response(
            Readable.toWeb(reply) as ConstructorParameters<typeof Response>[0],
            { status, headers: safeHeaders },
          ),
        );
      },
    );
    wire.on('error', reject);
    wire.end(body);
  });
};

export interface ResponseUsage {
  input: number;
  output: number;
  cached: number | null;
}
export class ResponseFailure extends Error {
  constructor(
    readonly code: string,
    readonly usage: ResponseUsage | null = null,
    readonly requestId: string | null = null,
  ) {
    super(code);
  }
}
export interface GenerationProvider {
  generate(
    body: string,
    signal: AbortSignal,
    delta: (text: string) => Promise<void>,
  ): Promise<{
    body: string;
    usage: ResponseUsage | null;
    requestId: string | null;
  }>;
}

function jsonObject(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value))
    return value as Record<string, unknown>;
  return {};
}
function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}
function usageOf(response: Record<string, unknown>): ResponseUsage | null {
  const usage = jsonObject(response.usage);
  const input = count(usage.input_tokens),
    output = count(usage.output_tokens);
  const cached = count(jsonObject(usage.input_tokens_details).cached_tokens);
  if (
    input === null ||
    output === null ||
    usage.total_tokens !== input + output
  )
    return null;
  return {
    input,
    output,
    cached: cached !== null && cached <= input ? cached : null,
  };
}

async function* events(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '',
    data: string[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 512_000) throw new ResponseFailure('AI_PROVIDER_INVALID');
      pending += decoder.decode(value, { stream: true });
      let newline = pending.indexOf('\n');
      while (newline >= 0) {
        const line = pending.slice(0, newline).replace(/\r$/, '');
        pending = pending.slice(newline + 1);
        if (line === '' && data.length) {
          const event: unknown = JSON.parse(data.join('\n'));
          data = [];
          if (typeof jsonObject(event).type !== 'string')
            throw new ResponseFailure('AI_PROVIDER_INVALID');
          yield jsonObject(event);
        } else if (line.startsWith('data:'))
          data.push(line.slice(5).replace(/^ /, ''));
        newline = pending.indexOf('\n');
      }
    }
    decoder.decode();
    if (pending || data.length)
      throw new ResponseFailure('AI_PROVIDER_INVALID');
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export class OpenAiResponses implements GenerationProvider {
  constructor(
    private readonly key: string,
    private readonly send: typeof fetch = singleOpenAiPost,
  ) {}

  async generate(
    body: string,
    signal: AbortSignal,
    delta: (text: string) => Promise<void>,
  ) {
    let response: Response | undefined;
    let requestId: string | null = null;
    try {
      response = await this.send('https://api.openai.com/v1/responses', {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${this.key}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body,
        signal,
      });
      const id = response.headers.get('x-request-id');
      requestId = id && /^[a-z0-9_-]{1,120}$/i.test(id) ? id : null;
      if (response.status === 401 || response.status === 403)
        throw new ResponseFailure('AI_PROVIDER_AUTH', null, requestId);
      if (response.status === 429 || response.status === 402)
        throw new ResponseFailure('AI_PROVIDER_LIMIT', null, requestId);
      if (!response.ok)
        throw new ResponseFailure('AI_PROVIDER_UNAVAILABLE', null, requestId);
      if (
        !response.body ||
        !/^text\/event-stream\b/i.test(
          response.headers.get('content-type') ?? '',
        )
      )
        throw new ResponseFailure('AI_PROVIDER_INVALID', null, requestId);
      let provisional = '';
      for await (const event of events(
        response.body as ReadableStream<Uint8Array>,
      )) {
        signal.throwIfAborted();
        if (event.type === 'response.output_text.delta') {
          if (
            typeof event.delta !== 'string' ||
            Buffer.byteLength(provisional + event.delta) > 12000
          )
            throw new ResponseFailure('AI_PROVIDER_INVALID', null, requestId);
          provisional += event.delta;
          if (event.delta) await delta(event.delta);
        }
        if (event.type === 'response.completed') {
          const payload = jsonObject(event.response);
          const usage = usageOf(payload);
          if (payload.status !== 'completed' || !Array.isArray(payload.output))
            throw new ResponseFailure('AI_PROVIDER_INVALID', usage, requestId);
          const text: string[] = [];
          for (const value of payload.output as unknown[]) {
            const item = jsonObject(value);
            if (item.type === 'reasoning') continue;
            if (
              item.type !== 'message' ||
              item.role !== 'assistant' ||
              !Array.isArray(item.content)
            )
              throw new ResponseFailure(
                'AI_PROVIDER_INVALID',
                usage,
                requestId,
              );
            for (const part of item.content as unknown[]) {
              const content = jsonObject(part);
              if (content.type === 'refusal')
                throw new ResponseFailure(
                  'AI_PROVIDER_REFUSED',
                  usage,
                  requestId,
                );
              if (
                content.type !== 'output_text' ||
                typeof content.text !== 'string'
              )
                throw new ResponseFailure(
                  'AI_PROVIDER_INVALID',
                  usage,
                  requestId,
                );
              text.push(content.text);
            }
          }
          const canonical = text.join('');
          if (
            !canonical.trim() ||
            Buffer.byteLength(canonical) > 12000 ||
            (provisional && canonical !== provisional)
          )
            throw new ResponseFailure('AI_PROVIDER_INVALID', usage, requestId);
          return { body: canonical, usage, requestId };
        }
        if (
          ['error', 'response.failed', 'response.incomplete'].includes(
            String(event.type),
          )
        )
          throw new ResponseFailure(
            event.type === 'response.incomplete'
              ? 'AI_PROVIDER_INCOMPLETE'
              : 'AI_PROVIDER_UNAVAILABLE',
            usageOf(jsonObject(event.response)),
            requestId,
          );
      }
      throw new ResponseFailure('AI_PROVIDER_INCOMPLETE', null, requestId);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ResponseFailure) throw error;
      throw new ResponseFailure(
        response ? 'AI_PROVIDER_INVALID' : 'AI_PROVIDER_UNAVAILABLE',
        null,
        requestId,
      );
    } finally {
      if (response?.body && !response.body.locked)
        await response.body.cancel().catch(() => undefined);
    }
  }
}
