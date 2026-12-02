import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  invalid,
  lockMembers,
  missing,
  transaction,
} from '../community/community.shared.js';
import {
  academicSpace,
  lockThread,
  mayContact,
  notifyChat,
  permitted,
  restricted,
  touchThread,
  type ChatSection,
  type ThreadAccess,
} from './messaging.policy.js';
import { MessagingQueries } from './messaging.queries.js';

export interface MessageInput {
  text: string;
  images: string[];
  replyId: string | null;
  referenceId: string | null;
  referenceKind: 'post' | 'story' | null;
  forwardId: string | null;
  section?: ChatSection;
  campus?: {
    placeId: string;
    name: string;
    category: string;
    kind: 'place' | 'meetup';
    time: string | null;
  };
}

type VisibleMessage = {
  id: string;
  sender_id: string | null;
  body: string;
  reference_id: string | null;
  reference_kind: 'post' | 'story' | null;
  deleted_at: Date | null;
  system_event: string | null;
  section: ChatSection;
  created_at: Date;
  campus: (NonNullable<MessageInput['campus']> & { state?: string }) | null;
};

export async function attachImages(
  db: PoolClient,
  viewer: string,
  images: string[],
  thread: string,
  column: 'chat_message_id' | 'chat_group_id',
) {
  if (!images.length) return;
  const reserved = await db.query(
    `SELECT id FROM public.community_media WHERE id=ANY($1::uuid[]) AND owner_id=$2 AND ready
      AND num_nonnulls(entry_id,chat_message_id,chat_group_id)=0 ORDER BY id FOR UPDATE`,
    [images, viewer],
  );
  if (reserved.rowCount !== images.length)
    invalid('One or more photos are unavailable.');
  await db.query(
    `UPDATE public.community_media m SET ${column}=$2,position=s.ordering-1
     FROM unnest($1::uuid[]) WITH ORDINALITY s(id,ordering) WHERE m.id=s.id`,
    [images, thread],
  );
}

async function visibleMessage(
  db: PoolClient,
  viewer: string,
  message: string,
  thread: string | null = null,
) {
  const result = await db.query<VisibleMessage>(
    `SELECT m.* FROM public.chat_message m WHERE m.id=$2 AND ($3::uuid IS NULL OR m.conversation_id=$3)
      AND public.chat_message_visible($1,m)`,
    [viewer, message, thread],
  );
  return result.rows[0] ?? missing();
}

export async function appendEvent(
  db: PoolClient,
  thread: string,
  event: string,
) {
  const allocation = await db.query<{ seq: string }>(
    'UPDATE public.chat_conversation SET last_seq=last_seq+1 WHERE id=$1 RETURNING last_seq::text AS seq',
    [thread],
  );
  await db.query(
    'INSERT INTO public.chat_message(id,conversation_id,seq,system_event) VALUES(gen_random_uuid(),$1,$2,$3)',
    [thread, allocation.rows[0]!.seq, event],
  );
  await touchThread(db, thread, true);
}

export class MessagingRepository {
  readonly queries: MessagingQueries;
  constructor(private readonly pool: Pool) {
    this.queries = new MessagingQueries(pool);
  }

  async direct(viewer: string, peer: string) {
    if (viewer === peer) invalid('Choose another member.');
    return transaction(this.pool, async (db) => {
      await lockMembers(db, viewer, peer);
      const [low, high] = [viewer, peer].sort();
      const existing = await db.query<ThreadAccess>(
        'SELECT * FROM public.chat_conversation WHERE direct_low=$1 AND direct_high=$2 FOR UPDATE',
        [low, high],
      );
      const current = existing.rows[0];
      if (
        !(
          await db.query<{ visible: boolean }>(
            'SELECT public.community_member_visible($1,$2) AS visible',
            [viewer, peer],
          )
        ).rows[0]?.visible
      )
        missing();
      if (current?.request_state === 'accepted') return { id: current.id };
      const contact = await mayContact(db, viewer, peer, false);
      if (current) {
        if (current.initiator_id === viewer) {
          if (!contact.allowed || current.request_state === 'declined')
            restricted('This member cannot receive a new message request.');
        } else {
          await db.query(
            "UPDATE public.chat_conversation SET request_state='accepted' WHERE id=$1",
            [current.id],
          );
          await touchThread(db, current.id);
        }
        return { id: current.id };
      }
      if (!contact.allowed)
        restricted('This member’s privacy settings limit new conversations.');
      const result = await db.query<{ id: string }>(
        "INSERT INTO public.chat_conversation(kind,direct_low,direct_high,initiator_id,request_state) VALUES('direct',$1,$2,$3,$4) RETURNING id",
        [low, high, viewer, contact.familiar ? 'accepted' : 'pending'],
      );
      const id = result.rows[0]!.id;
      await db.query(
        'INSERT INTO public.chat_member(conversation_id,user_id) VALUES($1,$2),($1,$3)',
        [id, viewer, peer],
      );
      await touchThread(db, id);
      return { id };
    });
  }

