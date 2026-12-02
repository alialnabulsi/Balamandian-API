import type { Pool } from 'pg';
import { identity, missing } from '../community/community.shared.js';
import type { ChatSection, ConversationKind } from './messaging.policy.js';

const chatPage = 24;
type ThreadKey = {
  id: string;
  pinned: boolean;
  activityAt: string;
  state: string;
  version: string;
  role: string;
  requestState: string;
  sendPolicy: string;
  peer: { id: string } | null;
};
type MessageKey = { id: string; seq: string };

const messageProjection = `m.id,m.seq::text,m.body,m.sender_id AS "senderId",
  m.created_at AS "createdAt",m.edited_at AS "editedAt",m.deleted_at IS NOT NULL AS deleted,
  m.forwarded,m.pinned,m.section,m.system_event AS "systemEvent",
  CASE WHEN p.user_id IS NOT NULL THEN ${identity('p', 'a')} END AS sender,
  CASE WHEN m.deleted_at IS NULL THEN m.reference_kind END AS "referenceKind",
  CASE WHEN m.deleted_at IS NULL THEN m.campus END AS campus,
  CASE WHEN e.id IS NOT NULL AND m.deleted_at IS NULL AND public.community_entry_visible($1,e) THEN e.id END AS "referenceId",
  CASE WHEN e.id IS NOT NULL AND m.deleted_at IS NULL AND public.community_entry_visible($1,e) THEN
    jsonb_build_object('author', (SELECT p1.first_name||' '||p1.last_name FROM public.user_profile p1 WHERE p1.user_id=e.author_id),
      'image', (SELECT jsonb_build_object('id',im.id,'width',im.width,'height',im.height)
        FROM public.community_media im WHERE im.entry_id=e.id AND im.ready ORDER BY im.position LIMIT 1)) END AS "referencePreview",
  EXISTS(SELECT 1 FROM public.chat_receipt cr JOIN public.chat_member cm
    ON cm.conversation_id=cr.conversation_id AND cm.user_id=cr.user_id
    WHERE cr.message_id=m.id AND cr.user_id<>$1 AND cm.state='active' AND m.seq>=cm.first_seq
      AND public.community_member_visible($1,cr.user_id)) AS delivered,
  EXISTS(SELECT 1 FROM public.chat_receipt cr JOIN public.chat_member cm
    ON cm.conversation_id=cr.conversation_id AND cm.user_id=cr.user_id
    JOIN public.chat_conversation rc ON rc.id=cr.conversation_id
    LEFT JOIN public.chat_preferences cp ON cp.user_id=cr.user_id
    WHERE cr.message_id=m.id AND cr.user_id<>$1 AND cr.read_at IS NOT NULL AND cm.state='active' AND m.seq>=cm.first_seq
      AND public.community_member_visible($1,cr.user_id)
      AND (rc.kind<>'direct' OR COALESCE(cp.receipts,true) AND COALESCE((SELECT receipts FROM public.chat_preferences WHERE user_id=$1),true))) AS read,
  CASE WHEN r.id IS NOT NULL AND public.chat_message_visible($1,r) THEN
    jsonb_build_object('id',r.id,'seq',r.seq::text,'body',CASE WHEN r.deleted_at IS NULL THEN left(r.body,120) ELSE '' END,
    'deleted',r.deleted_at IS NOT NULL) END AS reply,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id',im.id,'width',im.width,'height',im.height) ORDER BY im.position)
    FROM public.community_media im WHERE im.chat_message_id=m.id AND im.ready AND m.deleted_at IS NULL),'[]') AS images,
  COALESCE((SELECT jsonb_agg(to_jsonb(grouped)) FROM (
    SELECT emoji,count(*)::int AS count,bool_or(user_id=$1) AS mine FROM public.chat_reaction
    WHERE message_id=m.id AND m.deleted_at IS NULL AND public.community_member_visible($1,user_id)
    GROUP BY emoji ORDER BY emoji) grouped),'[]') AS reactions`;
