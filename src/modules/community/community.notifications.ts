import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Pool, PoolClient } from 'pg';
import { identity } from './community.shared.js';
import { page, pageSize } from './community.feed.js';

// The socket only wakes waiting readers. PostgreSQL rows are the replay source.
export class CommunityNotifications {
  private connection: PoolClient | undefined;
  private connecting = false;
  private stopped = false;
  private retry: NodeJS.Timeout | undefined;
  private readonly pending = new Map<
    string,
    { viewer: string; wake: () => void }
  >();

  constructor(
    private readonly pool: Pool,
    private readonly listenerPool: Pool = pool,
  ) {}

  start() {
    if (this.stopped || this.connecting || this.connection) return;
    this.connecting = true;
    void this.connect();
  }

  private async connect() {
    let client: PoolClient | undefined;
    try {
      client = await this.listenerPool.connect();
      if (this.stopped) {
        client.release();
        return;
      }
      const release = () => {
        if (this.connection !== client) return;
        this.connection = undefined;
        client?.release(true);
        this.reconnect();
      };
      client.on('error', release);
      client.on('notification', (event) => {
        if (event.payload) this.wake(event.payload);
      });
      await client.query('LISTEN community_inbox');
      if (this.stopped) {
        client.release(true);
        return;
      }
      this.connection = client;
    } catch {
      client?.release(true);
      this.reconnect();
    } finally {
      this.connecting = false;
    }
  }

  private reconnect() {
    if (this.stopped || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.start();
    }, 3000);
    this.retry.unref();
  }

  close() {
    this.stopped = true;
    clearTimeout(this.retry);
    this.connection?.release(true);
    this.connection = undefined;
    for (const waiter of this.pending.values()) waiter.wake();
  }

  wake(viewer: string) {
    for (const waiter of this.pending.values())
      if (waiter.viewer === viewer || viewer === '*') waiter.wake();
  }

  async inbox(viewer: string, before: string | null) {
    const result = await this.pool.query<{
      items: { id: string }[];
      unread: number;
      revision: string;
      visibility: string;
    }>(
      `WITH allowed AS MATERIALIZED (
      SELECT n.* FROM public.community_notification n LEFT JOIN public.community_entry e ON e.id=n.entry_id
      WHERE n.recipient_id=$1 AND public.community_member_visible($1,n.actor_id)
      AND (n.entry_id IS NULL OR public.community_entry_visible($1,e))
      AND n.kind<>'direct_message'
      AND (n.conversation_id IS NULL OR EXISTS (
        SELECT 1 FROM public.chat_conversation c JOIN public.chat_member cm ON cm.conversation_id=c.id
        WHERE c.id=n.conversation_id AND cm.user_id=$1 AND
          (public.chat_thread_visible($1,c) OR c.closed_at IS NULL AND cm.state='invited'
            AND public.community_member_visible($1,cm.invited_by))))
    ), slice AS (
      SELECT n.id,n.kind,n.events,n.entry_id AS "entryId",n.conversation_id AS "conversationId",n.updated_at AS "updatedAt",n.read_at IS NOT NULL AS read,
      ${identity('p', 'a')} AS actor,
      (SELECT jsonb_build_object('id',m.id,'width',m.width,'height',m.height)
       FROM public.community_media m WHERE m.entry_id=n.entry_id AND m.ready
       ORDER BY m.position LIMIT 1) AS preview
      FROM allowed n JOIN public.user_profile p ON p.user_id=n.actor_id
      LEFT JOIN public.user_avatar a ON a.user_id=n.actor_id
      WHERE ($2::uuid IS NULL OR (n.updated_at,n.id)<((SELECT updated_at FROM public.community_notification WHERE recipient_id=$1 AND id=$2),$2))
      ORDER BY n.updated_at DESC,n.id DESC LIMIT ${pageSize + 1}
    ) SELECT COALESCE((SELECT jsonb_agg(to_jsonb(slice) ORDER BY "updatedAt" DESC,id DESC) FROM slice),'[]') AS items,
      (SELECT count(*)::int FROM allowed WHERE read_at IS NULL) AS unread,
      (SELECT revision::text FROM public.community_visibility_revision WHERE singleton) AS visibility,
      (SELECT md5(concat(count(*),':',count(*) FILTER(WHERE read_at IS NULL),':',max(updated_at),':',max(read_at),':',
        (SELECT revision FROM public.community_visibility_revision WHERE singleton))) FROM allowed) AS revision`,
      [viewer, before],
    );
    const row = result.rows[0]!;
    return {
      ...page(row.items),
      unread: row.unread,
      revision: row.revision,
      visibility: row.visibility,
    };
  }

  async sync(viewer: string, revision: string, signal: AbortSignal) {
    return this.waitForChange(viewer, revision, signal, () =>
      this.inbox(viewer, null),
    );
  }

  async waitForChange<T extends { revision: string }>(
    viewer: string,
    revision: string,
    signal: AbortSignal,
    snapshot: () => Promise<T>,
    timeout = 15_000,
  ) {
    const initial = await snapshot();
    if (
      initial.revision !== revision ||
      signal.aborted ||
      this.stopped ||
      this.pending.size >= 200 ||
      [...this.pending.values()].filter((v) => v.viewer === viewer).length >= 4
    )
      return initial;
    const id = randomUUID();
    const wake = new AbortController();
    this.pending.set(id, { viewer, wake: () => wake.abort() });
    try {
      const safety = await snapshot();
      if (safety.revision !== revision) return safety;
      await delay(timeout, undefined, {
        signal: AbortSignal.any([signal, wake.signal]),
      }).catch(() => {});
      return signal.aborted || this.stopped ? safety : snapshot();
    } finally {
      this.pending.delete(id);
    }
  }

  async read(viewer: string, id: string | null) {
    await this.pool.query(
      `UPDATE public.community_notification SET read_at=clock_timestamp()
      WHERE recipient_id=$1 AND read_at IS NULL AND ($2::uuid IS NULL OR id=$2)`,
      [viewer, id],
    );
    return { ok: true };
  }
}
