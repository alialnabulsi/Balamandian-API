import type { Pool } from 'pg';
import { page, pageSize } from './community.feed.js';
import {
  identity,
  lockMembers,
  missing,
  notify,
  transaction,
} from './community.shared.js';

export const defaults = {
  privateAccount: false,
  storyAudience: 'followers',
  storyLikes: true,
  postComments: true,
  notifyInteractions: true,
  notifyRelationships: true,
} as const;
export type Preferences = {
  -readonly [K in keyof typeof defaults]: K extends 'storyAudience'
    ? 'members' | 'followers'
    : boolean;
};

export class CommunitySocial {
  constructor(private readonly pool: Pool) {}

  async preferences(viewer: string) {
    const result = await this.pool.query<Preferences>(
      `SELECT private_account AS "privateAccount",story_audience AS "storyAudience",
      story_likes AS "storyLikes",post_comments AS "postComments",notify_interactions AS "notifyInteractions",notify_relationships AS "notifyRelationships"
      FROM public.community_preferences WHERE user_id=$1`,
      [viewer],
    );
    return result.rows[0] ?? defaults;
  }

  async settings(viewer: string, patch: Partial<Preferences>) {
    return transaction(this.pool, async (db) => {
      await lockMembers(db, viewer);
      await db.query(
        `INSERT INTO public.community_preferences(user_id) VALUES($1) ON CONFLICT DO NOTHING`,
        [viewer],
      );
      await db.query(
        `UPDATE public.community_preferences SET private_account=COALESCE($2,private_account),story_audience=COALESCE($3,story_audience),
        story_likes=COALESCE($4,story_likes),post_comments=COALESCE($5,post_comments),
        notify_interactions=COALESCE($6,notify_interactions),notify_relationships=COALESCE($7,notify_relationships) WHERE user_id=$1`,
        [
          viewer,
          patch.privateAccount,
          patch.storyAudience,
          patch.storyLikes,
          patch.postComments,
          patch.notifyInteractions,
          patch.notifyRelationships,
        ],
      );
      return { ok: true };
    });
  }

  async relation(viewer: string, target: string) {
    const row = (
      await this.pool.query<{
        user_id: string;
        mutePosts: boolean;
        muteStories: boolean;
        blocked: boolean;
      }>(
        `SELECT p.user_id,COALESCE(m.posts,false) AS "mutePosts",COALESCE(m.stories,false) AS "muteStories",
      (b.owner_id IS NOT NULL) AS blocked FROM public.user_profile p
      LEFT JOIN public.community_mute m ON m.owner_id=$1 AND m.target_id=p.user_id
      LEFT JOIN public.community_block b ON b.owner_id=$1 AND b.target_id=p.user_id
      WHERE p.user_id=$2 AND (b.owner_id IS NOT NULL OR public.community_member_visible($1,p.user_id))`,
        [viewer, target],
      )
    ).rows[0];
    if (!row) missing();
    return row;
  }

  async safety(
    viewer: string,
    target: string,
    action: 'block' | 'unblock' | 'mute',
    posts: boolean,
    stories: boolean,
  ) {
    if (viewer === target) missing();
    return transaction(this.pool, async (db) => {
      if (action === 'unblock') {
        await db.query(
          'DELETE FROM public.community_block WHERE owner_id=$1 AND target_id=$2',
          [viewer, target],
        );
        return { ok: true };
      }
      await lockMembers(db, viewer, target);
      const visible = await db.query(
        'SELECT 1 WHERE public.community_member_visible($1,$2)',
        [viewer, target],
      );
      if (!visible.rowCount) {
        if (
          action === 'block' &&
          (
            await db.query(
              'SELECT 1 FROM public.community_block WHERE owner_id=$1 AND target_id=$2',
              [viewer, target],
            )
          ).rowCount
        )
          return { ok: true };
        missing();
      }
      if (action === 'block') {
        await db.query(
          `INSERT INTO public.community_block(owner_id,target_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,
          [viewer, target],
        );
        await db.query(
          `DELETE FROM public.user_follow WHERE (follower_id,following_id) IN (($1,$2),($2,$1))`,
          [viewer, target],
        );
        await db.query(
          `DELETE FROM public.community_follow_request WHERE (requester_id,target_id) IN (($1,$2),($2,$1))`,
          [viewer, target],
        );
        await db.query(
          `DELETE FROM public.community_notification WHERE (recipient_id,actor_id) IN (($1,$2),($2,$1))`,
          [viewer, target],
        );
      } else if (posts || stories)
        await db.query(
          `INSERT INTO public.community_mute(owner_id,target_id,posts,stories) VALUES($1,$2,$3,$4)
        ON CONFLICT(owner_id,target_id) DO UPDATE SET posts=excluded.posts,stories=excluded.stories`,
          [viewer, target, posts, stories],
        );
      else
        await db.query(
          'DELETE FROM public.community_mute WHERE owner_id=$1 AND target_id=$2',
          [viewer, target],
        );
      return { ok: true };
    });
  }

  async relationships(
    viewer: string,
    kind: 'requests' | 'blocked' | 'muted',
    before: string | null,
  ) {
    const config = {
      requests: ['community_follow_request', 'target_id', 'requester_id'],
      blocked: ['community_block', 'owner_id', 'target_id'],
      muted: ['community_mute', 'owner_id', 'target_id'],
    }[kind];
    const [table, owner, target] = config;
    const rows = await this.pool.query<{ id: string }>(
      `SELECT p.user_id AS id,${identity('p', 'a')} AS member
      ${kind === 'muted' ? ', r.posts AS "mutePosts",r.stories AS "muteStories"' : ''}
      FROM public.${table} r JOIN public.user_profile p ON p.user_id=r.${target} LEFT JOIN public.user_avatar a ON a.user_id=p.user_id
      WHERE r.${owner}=$1 AND ($2::uuid IS NULL OR p.user_id>$2)
      ${kind === 'blocked' ? '' : 'AND public.community_member_visible($1,p.user_id)'}
      ORDER BY p.user_id LIMIT ${pageSize + 1}`,
      [viewer, before],
    );
    return page(rows.rows);
  }

  async resolve(viewer: string, requester: string, accept: boolean) {
    if (viewer === requester) missing();
    return transaction(this.pool, async (db) => {
      await lockMembers(db, viewer, requester);
      if (
        !(
          await db.query(
            'SELECT 1 WHERE public.community_member_visible($1,$2)',
            [viewer, requester],
          )
        ).rowCount
      )
        missing();
      const pending = await db.query(
        'DELETE FROM public.community_follow_request WHERE requester_id=$1 AND target_id=$2',
        [requester, viewer],
      );
      if (pending.rowCount) {
        await db.query(
          `UPDATE public.community_notification SET read_at=COALESCE(read_at,now()) WHERE recipient_id=$1 AND group_key=$2`,
          [viewer, `request:${requester}`],
        );
        if (accept) {
          await db.query(
            'INSERT INTO public.user_follow(follower_id,following_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
            [requester, viewer],
          );
          await notify(
            db,
            requester,
            viewer,
            'follow_accepted',
            null,
            `accepted:${viewer}`,
          );
        }
      }
      return { ok: true };
    });
  }
}
