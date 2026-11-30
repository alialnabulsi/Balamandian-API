import type { Pool, PoolClient } from 'pg';
import { ManagedMedia } from '../../shared/managed-media.js';
import { HttpError } from '../../shared/http-error.js';
import { persistIdentity } from './profile.identity.js';
import { notify } from '../community/community.shared.js';
import type {
  IdentitySnapshot,
  AcademicIdentity,
  MemberQuery,
  PublicProfile,
  OwnProfile,
  MemberPage,
} from './profile.types.js';

interface ProfileRow {
  id: string;
  username: string;
  first_name: string;
  last_name: string;
  biography: string;
  roles: string[];
  version: string | null;
  followers: string;
  following: string;
  is_following: boolean;
  requested: boolean;
  private_account: boolean;
  posts: string;
}
const publicColumns = `u.id, p.username, p.first_name, p.last_name, p.roles,
  COALESCE(pref.private_account,false) AS private_account,
  CASE WHEN NOT COALESCE(pref.private_account,false) OR u.id=$2 OR EXISTS(SELECT 1 FROM public.user_follow f WHERE f.follower_id=$2 AND f.following_id=u.id) THEN p.biography ELSE '' END AS biography,
  a.version,
  (SELECT count(*) FROM public.community_entry e WHERE e.author_id=u.id AND e.kind='post' AND public.community_entry_visible($2,e)) AS posts,
  (SELECT count(*) FROM public.user_follow f WHERE f.following_id=u.id AND public.community_member_visible($2,f.follower_id)) AS followers,
  (SELECT count(*) FROM public.user_follow f WHERE f.follower_id=u.id AND public.community_member_visible($2,f.following_id)) AS following,
  EXISTS(SELECT 1 FROM public.community_follow_request r WHERE r.requester_id=$2 AND r.target_id=u.id) AS requested,
  EXISTS(SELECT 1 FROM public.user_follow f WHERE f.follower_id=$2 AND f.following_id=u.id) AS is_following`;
const profileFrom = `FROM public.app_user u JOIN public.user_profile p ON p.user_id=u.id LEFT JOIN public.user_avatar a ON a.user_id=u.id LEFT JOIN public.community_preferences pref ON pref.user_id=u.id`;
const available = `u.status='active' AND u.email_verified_at IS NOT NULL`;

function publicDto(row: ProfileRow, viewer: string): PublicProfile {
  return {
    id: row.id,
    username: row.username,
    displayName: `${row.first_name} ${row.last_name}`,
    biography: row.biography,
    avatarPath: row.version
      ? `/api/v1/users/${row.id}/avatar?v=${row.version}`
      : null,
    verified: true,
    roles: row.roles.filter((r) =>
      ['student', 'instructor', 'advisor', 'staff'].includes(r),
    ),
    postsCount: Number(row.posts),
    ...(row.requested ? { followRequested: true } : {}),
    ...(row.private_account ? { privateAccount: true } : {}),
    followersCount: Number(row.followers),
    followingCount: Number(row.following),
    isFollowing: row.is_following,
    isSelf: row.id === viewer,
  };
}
export function unavailable(): never {
  throw new HttpError(
    404,
    'PROFILE_NOT_FOUND',
    'This university profile is unavailable.',
  );
}

export class ProfileRepository {
  constructor(
    private readonly pool: Pool,
    private readonly media = new ManagedMedia(pool),
  ) {}
  async academics(id: string) {
    return (
      (
        await this.pool.query<{
          payload:
            | import('../../integrations/sis/sis.academics.js').AcademicResults
            | null;
        }>(
          'SELECT academic_results AS payload FROM public.user_profile WHERE user_id=$1',
          [id],
        )
      ).rows[0]?.payload ?? null
    );
  }
  async saveAcademics(
    id: string,
    payload: import('../../integrations/sis/sis.academics.js').AcademicResults,
  ) {
    await this.pool.query(
      'UPDATE public.user_profile SET academic_results=$2,academic_results_synced_at=CURRENT_TIMESTAMP WHERE user_id=$1',
      [id, payload],
    );
  }

