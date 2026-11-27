import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { HttpError } from '../../shared/http-error.js';
import {
  identity,
  invalid,
  missing,
  transaction,
} from '../community/community.shared.js';
import { appendEvent } from '../messaging/messaging.repository.js';
import {
  notifyChat,
  restricted,
  touchThread,
  type ConversationKind,
} from '../messaging/messaging.policy.js';

export const maximumCallMembers = 4;
type Actor = { user: string; session: string };
type Participant = {
  user_id: string;
  session_id: string | null;
  state: string;
  epoch: string;
};
type Room = {
  id: string;
  conversation_id: string;
  caller_id: string | null;
  kind: ConversationKind;
  ended_at: Date | null;
};
export type CallSignal = {
  to: string;
  fromEpoch: string;
  toEpoch: string;
  kind: 'offer' | 'answer' | 'candidate';
  payload: Record<string, unknown>;
};
const memberSession = `EXISTS (SELECT 1 FROM public.app_session s WHERE s.id=p.session_id AND s.user_id=p.user_id AND s.revoked_at IS NULL AND s.expires_at>now())`;
const limit = (message: string) => new HttpError(409, 'CALL_BUSY', message);

export class CallingRepository {
  constructor(private readonly pool: Pool) {}

  private async change<T>(work: (db: PoolClient) => Promise<T>) {
    return transaction(this.pool, async (db) => {
      await db.query(
        "SELECT pg_advisory_xact_lock(hashtext('balamandian voice membership'))",
      );
      return work(db);
    });
  }

  private async room(db: PoolClient, viewer: string, id: string) {
    const { rows } = await db.query<Room>(
      `SELECT v.*,c.kind FROM public.voice_call v JOIN public.chat_conversation c ON c.id=v.conversation_id
      WHERE v.id=$2 AND public.voice_member_eligible($1,c)`,
      [viewer, id],
    );
    return rows[0] ?? missing();
  }

  private async announce(db: PoolClient, id: string) {
    await db.query(
      'UPDATE public.voice_call SET version=version+1 WHERE id=$1',
      [id],
    );
    await db.query(
      "SELECT pg_notify('community_inbox',user_id::text) FROM public.voice_participant WHERE call_id=$1",
      [id],
    );
  }

  private async busy(db: PoolClient, user: string, call: string) {
    return Boolean(
      (
        await db.query(
          "SELECT 1 FROM public.voice_participant WHERE user_id=$1 AND call_id<>$2 AND state='joined'",
          [user, call],
        )
      ).rowCount,
    );
  }

