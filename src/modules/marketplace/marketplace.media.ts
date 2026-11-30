import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { HttpError } from '../../shared/http-error.js';
import type { ManagedMedia } from '../../shared/managed-media.js';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const missing = () =>
  new HttpError(
    404,
    'MARKETPLACE_IMAGE_NOT_FOUND',
    'This image is unavailable.',
  );

export function readMarketplaceMediaConfig(env: NodeJS.ProcessEnv) {
  const secret = env.MARKETPLACE_MEDIA_SIGNING_KEY;
  let url: URL;
  try {
    url = new URL(env.MARKETPLACE_MEDIA_ORIGIN ?? '');
  } catch {
    throw new Error(
      'Configure MARKETPLACE_MEDIA_ORIGIN as the public HTTPS API origin.',
    );
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error(
      'Configure MARKETPLACE_MEDIA_ORIGIN as the public HTTPS API origin.',
    );
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret))
    throw new Error(
      'MARKETPLACE_MEDIA_SIGNING_KEY requires 32 random bytes encoded as hex.',
    );
  return { origin: url.origin, secret: Buffer.from(secret, 'hex') };
}

export class MarketplaceMedia {
  constructor(
    private readonly pool: Pool,
    private readonly objects: ManagedMedia,
    private readonly config: ReturnType<typeof readMarketplaceMediaConfig>,
    private readonly now = () => Date.now(),
  ) {}

  private sign(id: string, session: string, expires: string) {
    return createHmac('sha256', this.config.secret)
      .update(`marketplace-image-v1:${id}:${session}:${expires}`)
      .digest();
  }

  url(id: string, session: string) {
    const expires = String(Math.floor(this.now() / 1000) + 300);
    const params = new URLSearchParams({
      e: expires,
      s: session,
      sig: this.sign(id, session, expires).toString('base64url'),
    });
    return `${this.config.origin}/api/marketplace/media/${id}?${params.toString()}`;
  }

  private async available(id: string, session: string) {
    const { rowCount } = await this.pool.query(
      `
      SELECT 1 FROM public.media_object o
      WHERE o.id=$1 AND o.purpose='marketplace' AND o.state='attached'
        AND EXISTS (
          SELECT 1 FROM public.app_session s JOIN public.app_user u ON u.id=s.user_id
          WHERE s.id=$2 AND s.revoked_at IS NULL AND s.expires_at>CURRENT_TIMESTAMP
            AND u.status='active' AND u.email_verified_at IS NOT NULL
        )
        AND EXISTS (
          SELECT 1 FROM public.marketplace_place p JOIN public.marketplace_category c ON c.id=p.category_id
          WHERE p.archived_at IS NULL AND c.archived_at IS NULL AND (
            p.cover_object_id=o.id OR EXISTS (
              SELECT 1 FROM public.marketplace_place_image i WHERE i.image_object_id=o.id AND i.place_id=p.id
            ) OR EXISTS (
              SELECT 1 FROM public.marketplace_place_post post WHERE post.image_object_id=o.id AND post.place_id=p.id
                AND post.archived_at IS NULL AND post.starts_at<=CURRENT_TIMESTAMP
                AND (post.ends_at IS NULL OR post.ends_at>CURRENT_TIMESTAMP)
            )
          )
        )
    `,
      [id, session],
    );
    if (!rowCount) throw missing();
  }

  async refresh(id: unknown, session: string) {
    if (typeof id !== 'string' || !uuid.test(id) || !uuid.test(session))
      throw missing();
    await this.available(id, session);
    return { imageUrl: this.url(id, session) };
  }

  async download(id: string, query: Record<string, unknown>) {
    const { e, s, sig } = query;
    if (
      !uuid.test(id) ||
      Object.keys(query).length !== 3 ||
      typeof s !== 'string' ||
      !uuid.test(s) ||
      typeof e !== 'string' ||
      !/^\d{1,12}$/.test(e) ||
      typeof sig !== 'string' ||
      !/^[a-zA-Z0-9_-]{43}$/.test(sig)
    )
      throw missing();
    const signature = Buffer.from(sig, 'base64url');
    if (
      signature.toString('base64url') !== sig ||
      !timingSafeEqual(signature, this.sign(id, s, e))
    )
      throw missing();
    const expires = Number(e) * 1000;
    const checkExpiry = () => {
      if (this.now() >= expires)
        throw new HttpError(
          410,
          'MARKETPLACE_IMAGE_EXPIRED',
          'Refresh this image.',
        );
    };
    checkExpiry();
    await this.available(id, s);
    const bytes = await this.objects.read(id, 'marketplace', null);
    await this.available(id, s);
    checkExpiry();
    return bytes;
  }
}
