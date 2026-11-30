import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { ManagedMedia } from '../../shared/managed-media.js';
import * as v from '../../shared/tool-validation.js';
import type { normalizePrivateUpload } from '../../shared/private-upload.js';
import type { Submission } from './lost-found.validators.js';
export interface Report {
  id: string;
  type: 'lost' | 'found';
  title: string;
  description: string | null;
  status: 'submitted' | 'under_review' | 'resolved' | 'withdrawn';
  createdAt: Date;
  updatedAt: Date;
}
const cols = `id,type,title,description,status,created_at AS "createdAt",updated_at AS "updatedAt"`;
interface Upload {
  id: string;
  filename: string;
  mediaType: string;
  size: number;
}
const uploads = `u.id,u.filename,u.media_type AS "mediaType",
  COALESCE(o.size_bytes,octet_length(u.bytes)) AS size
  FROM public.lost_found_upload u LEFT JOIN public.media_object o ON o.id=u.object_id`;
export class LostFoundRepository {
  constructor(
    private readonly pool: Pool,
    private readonly media = new ManagedMedia(pool),
  ) {}
  private async tx<T>(owner: string, run: (c: PoolClient) => Promise<T>) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SELECT id FROM public.app_user WHERE id=$1 FOR UPDATE', [
        owner,
      ]);
      await c.query(
        `DELETE FROM public.lost_found_upload WHERE user_id=$1 AND report_id IS NULL AND created_at<CURRENT_TIMESTAMP-interval '24 hours'`,
        [owner],
      );
      const r = await run(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
  async list(owner: string, offset: number) {
    const r = await this.pool.query<Report>(
      `SELECT ${cols} FROM public.lost_found_report WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 51 OFFSET $2`,
      [owner, offset],
    );
    return { items: r.rows.slice(0, 50), hasMore: r.rows.length > 50 };
  }
  async read(owner: string, id: string) {
    const r = (
      await this.pool.query<Report>(
        `SELECT ${cols} FROM public.lost_found_report WHERE user_id=$1 AND id=$2`,
        [owner, id],
      )
    ).rows[0];
    if (!r) v.missing();
    const attachments = (
      await this.pool.query<Upload>(
        `SELECT ${uploads} WHERE u.user_id=$1 AND u.report_id=$2 ORDER BY u.created_at,u.id`,
        [owner, id],
      )
    ).rows;
    return { ...r, uploads: attachments };
  }
  async submit(owner: string, input: Submission) {
    return this.tx(owner, async (c) => {
      const hash = createHash('sha256')
        .update(JSON.stringify(input))
        .digest('hex');
      const prior = (
        await c.query<Report & { payload_hash: string }>(
          `SELECT ${cols},payload_hash FROM public.lost_found_report WHERE user_id=$1 AND submission_key=$2`,
          [owner, input.submissionKey],
        )
      ).rows[0];
      if (prior) {
        if (prior.payload_hash !== hash)
          v.conflict(
            'This submission key was already used with different content.',
          );
        const { payload_hash, ...report } = prior;
        void payload_hash;
        return report;
      }
      for (const id of input.uploadIds) {
        if (
          !(
            await c.query(
              'SELECT id FROM public.lost_found_upload WHERE id=$1 AND user_id=$2 AND report_id IS NULL',
              [id, owner],
            )
          ).rowCount
        )
          v.invalid('An upload is unavailable.');
      }
      const report = (
        await c.query<Report>(
          `INSERT INTO public.lost_found_report(user_id,submission_key,payload_hash,type,title,description) VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${cols}`,
          [
            owner,
            input.submissionKey,
            hash,
            input.type,
            input.title,
            input.description,
          ],
        )
      ).rows[0]!;
      await c.query(
        'UPDATE public.lost_found_upload SET report_id=$1 WHERE user_id=$2 AND id=ANY($3::uuid[])',
        [report.id, owner, input.uploadIds],
      );
      await c.query(
        `INSERT INTO public.lost_found_event(report_id,kind,actor_id) VALUES ($1,'submitted',$2)`,
        [report.id, owner],
      );
      return report;
    });
  }
  async transition(
    owner: string,
    id: string,
    status: 'withdrawn' | 'under_review' | 'resolved',
    operator = false,
  ) {
    return this.tx(owner, async (c) => {
      const row = (
        await c.query<Report>(
          `SELECT ${cols} FROM public.lost_found_report WHERE id=$1 ${operator ? '' : 'AND user_id=$2'} FOR UPDATE`,
          operator ? [id] : [id, owner],
        )
      ).rows[0];
      if (!row) v.missing();
      if (row.status === status) return row;
      if (
        row.status === 'resolved' ||
        row.status === 'withdrawn' ||
        (!operator && status !== 'withdrawn') ||
        (status === 'under_review' && row.status !== 'submitted')
      )
        v.conflict('This report is no longer active.');
      const result = (
        await c.query<Report>(
          `UPDATE public.lost_found_report SET status=$2,updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING ${cols}`,
          [id, status],
        )
      ).rows[0]!;
      await c.query(
        'INSERT INTO public.lost_found_event(report_id,kind,actor_id) VALUES ($1,$2,$3)',
        [id, status, owner],
      );
      return result;
    });
  }
  async upload(
    owner: string,
    file: Awaited<ReturnType<typeof normalizePrivateUpload>>,
  ) {
    const check = async (c: PoolClient) => {
      const old = (
        await c.query<Upload & { content_hash: string }>(
          `SELECT u.content_hash,${uploads} WHERE u.user_id=$1 AND u.upload_key=$2`,
          [owner, file.key],
        )
      ).rows[0];
      if (old) {
        if (old.content_hash !== file.hash)
          v.conflict('Upload key already used.');
        const { content_hash, ...metadata } = old;
        void content_hash;
        return metadata;
      }
      if (
        Number(
          (
            await c.query<{ count: string }>(
              'SELECT count(*) FROM public.lost_found_upload WHERE user_id=$1 AND report_id IS NULL',
              [owner],
            )
          ).rows[0]!.count,
        ) >= 20
      )
        v.invalid('Remove unused uploads before adding more.');
      return undefined;
    };
    if (this.media.writesToObjects) {
      const old = await this.tx(owner, check);
      if (old) return old;
    }
    const object = this.media.writesToObjects
      ? await this.media.stage('lost_found', owner, file.bytes, file.mediaType)
      : null;
    return this.tx(owner, async (c) => {
      const old = await check(c);
      if (old) return old;
      if (object) await this.media.attach(c, object, 'lost_found', owner);
      return (
        await c.query<Upload>(
          `INSERT INTO public.lost_found_upload(user_id,upload_key,content_hash,filename,media_type,bytes,object_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,filename,media_type AS "mediaType",$8::integer AS size`,
          [
            owner,
            file.key,
            file.hash,
            file.filename,
            file.mediaType,
            object ? null : file.bytes,
            object,
            file.bytes.length,
          ],
        )
      ).rows[0]!;
    });
  }
  async download(owner: string, id: string) {
    const r = (
      await this.pool.query<{
        bytes: Buffer | null;
        object_id: string | null;
        filename: string;
        mediaType: string;
      }>(
        `SELECT bytes,object_id,filename,media_type AS "mediaType" FROM public.lost_found_upload WHERE user_id=$1 AND id=$2`,
        [owner, id],
      )
    ).rows[0];
    if (!r) return v.missing();
    if (r.bytes)
      return { bytes: r.bytes, filename: r.filename, mediaType: r.mediaType };
    if (!r.object_id) return v.missing();
    const bytes = await this.media.read(r.object_id, 'lost_found', owner);
    const { rowCount } = await this.pool.query(
      'SELECT 1 FROM public.lost_found_upload WHERE user_id=$1 AND id=$2 AND object_id=$3',
      [owner, id, r.object_id],
    );
    if (!rowCount) return v.missing();
    return { bytes, filename: r.filename, mediaType: r.mediaType };
  }
  async discard(owner: string, id: string) {
    if (
      !(
        await this.pool.query(
          'DELETE FROM public.lost_found_upload WHERE user_id=$1 AND id=$2 AND report_id IS NULL',
          [owner, id],
        )
      ).rowCount
    )
      v.missing();
  }
  async queue() {
    return (
      await this.pool.query<Report>(
        `SELECT ${cols} FROM public.lost_found_report WHERE status IN ('submitted','under_review') ORDER BY created_at,id LIMIT 100`,
      )
    ).rows;
  }
}
