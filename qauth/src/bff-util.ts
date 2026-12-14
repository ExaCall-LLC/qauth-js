// Small helpers shared by the BFF kit (bff.ts, bff-forward.ts). Not part of the public API, except safeReturnTo.

/** A URL-safe random string of `bytes` random bytes. */
export function randomToken(bytes = 32): string {
  const b = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(b);
  return b64url(b);
}

export function b64url(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

export async function sha256Hex(s: string): Promise<string> {
  return Array.from(await sha256(s), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compare two strings without stopping at the first difference. */
export function sameString(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ (y[i % (y.length || 1)] ?? 0);
  return d === 0;
}

export function parseCookies(header: string | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    let v = part.slice(i + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
    if (!out.has(k)) out.set(k, v); // the first one wins
  }
  return out;
}

export interface CookieSpec {
  name: string;
  path: string;
  secure: boolean;
  sameSite: "Lax" | "Strict";
}

export function setCookie(c: CookieSpec, value: string, maxAgeSeconds: number): string {
  return `${c.name}=${value}; Path=${c.path}; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}; HttpOnly; SameSite=${c.sameSite}${c.secure ? "; Secure" : ""}`;
}

export function clearCookie(c: CookieSpec): string {
  return `${c.name}=; Path=${c.path}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=${c.sameSite}${c.secure ? "; Secure" : ""}`;
}

export function checkCookieSpec(c: CookieSpec, what: string): void {
  if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(c.name)) throw new Error(`${what}: the cookie name is not valid`);
  if (!/^\/[A-Za-z0-9/._~-]*$/.test(c.path)) throw new Error(`${what}: the cookie path is not valid`);
  if (c.name.startsWith("__Host-") && (!c.secure || c.path !== "/")) {
    throw new Error(`${what}: a __Host- cookie must be Secure with path "/"`);
  }
  if (c.name.startsWith("__Secure-") && !c.secure) throw new Error(`${what}: a __Secure- cookie must be Secure`);
}

export function jsonResponse(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
}

/** The same envelope qAuth and qauthProxy answer with. */
export function errorJson(status: number, code: string, message: string, extra: Record<string, string> = {}): Response {
  return jsonResponse(status, { success: false, status, message: code, error: { code, message } }, extra);
}

/** The request body, at most `max` bytes; "too-large" when it is longer (the rest is never read). */
export async function readCapped(req: Request, max: number): Promise<Uint8Array | "too-large"> {
  const len = req.headers.get("content-length");
  if (len !== null && /^\d+$/.test(len) && Number(len) > max) return "too-large";
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return "too-large";
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/**
 * A "return to" address that is safe to redirect to: a path on this same
 * site ("/reports?x=1#top"). Anything else (another site, "//host", "/\\host",
 * a scheme, control characters, a path that normalizes to "//...") gives
 * `fallback`, so the sign-in can never become an open redirect.
 */
export function safeReturnTo(value: unknown, fallback = "/"): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f\\]/.test(value)) return fallback;
  let u: URL;
  try {
    u = new URL(value, "https://same-site.invalid");
  } catch {
    return fallback;
  }
  if (u.origin !== "https://same-site.invalid") return fallback;
  const out = u.pathname + u.search + u.hash;
  if (!out.startsWith("/") || out.startsWith("//")) return fallback;
  return out;
}

/** Run `fn` after every earlier call with the same key finished (in this process). */
export class KeyedQueue {
  private readonly tails = new Map<string, Promise<unknown>>();
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return next;
  }
}
