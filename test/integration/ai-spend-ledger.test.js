import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import test from 'node:test';
import { Pool } from 'pg';
import { PostgresSpendLedger } from '../../dist/modules/ai-assistant/postgres-spend-ledger.js';
import {
  runMigrations,
  verifyMigrationHistory,
} from '../../dist/shared/database/migrations.js';

const port = Number(process.env.AI_SPEND_SCRATCH_PORT);
const unavailable = { code: 'AI_BUDGET_UNAVAILABLE' };
const limited = { code: 'RATE_LIMITED', retryAfterSeconds: 60 };
const rates = { input: 1, output: 2 };
const limits = {
  dailyCost: 1000,
  cumulativeCost: 1000,
  maxCalls: 10,
  maxTotalInput: 1000,
  maxTotalOutput: 1000,
};

test(
  'PostgreSQL spending ledger on a disposable PostgreSQL 18 database',
  { skip: !port },
  async (t) => {
    assert.ok(Number.isInteger(port) && port >= 49152 && port <= 65535);
    const config = {
      host: '127.0.0.1',
      port,
      database: 'ai_spend_scratch',
      user: 'ai_spend_scratch',
      ssl: false,
    };
    const owner = new Pool(config);
    t.after(() => owner.end());
    const {
      rows: [identity],
    } = await owner.query(`
    SELECT current_database() AS db, current_user AS actor, inet_server_port() AS port,
           to_regclass('public.schema_migrations') AS ledger,
           current_setting('server_version_num')::int / 10000 AS major
  `);
    assert.deepEqual(identity, {
      db: config.database,
      actor: config.user,
      port,
      ledger: null,
      major: 18,
    });
    await assert.rejects(
      new PostgresSpendLedger(owner, limits).reserve(
        'missing',
        { input: 1, output: 0 },
        rates,
      ),
      unavailable,
    );
    assert.equal(
      (await runMigrations(owner)).at(-1),
      '0025_demo_reservations.sql',
    );
    await verifyMigrationHistory(owner);
    assert.deepEqual(await runMigrations(owner), []);
    await owner.query(
      'CREATE ROLE balamandian_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE',
    );
    const grants = spawnSync('psql', [
      '-X',
      '-w',
      '-h',
      config.host,
      '-p',
      String(port),
      '-U',
      config.user,
      '-d',
      config.database,
      '-f',
      'database/roles/production-runtime.sql',
    ]);
    assert.equal(grants.status, 0, grants.stderr?.toString());
    const runtimeConfig = { ...config, user: 'balamandian_runtime', max: 6 };
    const runtime = new Pool(runtimeConfig);
    const other = new Pool(runtimeConfig);
    t.after(() => other.end());
    const ledger = new PostgresSpendLedger(runtime, limits);
    let secondProof;
    try {
      await t.test(
        'runtime grants and independent daily, cumulative, call and token limits',
        async () => {
          const {
            rows: [access],
          } = await runtime.query(`
        SELECT has_function_privilege('public.settle_ai_spend(text,bytea,bigint,bigint)','EXECUTE') AS settle,
          has_column_privilege('public.ai_spend_ledger','actual_input','UPDATE') AS rewrite_receipt,
          has_column_privilege('public.ai_spend_ledger','settlement_digest','SELECT') AS read_digest,
          has_column_privilege('public.ai_spend_ledger','reserved_input','UPDATE') AS rewrite,
          has_column_privilege('public.ai_spend_ledger','actual_input','INSERT') AS inject_receipt,
          has_table_privilege('public.ai_spend_ledger','DELETE,TRUNCATE') AS erase
      `);
          assert.deepEqual(access, {
            settle: true,
            rewrite_receipt: false,
            read_digest: false,
            rewrite: false,
            inject_receipt: false,
            erase: false,
          });
          const firstProof = await ledger.reserve(
            'first',
            { input: 30, output: 10 },
            rates,
          );
          await assert.rejects(
            new PostgresSpendLedger(runtime, {
              ...limits,
              dailyCost: 90,
            }).reserve('second', { input: 45, output: 0 }, rates),
            limited,
          );
          await assert.rejects(
            ledger.settle('first', { input: 0, output: 0 }, 'ab'.repeat(32)),
            unavailable,
          );
          await ledger.settle('first', { input: 10, output: 3 }, firstProof);
          await ledger.settle('first', { input: 10, output: 3 }, firstProof);
          for (const sql of [
            "UPDATE public.ai_spend_ledger SET actual_input=0 WHERE call_id='first'",
            "DELETE FROM public.ai_spend_ledger WHERE call_id='first'",
            'TRUNCATE public.ai_spend_ledger',
          ]) {
            await assert.rejects(runtime.query(sql), { code: '42501' });
          }
          await assert.rejects(
            ledger.settle('first', { input: 9, output: 3 }, firstProof),
            unavailable,
          );
          secondProof = await ledger.reserve(
            'second',
            { input: 45, output: 0 },
            rates,
          );
          const {
            rows: [stored],
          } = await runtime.query(`
        SELECT actual_input, dispatch_day=(clock_timestamp() AT TIME ZONE 'UTC')::date AS utc
        FROM public.ai_spend_ledger WHERE call_id='second'
      `);
          assert.deepEqual(stored, { actual_input: null, utc: true });
          for (const override of [
            { dailyCost: 61 },
            { cumulativeCost: 61 },
            { maxCalls: 2 },
            { maxTotalInput: 55 },
            { maxTotalOutput: 3 },
          ]) {
            await assert.rejects(
              new PostgresSpendLedger(other, {
                ...limits,
                ...override,
              }).reserve('blocked', { input: 1, output: 1 }, rates),
              limited,
            );
          }
          // Move a fictional receipt to an earlier UTC day. Its charge still
          // counts toward lifetime limits but leaves today's headroom.
          await owner.query(
            "UPDATE public.ai_spend_ledger SET dispatch_day=dispatch_day-1 WHERE call_id='first'",
          );
          await assert.rejects(
            new PostgresSpendLedger(other, {
              ...limits,
              cumulativeCost: 61,
            }).reserve('blocked', { input: 1, output: 0 }, rates),
            limited,
          );
          await new PostgresSpendLedger(other, {
            ...limits,
            dailyCost: 46,
          }).reserve('today', { input: 1, output: 0 }, rates);
        },
      );

      await t.test(
        'concurrent clients commit only the available reservations',
        async () => {
          const capped = { ...limits, maxCalls: 6 };
          const writers = [
            new PostgresSpendLedger(runtime, capped),
            new PostgresSpendLedger(other, capped),
          ];
          const batch = await Promise.allSettled(
            Array.from({ length: 10 }, (_, i) =>
              writers[i % 2].reserve(
                `parallel-${i}`,
                { input: 1, output: 0 },
                rates,
              ),
            ),
          );
          assert.equal(
            batch.filter((result) => result.status === 'fulfilled').length,
            3,
          );
          for (const result of batch)
            if (result.status === 'rejected')
              assert.equal(result.reason.code, 'RATE_LIMITED');
          const duplicate = await Promise.allSettled(
            writers.map((writer) =>
              writer.reserve('first', { input: 1, output: 0 }, rates),
            ),
          );
          for (const result of duplicate) {
            assert.equal(result.status, 'rejected');
            assert.equal(result.reason.code, 'AI_BUDGET_UNAVAILABLE');
          }
        },
      );
    } finally {
      await runtime.end();
    }

    await t.test(
      'fresh connection pools retain counters, uncertain calls and overrun evidence',
      async () => {
        const reopened = new Pool(runtimeConfig);
        try {
          const restarted = new PostgresSpendLedger(reopened, {
            ...limits,
            maxCalls: 6,
          });
          await assert.rejects(
            restarted.reserve('after-restart', { input: 1, output: 0 }, rates),
            limited,
          );
          await assert.rejects(
            ledger.reserve('closed', { input: 1, output: 0 }, rates),
            unavailable,
          );
          await assert.rejects(
            restarted.settle('second', { input: 0, output: 0 }),
            unavailable,
          );
          await restarted.settle(
            'second',
            { input: 46, output: 0 },
            secondProof,
          );
          await assert.rejects(
            new PostgresSpendLedger(reopened, limits).reserve(
              'after-overrun',
              { input: 1, output: 0 },
              rates,
            ),
            unavailable,
          );
          const {
            rows: [receipt],
          } = await reopened.query(
            "SELECT actual_input FROM public.ai_spend_ledger WHERE call_id='second'",
          );
          assert.equal(receipt.actual_input, '46');
        } finally {
          await reopened.end();
        }
      },
    );
  },
);