  private async transaction<T>(run: (client: PoolClient) => Promise<T>) {
    const client = await this.pool.connect();
    let committed = false;
    try {
      await client.query('BEGIN');
      const result = await run(client);
      await client.query('COMMIT');
      committed = true;
      return result;
    } finally {
      try {
        if (!committed) await client.query('ROLLBACK');
      } finally {
        client.release(!committed);
      }
    }
  }
  async hydrate(id: string, identity: IdentitySnapshot) {
    return this.transaction(async (client) => {
      const user = await client.query(
        `SELECT id FROM public.app_user WHERE id=$1 AND status='active' FOR UPDATE`,
        [id],
      );
      if (!user.rowCount) unavailable();
      const existing = await client.query(
        'SELECT 1 FROM public.user_profile WHERE user_id=$1',
        [id],
      );
      if (!existing.rowCount) await persistIdentity(client, id, identity);
    });
  }
  async profile(
    id: string,
    viewer: string,
  ): Promise<PublicProfile | undefined> {
    const result = await this.pool.query<ProfileRow>(
      `SELECT ${publicColumns} ${profileFrom} WHERE u.id=$1 AND public.community_member_visible($2,u.id)`,
      [id, viewer],
    );
    return result.rows[0] ? publicDto(result.rows[0], viewer) : undefined;
  }
  async own(id: string): Promise<OwnProfile | undefined> {
    const result = await this.pool.query<
      ProfileRow & {
        sis_user_id: string;
        institutional_email: string;
        created_at: Date;
        email_verified_at: Date;
        academic: AcademicIdentity;
      }
    >(
      `SELECT ${publicColumns}, u.sis_user_id, u.institutional_email, u.created_at, u.email_verified_at, p.academic ${profileFrom} WHERE u.id=$1 AND ${available}`,
      [id, id],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return {
      ...publicDto(row, id),
      account: {
        firstName: row.first_name,
        lastName: row.last_name,
        sisId: row.sis_user_id,
        institutionalEmail: row.institutional_email,
        createdAt: row.created_at.toISOString(),
        emailVerifiedAt: row.email_verified_at.toISOString(),
        institutionalRoles: row.roles,
        academic: row.academic,
      },
    };
  }
  async biography(id: string, value: string) {
    const result = await this.pool.query(
      'UPDATE public.user_profile SET biography=$2 WHERE user_id=$1',
      [id, value],
    );
    if (!result.rowCount) unavailable();
  }
  async avatar(id: string, viewer = id): Promise<Buffer | undefined> {
    const result = await this.pool.query<{
      content: Buffer | null;
      object_id: string | null;
    }>(
      `SELECT a.content,a.object_id FROM public.user_avatar a WHERE a.user_id=$1 AND public.community_member_visible($2,a.user_id)`,
      [id, viewer],
    );
    const row = result.rows[0];
    if (!row?.object_id) return row?.content ?? undefined;
    const bytes = await this.media.read(row.object_id, 'avatar', id);
    const { rowCount } = await this.pool.query(
      `
      SELECT 1 FROM public.user_avatar a WHERE a.user_id=$1 AND a.object_id=$3
      AND public.community_member_visible($2,a.user_id)`,
      [id, viewer, row.object_id],
    );
    return rowCount ? bytes : undefined;
  }
  async setAvatar(id: string, bytes: Buffer | null) {
    if (!bytes) {
      await this.pool.query('DELETE FROM public.user_avatar WHERE user_id=$1', [
        id,
      ]);
      return;
    }
    const object = this.media.writesToObjects
      ? await this.media.stage('avatar', id, bytes, 'image/webp')
      : null;
    await this.transaction(async (db) => {
      if (object) await this.media.attach(db, object, 'avatar', id);
      await db.query(
        `
        INSERT INTO public.user_avatar(user_id,content,object_id) VALUES ($1,$2,$3)
        ON CONFLICT (user_id) DO UPDATE SET content=EXCLUDED.content,
          object_id=EXCLUDED.object_id,version=gen_random_uuid(),updated_at=CURRENT_TIMESTAMP`,
        [id, object ? null : bytes, object],
      );
    });
  }
  async follow(viewer: string, target: string, following: boolean) {
    return this.transaction(async (client) => {
      // Both endpoints lock participants in UUID order; opposite-direction mutations cannot deadlock.
      const users = await client.query<{ id: string }>(
        `SELECT u.id FROM public.app_user u JOIN public.user_profile p ON p.user_id=u.id WHERE u.id=ANY($1::uuid[]) AND ${available} ORDER BY u.id FOR UPDATE OF u`,
        [[viewer, target]],
      );
      if (users.rowCount !== 2) unavailable();
      const policy = await client.query<{ private_account: boolean }>(
        `SELECT COALESCE((SELECT private_account FROM public.community_preferences WHERE user_id=$2),false) AS private_account WHERE public.community_member_visible($1,$2)`,
        [viewer, target],
      );
      if (!policy.rowCount) unavailable();
      if (following && policy.rows[0]!.private_account) {
        const inserted = await client.query(
          `INSERT INTO public.community_follow_request(requester_id,target_id) SELECT $1,$2 WHERE NOT EXISTS (
          SELECT 1 FROM public.user_follow WHERE follower_id=$1 AND following_id=$2) ON CONFLICT DO NOTHING`,
          [viewer, target],
        );
        if (inserted.rowCount)
          await notify(
            client,
            target,
            viewer,
            'follow_request',
            null,
            `request:${viewer}`,
          );
      } else if (following) {
        const inserted = await client.query(
          `INSERT INTO public.user_follow(follower_id,following_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
          [viewer, target],
        );
        await client.query(
          'DELETE FROM public.community_follow_request WHERE requester_id=$1 AND target_id=$2',
          [viewer, target],
        );
        if (inserted.rowCount)
          await notify(
            client,
            target,
            viewer,
            'follow',
            null,
            `follow:${viewer}`,
          );
      } else {
        await client.query(
          'DELETE FROM public.user_follow WHERE follower_id=$1 AND following_id=$2',
          [viewer, target],
        );
        await client.query(
          'DELETE FROM public.community_follow_request WHERE requester_id=$1 AND target_id=$2',
          [viewer, target],
        );
        await client.query(
          `UPDATE public.community_notification SET read_at=COALESCE(read_at,now()) WHERE recipient_id=$1 AND group_key=$2`,
          [target, `request:${viewer}`],
        );
      }
      const rows = await client.query<ProfileRow>(
        `SELECT ${publicColumns} ${profileFrom} WHERE u.id=$1`,
        [target, viewer],
      );
      return publicDto(rows.rows[0]!, viewer);
    });
  }
  async members(
    viewer: string,
    query: MemberQuery,
    target?: string,
    direction?: 'followers' | 'following',
  ): Promise<MemberPage> {
    if (target) {
      const profile = await this.profile(target, viewer);
      if (
        !profile ||
        (profile.privateAccount && !profile.isSelf && !profile.isFollowing)
      )
        unavailable();
    }
    // One statement snapshot for count and page, including out-of-range pages. No per-row requests.
    const filter = target
      ? direction === 'followers'
        ? 'AND EXISTS(SELECT 1 FROM public.user_follow f WHERE f.following_id=$5 AND f.follower_id=u.id)'
        : 'AND EXISTS(SELECT 1 FROM public.user_follow f WHERE f.follower_id=$5 AND f.following_id=u.id)'
      : 'AND u.id<>$2';
    const targetAccess = target
      ? `AND public.community_member_visible($2,$5) AND (
      $5=$2 OR NOT EXISTS(SELECT 1 FROM public.community_preferences privacy WHERE privacy.user_id=$5 AND privacy.private_account)
      OR EXISTS(SELECT 1 FROM public.user_follow f WHERE f.follower_id=$2 AND f.following_id=$5))`
      : '';
    const result = await this.pool.query<{
      total: string;
      items: ProfileRow[];
    }>(
      `WITH members AS (
      SELECT ${publicColumns} ${profileFrom} WHERE public.community_member_visible($2,u.id)
      AND ($1='' OR strpos(lower(p.username),lower($1))>0 OR strpos(lower(p.first_name || ' ' || p.last_name),lower($1))>0) ${filter} ${targetAccess}
    ), page AS (SELECT * FROM members ORDER BY username,id LIMIT $3 OFFSET $4)
    SELECT (SELECT count(*) FROM members) AS total, COALESCE((SELECT jsonb_agg(to_jsonb(page) ORDER BY username,id) FROM page),'[]'::jsonb) AS items`,
      target
        ? [
            query.search,
            viewer,
            query.limit,
            (query.page - 1) * query.limit,
            target,
          ]
        : [query.search, viewer, query.limit, (query.page - 1) * query.limit],
    );
    const row = result.rows[0]!;
    const total = Number(row.total);
    return {
      items: row.items.map((r) => publicDto(r, viewer)),
      page: query.page,
      limit: query.limit,
      total,
      hasMore: query.page * query.limit < total,
    };
  }
}
