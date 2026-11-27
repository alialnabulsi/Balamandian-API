import type { Pool, PoolClient } from 'pg';
import { HttpError } from '../../shared/http-error.js';
import { CommunityFeed, page, pageSize } from './community.feed.js';
import {
  identity,
  invalid,
  lockMembers,
  missing,
  notify,
  transaction,
} from './community.shared.js';

type EntryKind = 'post' | 'story';
interface Entry {
  id: string;
  author_id: string;
  kind: EntryKind;
  archived_at: Date | null;
}

export class CommunityRepository {
  readonly feed: CommunityFeed;
  constructor(private readonly pool: Pool) {
    this.feed = new CommunityFeed(pool);
  }

  private async lockedEntry(
    db: PoolClient,
    viewer: string,
    id: string,
    archive = false,
  ) {
    const owner = (
      await db.query<{ author_id: string }>(
        'SELECT author_id FROM public.community_entry WHERE id=$1',
        [id],
      )
    ).rows[0];
    if (!owner) missing();
    await lockMembers(db, viewer, owner.author_id);
    const result = await db.query<Entry>(
      `SELECT e.id,e.author_id,e.kind,e.archived_at FROM public.community_entry e
      WHERE e.id=$2 AND public.community_entry_visible($1,e,$3) FOR UPDATE`,
      [viewer, id, archive],
    );
    if (!result.rows[0]) missing();
    return result.rows[0];
  }

  async publish(
    owner: string,
    id: string,
    kind: EntryKind,
    caption: string,
    media: string[],
    edit: boolean,
  ) {
    await transaction(this.pool, async (db) => {
      await lockMembers(db, owner);
      if (
        !(
          await db.query('SELECT 1 FROM public.user_profile WHERE user_id=$1', [
            owner,
          ])
        ).rowCount
      )
        missing();
      const existing = (
        await db.query<Entry & { visible: boolean }>(
          `SELECT e.id,e.author_id,e.kind,e.archived_at,
        public.community_entry_visible($2,e,true) AS visible FROM public.community_entry e WHERE e.id=$1 FOR UPDATE`,
          [id, owner],
        )
      ).rows[0];
      if (
        existing &&
        (existing.author_id !== owner ||
          existing.kind !== kind ||
          !existing.visible)
      )
        missing();
      if (existing && !edit) return;
      if (edit && (!existing || kind !== 'post')) missing();
      const assets = await db.query(
        `SELECT id FROM public.community_media WHERE id=ANY($1::uuid[]) AND owner_id=$2 AND ready
        AND chat_message_id IS NULL AND chat_group_id IS NULL
        AND (entry_id IS NULL OR entry_id=$3) ORDER BY id FOR UPDATE`,
        [media, owner, id],
      );
      if (assets.rowCount !== media.length)
        invalid('An image is missing. Upload it again.');
      if (existing) {
        await db.query(
          'UPDATE public.community_entry SET caption=$2 WHERE id=$1',
          [id, caption],
        );
        await db.query(
          `UPDATE public.community_media SET entry_id=NULL,owner_id=NULL,position=NULL WHERE entry_id=$1 AND NOT (id=ANY($2::uuid[]))`,
          [id, media],
        );
      } else {
        if (kind === 'story') {
          const active = await db.query(
            `SELECT 1 FROM public.community_entry WHERE author_id=$1 AND kind='story' AND expires_at>now() AND deleted_at IS NULL OFFSET 11 LIMIT 1`,
            [owner],
          );
          if (active.rowCount)
            throw new HttpError(
              409,
              'STORY_LIMIT',
              'You can have up to 12 active stories.',
            );
        }
        await db.query(
          `INSERT INTO public.community_entry(id,author_id,kind,caption,expires_at)
          VALUES($1,$2,$3,$4,CASE WHEN $3='story' THEN now()+interval '24 hours' END)`,
          [id, owner, kind, caption],
        );
      }
      await db.query(
        'SET CONSTRAINTS public.community_media_entry_id_position_key DEFERRED',
      );
      await db.query(
        `UPDATE public.community_media m SET entry_id=$1,position=chosen.position-1
        FROM unnest($2::uuid[]) WITH ORDINALITY chosen(id,position) WHERE m.id=chosen.id`,
        [id, media],
      );
      if (kind === 'post' && !existing)
        await this.mentions(db, owner, id, caption, id);
    });
    return this.feed.detail(owner, id);
  }