  async send(viewer: string, thread: string, id: string, input: MessageInput) {
    const hash = createHash('sha256')
      .update(JSON.stringify(input))
      .digest('hex');
    await transaction(this.pool, async (db) => {
      const direct = (
        await db.query<{
          direct_low: string | null;
          direct_high: string | null;
        }>(
          'SELECT direct_low,direct_high FROM public.chat_conversation WHERE id=$1 AND $2 IN (direct_low,direct_high)',
          [thread, viewer],
        )
      ).rows[0];
      const peer = direct
        ? direct.direct_low === viewer
          ? direct.direct_high
          : direct.direct_low
        : null;
      if (peer) await lockMembers(db, viewer, peer);
      const access = await lockThread(db, viewer, thread);
      const previous = await db.query<{ id: string }>(
        'SELECT id FROM public.chat_message WHERE id=$1 AND conversation_id=$2 AND sender_id=$3 AND payload_hash=$4',
        [id, thread, viewer, hash],
      );
      if (previous.rowCount) return;
      const section = input.section ?? 'discussion';
      if (section === 'announcement') {
        if (!academicSpace(access.kind) || access.role === 'member')
          restricted(
            'Only academic space administrators can publish announcements.',
          );
      } else if (!permitted(access, access.send_policy)) {
        restricted(
          access.send_policy === 'locked'
            ? 'Discussion is locked.'
            : 'Only administrators can send messages.',
        );
      }
      if (access.request_state === 'pending') {
        if (
          !peer ||
          !(await mayContact(db, viewer, peer, false)).allowed ||
          access.initiator_id !== viewer ||
          access.last_seq !== '0' ||
          !input.text ||
          input.images.length ||
          input.replyId ||
          input.forwardId ||
          input.campus ||
          input.referenceKind === 'post'
        )
          restricted(
            'A request can contain one text message or a story reply. Wait for acceptance before sending more.',
          );
      }
      const campus = input.campus;
      if (
        campus &&
        (input.referenceId ||
          input.forwardId ||
          input.images.length ||
          section !== 'discussion')
      )
        invalid();
      if (campus?.kind === 'meetup') {
        if (!peer || access.request_state !== 'accepted')
          restricted('Choose a friend in an accepted direct chat.');
        if ([...input.text].length > 240)
          invalid('Keep the meeting note within 240 characters.');
        if (
          campus.time !== null &&
          (Date.parse(campus.time) <= Date.now() ||
            Date.parse(campus.time) > Date.now() + 30 * 86_400_000)
        )
          invalid('Choose a time within the next 30 days.');
        const eligible = await db.query(
          `SELECT 1 FROM public.user_follow f JOIN public.user_follow r
          ON r.follower_id=f.following_id AND r.following_id=f.follower_id
          WHERE f.follower_id=$1 AND f.following_id=$2`,
          [viewer, peer],
        );
        if (!eligible.rowCount)
          restricted('Meetup invitations are available to mutual followers.');
        const limit = await db.query<{ recent: number; pending: boolean }>(
          `SELECT
          count(*) FILTER (WHERE created_at>clock_timestamp()-interval '1 hour')::int AS recent,
          COALESCE(bool_or(conversation_id=$2 AND deleted_at IS NULL AND campus->>'state'='pending'
            AND (campus->>'time' IS NULL OR (campus->>'time')::timestamptz>clock_timestamp())),false) AS pending
          FROM public.chat_message WHERE sender_id=$1 AND campus->>'kind'='meetup'`,
          [viewer, thread],
        );
        if (limit.rows[0]!.recent >= 10 || limit.rows[0]!.pending)
          restricted('Resolve the current invitation or try again later.');
      }
      let content = input.text;
      let reference = input.referenceId;
      let kind = input.referenceKind;
      if (input.replyId) {
        const parent = await visibleMessage(db, viewer, input.replyId, thread);
        if (
          parent.deleted_at ||
          parent.system_event ||
          parent.section !== section
        )
          invalid('That message is unavailable.');
      }
      if (input.forwardId) {
        if (input.images.length || input.referenceId) invalid();
        const original = await visibleMessage(db, viewer, input.forwardId);
        if (
          original.deleted_at ||
          original.system_event ||
          original.reference_kind === 'story' ||
          original.campus ||
          (!original.body && !original.reference_id)
        )
          restricted('This message cannot be forwarded.');
        content = original.body;
        reference = original.reference_id;
        kind = original.reference_kind;
      }
      if (reference) {
        const entry = await db.query<{ author_id: string }>(
          `SELECT e.author_id FROM public.community_entry e WHERE id=$2 AND kind=$3 AND public.community_entry_visible($1,e)`,
          [viewer, reference, kind],
        );
        const author = entry.rows[0]?.author_id;
        if (!author) missing();
        if (kind === 'story' && (peer !== author || !content))
          restricted('Reply to the story in a direct chat with its author.');
      }
      if (!content && !reference && !campus && !input.images.length)
        invalid('Add a message or photo.');
      const allocation = await db.query<{ seq: string }>(
        'UPDATE public.chat_conversation SET last_seq=last_seq+1 WHERE id=$1 RETURNING last_seq::text AS seq',
        [thread],
      );
      const seq = allocation.rows[0]!.seq;
      const added = await db.query(
        `INSERT INTO public.chat_message(id,conversation_id,seq,sender_id,body,reply_id,reference_id,reference_kind,forwarded,payload_hash,section,campus)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(id) DO NOTHING RETURNING id`,
        [
          id,
          thread,
          seq,
          viewer,
          content,
          input.replyId,
          reference,
          kind,
          input.forwardId !== null,
          hash,
          section,
          campus?.kind === 'meetup'
            ? { ...campus, state: 'pending' }
            : (campus ?? null),
        ],
      );
      if (!added.rowCount)
        invalid('That message identifier has already been used.');
      await attachImages(db, viewer, input.images, id, 'chat_message_id');
      await db.query(
        'UPDATE public.chat_member SET archived=false WHERE conversation_id=$1 AND user_id=$2',
        [thread, viewer],
      );
      const alerts = await db.query<{ user_id: string; kind: string }>(
        `SELECT m.user_id,CASE
          WHEN $7 THEN 'message_request'
          WHEN $8 THEN 'academic_announcement'
          WHEN p.username=ANY($3::text[]) THEN 'chat_mention'
          WHEN m.user_id=(SELECT sender_id FROM public.chat_message WHERE id=$4) THEN 'chat_reply'
          WHEN $5='story' THEN 'story_reply' WHEN $5='post' THEN 'shared_post'
          ELSE 'direct_message' END AS kind
        FROM public.chat_member m JOIN public.user_profile p ON p.user_id=m.user_id
        WHERE m.conversation_id=$1 AND m.user_id<>$2 AND m.state='active' AND
          ($6 OR $7 OR $8 OR $5::text IS NOT NULL OR p.username=ANY($3::text[]) OR m.user_id=(SELECT sender_id FROM public.chat_message WHERE id=$4))`,
        [
          thread,
          viewer,
          [
            ...content
              .toLowerCase()
              .matchAll(/(?:^|[^\w.])@([a-z0-9._]{1,40})/g),
          ].map((match) => match[1]),
          input.replyId,
          kind,
          Boolean(peer),
          access.request_state === 'pending',
          section === 'announcement',
        ],
      );
      for (const alert of alerts.rows)
        await notifyChat(
          db,
          alert.user_id,
          viewer,
          thread,
          alert.kind,
          `chat:${id}`,
        );
      await touchThread(db, thread, true);
    });
    // An acknowledgement is intentionally independent of the history page; a
    // newer send cannot push an accepted retry outside this lookup.
    const result = await this.pool.query<{ id: string; seq: string }>(
      'SELECT m.id,m.seq::text FROM public.chat_message m WHERE m.id=$2 AND public.chat_message_visible($1,m)',
      [viewer, id],
    );
    return result.rows[0] ?? missing();
  }

