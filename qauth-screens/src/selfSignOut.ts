/**
 * The person's own sign-out on this browser, so that the window about the ended
 * session does not say "from another device". Kept a short while, and told to
 * the other tabs (they share the session).
 */
export type SignOutMark = "all" | "current" | { session: string };

const FRESH_MS = 2 * 60_000;
const DEFAULT_SCOPE = "/qauth"; // the default basePath
let last: { mark: SignOutMark; at: number; scope: string } | null = null;

let channel: BroadcastChannel | null | undefined;
function tabs(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("qauth-screens:signed-out");
  if (channel) {
    channel.onmessage = (e) => (last = e.data as typeof last);
    (channel as unknown as { unref?: () => void }).unref?.(); // Node: never holds the process
  }
  return channel;
}
const keep = (next: typeof last) => {
  last = next;
  tabs()?.postMessage(next);
};

/** Runs a sign-out the person asked for; marked before it is sent (the session's stream can be faster than the answer). */
export async function bySelf<T>(mark: SignOutMark | null, run: () => Promise<T>, scope = DEFAULT_SCOPE): Promise<T> {
  if (!mark) return run();
  keep({ mark, at: Date.now(), scope });
  try {
    return await run();
  } catch (e) {
    keep(null);
    throw e;
  }
}

/**
 * Whether the person ended this session themselves just now ("everywhere", or
 * "here"); null = not that we know. since: when the asking watcher began to
 * watch this session (a sign-out made before it was of an earlier one). scope:
 * the app watched (`signOutScope`, else `basePath`); another's sign-out is not it.
 */
export function signedOutByYou(sessionId?: string, since = 0, scope = DEFAULT_SCOPE): "everywhere" | "here" | null {
  tabs(); // listen from the first question on
  if (!last || last.scope !== scope || last.at < since || Date.now() - last.at > FRESH_MS) return null;
  if (last.mark === "all") return "everywhere";
  return last.mark === "current" || last.mark.session === sessionId ? "here" : null;
}