const messageJoins = `LEFT JOIN public.user_profile p ON p.user_id=m.sender_id
  LEFT JOIN public.user_avatar a ON a.user_id=p.user_id
  LEFT JOIN public.community_entry e ON e.id=m.reference_id
  LEFT JOIN public.chat_message r ON r.id=m.reply_id`;

const conversationBase = `FROM public.chat_member own JOIN public.chat_conversation c ON c.id=own.conversation_id
  LEFT JOIN public.user_profile p ON p.user_id=CASE WHEN c.direct_low=$1 THEN c.direct_high ELSE c.direct_low END
  LEFT JOIN public.user_avatar a ON a.user_id=p.user_id
  LEFT JOIN public.academic_department ad ON ad.id=c.department_id
  LEFT JOIN public.academic_course ac ON ac.code=c.course_code
  LEFT JOIN public.community_media icon ON icon.chat_group_id=c.id AND icon.ready`;
const invitationVisible = `c.closed_at IS NULL AND own.state='invited' AND
  public.community_member_visible($1,own.invited_by) AND EXISTS (
  SELECT 1 FROM public.chat_member active WHERE active.conversation_id=c.id
    AND active.user_id=own.invited_by AND active.state='active')`;
const threadProjection = `c.id,c.kind,c.title,c.description,c.request_state AS "requestState",
  c.initiator_id=$1 AS initiated,own.state,own.role,own.pinned,own.archived,own.muted,
  own.marked_unread AS "markedUnread",c.activity_at AS "activityAt",c.version::text,
  own.read_seq::text AS "readSeq",c.last_seq::text AS "lastSeq",
  own.announcement_read_seq::text AS "announcementReadSeq",
  CASE WHEN public.voice_member_eligible($1,c) THEN (SELECT v.id FROM public.voice_call v
    WHERE v.conversation_id=c.id AND v.ended_at IS NULL AND NOT EXISTS(SELECT 1 FROM public.voice_participant vp
      WHERE vp.call_id=v.id AND vp.state='joined' AND NOT public.community_member_visible($1,vp.user_id))) END AS "activeCallId",
  ad.name AS "departmentName",ac.code AS "courseCode",ac.name AS "courseName",
  jsonb_build_object('announcements',c.kind IN ('channel','study'),'academicTools',c.kind='study',
    'openMembership',c.kind IN ('channel','study')) AS capabilities,
  c.send_policy AS "sendPolicy",c.invite_policy AS "invitePolicy",c.edit_policy AS "editPolicy",c.pin_policy AS "pinPolicy",
  CASE WHEN p.user_id IS NOT NULL THEN ${identity('p', 'a')} END AS peer,
  CASE WHEN icon.id IS NOT NULL AND own.state='active'
    THEN jsonb_build_object('id',icon.id,'width',icon.width,'height',icon.height) END AS image,
  CASE WHEN own.state='invited' THEN 0 ELSE
    (SELECT count(*)::int FROM public.chat_message m WHERE m.conversation_id=c.id
      AND m.seq>CASE WHEN m.section='announcement' THEN own.announcement_read_seq ELSE own.read_seq END
      AND m.seq>=own.first_seq AND m.sender_id<>$1
      AND m.deleted_at IS NULL AND m.system_event IS NULL AND public.chat_message_visible($1,m)) END AS unread,
  (SELECT count(*)::int FROM public.chat_member cm WHERE cm.conversation_id=c.id AND cm.state='active') AS "memberCount",
  (SELECT jsonb_build_object('text',left(m.body,120),'image',EXISTS(SELECT 1 FROM public.community_media WHERE chat_message_id=m.id),
    'referenceKind',m.reference_kind,'campusKind',m.campus->>'kind','systemEvent',m.system_event,'mine',m.sender_id=$1,'seq',m.seq::text,'section',m.section)
   FROM public.chat_message m WHERE m.conversation_id=c.id AND m.deleted_at IS NULL
     AND m.seq>=own.first_seq AND public.chat_message_visible($1,m) ORDER BY m.seq DESC LIMIT 1) AS latest,
  (SELECT COALESCE(max(cm.delivered_seq),0)::text FROM public.chat_member cm
    WHERE cm.conversation_id=c.id AND cm.user_id<>$1 AND cm.state='active' AND public.community_member_visible($1,cm.user_id)) AS "peerDelivered",
  (SELECT COALESCE(max(cm.read_seq),0)::text FROM public.chat_member cm
    LEFT JOIN public.chat_preferences cp ON cp.user_id=cm.user_id
    WHERE cm.conversation_id=c.id AND cm.user_id<>$1 AND cm.state='active' AND public.community_member_visible($1,cm.user_id)
    AND (c.kind<>'direct' OR COALESCE(cp.receipts,true) AND COALESCE((SELECT receipts FROM public.chat_preferences WHERE user_id=$1),true))) AS "peerRead"`;

