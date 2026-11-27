import type { Pool, PoolClient } from 'pg';
import {
  invalid,
  lockMembers,
  missing,
  transaction,
} from '../community/community.shared.js';
import { appendEvent, attachImages } from './messaging.repository.js';
import {
  lockThread,
  mayContact,
  notifyChat,
  permitted,
  restricted,
  touchThread,
} from './messaging.policy.js';

interface GroupInfo {
  title?: string;
  description?: string;
  image?: string | null;
  sendPolicy?: string;
  invitePolicy?: string;
  editPolicy?: string;
  pinPolicy?: string;
}

async function name(db: PoolClient, user: string) {
  const result = await db.query<{ name: string }>(
    "SELECT first_name||' '||last_name AS name FROM public.user_profile WHERE user_id=$1",
    [user],
  );
  return result.rows[0]?.name ?? 'A member';
}

async function invitation(
  db: PoolClient,
  id: string,
  actor: string,
  target: string,
) {
  if (actor === target || !(await mayContact(db, actor, target, true)).allowed)
    restricted('A selected member cannot receive group invitations.');
  const present = await db.query(
    "SELECT 1 FROM public.chat_member WHERE conversation_id=$1 AND user_id=$2 AND state IN ('active','invited')",
    [id, target],
  );
  if (present.rowCount) return;
  const full = await db.query(
    "SELECT 1 FROM public.chat_member WHERE conversation_id=$1 AND state IN ('active','invited') OFFSET 49 LIMIT 1",
    [id],
  );
  if (full.rowCount)
    restricted('Private groups can contain up to 50 members and invitations.');
  await db.query(
    `INSERT INTO public.chat_member(conversation_id,user_id,invited_by,state) VALUES($1,$2,$3,'invited')
    ON CONFLICT(conversation_id,user_id) DO UPDATE SET invited_by=excluded.invited_by,state='invited',role='member'`,
    [id, target, actor],
  );
  await notifyChat(
    db,
    target,
    actor,
    id,
    'group_invite',
    `group-invite:${id}:${target}`,
  );
}

export class MessagingGroups {
  constructor(private readonly pool: Pool) {}

  async create(
    actor: string,
    id: string,
    info: Required<Pick<GroupInfo, 'title' | 'description' | 'image'>>,
    members: string[],
  ) {
    return transaction(this.pool, async (db) => {
      await lockMembers(db, actor, ...members);
      const before = await db.query(
        "SELECT 1 FROM public.chat_conversation WHERE id=$1 AND kind='group' AND initiator_id=$2 AND closed_at IS NULL",
        [id, actor],
      );
      if (before.rowCount) return { id };
      const inserted = await db.query(
        "INSERT INTO public.chat_conversation(id,kind,initiator_id,title,description) VALUES($1,'group',$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id",
        [id, actor, info.title, info.description],
      );
      if (!inserted.rowCount)
        invalid('That group identifier has already been used.');
      await db.query(
        "INSERT INTO public.chat_member(conversation_id,user_id,role) VALUES($1,$2,'owner')",
        [id, actor],
      );
      if (info.image)
        await attachImages(db, actor, [info.image], id, 'chat_group_id');
      for (const target of members) await invitation(db, id, actor, target);
      await appendEvent(db, id, `${await name(db, actor)} created the group`);
      return { id };
    });
  }

  async configure(actor: string, id: string, info: GroupInfo) {
    return transaction(this.pool, async (db) => {
      const access = await lockThread(db, actor, id);
      if (access.kind === 'direct' || !permitted(access, access.edit_policy))
        restricted('You cannot edit group information.');
      if (
        (access.kind === 'group' && info.sendPolicy === 'locked') ||
        (access.kind === 'channel' && info.editPolicy === 'members')
      )
        restricted('That policy is unavailable for this conversation.');
      if (
        access.role === 'member' &&
        [
          info.sendPolicy,
          info.invitePolicy,
          info.editPolicy,
          info.pinPolicy,
        ].some((v) => v !== undefined)
      )
        restricted('Only administrators can change group permissions.');
      await db.query(
        `UPDATE public.chat_conversation SET title=COALESCE($2,title),description=COALESCE($3,description),
        send_policy=COALESCE($4,send_policy),invite_policy=COALESCE($5,invite_policy),edit_policy=COALESCE($6,edit_policy),
        pin_policy=COALESCE($7,pin_policy) WHERE id=$1`,
        [
          id,
          info.title,
          info.description,
          info.sendPolicy,
          info.invitePolicy,
          info.editPolicy,
          info.pinPolicy,
        ],
      );
      if (info.image !== undefined) {
        await db.query(
          'UPDATE public.community_media SET chat_group_id=NULL,owner_id=NULL,position=NULL WHERE chat_group_id=$1',
          [id],
        );
        if (info.image)
          await attachImages(db, actor, [info.image], id, 'chat_group_id');
      }
      await touchThread(db, id);
      return { ok: true };
    });
  }

  async invite(actor: string, id: string, users: string[]) {
    if (!users.length) invalid('Select members to invite.');
    return transaction(this.pool, async (db) => {
      await lockMembers(db, actor, ...users);
      const access = await lockThread(db, actor, id);
      if (access.kind !== 'group' || !permitted(access, access.invite_policy))
        restricted('You cannot invite members to this group.');
      for (const target of users) await invitation(db, id, actor, target);
      await touchThread(db, id);
      return { ok: true };
    });
  }

