import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { Pool } from 'pg';
import {
  maxObjectBytes,
  type ObjectStorage,
} from '../../integrations/storage/r2.js';
import { HttpError } from '../../shared/http-error.js';
import { lockMembers, missing, transaction } from './community.shared.js';

export const mediaTypes = ['image/jpeg', 'image/png', 'image/webp'];
export const maxUpload = maxObjectBytes;

export async function normalizeImage(bytes: Buffer, contentType: string) {
  try {
    const image = sharp(bytes, {
      limitInputPixels: 25_000_000,
      failOn: 'warning',
    });
    const meta = await image.metadata();
    if (
      !meta.format ||
      `image/${meta.format}` !== contentType ||
      (meta.pages ?? 1) !== 1 ||
      !mediaTypes.includes(contentType)
    )
      throw new Error('Unsupported format.');
    const { data: original, info } = await image
      .autoOrient()
      .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 83 })
      .toBuffer({ resolveWithObject: true });
    const thumbnail = await sharp(original)
      .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 76 })
      .toBuffer();
    return { original, thumbnail, width: info.width, height: info.height };
  } catch {
    throw new HttpError(
      422,
      'INVALID_IMAGE',
      'Choose a valid still JPEG, PNG or WebP image.',
    );
  }
}

const key = (id: string, thumbnail: boolean) =>
  `community/${id}/${thumbnail ? 'preview' : 'image'}.webp`;