const filters = {
  inbox: `own.state='active' AND NOT own.archived AND (c.request_state='accepted' OR c.initiator_id=$1)`,
  archived: `own.state='active' AND own.archived AND (c.request_state='accepted' OR c.initiator_id=$1)`,
  requests: `(own.state='invited' OR c.request_state='pending' AND c.initiator_id<>$1 AND c.last_seq>0)`,
};

export class MessagingQueries {
  constructor(private readonly pool: Pool) {}

  async conversations(
    viewer: string,
    mode: keyof typeof filters,
    cursor: string | null,
    search: string,
    kind: ConversationKind | null = null,
  ) {
    const rows = await this.pool.query<ThreadKey>(
      `SELECT ${threadProjection} ${conversationBase}
      WHERE own.user_id=$1 AND (public.chat_thread_visible($1,c) OR (${invitationVisible}))
        AND (${filters[mode]})
        AND ($4::text IS NULL OR c.kind=$4)
        AND ($2::uuid IS NULL OR (own.pinned,c.activity_at,c.id)<(
          (SELECT pinned FROM public.chat_member WHERE user_id=$1 AND conversation_id=$2),
          (SELECT activity_at FROM public.chat_conversation WHERE id=$2),$2))
        AND ($3='' OR strpos(lower(c.title ||' '||coalesce(p.first_name||' '||p.last_name||' '||p.username,'')),lower($3))>0)
      ORDER BY own.pinned DESC,c.activity_at DESC,c.id DESC LIMIT ${chatPage + 1}`,
      [viewer, cursor, search, kind],
    );
    const items = rows.rows.slice(0, chatPage);
    return {
      items,
      next: rows.rows.length > chatPage ? items.at(-1)!.id : null,
    };
  }

  async thread(viewer: string, id: string) {
    const result = await this.pool.query<ThreadKey>(
      `SELECT ${threadProjection} ${conversationBase}
      WHERE own.user_id=$1 AND c.id=$2 AND (public.chat_thread_visible($1,c) OR (${invitationVisible}))`,
      [viewer, id],
    );
    return result.rows[0] ?? missing();
  }

  async messages(
    viewer: string,
    thread: string,
    before: string | null,
    search: string,
    gallery: 'images' | 'shares' | 'links' | 'pinned' | null,
    anchor: string | null = null,
    section: ChatSection | null = null,
  ) {
    const access = await this.thread(viewer, thread);
    const rows = await this.pool.query<MessageKey>(
      `SELECT ${messageProjection} FROM public.chat_message m ${messageJoins}
      WHERE m.conversation_id=$2 AND public.chat_message_visible($1,m)
        AND ($3::bigint IS NULL OR m.seq<$3)
        AND ($4='' OR m.deleted_at IS NULL AND m.system_event IS NULL AND to_tsvector('simple',m.body) @@ plainto_tsquery('simple',$4))
        AND ($5::text IS NULL OR m.deleted_at IS NULL AND CASE $5
          WHEN 'images' THEN EXISTS(SELECT 1 FROM public.community_media WHERE chat_message_id=m.id)
          WHEN 'shares' THEN m.reference_kind IS NOT NULL OR m.campus IS NOT NULL WHEN 'pinned' THEN m.pinned
          WHEN 'links' THEN m.body ~* 'https?://' ELSE false END)
        AND ($6::bigint IS NULL OR m.seq<=$6)
        AND ($7::text IS NULL OR m.section=$7)
      ORDER BY m.seq DESC LIMIT ${chatPage + 1}`,
      [viewer, thread, before, search, gallery, anchor, section],
    );
    const items = rows.rows.slice(0, chatPage);
    return {
      thread: access,
      items,
      next: rows.rows.length > chatPage ? items.at(-1)!.seq : null,
    };
  }

