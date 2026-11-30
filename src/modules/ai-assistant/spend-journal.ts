import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { HttpError } from '../../shared/http-error.js';
import {
  cost,
  enforceSpendLimits,
  meter,
  record,
  spendingUnavailable as invalid,
  type Meter,
  type Rates,
  type SpendBudget,
  type SpendLimits,
} from './spend-budget.js';
interface Reservation extends Meter {
  id: string;
  day: string;
  rates: Rates;
}
// Single-host append journal. Incomplete writes or a leftover lock fail closed.
// Only the API service identity should have access to the file and directory.
export class SpendJournal implements SpendBudget {
  constructor(
    private readonly path: string,
    private readonly limits: SpendLimits,
  ) {}

  reserve(id: string, amount: Meter, rates: Rates) {
    this.locked((reservations, settlements) => {
      if (reservations.has(id) || !meter(amount) || !meter(rates))
        throw invalid();
      const day = new Date().toISOString().slice(0, 10);
      let daily = 0n,
        cumulative = 0n,
        input = 0n,
        output = 0n;
      for (const item of reservations.values()) {
        const accounted = settlements.get(item.id) ?? item;
        const cents = cost(accounted, item.rates);
        cumulative += cents;
        input += BigInt(accounted.input);
        output += BigInt(accounted.output);
        if (item.day === day) daily += cents;
      }
      enforceSpendLimits(
        this.limits,
        { daily, cumulative, input, output, calls: BigInt(reservations.size) },
        amount,
        rates,
      );
      return { type: 'reserve', id, day, ...amount, rates };
    });
  }

  settle(id: string, actual: Meter) {
    this.locked((reservations, settlements) => {
      const item = reservations.get(id);
      if (!item || settlements.has(id) || !meter(actual)) throw invalid();
      // Preserve even an unexpected over-limit receipt. The parser will block
      // later dispatch so it cannot be treated as remaining headroom.
      return { type: 'settle', id, ...actual };
    });
  }

  private locked(
    work: (
      reservations: Map<string, Reservation>,
      settlements: Map<string, Meter>,
    ) => object,
  ) {
    const lock = `${this.path}.lock`;
    let fd: number | undefined;
    try {
      fd = openSync(lock, 'wx', 0o600);
      const info = lstatSync(this.path);
      if (!info.isFile() || info.size > 8_000_000) throw invalid();
      const contents = readFileSync(this.path, 'utf8');
      const lines = contents.split('\n');
      if (
        lines.shift()?.trim() !== 'BALAMANDIAN_AI_SPEND_V1' ||
        lines.pop() !== ''
      )
        throw invalid();
      const reservations = new Map<string, Reservation>();
      const settlements = new Map<string, Meter>();
      for (const line of lines) {
        const entry: unknown = JSON.parse(line);
        if (!record(entry) || !meter(entry) || typeof entry.id !== 'string')
          throw invalid();
        if (entry.type === 'reserve') {
          if (
            reservations.has(entry.id) ||
            !meter(entry.rates) ||
            typeof entry.day !== 'string' ||
            !/^\d{4}-\d\d-\d\d$/.test(entry.day)
          )
            throw invalid();
          reservations.set(entry.id, {
            id: entry.id,
            day: entry.day,
            input: entry.input,
            output: entry.output,
            rates: entry.rates,
          });
        } else if (entry.type === 'settle') {
          const prior = reservations.get(entry.id);
          if (
            !prior ||
            settlements.has(entry.id) ||
            entry.input > prior.input ||
            entry.output > prior.output
          )
            throw invalid();
          settlements.set(entry.id, entry);
        } else throw invalid();
      }
      const next = Buffer.from(
        JSON.stringify(work(reservations, settlements)) + '\n',
      );
      const journal = openSync(this.path, 'r+');
      try {
        if (writeSync(journal, next, 0, next.length, info.size) !== next.length)
          throw invalid();
        fsyncSync(journal);
      } finally {
        closeSync(journal);
      }
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw invalid();
    } finally {
      if (fd !== undefined) {
        closeSync(fd);
        unlinkSync(lock);
      }
    }
  }
}
