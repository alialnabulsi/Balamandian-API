import { isAbsolute } from 'node:path';

// Integer nanodollars per token. GPT-6 input reserves the default 30-minute
// cache-write rate, including when cache accounting is missing.
const prices = {
  'gpt-6-luna': { input: 125, output: 500 },
  'gpt-6.1-terra': { input: 1250, output: 5000 },
  'gpt-5.4-mini-2026-03-17': { input: 750, output: 4500 },
} as const;

export function readChatConfig(env: NodeJS.ProcessEnv = process.env) {
  function bounded(name: string, fallback: number, min: number, max: number) {
    const raw = env[name] ?? String(fallback);
    const value = Number(raw);
    if (
      !/^\d+$/.test(raw) ||
      !Number.isInteger(value) ||
      value < min ||
      value > max
    )
      throw new Error(`Invalid ${name}.`);
    return value;
  }
  const model = env.AI_GENERATION_MODEL ?? 'gpt-6.1-terra';
  if (
    model !== 'gpt-6-luna' &&
    model !== 'gpt-6.1-terra' &&
    model !== 'gpt-5.4-mini-2026-03-17'
  )
    throw new Error('AI generation model has no verified price configuration.');
  const reasoning =
    env.AI_GENERATION_REASONING ??
    (model === 'gpt-6.1-terra' ? 'medium' : 'none');
  if (reasoning !== 'none' && reasoning !== 'low' && reasoning !== 'medium')
    throw new Error('Invalid AI_GENERATION_REASONING.');
  const enable = env.AI_LIVE_ENABLED ?? 'false';
  if (enable !== 'true' && enable !== 'false')
    throw new Error('Invalid AI_LIVE_ENABLED.');
  const ledgerDriver = env.AI_SPEND_LEDGER_DRIVER ?? 'file';
  if (ledgerDriver !== 'file' && ledgerDriver !== 'postgres')
    throw new Error('Invalid AI_SPEND_LEDGER_DRIVER.');
  const ledgerPath = env.AI_SPEND_LEDGER_PATH?.trim();
  const apiKey = env.OPENAI_API_KEY?.trim();
  let live:
    | {
        apiKey: string;
        ledger: { driver: 'file'; path: string } | { driver: 'postgres' };
      }
    | undefined;
  if (enable === 'true') {
    if (!apiKey || /[\r\n\0]/.test(apiKey))
      throw new Error('Live AI requires the private OpenAI key.');
    if (ledgerDriver === 'postgres')
      live = { apiKey, ledger: { driver: ledgerDriver } };
    else {
      if (!ledgerPath || !isAbsolute(ledgerPath))
        throw new Error(
          'The file spend ledger requires an absolute journal path.',
        );
      live = { apiKey, ledger: { driver: ledgerDriver, path: ledgerPath } };
    }
  }
  return {
    model,
    reasoning,
    rates: prices[model],
    maxInput: bounded('AI_GENERATION_INPUT_TOKENS', 6000, 2048, 6000),
    maxOutput: bounded('AI_GENERATION_OUTPUT_TOKENS', 800, 64, 800),
    deadlineMs: bounded('AI_GENERATION_DEADLINE_MS', 45000, 1000, 45000),
    perMinute: bounded('AI_REQUESTS_PER_MINUTE', 5, 1, 5),
    perDay: bounded('AI_REQUESTS_PER_DAY', 50, 1, 150),
    concurrency: bounded('AI_GENERATION_CONCURRENCY', 3, 1, 3),
    dailyCost: bounded('AI_DAILY_SPEND_MICROUSD', 500000, 1, 1500000) * 1000,
    // The configured lifetime ceiling includes spend already in the journal.
    cumulativeCost:
      bounded('AI_CUMULATIVE_SPEND_MICROUSD', 2000000, 1, 4000000) * 1000,
    maxCalls: bounded('AI_CUMULATIVE_PROVIDER_CALLS', 10000, 1, 10000),
    maxTotalInput: bounded('AI_CUMULATIVE_INPUT_TOKENS', 20000000, 1, 20000000),
    maxTotalOutput: bounded('AI_CUMULATIVE_OUTPUT_TOKENS', 4000000, 1, 4000000),
    live,
  };
}

export type ChatConfig = ReturnType<typeof readChatConfig>;
