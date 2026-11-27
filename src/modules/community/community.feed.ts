import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { identity, invalid } from './community.shared.js';

export const pageSize = 18;

interface EntryRow {
  id: string;
  kind: 'post' | 'story';
  caption: string;
  createdAt: Date;
  expiresAt: Date | null;
  archived: boolean;
  isOwn: boolean;
  author: Record<string, unknown>;
  media: { id: string; width: number; height: number }[];
  liked: boolean;
  saved: boolean;
  seen: boolean;
  likeCount: number;
  commentCount: number;
  canComment: boolean;
  canLike: boolean;
}

export interface Candidate {
  id: string;
  author_id: string;
  hours: number;
  follows: boolean;
  seen: boolean;
  likes: number;
  comments: number;
  affinity: number;
}

export function rank(candidates: Candidate[]) {
  const ranked = candidates
    .map((c) => ({
      ...c,
      score:
        24 * Math.exp(-c.hours / 48) +
        (c.follows ? 8 : 0) +
        (c.seen ? -8 : 6) +
        2 * Math.log1p(Math.min(20, c.likes + 2 * c.comments)) +
        4 * Math.log1p(Math.min(8, c.affinity)),
    }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const result: string[] = [];
  const recent: string[] = [];
  while (ranked.length) {
    const distinct = ranked.findIndex(
      (item) => !recent.includes(item.author_id),
    );
    // A small reranking window maintains relevance when the candidate pool is sparse.
    const [item] = ranked.splice(
      distinct >= 0 && distinct < 12 ? distinct : 0,
      1,
    );
    result.push(item!.id);
    recent.push(item!.author_id);
    if (recent.length > 2) recent.shift();
  }
  return result;
}

export const entryProjection = `e.id,e.kind,e.caption,e.created_at AS "createdAt",e.expires_at AS "expiresAt",
  e.archived_at IS NOT NULL AS archived, e.author_id=$1 AS "isOwn",
  ${identity('p', 'a')} AS author,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id',m.id,'width',m.width,'height',m.height) ORDER BY m.position)
   FROM public.community_media m WHERE m.entry_id=e.id AND m.ready),'[]') AS media,
  EXISTS(SELECT 1 FROM public.community_reaction r WHERE r.entry_id=e.id AND r.user_id=$1) AS liked,
  EXISTS(SELECT 1 FROM public.community_saved s WHERE s.entry_id=e.id AND s.user_id=$1) AS saved,
  EXISTS(SELECT 1 FROM public.community_impression s WHERE s.entry_id=e.id AND s.user_id=$1 AND s.seen_at IS NOT NULL) AS seen,
  (SELECT count(*)::int FROM public.community_reaction r WHERE r.entry_id=e.id AND public.community_member_visible($1,r.user_id)) AS "likeCount",
  (SELECT count(*)::int FROM public.community_comment c WHERE c.entry_id=e.id AND c.deleted_at IS NULL AND public.community_member_visible($1,c.author_id)) AS "commentCount",
  (e.kind='post' AND COALESCE(pref.post_comments,true)) AS "canComment",
  (e.kind='post' OR COALESCE(pref.story_likes,true)) AS "canLike"`;
export const entryFrom = `FROM public.community_entry e JOIN public.user_profile p ON p.user_id=e.author_id
  LEFT JOIN public.user_avatar a ON a.user_id=e.author_id LEFT JOIN public.community_preferences pref ON pref.user_id=e.author_id`;
const feedFilter = `AND NOT EXISTS(SELECT 1 FROM public.community_impression i WHERE i.user_id=$1 AND i.entry_id=e.id AND i.hidden)
  AND NOT EXISTS(SELECT 1 FROM public.community_mute m WHERE m.owner_id=$1 AND m.target_id=e.author_id AND m.posts)`;

interface Snapshot {
  viewer: string;
  expires: number;
  ids: string[];
}

export class CommunityFeed {
  private readonly snapshots = new Map<string, Snapshot>();
  constructor(private readonly pool: Pool) {}

  async personalized(viewer: string, cursor?: string) {
    let key: string;
    let offset = 0;
    let snapshot: Snapshot | undefined;
    if (cursor) {
      const [id, position, extra] = cursor.split('.');
      if (!id || !position || extra || !/^\d{1,3}$/.test(position))
        invalid('Refresh the feed to continue.');
      key = id;
      offset = Number(position);
      snapshot = this.snapshots.get(key);
      if (
        !snapshot ||
        snapshot.viewer !== viewer ||
        snapshot.expires <= Date.now() ||
        offset >= snapshot.ids.length
      ) {
        invalid('This feed page expired. Pull down to refresh.');
      }
    } else {
      const rows = await this.pool.query<Candidate>(
        `WITH eligible AS MATERIALIZED (
        SELECT e.id,e.author_id,e.created_at FROM public.community_entry e
        WHERE e.kind='post' AND e.deleted_at IS NULL AND e.archived_at IS NULL AND e.moderated_at IS NULL
          AND e.created_at > now()-interval '30 days' AND public.community_entry_visible($1,e) ${feedFilter}
        ORDER BY e.created_at DESC,e.id DESC LIMIT 240
      ), affinity AS MATERIALIZED (
        SELECT e.author_id,count(*)::int AS total FROM public.community_reaction r
        JOIN public.community_entry e ON e.id=r.entry_id WHERE r.user_id=$1 AND r.created_at > now()-interval '30 days'
        GROUP BY e.author_id
      ) SELECT e.id,e.author_id,extract(epoch FROM (now()-e.created_at))::float8/3600 AS hours,
        EXISTS(SELECT 1 FROM public.user_follow f WHERE f.follower_id=$1 AND f.following_id=e.author_id) AS follows,
        EXISTS(SELECT 1 FROM public.community_impression i WHERE i.user_id=$1 AND i.entry_id=e.id AND i.seen_at IS NOT NULL) AS seen,
        (SELECT count(*)::int FROM (SELECT 1 FROM public.community_reaction r WHERE r.entry_id=e.id AND r.user_id<>$1 AND public.community_member_visible($1,r.user_id) LIMIT 20) r) AS likes,
        (SELECT count(*)::int FROM (SELECT DISTINCT c.author_id FROM public.community_comment c WHERE c.entry_id=e.id AND c.deleted_at IS NULL AND c.author_id<>$1 AND public.community_member_visible($1,c.author_id) LIMIT 10) c) AS comments,
        COALESCE(affinity.total,0) AS affinity FROM eligible e LEFT JOIN affinity USING(author_id)`,
        [viewer],
      );
      key = randomUUID();
      const now = Date.now();
      for (const [id, value] of this.snapshots)
        if (value.expires <= now) this.snapshots.delete(id);
      if (this.snapshots.size >= 1000)
        this.snapshots.delete(this.snapshots.keys().next().value!);
      snapshot = { viewer, expires: now + 10 * 60_000, ids: rank(rows.rows) };
      this.snapshots.set(key, snapshot);
    }
    const ids = snapshot.ids.slice(offset, offset + pageSize);
    const rows = await this.pool.query<EntryRow>(
      `SELECT ${entryProjection} ${entryFrom}
      WHERE e.id=ANY($2::uuid[]) AND public.community_entry_visible($1,e) ${feedFilter}
      ORDER BY array_position($2::uuid[],e.id)`,
      [viewer, ids],
    );
    const next = offset + ids.length;
    return {
      items: rows.rows,
      next: next < snapshot.ids.length ? `${key}.${next}` : null,
    };
  }

  async list(
    viewer: string,
    mode: 'following' | 'profile' | 'saved' | 'archive',
    before: string | null,
    author: string | null,
  ) {
    const saved = mode === 'saved';
    const timestamp = saved ? 's.created_at' : 'e.created_at';
    const edge = saved
      ? '(SELECT created_at FROM public.community_saved WHERE entry_id=$2 AND user_id=$1)'
      : '(SELECT created_at FROM public.community_entry WHERE id=$2)';
    const extra = {
      following: `AND (e.author_id=$1 OR EXISTS(SELECT 1 FROM public.user_follow f WHERE f.follower_id=$1 AND f.following_id=e.author_id)) ${feedFilter}`,
      profile: 'AND e.author_id=$3',
      saved: '',
      archive: 'AND e.author_id=$1 AND e.archived_at IS NOT NULL',
    }[mode];
    const rows = await this.pool.query<EntryRow>(
      `SELECT ${entryProjection} ${entryFrom}
      ${saved ? 'JOIN public.community_saved s ON s.entry_id=e.id AND s.user_id=$1' : ''}
      WHERE e.kind='post' AND public.community_entry_visible($1,e,${mode === 'archive'})
      AND ($2::uuid IS NULL OR (${timestamp},e.id)<(${edge},$2)) ${extra}
      ORDER BY ${timestamp} DESC,e.id DESC LIMIT ${pageSize + 1}`,
      mode === 'profile' ? [viewer, before, author] : [viewer, before],
    );
    return page(rows.rows);
  }

  async detail(viewer: string, id: string) {
    const result = await this.pool.query<EntryRow>(
      `SELECT ${entryProjection} ${entryFrom}
      WHERE e.id=$2 AND public.community_entry_visible($1,e,true)`,
      [viewer, id],
    );
    return result.rows[0];
  }

  async stories(viewer: string, author: string | null = null) {
    const result = await this.pool.query<EntryRow>(
      `WITH eligible AS (
      SELECT e.*,row_number() OVER(PARTITION BY e.author_id ORDER BY e.created_at DESC,e.id DESC) AS n
      FROM public.community_entry e WHERE e.kind='story' AND e.expires_at>now() AND e.deleted_at IS NULL
        AND CASE WHEN $2::uuid IS NOT NULL THEN e.author_id=$2 ELSE
          (e.author_id=$1 OR EXISTS(SELECT 1 FROM public.user_follow f WHERE f.follower_id=$1 AND f.following_id=e.author_id)) END
        AND public.community_entry_visible($1,e)
        AND ($2::uuid IS NOT NULL OR NOT EXISTS(SELECT 1 FROM public.community_mute m WHERE m.owner_id=$1 AND m.target_id=e.author_id AND m.stories))
    ) SELECT ${entryProjection} ${entryFrom.replace('public.community_entry', 'eligible')}
      WHERE e.n<=12 ORDER BY (e.author_id=$1) DESC,e.created_at DESC LIMIT 240`,
      [viewer, author],
    );
    return result.rows;
  }
}

export function page<T extends { id: string }>(rows: T[]) {
  const items = rows.slice(0, pageSize);
  return { items, next: rows.length > pageSize ? items.at(-1)!.id : null };
}