  async members(viewer: string, thread: string) {
    await this.thread(viewer, thread);
    const result = await this.pool.query<{
      identity: { id: string };
      role: string;
      state: string;
    }>(
      `SELECT ${identity('p', 'a')} AS identity,m.role,m.state
      FROM public.chat_member m JOIN public.chat_conversation c ON c.id=m.conversation_id
      JOIN public.user_profile p ON p.user_id=m.user_id LEFT JOIN public.user_avatar a ON a.user_id=p.user_id
      WHERE c.id=$2 AND public.chat_thread_visible($1,c) AND public.community_member_visible($1,m.user_id)
        AND (m.state='active' OR m.state='invited' AND EXISTS(SELECT 1 FROM public.chat_member own
          WHERE own.conversation_id=$2 AND own.user_id=$1 AND own.role IN ('owner','admin')))
      ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, p.username LIMIT 50`,
      [viewer, thread],
    );
    return result.rows;
  }

  async summary(viewer: string) {
    const result = await this.pool.query<{
      revision: string;
      unread: number;
      visibility: string;
    }>(
      `WITH included AS MATERIALIZED (
        SELECT c.id,c.version,m.archived,m.marked_unread,m.read_seq,m.announcement_read_seq,m.first_seq,m.state,c.request_state,c.initiator_id,c.last_seq
        FROM public.chat_member m JOIN public.chat_conversation c ON c.id=m.conversation_id
        WHERE m.user_id=$1 AND (public.chat_thread_visible($1,c) OR c.closed_at IS NULL AND m.state='invited'
          AND public.community_member_visible($1,m.invited_by))
      )
      SELECT md5(concat((SELECT revision FROM public.community_visibility_revision WHERE singleton),':',
        string_agg(included.id::text || '/' || included.version::text,',' ORDER BY included.id))) AS revision,
      (SELECT revision::text FROM public.community_visibility_revision WHERE singleton) AS visibility,
      (COALESCE(sum(CASE WHEN included.archived THEN 0
        WHEN included.state='invited' THEN 1
        WHEN included.request_state='pending' AND included.initiator_id<>$1 AND included.last_seq>0 THEN 1
        ELSE greatest(included.marked_unread::int,(SELECT count(*)::int FROM public.chat_message m
          WHERE m.conversation_id=included.id AND m.seq>CASE WHEN m.section='announcement' THEN included.announcement_read_seq ELSE included.read_seq END
            AND m.seq>=included.first_seq AND m.sender_id<>$1
            AND m.deleted_at IS NULL AND m.system_event IS NULL AND public.chat_message_visible($1,m))) END),0))::int AS unread
      FROM included`,
      [viewer],
    );
    return result.rows[0]!;
  }

  async preferences(viewer: string) {
    const result = await this.pool.query<{
      messages: string;
      invitations: string;
      presence: boolean;
      receipts: boolean;
      notifications: boolean;
      calling: string;
    }>(
      'SELECT messages,invitations,presence,receipts,notifications,calling FROM public.chat_preferences WHERE user_id=$1',
      [viewer],
    );
    return (
      result.rows[0] ?? {
        messages: 'everyone',
        invitations: 'everyone',
        presence: true,
        receipts: true,
        notifications: true,
        calling: 'everyone',
      }
    );
  }

  async presenceMembers(viewer: string, thread: string) {
    const rows = await this.pool.query<{ user_id: string }>(
      `SELECT m.user_id FROM public.chat_member m
      JOIN public.chat_conversation c ON c.id=m.conversation_id LEFT JOIN public.chat_preferences p ON p.user_id=m.user_id
      WHERE c.id=$2 AND public.chat_thread_visible($1,c) AND m.state='active' AND m.user_id<>$1
        AND COALESCE(p.presence,true) AND public.community_member_visible($1,m.user_id)`,
      [viewer, thread],
    );
    return new Set(rows.rows.map((row) => row.user_id));
  }
}