  private async invite(
    db: PoolClient,
    room: Room,
    actor: string,
    targets: string[],
  ) {
    const count = (
      await db.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM public.voice_participant
      WHERE call_id=$1 AND state IN ('invited','joined')`,
        [room.id],
      )
    ).rows[0]!.total;
    let occupied = count;
    for (const target of targets) {
      if (actor === target) invalid('Choose another member.');
      const allowed = await db.query(
        `SELECT 1 FROM public.chat_conversation c LEFT JOIN public.chat_preferences p ON p.user_id=$2
        WHERE c.id=$1 AND public.voice_member_eligible($2,c) AND public.community_member_visible($3,$2)
        AND (COALESCE(p.calling,'everyone')='everyone' OR c.kind='direct' AND p.calling='directs')
        AND NOT EXISTS(SELECT 1 FROM public.voice_participant v WHERE v.call_id=$4 AND v.state='joined'
          AND NOT public.community_member_visible(v.user_id,$2))`,
        [room.conversation_id, target, actor, room.id],
      );
      if (!allowed.rowCount)
        restricted('A selected member cannot receive this call.');
      const existing = await db.query(
        'SELECT 1 FROM public.voice_participant WHERE call_id=$1 AND user_id=$2',
        [room.id, target],
      );
      if (existing.rowCount) continue;
      const busy = await this.busy(db, target, room.id);
      if (!busy && occupied >= maximumCallMembers)
        throw limit('This call has four participants or invitations.');
      await db.query(
        'INSERT INTO public.voice_participant(call_id,user_id,invited_by,state) VALUES($1,$2,$3,$4)',
        [room.id, target, actor, busy ? 'busy' : 'invited'],
      );
      if (!busy) occupied++;
      if (busy && room.kind === 'direct') await this.end(db, room, 'busy');
    }
  }

  async start(actor: Actor, thread: string, id: string, targets: string[]) {
    return this.change(async (db) => {
      const { rows } = await db.query<{
        kind: ConversationKind;
        direct_low: string | null;
        direct_high: string | null;
      }>(
        `SELECT kind,direct_low,direct_high FROM public.chat_conversation c WHERE id=$2 AND public.voice_member_eligible($1,c) FOR UPDATE`,
        [actor.user, thread],
      );
      const conversation = rows[0] ?? missing();
      const existing = (
        await db.query<Room>(
          `SELECT v.*,c.kind FROM public.voice_call v JOIN public.chat_conversation c ON c.id=v.conversation_id
        WHERE v.conversation_id=$1 AND (v.id=$2 AND v.caller_id=$3 OR v.ended_at IS NULL) ORDER BY (v.id=$2) DESC LIMIT 1`,
          [thread, id, actor.user],
        )
      ).rows[0];
      if (existing) {
        if (existing.id === id) return { id };
        await this.join(db, actor, existing);
        return { id: existing.id };
      }
      if (await this.busy(db, actor.user, id))
        throw limit('You are already in a call.');
      const added = await db.query(
        'INSERT INTO public.voice_call(id,conversation_id,caller_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
        [id, thread, actor.user],
      );
      if (!added.rowCount) invalid('Use a new call identifier.');
      await db.query(
        `INSERT INTO public.voice_participant(call_id,user_id,session_id,state,lease_at)
        VALUES($1,$2,$3,'joined',clock_timestamp())`,
        [id, actor.user, actor.session],
      );
      const room: Room = {
        id,
        conversation_id: thread,
        caller_id: actor.user,
        kind: conversation.kind,
        ended_at: null,
      };
      const peer =
        conversation.direct_low === actor.user
          ? conversation.direct_high
          : conversation.direct_low;
      await this.invite(db, room, actor.user, peer ? [peer] : targets);
      await touchThread(db, thread);
      await this.announce(db, id);
      return { id };
    });
  }

  private async own(db: PoolClient, room: Room, actor: Actor) {
    return (
      await db.query<Participant>(
        'SELECT user_id,session_id,state,epoch FROM public.voice_participant WHERE call_id=$1 AND user_id=$2',
        [room.id, actor.user],
      )
    ).rows[0];
  }

  private async join(db: PoolClient, actor: Actor, room: Room) {
    if (room.ended_at) missing();
    const own = await this.own(db, room, actor);
    if (own?.state === 'joined') {
      if (own.session_id !== actor.session)
        throw limit('This account joined on another device.');
      return;
    }
    if (room.kind === 'direct' && own?.state !== 'invited')
      restricted('A direct call requires an active invitation.');
    if (
      own?.state === 'invited' &&
      !(
        await db.query(
          `SELECT 1 FROM public.voice_participant p
      JOIN public.chat_conversation c ON c.id=$3 LEFT JOIN public.chat_preferences pref ON pref.user_id=p.user_id
      WHERE p.call_id=$1 AND p.user_id=$2 AND p.updated_at>now()-interval '35 seconds'
        AND (COALESCE(pref.calling,'everyone')='everyone' OR c.kind='direct' AND pref.calling='directs')`,
          [room.id, actor.user, room.conversation_id],
        )
      ).rowCount
    )
      restricted('This invitation is no longer available.');
    const capacity = (
      await db.query<{ total: number; blocked: boolean }>(
        `SELECT count(*)::int AS total,
      COALESCE(bool_or(state='joined' AND NOT public.community_member_visible($2,user_id)),false) AS blocked FROM public.voice_participant
      WHERE call_id=$1 AND user_id<>$2 AND (state='joined' OR state='invited' AND updated_at>now()-interval '35 seconds')`,
        [room.id, actor.user],
      )
    ).rows[0]!;
    if (capacity.blocked) restricted('You cannot join this call.');
    if (
      capacity.total >= maximumCallMembers ||
      (await this.busy(db, actor.user, room.id))
    )
      throw limit('This call is full or you are already in another call.');
    await db.query(
      `INSERT INTO public.voice_participant(call_id,user_id,session_id,state,lease_at) VALUES($1,$2,$3,'joined',clock_timestamp())
      ON CONFLICT(call_id,user_id) DO UPDATE SET session_id=excluded.session_id,state='joined',lease_at=excluded.lease_at,
      epoch=gen_random_uuid(),media_at=NULL,updated_at=clock_timestamp()`,
      [room.id, actor.user, actor.session],
    );
    await this.announce(db, room.id);
  }

  async action(
    actor: Actor,
    id: string,
    action:
      | 'join'
      | 'decline'
      | 'leave'
      | 'restart'
      | 'connected'
      | 'fail'
      | 'invite',
    targets: string[],
  ) {
    return this.change(async (db) => {
      const room = await this.room(db, actor.user, id);
      if (action === 'join') await this.join(db, actor, room);
      else {
        const own = await this.own(db, room, actor);
        if (!own) missing();
        if (room.ended_at) return { id };
        if (action === 'decline' && own.state === 'invited') {
          await db.query(
            "UPDATE public.voice_participant SET state='declined',updated_at=clock_timestamp() WHERE call_id=$1 AND user_id=$2",
            [id, actor.user],
          );
          if (room.kind === 'direct') await this.end(db, room, 'declined');
        } else {
          if (own.state !== 'joined' || own.session_id !== actor.session)
            restricted('Join from this device first.');
          switch (action) {
            case 'invite':
              if (room.kind === 'direct') restricted('This is a direct call.');
              await this.invite(db, room, actor.user, targets);
              break;
            case 'restart':
              await db.query(
                'UPDATE public.voice_participant SET epoch=gen_random_uuid(),media_at=NULL,lease_at=clock_timestamp() WHERE call_id=$1 AND user_id=$2',
                [id, actor.user],
              );
              break;
            case 'connected':
              await db.query(
                'UPDATE public.voice_participant SET media_at=COALESCE(media_at,clock_timestamp()) WHERE call_id=$1 AND user_id=$2',
                [id, actor.user],
              );
              await db.query(
                `UPDATE public.voice_call SET connected_at=clock_timestamp() WHERE id=$1 AND connected_at IS NULL
                AND (SELECT count(*) FROM public.voice_participant WHERE call_id=$1 AND state='joined' AND media_at IS NOT NULL)>=2`,
                [id],
              );
              break;
            case 'leave':
            case 'fail': {
              await db.query(
                "UPDATE public.voice_participant SET state='left',updated_at=clock_timestamp() WHERE call_id=$1 AND user_id=$2",
                [id, actor.user],
              );
              const remaining = await db.query(
                "SELECT 1 FROM public.voice_participant WHERE call_id=$1 AND state='joined' LIMIT 1",
                [id],
              );
              if (room.kind === 'direct' || !remaining.rowCount)
                await this.end(db, room, action === 'fail' ? 'failed' : null);
              break;
            }
            default:
              invalid();
          }
        }
        await this.announce(db, id);
      }
      return { id };
    });
  }

  private async end(db: PoolClient, room: Room, reason: string | null) {
    const { rows } = await db.query<{ reason: string; seconds: number }>(
      `UPDATE public.voice_call SET ended_at=clock_timestamp(),
      end_reason=COALESCE($2,CASE WHEN connected_at IS NULL THEN 'canceled' ELSE 'ended' END) WHERE id=$1 AND ended_at IS NULL
      RETURNING end_reason AS reason, COALESCE(floor(extract(epoch FROM (ended_at-connected_at)))::int,0) AS seconds`,
      [room.id, reason],
    );
    if (!rows[0]) return;
    const missed = (
      await db.query<{ user_id: string; invited_by: string }>(
        `UPDATE public.voice_participant SET state='missed',updated_at=clock_timestamp()
      WHERE call_id=$1 AND state='invited' RETURNING user_id,invited_by`,
        [room.id],
      )
    ).rows;
    for (const target of missed)
      await this.missed(db, room.id, room.conversation_id, target);
    await db.query(
      "UPDATE public.voice_participant SET state='left',updated_at=clock_timestamp() WHERE call_id=$1 AND state='joined'",
      [room.id],
    );
    const { seconds } = rows[0];
    const duration =
      seconds > 0
        ? ` · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
        : '';
    await appendEvent(
      db,
      room.conversation_id,
      `Audio call · ${rows[0].reason}${duration}`,
    );
    await this.announce(db, room.id);
  }

  private async missed(
    db: PoolClient,
    id: string,
    thread: string,
    target: { user_id: string; invited_by: string | null },
  ) {
    if (target.invited_by)
      await notifyChat(
        db,
        target.user_id,
        target.invited_by,
        thread,
        'missed_call',
        `missed-call:${id}`,
      );
  }

  async signal(actor: Actor, id: string, operation: string, value: CallSignal) {
    return this.change(async (db) => {
      const room = await this.room(db, actor.user, id);
      if (room.ended_at) missing();
      const permitted = await db.query(
        `SELECT 1 FROM public.voice_participant p JOIN public.voice_participant target ON target.call_id=p.call_id AND target.user_id=$4
        JOIN public.chat_conversation c ON c.id=$7
        WHERE p.call_id=$1 AND p.user_id=$2 AND p.session_id=$3 AND p.state='joined' AND target.state='joined'
        AND p.epoch=$5 AND target.epoch=$6 AND p.lease_at>now()-interval '35 seconds' AND target.lease_at>now()-interval '35 seconds'
        AND ${memberSession} AND EXISTS(SELECT 1 FROM public.app_session s WHERE s.id=target.session_id AND s.user_id=target.user_id AND s.revoked_at IS NULL AND s.expires_at>now())
        AND public.voice_member_eligible(target.user_id,c) AND public.community_member_visible(p.user_id,target.user_id)`,
        [
          id,
          actor.user,
          actor.session,
          value.to,
          value.fromEpoch,
          value.toEpoch,
          room.conversation_id,
        ],
      );
      if (!permitted.rowCount) missing();
      const added = await db.query(
        `INSERT INTO public.voice_signal(call_id,sender,recipient,from_epoch,to_epoch,operation,kind,payload)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(call_id,sender,operation) DO NOTHING`,
        [
          id,
          actor.user,
          value.to,
          value.fromEpoch,
          value.toEpoch,
          operation,
          value.kind,
          JSON.stringify(value.payload),
        ],
      );
      if (added.rowCount)
        await db.query("SELECT pg_notify('community_inbox',$1)", [value.to]);
      return { ok: true };
    });
  }

  async heartbeat(actor: Actor) {
    await this.pool.query(
      `UPDATE public.voice_participant p SET lease_at=clock_timestamp() FROM public.voice_call v,public.chat_conversation c
      WHERE p.user_id=$1 AND p.session_id=$2 AND p.state='joined' AND p.call_id=v.id AND v.ended_at IS NULL AND c.id=v.conversation_id
      AND public.voice_member_eligible(p.user_id,c) AND ${memberSession}`,
      [actor.user, actor.session],
    );
  }

  async snapshot(actor: Actor, known: string | null, cursor: string) {
    const { rows } = await this.pool.query<{
      id: string;
      state: string;
      version: string;
      sessionId: string | null;
      endedAt: Date | null;
    }>(
      `SELECT v.id,c.id AS "conversationId",c.kind,
      c.title,v.caller_id AS "callerId",v.created_at AS "createdAt",v.connected_at AS "connectedAt",v.ended_at AS "endedAt",v.end_reason AS "endReason",
      p.state,p.epoch,p.session_id AS "sessionId",v.version::text,CASE WHEN caller.user_id IS NOT NULL THEN ${identity('caller', 'av')} END AS caller
      FROM public.voice_participant p JOIN public.voice_call v ON v.id=p.call_id JOIN public.chat_conversation c ON c.id=v.conversation_id
      LEFT JOIN public.user_profile caller ON caller.user_id=v.caller_id LEFT JOIN public.user_avatar av ON av.user_id=caller.user_id
      WHERE p.user_id=$1 AND public.voice_member_eligible($1,c) AND (
        v.ended_at IS NULL AND (p.state='joined' AND p.session_id=$3 AND ${memberSession} OR p.state='invited' AND p.updated_at>now()-interval '35 seconds'
          AND public.community_member_visible($1,p.invited_by) AND (SELECT COALESCE((SELECT calling FROM public.chat_preferences WHERE user_id=$1),'everyone')) IN ('everyone',CASE WHEN c.kind='direct' THEN 'directs' ELSE 'everyone' END))
        OR v.id=$2 AND (p.session_id=$3 OR p.state IN ('declined','busy','missed')))
      ORDER BY CASE WHEN p.state='joined' THEN 0 WHEN p.state='invited' THEN 1 ELSE 2 END,v.created_at DESC LIMIT 1`,
      [actor.user, known, actor.session],
    );
    const current = rows[0];
    if (!current)
      return { revision: 'empty', call: null, peers: [], signals: [] };
    const { sessionId, ...call } = current;
    const joined =
      call.state === 'joined' && !call.endedAt && sessionId === actor.session;
    const peers = await this.pool.query(
      `SELECT p.user_id AS id,p.epoch,p.state,CASE WHEN u.user_id IS NOT NULL THEN ${identity('u', 'a')} END AS identity
      FROM public.voice_participant p JOIN public.voice_call v ON v.id=p.call_id JOIN public.chat_conversation c ON c.id=v.conversation_id
      LEFT JOIN public.user_profile u ON u.user_id=p.user_id LEFT JOIN public.user_avatar a ON a.user_id=u.user_id
      WHERE p.call_id=$2 AND p.user_id<>$1 AND public.voice_member_eligible($1,c) AND public.voice_member_eligible(p.user_id,c)
        AND public.community_member_visible($1,p.user_id) AND (p.state<>'joined' OR ${memberSession} AND p.lease_at>now()-interval '35 seconds')
      ORDER BY p.user_id`,
      [actor.user, call.id],
    );
    const signals = joined
      ? (
          await this.pool.query<{ seq: string }>(
            `SELECT s.seq::text,s.sender,s.from_epoch AS "fromEpoch",s.to_epoch AS "toEpoch",s.kind,s.payload
      FROM public.voice_signal s JOIN public.voice_participant p ON p.call_id=s.call_id AND p.user_id=s.sender
      JOIN public.voice_participant r ON r.call_id=s.call_id AND r.user_id=s.recipient
      JOIN public.voice_call v ON v.id=s.call_id JOIN public.chat_conversation c ON c.id=v.conversation_id
      WHERE s.recipient=$1 AND s.call_id=$2 AND s.seq>$3 AND p.state='joined' AND r.state='joined' AND v.ended_at IS NULL
      AND p.epoch=s.from_epoch AND r.epoch=s.to_epoch AND r.session_id=$4 AND ${memberSession}
      AND public.voice_member_eligible($1,c) AND public.voice_member_eligible(s.sender,c) AND public.community_member_visible($1,s.sender)
      ORDER BY s.seq LIMIT 80`,
            [actor.user, call.id, cursor, actor.session],
          )
        ).rows
      : [];
    const revision = createHash('sha256')
      .update(
        JSON.stringify([
          call.id,
          call.state,
          call.version,
          peers.rows,
          signals.at(-1)?.seq,
        ]),
      )
      .digest('hex')
      .slice(0, 32);
    return { revision, call, peers: peers.rows, signals };
  }

  async history(viewer: string, thread: string, cursor: string | null) {
    if (
      !(
        await this.pool.query(
          'SELECT 1 FROM public.chat_conversation c WHERE c.id=$2 AND public.voice_member_eligible($1,c)',
          [viewer, thread],
        )
      ).rowCount
    )
      missing();
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT v.id,v.caller_id AS "callerId",v.created_at AS "createdAt",v.connected_at AS "connectedAt",
      v.ended_at AS "endedAt",v.end_reason AS "endReason",p.state,
      COALESCE(floor(extract(epoch FROM (v.ended_at-v.connected_at)))::int,0) AS duration,
      CASE WHEN up.user_id IS NOT NULL THEN ${identity('up', 'av')} END AS caller
      FROM public.voice_call v JOIN public.chat_conversation c ON c.id=v.conversation_id
      LEFT JOIN public.voice_participant p ON p.call_id=v.id AND p.user_id=$1
      LEFT JOIN public.user_profile up ON up.user_id=v.caller_id LEFT JOIN public.user_avatar av ON av.user_id=up.user_id
      WHERE v.conversation_id=$2 AND public.voice_member_eligible($1,c) AND (v.caller_id IS NULL OR public.community_member_visible($1,v.caller_id))
      AND EXISTS(SELECT 1 FROM public.chat_member m WHERE m.conversation_id=c.id AND m.user_id=$1 AND (m.first_seq=1 OR p.user_id IS NOT NULL))
      AND ($3::uuid IS NULL OR (v.created_at,v.id)<((SELECT created_at FROM public.voice_call WHERE id=$3 AND conversation_id=$2),$3))
      ORDER BY v.created_at DESC,v.id DESC LIMIT 25`,
      [viewer, thread, cursor],
    );
    return {
      items: rows.slice(0, 24),
      next: rows.length > 24 ? rows[23]!.id : null,
    };
  }

  async maintain() {
    await this.change(async (db) => {
      const expired = (
        await db.query<{
          call_id: string;
          user_id: string;
          invited_by: string | null;
          conversation_id: string;
          state: string;
        }>(`UPDATE public.voice_participant p SET
        state=CASE WHEN p.state='invited' AND public.voice_member_eligible(p.user_id,c) AND public.community_member_visible(p.user_id,p.invited_by) THEN 'missed' ELSE 'revoked' END,updated_at=clock_timestamp()
        FROM public.voice_call v, public.chat_conversation c WHERE p.call_id=v.id AND v.conversation_id=c.id AND v.ended_at IS NULL
        AND (p.state='invited' AND (p.updated_at<now()-interval '35 seconds' OR NOT public.voice_member_eligible(p.user_id,c) OR NOT public.community_member_visible(p.user_id,p.invited_by))
        OR p.state='joined' AND (p.lease_at<now()-interval '35 seconds' OR NOT ${memberSession} OR NOT public.voice_member_eligible(p.user_id,c)
          OR EXISTS(SELECT 1 FROM public.voice_participant other WHERE other.call_id=v.id AND other.state='joined' AND other.user_id<>p.user_id
          AND NOT public.community_member_visible(p.user_id,other.user_id))))
        RETURNING p.call_id,p.user_id,p.invited_by,c.id AS conversation_id,p.state`)
      ).rows;
      for (const member of expired)
        if (member.state === 'missed')
          await this.missed(db, member.call_id, member.conversation_id, member);
      for (const id of new Set(expired.map((p) => p.call_id)))
        await this.announce(db, id);
      const closed = (
        await db.query<
          Room & { reason: string }
        >(`SELECT v.*,c.kind,CASE WHEN v.connected_at IS NOT NULL THEN 'ended'
        WHEN EXISTS(SELECT 1 FROM public.voice_participant p WHERE p.call_id=v.id AND p.state='missed') THEN 'missed' ELSE 'failed' END AS reason
        FROM public.voice_call v JOIN public.chat_conversation c ON c.id=v.conversation_id WHERE v.ended_at IS NULL AND (
          NOT EXISTS(SELECT 1 FROM public.voice_participant p WHERE p.call_id=v.id AND p.state='joined')
          OR c.kind='direct' AND NOT EXISTS(SELECT 1 FROM public.voice_participant p WHERE p.call_id=v.id AND p.user_id<>v.caller_id AND p.state IN ('joined','invited'))
          OR v.connected_at IS NULL AND v.created_at<now()-interval '90 seconds'
          OR v.created_at<now()-interval '2 hours') LIMIT 100`)
      ).rows;
      for (const room of closed) await this.end(db, room, room.reason);
      await db.query(
        "DELETE FROM public.voice_signal WHERE created_at<now()-interval '90 seconds'",
      );
    });
  }
}