  async respond(actor: string, id: string, accept: boolean) {
    return transaction(this.pool, async (db) => {
      const invites = await db.query<{ invited_by: string; last_seq: string }>(
        `SELECT m.invited_by,c.last_seq FROM public.chat_conversation c JOIN public.chat_member m ON m.conversation_id=c.id
        WHERE c.id=$2 AND c.kind='group' AND c.closed_at IS NULL AND m.user_id=$1 AND m.state='invited'
        AND public.community_member_visible($1,m.invited_by)
        AND EXISTS(SELECT 1 FROM public.chat_member i WHERE i.conversation_id=c.id AND i.user_id=m.invited_by AND i.state='active')
        FOR UPDATE OF c,m`,
        [actor, id],
      );
      const invite = invites.rows[0] ?? missing();
      await db.query(
        `UPDATE public.chat_member SET state=$3,role='member',first_seq=$4::bigint+1,delivered_seq=$4,read_seq=$4,
        archived=false,pinned=false,marked_unread=false WHERE conversation_id=$1 AND user_id=$2`,
        [id, actor, accept ? 'active' : 'left', invite.last_seq],
      );
      if (accept) {
        await appendEvent(db, id, `${await name(db, actor)} joined the group`);
        await notifyChat(
          db,
          invite.invited_by,
          actor,
          id,
          'group_membership',
          `group-joined:${id}:${actor}:${invite.last_seq}`,
        );
      } else await touchThread(db, id);
      await db.query("SELECT pg_notify('community_inbox',$1)", [actor]);
      return { ok: true };
    });
  }

  async manage(
    actor: string,
    id: string,
    target: string,
    action: 'remove' | 'admin' | 'member' | 'transfer' | 'leave' | 'close',
  ) {
    return transaction(this.pool, async (db) => {
      const access = await lockThread(db, actor, id);
      if (access.kind === 'direct') missing();
      if (
        access.kind === 'channel' &&
        ['transfer', 'admin', 'member', 'close'].includes(action)
      )
        restricted('Official roles are managed by a platform operator.');
      if (action === 'close') {
        if (access.role !== 'owner')
          restricted('Only the owner can close this group.');
        await db.query(
          'UPDATE public.chat_conversation SET closed_at=clock_timestamp() WHERE id=$1',
          [id],
        );
        await touchThread(db, id);
        return { ok: true };
      }
      const member = await db.query<{ role: string; state: string }>(
        "SELECT role,state FROM public.chat_member WHERE conversation_id=$1 AND user_id=$2 AND state IN ('active','invited')",
        [id, target],
      );
      const other = member.rows[0] ?? missing();
      let event: string | null = null;
      if (action === 'transfer') {
        if (
          access.role !== 'owner' ||
          actor === target ||
          other.state !== 'active'
        )
          restricted('Transfer ownership to an active member.');
        await db.query(
          "UPDATE public.chat_member SET role='member' WHERE conversation_id=$1 AND user_id=$2",
          [id, actor],
        );
        await db.query(
          "UPDATE public.chat_member SET role='owner' WHERE conversation_id=$1 AND user_id=$2",
          [id, target],
        );
        event = `${await name(db, target)} became the group owner`;
      } else if (action === 'admin' || action === 'member') {
        if (
          access.role !== 'owner' ||
          actor === target ||
          other.state !== 'active'
        )
          restricted('Only the owner can set administrator roles.');
        const admins = await db.query(
          "SELECT 1 FROM public.chat_member WHERE conversation_id=$1 AND role='admin' AND state='active' OFFSET 4 LIMIT 1",
          [id],
        );
        if (action === 'admin' && other.role !== 'admin' && admins.rowCount)
          restricted('The group can have up to five administrators.');
        await db.query(
          'UPDATE public.chat_member SET role=$3 WHERE conversation_id=$1 AND user_id=$2',
          [id, target, action],
        );
        if (action === 'admin')
          await notifyChat(
            db,
            target,
            actor,
            id,
            'group_membership',
            `group-admin:${id}:${target}`,
          );
      } else {
        if (other.role === 'owner')
          restricted('Transfer ownership before leaving the group.');
        if (
          (action === 'leave' && actor !== target) ||
          (action === 'remove' &&
            (actor === target ||
              access.role === 'member' ||
              (access.role === 'admin' && other.role === 'admin')))
        )
          restricted('You cannot remove that member.');
        await db.query(
          `UPDATE public.chat_member SET state='left',role='member',
           removed_at=CASE WHEN $3 AND $4 THEN clock_timestamp() ELSE removed_at END
           WHERE conversation_id=$1 AND user_id=$2`,
          [id, target, access.kind !== 'group', action === 'remove'],
        );
        if (other.state === 'active')
          event = `${await name(db, target)} ${action === 'leave' ? 'left the conversation' : 'was removed'}`;
        await db.query("SELECT pg_notify('community_inbox',$1)", [target]);
      }
      if (event) await appendEvent(db, id, event);
      else await touchThread(db, id);
      return { ok: true };
    });
  }
}