  async respondToMeetup(
    viewer: string,
    thread: string,
    id: string,
    action: 'accepted' | 'declined' | 'canceled',
  ) {
    return transaction(this.pool, async (db) => {
      const { rows } = await db.query<{
        direct_low: string;
        direct_high: string;
      }>(
        `SELECT direct_low,direct_high FROM public.chat_conversation WHERE id=$1 AND kind='direct' AND $2 IN (direct_low,direct_high)`,
        [thread, viewer],
      );
      const direct = rows[0] ?? missing();
      await lockMembers(db, direct.direct_low, direct.direct_high);
      const access = await lockThread(db, viewer, thread);
      const message = await visibleMessage(db, viewer, id, thread);
      if (
        message.deleted_at ||
        message.campus?.kind !== 'meetup' ||
        access.request_state !== 'accepted'
      )
        missing();
      const mine = message.sender_id === viewer;
      if (mine !== (action === 'canceled'))
        restricted('This response is unavailable.');
      const state = message.campus.state;
      if (state === action) return { state };
      if (state !== 'pending' && !(mine && state === 'accepted'))
        restricted('This invitation has already been answered.');
      if (
        action === 'accepted' &&
        message.campus.time !== null &&
        Date.parse(message.campus.time) <= Date.now()
      )
        restricted('The meeting time has passed.');
      await db.query(
        `UPDATE public.chat_message SET campus=jsonb_set(campus,'{state}',to_jsonb($2::text)) WHERE id=$1`,
        [id, action],
      );
      await touchThread(db, thread);
      return { state: action };
    });
  }

