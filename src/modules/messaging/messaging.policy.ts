import { HttpError } from '../../shared/http-error.js';
import { invalid, missing, uuid } from '../community/community.shared.js';
import type { PoolClient } from 'pg';

export const audiences = [
  'everyone',
  'followers',
  'following',
  'mutual',
  'nobody',
] as const;
export const roles = ['owner', 'admin', 'member'] as const;
export const policies = ['members', 'admins'] as const;
export const sections = ['discussion', 'announcement'] as const;
export type ChatSection = (typeof sections)[number];
export type ConversationKind = 'direct' | 'group' | 'channel' | 'study';

export function academicSpace(kind: ConversationKind) {
  return kind === 'channel' || kind === 'study';
}

export function allowsAudio(kind: ConversationKind) {
  return kind !== 'channel';
}
export const reactions = ['❤️', '👍', '😂', '🎉', '😮', '🙏'] as const;
export const categories = [
  'harassment',
  'spam',
  'unsafe',
  'privacy',
  'other',
] as const;

export interface ThreadAccess {
  id: string;
  kind: ConversationKind;
  request_state: 'accepted' | 'pending' | 'declined';
  initiator_id: string | null;
  direct_low: string | null;
  direct_high: string | null;
  last_seq: string;
  first_seq: string;
  role: (typeof roles)[number];
  send_policy: (typeof policies)[number] | 'locked';
  invite_policy: (typeof policies)[number];
  edit_policy: (typeof policies)[number];
  pin_policy: (typeof policies)[number];
}

export function restricted(message: string): never {
  throw new HttpError(403, 'MESSAGING_RESTRICTED', message);
}

export function selected<const T extends string>(
  input: unknown,
  list: readonly T[],
): T {
  if (typeof input !== 'string' || !list.includes(input as T)) invalid();
  return input as T;
}

export function flag(input: unknown): boolean {
  if (typeof input !== 'boolean') invalid();
  return input;
}

export function identifiers(input: unknown, max: number): string[] {
  if (!Array.isArray(input) || input.length > max) invalid();
  const values = input.map(uuid);
  if (new Set(values).size !== values.length) invalid();
  return values;
}

export function sequence(input: unknown): string {
  if (typeof input !== 'string' || !/^\d{1,18}$/.test(input)) invalid();
  return input;
}

export function permitted(
  thread: ThreadAccess,
  mode: (typeof policies)[number] | 'locked',
) {
  return mode !== 'locked' && (mode === 'members' || thread.role !== 'member');
}

export async function lockThread(db: PoolClient, viewer: string, id: string) {
  // Recheck visibility after acquiring the lock. A concurrent removal may have
  // committed while this transaction was waiting for the conversation.
  await db.query(
    'SELECT id FROM public.chat_conversation WHERE id=$1 FOR UPDATE',
    [id],
  );
  const result = await db.query<ThreadAccess>(
    `SELECT c.*,m.role,m.first_seq FROM public.chat_conversation c
    JOIN public.chat_member m ON m.conversation_id=c.id AND m.user_id=$1
    WHERE c.id=$2 AND public.chat_thread_visible($1,c)`,
    [viewer, id],
  );
  return result.rows[0] ?? missing();
}

export async function mayContact(
  db: PoolClient,
  actor: string,
  target: string,
  invite: boolean,
) {
  const result = await db.query<{
    visible: boolean;
    mode: (typeof audiences)[number];
    follows: boolean;
    followed: boolean;
  }>(
    `SELECT public.community_member_visible($1,$2) AND EXISTS(SELECT 1 FROM public.user_profile WHERE user_id=$2) AS visible,
    COALESCE((SELECT ${invite ? 'invitations' : 'messages'} FROM public.chat_preferences WHERE user_id=$2),'everyone') AS mode,
    EXISTS(SELECT 1 FROM public.user_follow WHERE follower_id=$1 AND following_id=$2) AS follows,
    EXISTS(SELECT 1 FROM public.user_follow WHERE follower_id=$2 AND following_id=$1) AS followed`,
    [actor, target],
  );
  const row = result.rows[0]!;
  const allowed =
    row.visible &&
    {
      everyone: true,
      followers: row.follows,
      following: row.followed,
      mutual: row.follows && row.followed,
      nobody: false,
    }[row.mode];
  return { allowed, familiar: row.followed };
}

export async function touchThread(
  db: PoolClient,
  id: string,
  activity = false,
) {
  await db.query(
    `UPDATE public.chat_conversation SET version=version+1,
    activity_at=CASE WHEN $2 THEN clock_timestamp() ELSE activity_at END WHERE id=$1`,
    [id, activity],
  );
  await db.query(
    `SELECT pg_notify('community_inbox',user_id::text) FROM public.chat_member
    WHERE conversation_id=$1 AND state IN ('active','invited')`,
    [id],
  );
}

export async function notifyChat(
  db: PoolClient,
  target: string,
  actor: string,
  thread: string,
  kind: string,
  key: string,
) {
  await db.query('SELECT public.chat_notify($1,$2,$3,$4,$5)', [
    target,
    actor,
    thread,
    kind,
    key,
  ]);
}
