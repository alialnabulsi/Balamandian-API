import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { CommunityMedia } from '../community/community.media.js';
import {
  identity,
  invalid,
  missing,
  transaction,
} from '../community/community.shared.js';
import {
  lockThread,
  notifyChat,
  permitted,
  restricted,
  touchThread,
} from '../messaging/messaging.policy.js';

const visible = `i.deleted_at IS NULL AND (i.author_id IS NULL OR public.community_member_visible($1,i.author_id))`;
export const academicKinds = [
  'resource',
  'note',
  'question',
  'session',
] as const;
type AcademicKind = (typeof academicKinds)[number];
export type ItemInput = {
  kind: Exclude<AcademicKind, 'resource'> | 'answer';
  title: string;
  body: string;
  parent: string | null;
  startsAt: string | null;
  location: string | null;
};

export function validateDocument(name: string, mime: string, bytes: Buffer) {
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,95}\.(txt|pdf)$/iu.test(name))
    invalid('Choose a PDF or plain text file with a simple filename.');
  if (!bytes.length || bytes.length > 8_000_000)
    invalid('Documents must be between 1 byte and 8 MB.');
  if (mime === 'text/plain' && name.toLowerCase().endsWith('.txt')) {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (/[\p{Cc}&&[^\r\n\t]]/v.test(text))
        invalid('The text document contains unsupported characters.');
    } catch {
      invalid('Choose a UTF-8 plain text document.');
    }
  } else if (
    mime !== 'application/pdf' ||
    !name.toLowerCase().endsWith('.pdf') ||
    !/^%PDF-[12]\.\d[\r\n]/.test(bytes.subarray(0, 12).toString('ascii')) ||
    !/%%EOF\s*$/.test(bytes.subarray(-2048).toString('latin1'))
  ) {
    invalid('Choose a valid PDF or UTF-8 plain text document.');
  }
}

export class AcademicItems {
  constructor(
    private readonly pool: Pool,
    private readonly media: CommunityMedia,
  ) {}