  async request(viewer: string, thread: string, accept: boolean) {
    return transaction(this.pool, async (db) => {
      const access = await lockThread(db, viewer, thread);
      if (
        access.kind !== 'direct' ||
        access.request_state !== 'pending' ||
        access.initiator_id === viewer ||
        access.last_seq === '0'
      )
        restricted('There is no incoming request to review.');
      await db.query(
        'UPDATE public.chat_conversation SET request_state=$2 WHERE id=$1',
        [thread, accept ? 'accepted' : 'declined'],
      );
      await touchThread(db, thread);
      return { ok: true };
    });
  }

  async configure(
    viewer: string,
    thread: string,
    changes: Record<string, boolean>,
  ) {
    return transaction(this.pool, async (db) => {
      await lockThread(db, viewer, thread);
      await db.query(
        `UPDATE public.chat_member SET pinned=COALESCE($3,pinned),archived=COALESCE($4,archived),
        muted=COALESCE($5,muted),marked_unread=COALESCE($6,marked_unread) WHERE conversation_id=$1 AND user_id=$2`,
        [
          thread,
          viewer,
          changes.pinned,
          changes.archived,
          changes.muted,
          changes.markedUnread,
        ],
      );
      await touchThread(db, thread);
      return { ok: true };
    });
  }

