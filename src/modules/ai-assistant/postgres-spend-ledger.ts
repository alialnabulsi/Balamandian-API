import { createHash, randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { HttpError } from '../../shared/http-error.js';
import {
  enforceSpendLimits,
  meter,
  spendingUnavailable,
  type Meter,
  type Rates,
  type SpendBudget,
  type SpendLimits,
} from './spend-budget.js';

interface LedgerTotals {
  day: string;
  daily: string;
  cumulative: string;
  calls: string;
  input: string;
  output: string;
  duplicate: boolean;
  overrun: boolean;
}

export class PostgresSpendLedger implements SpendBudget {
  constructor(
    private readonly pool: Pool,
    private readonly limits: SpendLimits,
  ) {}

  async reserve(id: string, amount: Meter, rates: Rates) {
    if (!id || id.length > 64 || !meter(amount) || !meter(rates))
      throw spendingUnavailable();
    const proof = randomBytes(32);
    await this.transaction(async (client) => {
      const {
        rows: [totals],
      } = await client.query<LedgerTotals>(
        `
        WITH accounted AS (
          SELECT call_id, dispatch_day,
            COALESCE(actual_input, reserved_input) AS input,
            COALESCE(actual_output, reserved_output) AS output,
            input_rate, output_rate,
            actual_input > reserved_input OR actual_output > reserved_output AS overrun
          FROM public.ai_spend_ledger
        ), priced AS (
          SELECT *, input::numeric * input_rate + output::numeric * output_rate AS cost
          FROM accounted
        )
        SELECT to_char(today.day, 'YYYY-MM-DD') AS day,
          COALESCE(sum(cost) FILTER (WHERE dispatch_day = today.day), 0)::text AS daily,
          COALESCE(sum(cost), 0)::text AS cumulative,
          count(call_id)::text AS calls,
          COALESCE(sum(input), 0)::text AS input,
          COALESCE(sum(output), 0)::text AS output,
          COALESCE(bool_or(call_id = $1), false) AS duplicate,
          COALESCE(bool_or(overrun), false) AS overrun
        FROM (SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date AS day) today
        LEFT JOIN priced ON true
        GROUP BY today.day
      `,
        [id],
      );
      if (!totals || totals.duplicate || totals.overrun)
        throw spendingUnavailable();
      enforceSpendLimits(
        this.limits,
        {
          daily: BigInt(totals.daily),
          cumulative: BigInt(totals.cumulative),
          calls: BigInt(totals.calls),
          input: BigInt(totals.input),
          output: BigInt(totals.output),
        },
        amount,
        rates,
      );
      await client.query(
        `
        INSERT INTO public.ai_spend_ledger
          (call_id, dispatch_day, reserved_input, reserved_output, input_rate, output_rate, settlement_digest)
        VALUES ($1, $2::date, $3, $4, $5, $6, $7)
      `,
        [
          id,
          totals.day,
          amount.input,
          amount.output,
          rates.input,
          rates.output,
          createHash('sha256').update(proof).digest(),
        ],
      );
    });
    return proof.toString('hex');
  }

  async settle(id: string, actual: Meter, proof?: string) {
    if (!meter(actual) || !proof || !/^[0-9a-f]{64}$/.test(proof))
      throw spendingUnavailable();
    await this.transaction(async (client) => {
      const { rows } = await client.query<{ settled: boolean }>(
        'SELECT public.settle_ai_spend($1, $2, $3, $4) AS settled',
        [id, Buffer.from(proof, 'hex'), actual.input, actual.output],
      );
      if (rows[0]?.settled !== true) throw spendingUnavailable();
    });
  }

  private async transaction(work: (client: PoolClient) => Promise<void>) {
    let client: PoolClient | undefined;
    let committed = false;
    try {
      client = await this.pool.connect();
      await client.query(
        'BEGIN ISOLATION LEVEL READ COMMITTED; SET LOCAL synchronous_commit = on',
      );
      // This lock is shared by every process writing this database ledger.
      // READ COMMITTED gives the work a fresh snapshot after the lock wait.
      await client.query('SELECT pg_advisory_xact_lock(18022026, 4)');
      await work(client);
      await client.query('COMMIT');
      committed = true;
    } catch (error) {
      await client?.query('ROLLBACK').catch(() => {});
      if (error instanceof HttpError) throw error;
      throw spendingUnavailable();
    } finally {
      client?.release(!committed);
    }
  }
}
