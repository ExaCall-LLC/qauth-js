/**
 * Where the BFF keeps its server-side state: sessions (with the person's
 * tokens), sign-in attempts in flight, and the ids of back-channel logout
 * tokens already used. Three calls and a lifetime: plug in Redis, a database
 * or anything with expiry.
 *
 *   // Redis (ioredis)
 *   const store: SessionStore = {
 *     get: (k) => redis.get(k).then((v) => v ?? undefined),
 *     set: async (k, v, ttl) => { await redis.set(k, v, "EX", Math.max(1, Math.ceil(ttl))); },
 *     delete: async (k) => { await redis.del(k); },
 *   };
 *
 * Values are strings (JSON); keys are opaque (session ids are hashed in them).
 * The values hold access and refresh tokens: keep the store private to your
 * backend, and encrypt it at rest where your platform can.
 */
export interface SessionStore {
  /**
   * The value, or undefined when there is none or it expired. When it fails it
   * must reject, never resolve undefined, and it must read from the primary,
   * not from a replica that may lag: sign-out reads a record again to tell
   * whether a delete that failed was applied.
   */
  get(key: string): Promise<string | undefined> | string | undefined;
  /** Save the value; it disappears after `ttlSeconds`. */
  set(key: string, value: string, ttlSeconds: number): Promise<void> | void;
  delete(key: string): Promise<void> | void;
  /**
   * Optional: the value and its deletion in one step (Redis GETDEL, SQL
   * DELETE ... RETURNING), so of two callers only one gets it. The BFF takes a
   * sign-in attempt with it when its callback is loaded, so that the code is
   * sent once. Without it the BFF reads and deletes under `lock`; with neither,
   * only within one process, and two instances can still both send the code when
   * the callback is loaded twice at once.
   */
  take?(key: string): Promise<string | undefined> | string | undefined;
  /**
   * Optional, for several instances: hold a lock on `key` (at most
   * `ttlSeconds`) and resolve to its release. The BFF refreshes a session's
   * tokens under it, so two instances never spend the same (rotating)
   * refresh token. Without it, refreshes are single-flight within one process only
   * (use sticky sessions, or implement it, e.g. SET key NX PX).
   */
  lock?(key: string, ttlSeconds: number): Promise<() => Promise<void> | void>;
}

/**
 * An in-process store for development and tests ONLY: everything is lost on
 * restart and nothing is shared between instances, so a deployment with more
 * than one process (or any restart) signs everyone out. It is not safe for
 * production use: give `createBff` a real store.
 */
export class MemorySessionStore implements SessionStore {
  private readonly m = new Map<string, { v: string; exp: number }>();
  private readonly now: () => number;
  private readonly maxEntries: number;
  /** @param o.now the clock in ms (tests); o.maxEntries oldest entries are dropped past this (default 100000) */
  constructor(o: { now?: () => number; maxEntries?: number } = {}) {
    this.now = o.now ?? Date.now;
    this.maxEntries = o.maxEntries ?? 100_000;
  }
  get(key: string): string | undefined {
    const e = this.m.get(key);
    if (!e) return undefined;
    if (e.exp <= this.now()) {
      this.m.delete(key);
      return undefined;
    }
    return e.v;
  }
  set(key: string, value: string, ttlSeconds: number): void {
    this.m.delete(key);
    this.m.set(key, { v: value, exp: this.now() + ttlSeconds * 1000 });
    if (this.m.size > this.maxEntries) {
      // expired first, then sign-in attempts ("f:", anyone can start one), then the oldest
      for (const [k, e] of this.m) if (e.exp <= this.now()) this.m.delete(k);
      for (const k of this.m.keys()) {
        if (this.m.size <= this.maxEntries) break;
        if (k.startsWith("f:")) this.m.delete(k);
      }
      for (const k of this.m.keys()) {
        if (this.m.size <= this.maxEntries) break;
        this.m.delete(k);
      }
    }
  }
  delete(key: string): void {
    this.m.delete(key);
  }
  take(key: string): string | undefined {
    const v = this.get(key);
    this.m.delete(key);
    return v;
  }
  /** Entries held (tests). */
  get size(): number {
    return this.m.size;
  }
}