  async acknowledge(
    viewer: string,
    thread: string,
    seq: string,
    read: boolean,
    messages: string[],
    section: ChatSection = 'discussion',
  ) {
    return transaction(this.pool, async (db) => {
      const access = await lockThread(db, viewer, thread);
      if (
        BigInt(seq) > BigInt(access.last_seq) ||
        (seq !== '0' && BigInt(seq) < BigInt(access.first_seq))
      )
        invalid();
      const receipts = await db.query(
        `INSERT INTO public.chat_receipt(conversation_id,message_id,user_id,read_at)
        SELECT m.conversation_id,m.id,$1,CASE WHEN $5 THEN clock_timestamp() END
        FROM public.chat_message m WHERE m.conversation_id=$2 AND m.id=ANY($3::uuid[]) AND m.seq<=$4
          AND m.sender_id<>$1 AND m.deleted_at IS NULL AND public.chat_message_visible($1,m) AND m.section=$6
        ON CONFLICT(message_id,user_id) DO UPDATE SET read_at=excluded.read_at
        WHERE chat_receipt.read_at IS NULL AND excluded.read_at IS NOT NULL`,
        [viewer, thread, messages, seq, read, section],
      );
      const update =
        section === 'announcement'
          ? await db.query(
              `UPDATE public.chat_member SET announcement_read_seq=greatest(announcement_read_seq,$3)
            WHERE conversation_id=$2 AND user_id=$1 AND announcement_read_seq<$3 AND $4
            AND EXISTS(SELECT 1 FROM public.chat_message WHERE conversation_id=$2 AND seq=$3 AND section='announcement' AND public.chat_message_visible($1,chat_message))`,
              [viewer, thread, seq, read],
            )
          : await db.query(
              `UPDATE public.chat_member SET delivered_seq=greatest(delivered_seq,$3),read_seq=CASE WHEN $4 THEN greatest(read_seq,$3) ELSE read_seq END,
         marked_unread=CASE WHEN $4 THEN false ELSE marked_unread END
         WHERE conversation_id=$1 AND user_id=$2 AND (delivered_seq<$3 OR ($4 AND (read_seq<$3 OR marked_unread)))`,
              [thread, viewer, seq, read],
            );
      if (update.rowCount || receipts.rowCount) await touchThread(db, thread);
      return { ok: true };
    });
  }

  async messageAction(
    viewer: string,
    thread: string,
    id: string,
    action: 'edit' | 'delete' | 'hide' | 'react' | 'pin',
    value: string | boolean | null,
  ) {
    return transaction(this.pool, async (db) => {
      const access = await lockThread(db, viewer, thread);
      const message = await visibleMessage(db, viewer, id, thread);
      const editable =
        message.sender_id === viewer &&
        Date.now() - message.created_at.getTime() <= 15 * 60_000;
      if (message.system_event || (message.deleted_at && action !== 'hide'))
        missing();
      if (action !== 'hide' && access.request_state !== 'accepted')
        restricted('Accept the conversation first.');
      const announcementAdmin =
        message.section === 'announcement' && access.role !== 'member';
      if (
        message.section === 'announcement' &&
        ['edit', 'delete', 'pin'].includes(action) &&
        !announcementAdmin
      )
        restricted('Only administrators can manage announcements.');
      switch (action) {
        case 'edit':
          if (!editable && !announcementAdmin)
            restricted('You can edit your messages within 15 minutes.');
          await db.query(
            'UPDATE public.chat_message SET body=$2,edited_at=clock_timestamp() WHERE id=$1',
            [id, value],
          );
          break;
        case 'delete':
          if (
            !editable &&
            !(access.kind !== 'direct' && access.role !== 'member')
          )
            restricted(
              'You can remove your messages for everyone within 15 minutes.',
            );
          await db.query(
            "UPDATE public.chat_message SET body='',deleted_at=clock_timestamp(),pinned=false WHERE id=$1",
            [id],
          );
          break;
        case 'hide':
          await db.query(
            'INSERT INTO public.chat_message_hidden VALUES($1,$2) ON CONFLICT DO NOTHING',
            [id, viewer],
          );
          break;
        case 'react':
          if (value === null)
            await db.query(
              'DELETE FROM public.chat_reaction WHERE message_id=$1 AND user_id=$2',
              [id, viewer],
            );
          else
            await db.query(
              `INSERT INTO public.chat_reaction VALUES($1,$2,$3) ON CONFLICT(message_id,user_id)
            DO UPDATE SET emoji=excluded.emoji`,
              [id, viewer, value],
            );
          break;
        case 'pin':
          if (
            !announcementAdmin &&
            (access.kind === 'direct' || !permitted(access, access.pin_policy))
          )
            restricted('You cannot pin group messages.');
          await db.query(
            'UPDATE public.chat_message SET pinned=$2 WHERE id=$1',
            [id, value],
          );
          break;
      }
      await touchThread(db, thread);
      return { ok: true };
    });
  }

