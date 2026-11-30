import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { ObjectStorage } from '../integrations/storage/r2.js';
import { HttpError } from './http-error.js';

export type MediaPurpose = 'avatar' | 'note' | 'lost_found' | 'marketplace';

const key = (id: string) => `managed/${id}`;
const digest = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
const unavailable = () =>
  new HttpError(
    503,
    'MEDIA_UNAVAILABLE',
    'This file is temporarily unavailable.',
  );

export class ManagedMedia {
  private active = 0;
  constructor(
    private readonly pool: Pool,
    private readonly objects?: ObjectStorage,
    readonly writesToObjects = false,
  ) {}

  async verifyStorage() {
    const { rowCount } = await this.pool.query(
      'SELECT 1 FROM public.media_object LIMIT 1',
    );
    if (rowCount && !this.objects)
      throw new Error('Retain the private R2 configuration for managed media.');
  }

  async stage(
    purpose: MediaPurpose,
    owner: string | null,
    bytes: Buffer,
    type: string,
  ) {
    if (!this.writesToObjects || !this.objects) throw unavailable();
    if (this.active >= 3)
      throw new HttpError(
        503,
        'MEDIA_BUSY',
        'Uploads are busy. Try again shortly.',
        3,
      );
    this.active++;
    try {
      const id = randomUUID();
      await this.pool.query(
        `INSERT INTO public.media_object(id,owner_id,purpose,media_type,size_bytes,sha256)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [id, owner, purpose, type, bytes.length, digest(bytes)],
      );
      try {
        await this.objects.put(key(id), bytes, type);
      } catch {
        // The reservation survives failure and uncertain writes.
        throw unavailable();
      }
      return id;
    } finally {
      this.active--;
    }
  }

  async attach(
    db: PoolClient,
    id: string,
    purpose: MediaPurpose,
    owner: string | null,
  ) {
    const { rowCount } = await db.query(
      `UPDATE public.media_object SET state='attached'
       WHERE id=$1 AND purpose=$2 AND owner_id IS NOT DISTINCT FROM $3 AND state='staged'`,
      [id, purpose, owner],
    );
    if (!rowCount) throw unavailable();
  }

  async read(id: string, purpose: MediaPurpose, owner: string | null) {
    if (!this.objects) throw unavailable();
    const {
      rows: [ref],
    } = await this.pool.query<{ size_bytes: number; sha256: string }>(
      `SELECT size_bytes,sha256 FROM public.media_object
       WHERE id=$1 AND purpose=$2 AND owner_id IS NOT DISTINCT FROM $3 AND state='attached'`,
      [id, purpose, owner],
    );
    if (!ref) throw unavailable();
    try {
      const bytes = await this.objects.get(key(id), ref.size_bytes);
      if (bytes.length !== ref.size_bytes || digest(bytes) !== ref.sha256)
        throw unavailable();
      return bytes;
    } catch {
      throw unavailable();
    }
  }

  async cleanup() {
    if (!this.objects) return;
    const db = await this.pool.connect();
    let pending: { id: string }[];
    try {
      await db.query('BEGIN');
      // Attachment also locks the object row. A fresh statement snapshot
      // after locking sees any reference committed by that transaction.
      const { rows } = await db.query<{ id: string }>(`
        SELECT id FROM public.media_object o
        WHERE (o.state <> 'staged' OR o.created_at < CURRENT_TIMESTAMP - interval '24 hours')
          AND NOT EXISTS (SELECT 1 FROM public.media_object_reference r WHERE r.object_id=o.id)
        ORDER BY o.created_at,o.id LIMIT 20 FOR UPDATE OF o SKIP LOCKED
      `);
      ({ rows: pending } = await db.query<{ id: string }>(
        `
        UPDATE public.media_object o SET state='deleting'
        WHERE o.id=ANY($1::uuid[])
          AND NOT EXISTS (SELECT 1 FROM public.media_object_reference r WHERE r.object_id=o.id)
        RETURNING o.id
      `,
        [rows.map(({ id }) => id)],
      ));
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
    for (const { id } of pending) {
      await this.objects.remove(key(id));
      await this.pool.query(
        "DELETE FROM public.media_object WHERE id=$1 AND state='deleting'",
        [id],
      );
    }
  }
}
