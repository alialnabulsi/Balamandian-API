import type { Pool, PoolClient } from 'pg';

import { HttpError } from '../../shared/http-error.js';

type Queryable = Pick<Pool | PoolClient, 'query'>;

interface ReservationRow {
  status: 'none' | 'reserved' | 'expired' | 'used';
  serverTime: Date;
  reservedAt: Date | null;
  expiresAt: Date | null;
  usedAt: Date | null;
  remainingMs: number;
}

interface CredentialRow extends ReservationRow {
  userId: string | null;
  sisId: string | null;
  encryptedPassword: Buffer | null;
}

export class DemoRepository {
  constructor(private readonly pool: Pool) {}

  async status(visitorHash: Buffer) {
    return this.readReservation(this.pool, visitorHash, true);
  }

  async downloadStatus(visitorHash: Buffer) {
    return this.readReservation(this.pool, visitorHash, false);
  }

  async reserve(visitorHash: Buffer) {
    const client = await this.pool.connect();
    let committed = false;
    try {
      await client.query('BEGIN');
      // Serialize allocation and requeueing to preserve strict FIFO across API instances.
      await client.query('SELECT pg_advisory_xact_lock(18022026, 2)');
      const current = await this.readReservation(client, visitorHash, true);
      const reservation =
        current.status === 'reserved' || current.status === 'used'
          ? current
          : await this.allocate(
              client,
              visitorHash,
              current.status === 'expired',
            );
      await client.query('COMMIT');
      committed = true;
      return reservation;
    } finally {
      try {
        if (!committed) await client.query('ROLLBACK');
      } finally {
        client.release(!committed);
      }
    }
  }

  private async allocate(
    client: PoolClient,
    visitorHash: Buffer,
    wasExpired: boolean,
  ) {
    await client.query(`
        WITH cutoff AS MATERIALIZED (SELECT clock_timestamp() AS now),
        released AS (
          UPDATE public.demo_reservation r SET released_at = cutoff.now FROM cutoff
          WHERE r.released_at IS NULL AND r.used_at IS NULL AND r.expires_at <= cutoff.now
          RETURNING r.user_id, r.expires_at
        ),
        positions AS MATERIALIZED (
          SELECT user_id, nextval('public.demo_queue_position_seq') AS position
          FROM released ORDER BY expires_at, user_id
        )
        UPDATE public.demo_account a SET queue_position = positions.position
        FROM positions WHERE a.user_id = positions.user_id
      `);

    // A first login can commit while the expiry sweep is waiting for its row lock.
    if (wasExpired) {
      const current = await this.readReservation(client, visitorHash, true);
      if (current.status === 'used') return current;
    }

    const allocation = await client.query(
      `
        WITH candidate AS MATERIALIZED (
          SELECT a.user_id
          FROM public.demo_account a
          JOIN public.app_user u ON u.id = a.user_id
          WHERE u.status = 'active' AND u.email_verified_at IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM public.demo_reservation r
              WHERE r.user_id = a.user_id AND r.released_at IS NULL
            )
          ORDER BY a.queue_position LIMIT 1
        ),
        reservation_time AS MATERIALIZED (SELECT clock_timestamp() AS now)
        INSERT INTO public.demo_reservation (user_id, visitor_hash, reserved_at, expires_at)
        SELECT candidate.user_id, $1, reservation_time.now, reservation_time.now + interval '5 minutes'
        FROM candidate CROSS JOIN reservation_time
      `,
      [visitorHash],
    );

    return allocation.rowCount
      ? await this.readReservation(client, visitorHash, true)
      : undefined;
  }

  private async readReservation<T extends boolean>(
    db: Queryable,
    visitorHash: Buffer,
    includeCredentials: T,
  ) {
    const { rows } = await db.query<
      T extends true ? CredentialRow : ReservationRow
    >(
      `
      WITH db_time AS MATERIALIZED (SELECT clock_timestamp() AS now)
      SELECT
        CASE
          WHEN r.id IS NULL THEN 'none'
          WHEN r.used_at IS NOT NULL THEN 'used'
          WHEN r.released_at IS NOT NULL OR r.expires_at <= db_time.now THEN 'expired'
          ELSE 'reserved'
        END AS status,
        db_time.now AS "serverTime", r.reserved_at AS "reservedAt",
        r.expires_at AS "expiresAt", r.used_at AS "usedAt",
        CASE WHEN r.used_at IS NULL
          THEN greatest(0, floor(extract(epoch FROM r.expires_at - db_time.now) * 1000))::integer
          ELSE 0
        END AS "remainingMs"
        ${includeCredentials ? ', a.user_id AS "userId", a.encrypted_password AS "encryptedPassword", u.sis_user_id AS "sisId"' : ''}
      FROM db_time
      LEFT JOIN LATERAL (
        SELECT * FROM public.demo_reservation WHERE visitor_hash = $1
        ORDER BY reserved_at DESC, id DESC LIMIT 1
      ) r ON true
      ${includeCredentials ? 'LEFT JOIN public.demo_account a ON a.user_id = r.user_id LEFT JOIN public.app_user u ON u.id = r.user_id' : ''}
    `,
      [visitorHash],
    );
    const row = rows[0];
    if (!row) throw new Error('Demo reservation status was not returned.');
    return row;
  }
}

// Runs on the login transaction's client, after the existing user lock.
export async function consumeDemoLogin(
  client: PoolClient,
  userId: string,
  enabled: boolean,
) {
  const account = await client.query(
    'SELECT 1 FROM public.demo_account WHERE user_id = $1',
    [userId],
  );
  if (!account.rowCount) return;
  if (!enabled)
    throw new HttpError(
      403,
      'ACCOUNT_DISABLED',
      'This application account is disabled.',
    );

  const {
    rows: [reservation],
  } = await client.query<{ id: string; used_at: Date | null }>(
    `
    SELECT id, used_at FROM public.demo_reservation
    WHERE user_id = $1 AND released_at IS NULL FOR UPDATE
  `,
    [userId],
  );
  if (reservation?.used_at) return;
  if (reservation) {
    // Sample the database clock after acquiring the row lock.
    const result = await client.query(
      `
      WITH db_time AS MATERIALIZED (SELECT clock_timestamp() AS now)
      UPDATE public.demo_reservation r SET used_at = db_time.now FROM db_time
      WHERE r.id = $1 AND r.expires_at > db_time.now
    `,
      [reservation.id],
    );
    if (result.rowCount) return;
  }
  throw new HttpError(
    403,
    'DEMO_RESERVATION_REQUIRED',
    'Reserve this demo account before logging in.',
  );
}
