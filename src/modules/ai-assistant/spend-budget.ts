import { HttpError } from '../../shared/http-error.js';
import type { ChatConfig } from './chat-config.js';

export interface Meter {
  input: number;
  output: number;
}

export interface Rates {
  input: number;
  output: number;
}

export interface SpendBudget {
  reserve(
    id: string,
    amount: Meter,
    rates: Rates,
  ): string | void | Promise<string | void>;
  settle(id: string, actual: Meter, proof?: string): void | Promise<void>;
}

export type SpendLimits = Pick<
  ChatConfig,
  | 'dailyCost'
  | 'cumulativeCost'
  | 'maxCalls'
  | 'maxTotalInput'
  | 'maxTotalOutput'
>;

export interface SpendTotals {
  daily: bigint;
  cumulative: bigint;
  calls: bigint;
  input: bigint;
  output: bigint;
}

export function spendingUnavailable() {
  return new HttpError(
    503,
    'AI_BUDGET_UNAVAILABLE',
    'The assistant spending guard is unavailable.',
  );
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function meter(value: unknown): value is Meter {
  const natural = (v: unknown) =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
  return record(value) && natural(value.input) && natural(value.output);
}

export function cost(value: Meter, rates: Rates) {
  return (
    BigInt(value.input) * BigInt(rates.input) +
    BigInt(value.output) * BigInt(rates.output)
  );
}

export function enforceSpendLimits(
  limits: SpendLimits,
  totals: SpendTotals,
  next: Meter,
  rates: Rates,
) {
  const nextCost = cost(next, rates);
  if (
    totals.daily + nextCost > BigInt(limits.dailyCost) ||
    totals.cumulative + nextCost > BigInt(limits.cumulativeCost) ||
    totals.calls >= BigInt(limits.maxCalls) ||
    totals.input + BigInt(next.input) > BigInt(limits.maxTotalInput) ||
    totals.output + BigInt(next.output) > BigInt(limits.maxTotalOutput)
  ) {
    throw new HttpError(
      429,
      'RATE_LIMITED',
      'The assistant spending limit has been reached.',
      60,
    );
  }
}
