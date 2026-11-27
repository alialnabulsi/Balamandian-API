type Connection = { user: string; touched: number; expires: number };
type Typing = { user: string; until: number };

export class MessagingPresence {
  private readonly connections = new Map<string, Connection>();
  private readonly last = new Map<string, number>();
  private readonly typers = new Map<string, Typing>();

  constructor(private readonly clock: () => number = Date.now) {}

  heartbeat(session: string, user: string, expires: Date, visible = true) {
    const now = this.clock();
    if (!visible) {
      this.connections.delete(session);
      return;
    }
    if (this.connections.size >= 4000) {
      for (const [key, value] of this.connections)
        if (value.expires <= now || now - value.touched >= 28_000)
          this.connections.delete(key);
    }
    if (this.connections.size < 4000 || this.connections.has(session))
      this.connections.set(session, {
        user,
        touched: now,
        expires: expires.getTime(),
      });
    if (this.last.size >= 4000 && !this.last.has(user))
      this.last.delete(this.last.keys().next().value!);
    this.last.delete(user);
    this.last.set(user, now);
  }

  status(user: string) {
    const now = this.clock();
    const online = [...this.connections.values()].some(
      (c) => c.user === user && c.expires > now && now - c.touched < 28_000,
    );
    const seen = this.last.get(user);
    return {
      online,
      lastSeen:
        seen !== undefined && now - seen <= 3_600_000
          ? new Date(Math.floor(seen / 60_000) * 60_000).toISOString()
          : null,
    };
  }

  typing(session: string, thread: string, user: string, active: boolean) {
    const key = `${thread}:${session}`;
    if (!active) return this.typers.delete(key);
    const now = this.clock();
    const previous = this.typers.get(key);
    if (this.typers.size >= 1200) {
      for (const [id, event] of this.typers)
        if (event.until <= now) this.typers.delete(id);
    }
    if (this.typers.size < 1200 || previous)
      this.typers.set(key, { user, until: now + 6500 });
    return !previous || previous.until <= now;
  }

  typingUsers(thread: string, allowed: Set<string>) {
    const now = this.clock();
    return [
      ...new Set(
        [...this.typers]
          .filter(
            ([key, value]) =>
              key.startsWith(`${thread}:`) &&
              value.until > now &&
              allowed.has(value.user),
          )
          .map(([, value]) => value.user),
      ),
    ].sort();
  }
}