  async list(
    viewer: string,
    thread: string,
    kind: AcademicKind,
    before: string | null,
    question: string | null,
  ) {
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT i.id,i.kind,i.title,i.body,i.pinned,i.filename,i.mime,i.file_size AS "fileSize",
      i.created_at AS "createdAt",i.starts_at AS "startsAt",i.location,i.author_id=$1 AS mine,
      CASE WHEN p.user_id IS NOT NULL THEN ${identity('p', 'a')} END AS author,
      EXISTS(SELECT 1 FROM public.academic_reminder ar WHERE ar.item_id=i.id AND ar.user_id=$1) AS reminded,
      (SELECT resolved.id FROM public.academic_item resolved WHERE resolved.id=i.resolved_id AND resolved.deleted_at IS NULL
        AND (resolved.author_id IS NULL OR public.community_member_visible($1,resolved.author_id))) AS "resolvedId",
      (SELECT count(*)::int FROM public.academic_item child WHERE child.parent_id=i.id AND child.deleted_at IS NULL
        AND (child.author_id IS NULL OR public.community_member_visible($1,child.author_id))) AS "answerCount"
      FROM public.academic_item i JOIN public.chat_conversation c ON c.id=i.conversation_id
      LEFT JOIN public.user_profile p ON p.user_id=i.author_id LEFT JOIN public.user_avatar a ON a.user_id=p.user_id
      WHERE c.id=$2 AND c.kind='study' AND public.chat_thread_visible($1,c) AND ${visible}
      AND (CASE WHEN $5::uuid IS NULL THEN i.kind=$3 ELSE i.kind='answer' AND i.parent_id=$5 AND EXISTS(
        SELECT 1 FROM public.academic_item parent WHERE parent.id=$5 AND parent.deleted_at IS NULL
        AND (parent.author_id IS NULL OR public.community_member_visible($1,parent.author_id))) END)
      AND ($4::uuid IS NULL OR (i.pinned,i.created_at,i.id)<(
        (SELECT pinned FROM public.academic_item WHERE id=$4 AND conversation_id=$2),
        (SELECT created_at FROM public.academic_item WHERE id=$4 AND conversation_id=$2),$4))
      ORDER BY i.pinned DESC,i.created_at DESC,i.id DESC LIMIT 25`,
      [viewer, thread, kind, before, question],
    );
    return {
      items: rows.slice(0, 24),
      next: rows.length > 24 ? rows[23]!.id : null,
    };
  }

  async publish(viewer: string, thread: string, id: string, item: ItemInput) {
    return transaction(this.pool, async (db) => {
      const access = await lockThread(db, viewer, thread);
      if (access.kind !== 'study') missing();
      if (!permitted(access, access.send_policy))
        restricted('This study room is read-only for you.');
      if (item.kind === 'answer') {
        if (!item.parent) invalid();
        const parent = await this.item(db, viewer, thread, item.parent);
        if (parent.kind !== 'question') missing();
      }
      const prior = await db.query(
        `SELECT 1 FROM public.academic_item WHERE id=$1 AND conversation_id=$2 AND author_id=$3
        AND kind=$4 AND title=$5 AND body=$6 AND parent_id IS NOT DISTINCT FROM $7::uuid
        AND starts_at IS NOT DISTINCT FROM $8::timestamptz AND location IS NOT DISTINCT FROM $9::text`,
        [
          id,
          thread,
          viewer,
          item.kind,
          item.title,
          item.body,
          item.parent,
          item.startsAt,
          item.location,
        ],
      );
      if (prior.rowCount) return { id };
      if (item.startsAt && Date.parse(item.startsAt) <= Date.now())
        invalid('Choose a time in the future.');
      const inserted = await db.query(
        `INSERT INTO public.academic_item(id,conversation_id,author_id,kind,title,body,parent_id,starts_at,location)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
        [
          id,
          thread,
          viewer,
          item.kind,
          item.title,
          item.body,
          item.parent,
          item.startsAt,
          item.location,
        ],
      );
      if (!inserted.rowCount)
        invalid('That item identifier has already been used.');
      if (item.kind === 'session')
        await this.alert(db, viewer, thread, id, 'academic_session');
      await touchThread(db, thread, true);
      return { id };
    });
  }

  async upload(
    viewer: string,
    thread: string,
    id: string,
    name: string,
    mime: string,
    bytes: Buffer,
    title: string,
    description: string,
  ) {
    validateDocument(name, mime, bytes);
    const hash = createHash('sha256').update(bytes).digest('hex');
    let staged: string | null = null;
    try {
      return await transaction(this.pool, async (db) => {
        const access = await lockThread(db, viewer, thread);
        if (access.kind !== 'study') missing();
        if (!permitted(access, access.send_policy))
          restricted('This study room is read-only for you.');
        const old = (
          await db.query<{ matches: boolean }>(
            `SELECT conversation_id=$2 AND author_id=$3 AND kind='resource' AND filename=$4
          AND mime=$5 AND title=$6 AND body=$7 AND file_hash=$8 AND deleted_at IS NULL AS matches FROM public.academic_item WHERE id=$1`,
            [id, thread, viewer, name, mime, title, description, hash],
          )
        ).rows[0];
        if (old) {
          if (old.matches) return { id };
          invalid('That document identifier has already been used.');
        }
        const quota = await db.query(
          `SELECT 1 FROM public.academic_item WHERE conversation_id=$1 AND kind='resource'
          AND deleted_at IS NULL OFFSET 99 LIMIT 1`,
          [thread],
        );
        if (quota.rowCount)
          restricted('This room can keep up to 100 documents.');
        const stored = await this.media.storeDocument(bytes, mime);
        staged = stored.key;
        await db.query(
          `INSERT INTO public.academic_item(id,conversation_id,author_id,kind,title,body,filename,mime,file_size,file_data,file_key,file_hash)
          VALUES($1,$2,$3,'resource',$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            id,
            thread,
            viewer,
            title,
            description,
            name,
            mime,
            bytes.length,
            stored.bytes,
            stored.key,
            hash,
          ],
        );
        await this.alert(db, viewer, thread, id, 'academic_resource');
        await touchThread(db, thread, true);
        return { id };
      });
    } catch (error) {
      if (
        staged &&
        !(
          await this.pool.query(
            'SELECT 1 FROM public.academic_item WHERE file_key=$1',
            [staged],
          )
        ).rowCount
      )
        await this.media
          .removeDocument(staged)
          .catch(() =>
            console.error(
              'Academic storage could not remove an uncommitted document.',
            ),
          );
      throw error;
    }
  }

  async download(viewer: string, thread: string, id: string) {
    const query = `SELECT i.filename,i.mime,i.file_data,i.file_key FROM public.academic_item i JOIN public.chat_conversation c ON c.id=i.conversation_id
      WHERE c.id=$2 AND c.kind='study' AND i.id=$3 AND i.kind='resource' AND public.chat_thread_visible($1,c) AND ${visible}`;
    const params = [viewer, thread, id];
    const { rows } = await this.pool.query<{
      filename: string;
      mime: string;
      file_data: Buffer | null;
      file_key: string | null;
    }>(query, params);
    const row = rows[0] ?? missing();
    if (row.file_data)
      return { filename: row.filename, mime: row.mime, bytes: row.file_data };
    if (!row.file_key) missing();
    const bytes = await this.media.readDocument(row.file_key);
    if (!(await this.pool.query(query, params)).rowCount) missing();
    return { filename: row.filename, mime: row.mime, bytes };
  }

  async modify(
    viewer: string,
    thread: string,
    id: string,
    action: 'pin' | 'delete' | 'resolve' | 'remind',
    value: boolean | string | null,
  ) {
    return transaction(this.pool, async (db) => {
      const access = await lockThread(db, viewer, thread);
      if (access.kind !== 'study') missing();
      const item = await this.item(db, viewer, thread, id);
      const own = item.author_id === viewer;
      const admin = access.role !== 'member';
      if (action === 'pin') {
        if (!permitted(access, access.pin_policy) || item.kind === 'answer')
          restricted('You cannot pin this item.');
        await db.query(
          'UPDATE public.academic_item SET pinned=$2 WHERE id=$1',
          [id, value],
        );
      } else if (action === 'delete') {
        if (!own && !admin)
          restricted(
            'Only the author or an administrator can remove this item.',
          );
        await db.query(
          'UPDATE public.academic_item SET deleted_at=clock_timestamp(),pinned=false WHERE id=$1',
          [id],
        );
      } else if (action === 'resolve') {
        if ((!own && !admin) || item.kind !== 'question')
          restricted(
            'Only the author or an administrator can resolve this question.',
          );
        if (typeof value === 'string') {
          const answer = await this.item(db, viewer, thread, value);
          if (answer.parent_id !== id)
            invalid('Choose an answer to this question.');
        }
        await db.query(
          'UPDATE public.academic_item SET resolved_id=$2 WHERE id=$1',
          [id, value],
        );
      } else {
        if (item.kind !== 'session') missing();
        if (value && item.starts_at && item.starts_at.getTime() <= Date.now())
          invalid('This study session has already started.');
        if (value)
          await db.query(
            'INSERT INTO public.academic_reminder VALUES($1,$2) ON CONFLICT DO NOTHING',
            [id, viewer],
          );
        else
          await db.query(
            'DELETE FROM public.academic_reminder WHERE item_id=$1 AND user_id=$2',
            [id, viewer],
          );
      }
      await touchThread(db, thread);
      return { ok: true };
    });
  }

  private async item(
    db: PoolClient,
    viewer: string,
    thread: string,
    id: string,
  ) {
    const { rows } = await db.query<{
      kind: string;
      author_id: string | null;
      parent_id: string | null;
      starts_at: Date | null;
    }>(
      `SELECT i.kind,i.author_id,i.parent_id,i.starts_at FROM public.academic_item i WHERE i.conversation_id=$2 AND i.id=$3 AND ${visible}`,
      [viewer, thread, id],
    );
    return rows[0] ?? missing();
  }

  private async alert(
    db: PoolClient,
    viewer: string,
    thread: string,
    id: string,
    kind: string,
  ) {
    const { rows } = await db.query<{ user_id: string }>(
      "SELECT user_id FROM public.chat_member WHERE conversation_id=$1 AND state='active' AND user_id<>$2",
      [thread, viewer],
    );
    for (const row of rows)
      await notifyChat(db, row.user_id, viewer, thread, kind, `${kind}:${id}`);
  }

  async maintain() {
    await this.pool
      .query(`SELECT public.chat_notify(ar.user_id,i.author_id,i.conversation_id,'academic_reminder','academic-reminder:'||i.id)
      FROM public.academic_reminder ar JOIN public.academic_item i ON i.id=ar.item_id
      JOIN public.chat_conversation c ON c.id=i.conversation_id AND public.chat_thread_visible(ar.user_id,c)
      JOIN public.chat_member m ON m.conversation_id=c.id AND m.user_id=ar.user_id AND NOT m.muted
      LEFT JOIN public.chat_preferences p ON p.user_id=ar.user_id
      WHERE i.deleted_at IS NULL AND i.starts_at BETWEEN now() AND now()+interval '30 minutes'
        AND COALESCE(p.notifications,true) AND public.community_member_visible(ar.user_id,i.author_id)
        AND NOT EXISTS(SELECT 1 FROM public.community_notification_event e WHERE e.recipient_id=ar.user_id AND e.group_key='academic-reminder:'||i.id)
      ORDER BY i.starts_at LIMIT 200`);
    const { rows } = await this.pool.query<{
      id: string;
      file_key: string | null;
    }>(`SELECT i.id,i.file_key FROM public.academic_item i
      JOIN public.chat_conversation c ON c.id=i.conversation_id
      WHERE (i.deleted_at<now()-interval '24 hours' OR c.closed_at<now()-interval '24 hours')
        AND num_nonnulls(i.file_data,i.file_key)>0 AND NOT EXISTS(SELECT 1 FROM public.community_report r
          WHERE r.target_id=i.id AND r.target_kind='academic_resource' AND r.state IN ('pending','reviewing') AND r.created_at>now()-interval '30 days')
      LIMIT 30`);
    for (const row of rows) {
      if (row.file_key) await this.media.removeDocument(row.file_key);
      await this.pool.query(
        'UPDATE public.academic_item SET file_key=NULL,file_data=NULL WHERE id=$1',
        [row.id],
      );
    }
  }
}