  async lifecycle(
    viewer: string,
    id: string,
    action: 'delete' | 'archive' | 'restore',
  ) {
    return transaction(this.pool, async (db) => {
      if (action === 'delete') {
        await lockMembers(db, viewer);
        const removed = await db.query(
          `UPDATE public.community_entry SET deleted_at=COALESCE(deleted_at,now())
          WHERE id=$1 AND author_id=$2`,
          [id, viewer],
        );
        if (!removed.rowCount) missing();
        return { ok: true };
      }
      const entry = await this.lockedEntry(db, viewer, id, true);
      if (entry.author_id !== viewer || entry.kind !== 'post') missing();
      const assignment = {
        archive: 'archived_at=COALESCE(archived_at,now())',
        restore: 'archived_at=NULL',
      }[action];
      await db.query(
        `UPDATE public.community_entry SET ${assignment} WHERE id=$1`,
        [id],
      );
      return { ok: true };
    });
  }

  async interact(
    viewer: string,
    id: string,
    action: 'like' | 'save' | 'seen' | 'hide',
    on: boolean,
  ) {
    return transaction(this.pool, async (db) => {
      const entry = await this.lockedEntry(db, viewer, id);
      if (entry.kind === 'story' && (action === 'save' || action === 'hide'))
        invalid();
      if (action === 'like') {
        if (on) {
          if (
            entry.kind === 'story' &&
            (
              await db.query<{ story_likes: boolean }>(
                'SELECT story_likes FROM public.community_preferences WHERE user_id=$1',
                [entry.author_id],
              )
            ).rows[0]?.story_likes === false
          )
            throw new HttpError(
              403,
              'INTERACTION_DISABLED',
              'The author has turned off story likes.',
            );
          const result = await db.query(
            `INSERT INTO public.community_reaction(entry_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,
            [id, viewer],
          );
          if (result.rowCount)
            await notify(
              db,
              entry.author_id,
              viewer,
              entry.kind === 'story' ? 'story_like' : 'like',
              id,
              `like:${id}`,
            );
        } else
          await db.query(
            'DELETE FROM public.community_reaction WHERE entry_id=$1 AND user_id=$2',
            [id, viewer],
          );
      } else if (action === 'save') {
        if (on)
          await db.query(
            'INSERT INTO public.community_saved(user_id,entry_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
            [viewer, id],
          );
        else
          await db.query(
            'DELETE FROM public.community_saved WHERE user_id=$1 AND entry_id=$2',
            [viewer, id],
          );
      } else if (action === 'seen') {
        if (viewer !== entry.author_id)
          await db.query(
            `INSERT INTO public.community_impression(user_id,entry_id,seen_at) VALUES($1,$2,now())
          ON CONFLICT(user_id,entry_id) DO UPDATE SET seen_at=COALESCE(community_impression.seen_at,excluded.seen_at)`,
            [viewer, id],
          );
      } else
        await db.query(
          `INSERT INTO public.community_impression(user_id,entry_id,hidden) VALUES($1,$2,$3)
        ON CONFLICT(user_id,entry_id) DO UPDATE SET hidden=excluded.hidden`,
          [viewer, id, on],
        );
      return { ok: true };
    });
  }

  async viewers(viewer: string, id: string, before: string | null) {
    const result = await this.pool.query<{ id: string }>(
      `SELECT p.user_id AS id,${identity('p', 'a')} AS member,i.seen_at AS "seenAt",
      EXISTS(SELECT 1 FROM public.community_reaction r WHERE r.entry_id=e.id AND r.user_id=p.user_id) AS liked
      FROM public.community_entry e JOIN public.community_impression i ON i.entry_id=e.id
      JOIN public.user_profile p ON p.user_id=i.user_id LEFT JOIN public.user_avatar a ON a.user_id=i.user_id
      WHERE e.id=$2 AND e.author_id=$1 AND e.kind='story' AND public.community_entry_visible($1,e)
      AND i.seen_at IS NOT NULL AND public.community_member_visible($1,i.user_id)
      AND ($3::uuid IS NULL OR (i.seen_at,i.user_id)<((SELECT seen_at FROM public.community_impression WHERE entry_id=$2 AND user_id=$3),$3))
      ORDER BY i.seen_at DESC,i.user_id DESC LIMIT ${pageSize + 1}`,
      [viewer, id, before],
    );
    return page(result.rows);
  }

  private async mentions(
    db: PoolClient,
    actor: string,
    entry: string,
    content: string,
    key: string,
    exclude: string[] = [],
  ) {
    const names = [
      ...new Set(
        Array.from(
          content.matchAll(
            /(?<![\p{L}\p{N}._@])@([a-z][a-z0-9.]{2,29})(?![a-z0-9.])/giu,
          ),
          (match) => match[1]!.toLowerCase(),
        ),
      ),
    ].slice(0, 10);
    if (!names.length) return;
    const targets = await db.query<{ user_id: string }>(
      `SELECT p.user_id FROM public.user_profile p CROSS JOIN public.community_entry e
      WHERE lower(p.username)=ANY($1::text[]) AND e.id=$2 AND public.community_entry_visible(p.user_id,e)`,
      [names, entry],
    );
    for (const target of targets.rows)
      if (!exclude.includes(target.user_id))
        await notify(
          db,
          target.user_id,
          actor,
          'mention',
          entry,
          `mention:${key}`,
        );
  }

  async comments(
    viewer: string,
    id: string,
    parent: string | null,
    before: string | null,
  ) {
    if (!(await this.feed.detail(viewer, id))) missing();
    const result = await this.pool.query<{ id: string }>(
      `SELECT c.id,c.body,c.parent_id AS "parentId",c.created_at AS "createdAt",c.author_id=$1 AS "isOwn",
      ${identity('p', 'a')} AS author,
      EXISTS(SELECT 1 FROM public.community_comment_like l WHERE l.comment_id=c.id AND l.user_id=$1) AS liked,
      (SELECT count(*)::int FROM public.community_comment_like l WHERE l.comment_id=c.id AND public.community_member_visible($1,l.user_id)) AS "likeCount",
      (SELECT count(*)::int FROM public.community_comment r WHERE r.parent_id=c.id AND r.deleted_at IS NULL AND public.community_member_visible($1,r.author_id)) AS "replyCount"
      FROM public.community_comment c JOIN public.community_entry e ON e.id=c.entry_id
      JOIN public.user_profile p ON p.user_id=c.author_id LEFT JOIN public.user_avatar a ON a.user_id=c.author_id
      WHERE c.entry_id=$2 AND c.parent_id IS NOT DISTINCT FROM $3::uuid AND c.deleted_at IS NULL
      AND public.community_entry_visible($1,e,true) AND public.community_member_visible($1,c.author_id)
      AND ($3::uuid IS NULL OR EXISTS(SELECT 1 FROM public.community_comment root WHERE root.id=$3 AND root.entry_id=$2 AND root.deleted_at IS NULL AND public.community_member_visible($1,root.author_id)))
      AND ($4::uuid IS NULL OR (c.created_at,c.id)<((SELECT created_at FROM public.community_comment WHERE id=$4 AND entry_id=$2),$4))
      ORDER BY c.created_at DESC,c.id DESC LIMIT ${pageSize + 1}`,
      [viewer, id, parent, before],
    );
    return page(result.rows);
  }

  async addComment(
    viewer: string,
    id: string,
    commentId: string,
    content: string,
    parent: string | null,
  ) {
    return transaction(this.pool, async (db) => {
      const entry = await this.lockedEntry(db, viewer, id);
      const pref = (
        await db.query<{ post_comments: boolean }>(
          'SELECT post_comments FROM public.community_preferences WHERE user_id=$1',
          [entry.author_id],
        )
      ).rows[0];
      if (entry.kind !== 'post' || pref?.post_comments === false)
        throw new HttpError(
          403,
          'INTERACTION_DISABLED',
          'Comments are turned off.',
        );
      let parentAuthor: string | undefined;
      if (parent) {
        parentAuthor = (
          await db.query<{ author_id: string }>(
            `SELECT author_id FROM public.community_comment WHERE entry_id=$1 AND id=$2 AND parent_id IS NULL AND deleted_at IS NULL AND public.community_member_visible($3,author_id)`,
            [id, parent, viewer],
          )
        ).rows[0]?.author_id;
        if (!parentAuthor) missing();
      }
      const result = await db.query(
        `INSERT INTO public.community_comment(id,entry_id,author_id,parent_id,body) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING`,
        [commentId, id, viewer, parent, content],
      );
      if (!result.rowCount) {
        if (
          !(
            await db.query(
              'SELECT 1 FROM public.community_comment WHERE id=$1 AND entry_id=$2 AND author_id=$3',
              [commentId, id, viewer],
            )
          ).rowCount
        )
          missing();
        return { id: commentId };
      }
      const recipient = parentAuthor ?? entry.author_id;
      await notify(
        db,
        recipient,
        viewer,
        parent ? 'reply' : 'comment',
        id,
        `comment:${commentId}`,
      );
      if (parent && recipient !== entry.author_id)
        await notify(
          db,
          entry.author_id,
          viewer,
          'comment',
          id,
          `comment:${commentId}`,
        );
      await this.mentions(db, viewer, id, content, commentId, [
        recipient,
        entry.author_id,
      ]);
      return { id: commentId };
    });
  }

  async commentAction(
    viewer: string,
    id: string,
    commentId: string,
    action: 'delete' | 'like' | 'unlike',
  ) {
    return transaction(this.pool, async (db) => {
      const entry = await this.lockedEntry(db, viewer, id, action === 'delete');
      const comment = (
        await db.query<{ author_id: string }>(
          `SELECT c.author_id FROM public.community_comment c
        WHERE c.entry_id=$1 AND c.id=$2 AND c.deleted_at IS NULL AND public.community_member_visible($3,c.author_id)
          AND (c.parent_id IS NULL OR EXISTS(SELECT 1 FROM public.community_comment p WHERE p.id=c.parent_id AND p.deleted_at IS NULL AND public.community_member_visible($3,p.author_id)))`,
          [id, commentId, viewer],
        )
      ).rows[0];
      if (!comment) missing();
      if (action === 'delete') {
        if (comment.author_id !== viewer && entry.author_id !== viewer)
          missing();
        await db.query(
          'UPDATE public.community_comment SET deleted_at=now() WHERE entry_id=$1 AND (id=$2 OR parent_id=$2)',
          [id, commentId],
        );
      } else if (action === 'like') {
        const inserted = await db.query(
          'INSERT INTO public.community_comment_like(comment_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
          [commentId, viewer],
        );
        if (inserted.rowCount)
          await notify(
            db,
            comment.author_id,
            viewer,
            'comment_like',
            id,
            `comment-like:${commentId}`,
          );
      } else
        await db.query(
          'DELETE FROM public.community_comment_like WHERE comment_id=$1 AND user_id=$2',
          [commentId, viewer],
        );
      return { ok: true };
    });
  }

  async report(
    viewer: string,
    kind: 'profile' | 'post' | 'story' | 'comment',
    id: string,
    category: string,
    explanation: string,
  ) {
    const lookup = {
      profile: `SELECT p.user_id AS "authorId",p.username,p.biography FROM public.user_profile p WHERE p.user_id=$2 AND public.community_member_visible($1,p.user_id)`,
      post: `SELECT e.author_id AS "authorId",e.caption,(SELECT jsonb_agg(m.id ORDER BY m.position) FROM public.community_media m WHERE m.entry_id=e.id) AS "mediaIds" FROM public.community_entry e WHERE e.id=$2 AND e.kind='post' AND public.community_entry_visible($1,e)`,
      story: `SELECT e.author_id AS "authorId",e.caption,(SELECT jsonb_agg(m.id ORDER BY m.position) FROM public.community_media m WHERE m.entry_id=e.id) AS "mediaIds" FROM public.community_entry e WHERE e.id=$2 AND e.kind='story' AND public.community_entry_visible($1,e)`,
      comment: `SELECT c.author_id AS "authorId",c.entry_id AS "postId",c.body FROM public.community_comment c JOIN public.community_entry e ON e.id=c.entry_id
        WHERE c.id=$2 AND c.deleted_at IS NULL AND public.community_entry_visible($1,e) AND public.community_member_visible($1,c.author_id)
        AND (c.parent_id IS NULL OR EXISTS(SELECT 1 FROM public.community_comment p WHERE p.id=c.parent_id AND p.deleted_at IS NULL AND public.community_member_visible($1,p.author_id)))`,
    }[kind];
    const result = await this.pool.query(
      `INSERT INTO public.community_report(reporter_id,target_kind,target_id,category,explanation,evidence)
      SELECT $1,$3,$2,$4,$5,to_jsonb(evidence) FROM (${lookup}) evidence WHERE evidence."authorId"<>$1
      ON CONFLICT(reporter_id,target_kind,target_id) DO UPDATE SET target_id=excluded.target_id RETURNING id`,
      [viewer, id, kind, category, explanation],
    );
    if (!result.rowCount) missing();
    return { ok: true };
  }
}
