import type { Pool } from 'pg';
import type { ManagedMedia } from '../../shared/managed-media.js';
import { normalizeImage } from '../community/community.media.js';
import { transaction } from '../community/community.shared.js';

const columns = {
  cover: ['marketplace_place', 'cover_object_id', 'cover_image_url'],
  gallery: ['marketplace_place_image', 'image_object_id', 'image_url'],
  post: ['marketplace_place_post', 'image_object_id', 'image_url'],
} as const;

export type MarketplaceImageKind = keyof typeof columns;
type ImageTarget =
  | { kind: 'cover' | 'post'; id: string }
  | { kind: 'gallery'; id: string; place: string; order: number };

export async function publishMarketplaceImage(
  pool: Pool,
  media: ManagedMedia,
  target: ImageTarget,
  bytes: Buffer,
  type: string,
) {
  const image = await normalizeImage(bytes, type);
  const object = await media.stage(
    'marketplace',
    null,
    image.original,
    'image/webp',
  );
  return transaction(pool, async (db) => {
    await media.attach(db, object, 'marketplace', null);
    const [table, ref, legacy] = columns[target.kind];
    const result =
      target.kind === 'gallery'
        ? await db.query(
            `INSERT INTO public.marketplace_place_image(id,place_id,image_url,image_object_id,sort_order)
           VALUES($1,$2,NULL,$3,$4)
           ON CONFLICT (id) DO UPDATE SET image_url=NULL,image_object_id=EXCLUDED.image_object_id
           WHERE marketplace_place_image.place_id=EXCLUDED.place_id`,
            [target.id, target.place, object, target.order],
          )
        : await db.query(
            `UPDATE public.${table} SET ${ref}=$2,${legacy}=NULL WHERE id=$1`,
            [target.id, object],
          );
    if (!result.rowCount)
      throw new Error('Marketplace image target not found.');
  });
}

export async function removeMarketplaceImage(
  pool: Pool,
  kind: MarketplaceImageKind,
  id: string,
) {
  const [table, ref] = columns[kind];
  const sql =
    kind === 'gallery'
      ? `DELETE FROM public.${table} WHERE id=$1 AND ${ref} IS NOT NULL`
      : `UPDATE public.${table} SET ${ref}=NULL WHERE id=$1 AND ${ref} IS NOT NULL`;
  if (!(await pool.query(sql, [id])).rowCount)
    throw new Error('Managed image not found.');
}