  async report(
    viewer: string,
    thread: string,
    kind:
      | 'message'
      | 'group'
      | 'message_request'
      | 'group_invitation'
      | 'channel'
      | 'study'
      | 'announcement'
      | 'academic_resource'
      | 'academic_item',
    subject: string | null,
    category: string,
    explanation: string,
  ) {
    return transaction(this.pool, async (db) => {
      let evidence: Record<string, unknown>;
      let id = thread;
      if (kind === 'group_invitation') {
        const result = await db.query<Record<string, unknown>>(
          "SELECT c.title,m.invited_by FROM public.chat_conversation c JOIN public.chat_member m ON m.conversation_id=c.id WHERE c.id=$2 AND m.user_id=$1 AND m.state='invited' AND c.closed_at IS NULL AND public.community_member_visible($1,m.invited_by)",
          [viewer, thread],
        );
        evidence = result.rows[0] ?? missing();
      } else {
        const access = await lockThread(db, viewer, thread);
        if (
          (['group', 'channel', 'study'].includes(kind) &&
            kind !== access.kind) ||
          (kind === 'message_request' &&
            (access.request_state !== 'pending' ||
              access.initiator_id === viewer))
        )
          missing();
        evidence = { thread, kind: access.kind };
        if (kind === 'group' || kind === 'channel' || kind === 'study') {
          const details = await db.query<Record<string, unknown>>(
            `SELECT c.title,c.description,m.id AS image FROM public.chat_conversation c
            LEFT JOIN public.community_media m ON m.chat_group_id=c.id WHERE c.id=$1`,
            [thread],
          );
          evidence = { ...evidence, ...details.rows[0] };
        }
        if (kind === 'message' || kind === 'announcement') {
          if (!subject) invalid();
          const message = await visibleMessage(db, viewer, subject, thread);
          if (message.section === 'announcement') kind = 'announcement';
          else if (kind === 'announcement') missing();
          if (message.deleted_at || message.system_event) missing();
          id = message.id;
          const imageIds = await db.query<{ id: string }>(
            'SELECT id FROM public.community_media WHERE chat_message_id=$1 ORDER BY position',
            [id],
          );
          evidence = {
            thread,
            body: message.body,
            sender: message.sender_id,
            reference: message.reference_id,
            images: imageIds.rows.map((row) => row.id),
          };
        }
        if (kind === 'academic_resource' || kind === 'academic_item') {
          if (access.kind !== 'study' || !subject) missing();
          const item =
            (
              await db.query<Record<string, unknown> & { kind: string }>(
                `SELECT kind,title,left(body,1500) AS body,author_id,filename
            FROM public.academic_item WHERE id=$3 AND conversation_id=$2 AND deleted_at IS NULL
              AND (author_id IS NULL OR public.community_member_visible($1,author_id))`,
                [viewer, thread, subject],
              )
            ).rows[0] ?? missing();
          kind =
            item.kind === 'resource' ? 'academic_resource' : 'academic_item';
          id = subject;
          evidence = { thread, ...item };
        }
      }
      const result = await db.query<{ id: string }>(
        `INSERT INTO public.community_report(reporter_id,target_kind,target_id,category,explanation,evidence)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(reporter_id,target_kind,target_id) DO UPDATE SET target_id=excluded.target_id RETURNING id`,
        [viewer, kind, id, category, explanation, evidence],
      );
      return result.rows[0]!;
    });
  }

  async changePrivacy(viewer: string, patch: Record<string, unknown>) {
    return transaction(this.pool, async (db) => {
      await lockMembers(db, viewer);
      await db.query(
        'INSERT INTO public.chat_preferences(user_id) VALUES($1) ON CONFLICT DO NOTHING',
        [viewer],
      );
      await db.query(
        `UPDATE public.chat_preferences SET messages=COALESCE($2,messages),invitations=COALESCE($3,invitations),
        presence=COALESCE($4,presence),receipts=COALESCE($5,receipts),notifications=COALESCE($6,notifications),calling=COALESCE($7,calling) WHERE user_id=$1`,
        [
          viewer,
          patch.messages,
          patch.invitations,
          patch.presence,
          patch.receipts,
          patch.notifications,
          patch.calling,
        ],
      );
      await db.query(
        'UPDATE public.community_visibility_revision SET revision=revision+1 WHERE singleton',
      );
      await db.query("SELECT pg_notify('community_inbox','*')");
      return { ok: true };
    });
  }
}