const stagedDocumentPrefix = 'academic/staged/';
const stagedDocumentKey =
  /^academic\/staged\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export class CommunityMedia {
  private active = 0;
  private activeDocuments = 0;
  private cleaning = false;
  private stagedDocumentCursor: string | undefined;
  constructor(
    private readonly pool: Pool,
    private readonly objects?: ObjectStorage,
    private readonly writeObjects = objects !== undefined,
  ) {}

  async verifyStorage() {
    if (this.objects) return;
    const existing = await this.pool
      .query(`SELECT 1 WHERE EXISTS(SELECT 1 FROM public.community_media WHERE provider='r2')
       OR EXISTS(SELECT 1 FROM public.academic_item WHERE file_key IS NOT NULL)`);
    if (existing.rowCount)
      throw new Error(
        'Retain the private R2 configuration to serve existing media.',
      );
  }

  get writesDocumentsToObjects() {
    return this.writeObjects && this.objects !== undefined;
  }

  async storeDocument(bytes: Buffer, mime: string) {
    if (!this.writeObjects || !this.objects) return { key: null, bytes };
    if (this.activeDocuments >= 3)
      throw new HttpError(
        503,
        'MEDIA_BUSY',
        'Uploads are busy. Try again shortly.',
        3,
      );
    this.activeDocuments++;
    const key = `${stagedDocumentPrefix}${randomUUID()}`;
    try {
      await this.objects.put(key, bytes, mime);
    } catch {
      throw new HttpError(
        503,
        'MEDIA_UNAVAILABLE',
        'The document could not be stored. Try again.',
      );
    } finally {
      this.activeDocuments--;
    }
    return { key, bytes: null };
  }

  async readDocument(key: string) {
    if (!this.objects)
      throw new HttpError(
        503,
        'MEDIA_UNAVAILABLE',
        'Document storage is temporarily unavailable.',
      );
    try {
      return await this.objects.get(key);
    } catch {
      throw new HttpError(
        503,
        'MEDIA_UNAVAILABLE',
        'Document storage is temporarily unavailable.',
      );
    }
  }

  async removeDocument(key: string) {
    if (!this.objects)
      throw new Error('Object storage is required to remove this document.');
    await this.objects.remove(key);
  }

  async cleanupUnreferencedDocuments() {
    if (!this.objects?.list) return;
    const page = await this.objects.list(
      stagedDocumentPrefix,
      this.stagedDocumentCursor,
    );
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    // Keys are unique per attempt, and requests cannot adopt existing objects.
    // Leave old-format keys and recent uploads untouched.
    const candidates = page.objects
      .filter(
        ({ key, modified }) =>
          stagedDocumentKey.test(key) && modified.getTime() < cutoff,
      )
      .map(({ key }) => key);
    if (candidates.length) {
      const { rows } = await this.pool.query<{ file_key: string }>(
        'SELECT file_key FROM public.academic_item WHERE file_key=ANY($1::text[])',
        [candidates],
      );
      const retained = new Set(rows.map(({ file_key }) => file_key));
      for (const key of candidates) {
        if (retained.has(key)) continue;
        await this.objects.remove(key);
      }
    }
    this.stagedDocumentCursor = page.next;
  }

  async upload(owner: string, bytes: Buffer, type: string) {
    if (this.active >= 3)
      throw new HttpError(
        503,
        'MEDIA_BUSY',
        'Uploads are busy. Try again shortly.',
        3,
      );
    this.active++;
    try {
      const image = await normalizeImage(bytes, type);
      const id = await transaction(this.pool, async (db) => {
        await lockMembers(db, owner);
        const quota = await db.query(
          `SELECT 1 FROM public.community_media WHERE owner_id=$1 AND entry_id IS NULL
          AND chat_message_id IS NULL AND chat_group_id IS NULL OFFSET 23 LIMIT 1`,
          [owner],
        );
        if (quota.rowCount)
          throw new HttpError(
            429,
            'MEDIA_LIMIT',
            'Finish or discard existing uploads before adding more.',
          );
        const local = !this.writeObjects;
        const result = await db.query<{ id: string }>(
          `INSERT INTO public.community_media(owner_id,provider,ready,original,thumbnail,width,height)
          VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [
            owner,
            local ? 'postgres' : 'r2',
            local,
            local ? image.original : null,
            local ? image.thumbnail : null,
            image.width,
            image.height,
          ],
        );
        return result.rows[0]!.id;
      });
      if (this.writeObjects && this.objects) {
        try {
          await this.objects.put(key(id, false), image.original, 'image/webp');
          await this.objects.put(key(id, true), image.thumbnail, 'image/webp');
          const ready = await this.pool.query(
            'UPDATE public.community_media SET ready=true WHERE id=$1 AND owner_id=$2',
            [id, owner],
          );
          if (!ready.rowCount)
            throw new Error('Image reservation is no longer owned.');
        } catch {
          // Preserve the reservation so cleanup can retry both keys after a partial write.
          await this.discard(owner, id).catch(() => {
            console.error(
              'Community media reservation will be checked by cleanup.',
            );
          });
          throw new HttpError(
            503,
            'MEDIA_UNAVAILABLE',
            'The image could not be stored. Try again.',
          );
        }
      }
      return { id, width: image.width, height: image.height };
    } finally {
      this.active--;
    }
  }

  async discard(owner: string, id: string) {
    await this.pool.query(
      `UPDATE public.community_media SET owner_id=NULL WHERE id=$2 AND owner_id=$1 AND entry_id IS NULL
      AND chat_message_id IS NULL AND chat_group_id IS NULL`,
      [owner, id],
    );
  }

  async read(viewer: string, id: string, thumbnail: boolean) {
    const query = `SELECT m.provider,${thumbnail ? 'm.thumbnail' : 'm.original'} AS content
      FROM public.community_media m LEFT JOIN public.community_entry e ON e.id=m.entry_id
      LEFT JOIN public.chat_message msg ON msg.id=m.chat_message_id
      LEFT JOIN public.chat_conversation grp ON grp.id=m.chat_group_id
      WHERE m.id=$2 AND m.ready AND (
        (num_nonnulls(m.entry_id,m.chat_message_id,m.chat_group_id)=0 AND m.owner_id=$1)
        OR public.community_entry_visible($1,e,true)
        OR (msg.deleted_at IS NULL AND public.chat_message_visible($1,msg))
        OR public.chat_thread_visible($1,grp)
        OR (grp.kind IN ('channel','study') AND grp.closed_at IS NULL))`;
    const access = await this.pool.query<{
      provider: string;
      content: Buffer | null;
    }>(query, [viewer, id]);
    const media = access.rows[0];
    if (!media) missing();
    if (media.content) return media.content;
    if (media.provider !== 'r2' || !this.objects)
      throw new HttpError(
        503,
        'MEDIA_UNAVAILABLE',
        'This image is temporarily unavailable.',
      );
    let bytes: Buffer;
    try {
      bytes = await this.objects.get(key(id, thumbnail));
    } catch {
      throw new HttpError(
        503,
        'MEDIA_UNAVAILABLE',
        'This image is temporarily unavailable.',
      );
    }
    // R2 fetch can take time. Reauthorize before releasing the downloaded bytes.
    if (!(await this.pool.query(query, [viewer, id])).rowCount) missing();
    return bytes;
  }

  async cleanup() {
    if (this.cleaning) return;
    this.cleaning = true;
    try {
      await this.pool
        .query(`UPDATE public.community_media m SET entry_id=NULL,owner_id=NULL,position=NULL
        FROM (SELECT media.id,media.entry_id FROM public.community_media media JOIN public.community_entry e ON e.id=media.entry_id
          WHERE (e.deleted_at < now()-interval '24 hours' OR e.expires_at < now()-interval '24 hours')
            AND NOT EXISTS(SELECT 1 FROM public.community_report r WHERE r.target_kind=e.kind AND r.target_id=e.id
              AND r.state IN ('pending','reviewing') AND r.created_at>now()-interval '30 days') LIMIT 100) expired
        WHERE m.id=expired.id AND m.entry_id=expired.entry_id`);
      await this.pool
        .query(`UPDATE public.community_media m SET chat_message_id=NULL,chat_group_id=NULL,owner_id=NULL,position=NULL
        FROM (SELECT media.id,media.chat_message_id,media.chat_group_id FROM public.community_media media
          LEFT JOIN public.chat_message msg ON msg.id=media.chat_message_id
          LEFT JOIN public.chat_conversation grp ON grp.id=media.chat_group_id
          WHERE (msg.deleted_at < now()-interval '24 hours' OR grp.closed_at < now()-interval '24 hours')
          AND NOT EXISTS(SELECT 1 FROM public.community_report r
            WHERE ((r.target_kind IN ('message','announcement') AND r.target_id=msg.id) OR (r.target_kind IN ('group','study','channel') AND r.target_id=grp.id))
              AND r.state IN ('pending','reviewing') AND r.created_at>now()-interval '30 days') LIMIT 100) expired
        WHERE m.id=expired.id AND m.chat_message_id IS NOT DISTINCT FROM expired.chat_message_id
        AND m.chat_group_id IS NOT DISTINCT FROM expired.chat_group_id`);
      const rows = await this.pool.query<{
        id: string;
        provider: string;
      }>(`SELECT id,provider FROM public.community_media
        WHERE num_nonnulls(entry_id,chat_message_id,chat_group_id)=0 AND (owner_id IS NULL OR created_at < now()-interval '24 hours') LIMIT 100`);
      for (const row of rows.rows) {
        // Claim the reservation before external deletion so publication cannot race cleanup.
        const claimed = await this.pool.query(
          `UPDATE public.community_media SET owner_id=NULL
          WHERE id=$1 AND num_nonnulls(entry_id,chat_message_id,chat_group_id)=0 AND (owner_id IS NULL OR created_at < now()-interval '24 hours')`,
          [row.id],
        );
        if (!claimed.rowCount) continue;
        if (row.provider === 'r2') {
          if (!this.objects) continue;
          try {
            await this.objects.remove(key(row.id, false));
            await this.objects.remove(key(row.id, true));
          } catch {
            continue;
          }
        }
        await this.pool.query(
          'DELETE FROM public.community_media WHERE id=$1 AND num_nonnulls(entry_id,chat_message_id,chat_group_id)=0 AND owner_id IS NULL',
          [row.id],
        );
      }
    } finally {
      this.cleaning = false;
    }
  }
}
