import type { Pool } from 'pg';
import { identity, invalid, missing } from '../community/community.shared.js';
import type { PublicProfile } from '../profile/profile.types.js';
import { campusCatalog } from './campus-catalog.js';

export const campusAudiences = ['mutual', 'approved', 'selected'] as const;
type Audience = (typeof campusAudiences)[number];
type Member = Pick<
  PublicProfile,
  'id' | 'displayName' | 'username' | 'verified' | 'roles' | 'avatarPath'
>;
type Lease = { id: string; audience: Audience; recipients: string[] };
type Snapshot = {
  sharing: (Lease & { expiresAt: string; placeId: string | null }) | null;
  friends: {
    member: Member;
    placeId: string;
    updatedAt: string;
    visibleUntil: string;
  }[];
};
const places = new Map<string, (typeof campusCatalog)[number]>(
  campusCatalog.map((place) => [place.id, place]),
);

export function campusPlace(value: unknown, sharing = false) {
  const place = typeof value === 'string' ? places.get(value) : undefined;
  if (!place || (sharing && !place.shareable))
    invalid('Choose a campus place.');
  return { placeId: place.id, name: place.name, category: place.category };
}

// Relationships are evaluated in the same statement as the location read.
const incoming = `EXISTS (SELECT 1 FROM public.user_follow f
  WHERE f.follower_id=$1 AND f.following_id=s.user_id)`;
const outgoing = `EXISTS (SELECT 1 FROM public.user_follow f
  WHERE f.follower_id=s.user_id AND f.following_id=$1)`;

export class CampusSocialRepository {
  constructor(private readonly pool: Pool) {}

  async snapshot(viewer: string) {
    const { rows } = await this.pool.query<Snapshot>(
      `SELECT (SELECT jsonb_build_object('id',lease_id,'audience',audience,'recipients',recipients,
        'expiresAt',expires_at,'placeId',place_id) FROM public.campus_location_share
        WHERE user_id=$1 AND expires_at>clock_timestamp()) AS sharing,
        COALESCE((SELECT jsonb_agg(to_jsonb(friends)) FROM (
          SELECT ${identity('p', 'a')} AS member,s.place_id AS "placeId",s.updated_at AS "updatedAt",
            LEAST(s.expires_at,s.updated_at+interval '90 seconds') AS "visibleUntil"
          FROM public.campus_location_share s JOIN public.user_profile p ON p.user_id=s.user_id
          LEFT JOIN public.user_avatar a ON a.user_id=s.user_id
          WHERE s.user_id<>$1 AND s.expires_at>clock_timestamp() AND s.updated_at>clock_timestamp()-interval '90 seconds'
            AND public.community_member_visible($1,s.user_id) AND ${incoming}
            AND CASE s.audience WHEN 'mutual' THEN ${outgoing}
                 WHEN 'approved' THEN $1=ANY(s.recipients)
                 WHEN 'selected' THEN $1=ANY(s.recipients) AND ${outgoing} END
          ORDER BY s.updated_at DESC,s.user_id LIMIT 50
        ) friends),'[]') AS friends`,
      [viewer],
    );
    return rows[0]!;
  }

  async audience(viewer: string, search: string) {
    const { rows } = await this.pool.query<{ member: Member; mutual: boolean }>(
      `SELECT ${identity('p', 'a')} AS member,
        EXISTS (SELECT 1 FROM public.user_follow back WHERE back.follower_id=$1 AND back.following_id=p.user_id) AS mutual
      FROM public.user_follow f JOIN public.user_profile p ON p.user_id=f.follower_id
      LEFT JOIN public.user_avatar a ON a.user_id=p.user_id
      WHERE f.following_id=$1 AND public.community_member_visible($1,p.user_id)
        AND strpos(lower(p.first_name||' '||p.last_name||' '||p.username),lower($2))>0
      ORDER BY p.first_name,p.last_name,p.user_id LIMIT 50`,
      [viewer, search],
    );
    return { members: rows };
  }

  async enable(
    viewer: string,
    audience: Audience,
    recipients: string[],
    minutes: number,
  ) {
    if ((audience === 'mutual') !== (recipients.length === 0))
      invalid('Choose who can see your location.');
    const result = await this.pool.query<Lease & { expiresAt: Date }>(
      `INSERT INTO public.campus_location_share(user_id,audience,recipients,expires_at)
        SELECT $1,$2,$3,clock_timestamp()+make_interval(mins=>$4)
        WHERE NOT EXISTS (SELECT 1 FROM unnest($3::uuid[]) AS picked(id)
          WHERE NOT public.community_member_visible($1,picked.id)
            OR NOT EXISTS (SELECT 1 FROM public.user_follow f WHERE f.follower_id=picked.id AND f.following_id=$1)
            OR ($2='selected' AND NOT EXISTS (SELECT 1 FROM public.user_follow f WHERE f.follower_id=$1 AND f.following_id=picked.id)))
      ON CONFLICT(user_id) DO UPDATE SET lease_id=gen_random_uuid(),audience=excluded.audience,
        recipients=excluded.recipients,expires_at=excluded.expires_at,place_id=NULL,updated_at=NULL
      RETURNING lease_id AS id,audience,recipients,expires_at AS "expiresAt"`,
      [viewer, audience, recipients, minutes],
    );
    return (
      result.rows[0] ?? invalid('Some selected followers are unavailable.')
    );
  }

  async publish(viewer: string, lease: string, place: string | null) {
    const result = await this.pool.query<{ updatedAt: Date | null }>(
      `UPDATE public.campus_location_share SET place_id=$3::text,
        updated_at=CASE WHEN $3::text IS NOT NULL THEN clock_timestamp() END
      WHERE user_id=$1 AND lease_id=$2 AND expires_at>clock_timestamp()
      RETURNING updated_at AS "updatedAt"`,
      [viewer, lease, place],
    );
    return result.rows[0] ?? missing();
  }

  async stop(viewer: string) {
    await this.pool.query(
      'DELETE FROM public.campus_location_share WHERE user_id=$1',
      [viewer],
    );
    return {};
  }

  async prune() {
    await this.pool.query(
      'DELETE FROM public.campus_location_share WHERE expires_at<=clock_timestamp()',
    );
    await this.pool
      .query(`UPDATE public.campus_location_share SET place_id=NULL,updated_at=NULL
      WHERE updated_at<=clock_timestamp()-interval '90 seconds'`);
  }
}
