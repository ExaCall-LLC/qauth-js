/**
 * The backend-for-frontend kit: sign people in, keep their tokens on YOUR
 * server, give the browser one HttpOnly session cookie, and forward the
 * page's calls to your product APIs with the person's access token.
 *
 *   const bff = createBff({
 *     issuer: "https://acme.qapps.dev", clientId: "web-client-id",
 *     redirectUri: "https://portal.example.com/auth/callback",
 *     store,                                                // Redis, a database, ... (MemorySessionStore is dev only)
 *   });
 *   // GET /auth/login  -> bff.login        GET /auth/callback -> bff.callback
 *   // POST /auth/logout -> bff.logout      GET /auth/me       -> bff.me
 *   // POST /auth/backchannel-logout -> bff.backChannelLogout
 *   // /api/qphone/...   -> bff.forwarder({ mount: "/api", upstreams: { qphone: {...} } })
 *
 * Rules: PKCE (S256), state and nonce on every sign-in; the ID token is
 * verified (signature, issuer, audience, expiry, nonce) before a session
 * exists; a NEW session id at every sign-in (no session fixation); tokens
 * never reach the browser (only the ID token, as the logout hint); "returnTo" is a same-site path only; idle and
 * absolute lifetimes; refresh is single-flight per session and keeps the
 * rotated refresh token. See docs/backend-for-frontend.md.
 */
import { QAuthError, TokenErrorCode } from "./errors.js";
import { Verifier, secureUrl } from "./verify.js";
import { MemorySessionStore, type SessionStore } from "./bff-store.js";
import { createForwarder, type ForwardOptions } from "./bff-forward.js";
import {
  KeyedQueue, b64url, checkCookieSpec, clearCookie, errorJson, jsonResponse, parseCookies, randomToken, readCapped,
  safeReturnTo, sameString, setCookie, sha256, sha256Hex, type CookieSpec,
} from "./bff-util.js";

export { safeReturnTo } from "./bff-util.js";

/** How long a callback's marks are kept (s), and how long a second load of it waits for the first (ms). */
const CALLBACK_KEEP = 60;
const CALLBACK_WAIT_MS = 5_000;
const refused = (error: string) => `qAuth did not sign you in (${error.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40)}).`;
/** Lifetime of the lock around a back-channel logout token id: longer than the worst case of ending sessions, refresh-lock waits included. */
const LOGOUT_LOCK_SECONDS = 60;
/** At most this many sessions per qAuth session and per person; a newer sign-in past it ends the oldest. */
const INDEX_CAP = 50;
const LOGOUT_EVENT = "http://schemas.openid.net/event/backchannel-logout";
const AUTHORIZE_HINTS = new Set(["prompt", "login_hint", "max_age", "ui_locales", "acr_values"]);

export interface BffOptions {
  /** Your tenant's issuer, e.g. https://acme.qapps.dev */
  issuer: string;
  /** Your app's client id. */
  clientId: string;
  /**
   * @deprecated Ignored and never sent: an app people sign in to has no secret
   * (PKCE protects the sign-in), and qAuth refused to revoke the refresh token
   * at sign-out when one came with the call. Leave it out.
   */
  clientSecret?: string;
  /** The callback address registered for the app, absolute (https://, or http:// on localhost). Its origin is your site's. */
  redirectUri: string;
  /** Default "openid profile email offline_access" (offline_access gives the refresh token that keeps the session alive). */
  scope?: string;
  /** Where sessions live. Default: an in-process store for development only (a warning is logged in production). */
  store?: SessionStore;
  cookie?: {
    /** Default "__Host-session" (plain "session" when `secure` is false). */
    name?: string;
    /** Default "/". A __Host- cookie must use "/". */
    path?: string;
    /** Default true. false only for http://localhost development. */
    secure?: boolean;
    /** Default "Lax" (the sign-in comes back as a top-level GET). */
    sameSite?: "Lax" | "Strict";
  };
  /** The short-lived cookie that binds a sign-in to the browser that began it. Default "__Host-qauth-flow". */
  flowCookieName?: string;
  /** A session with no request for this long ends. Default 3600. */
  idleSeconds?: number;
  /** No session lasts longer than this, however active. Default 43200 (12 hours). */
  absoluteSeconds?: number;
  /** Refresh the access token when it ends within this many seconds. Default 60. */
  refreshBeforeSeconds?: number;
  /** Where people land when the sign-in names no (safe) returnTo, and after logout. A same-site path. Default "/". */
  defaultReturnTo?: string;
  /** A same-site path to redirect to when sign-in fails (it gets ?error=<code>). Default: a JSON error answer. */
  errorRedirect?: string;
  /** Registered post-logout address (absolute) for the end-session redirect. The end-session redirect carries it, with `client_id`, `id_token_hint` and `state`. */
  postLogoutRedirectUri?: string;
  /** The header a request that changes something must carry. Default "x-qauth-request" (value "1"). */
  csrfHeader?: string;
  /** Longest age of a back-channel logout token's iat, in seconds. Default 300. */
  backChannelMaxAgeSeconds?: number;
  /** Clock leeway in seconds for tokens. Default 60. */
  leewaySeconds?: number;
  /** Timeout of calls to the issuer, in ms. Default 10000. */
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** The clock (tests). */
  now?: () => Date;
}

/** The profile fields safe to show the page: never a token. */
export interface BffProfile {
  name?: string;
  givenName?: string;
  familyName?: string;
  email?: string;
  emailVerified?: boolean;
  picture?: string;
  locale?: string;
}

/**
 * The signed-in person, for your own server code. `accessToken` is not
 * enumerable: it never ends up in JSON.stringify(session) or a log of it.
 */
export interface BffSession {
  readonly subject: string;
  readonly issuer: string;
  /** The sign-in session's id at qAuth (from the ID token), when it names one. */
  readonly sessionId?: string;
  readonly profile: BffProfile;
  readonly createdAt: Date;
  /** When the session ends whatever happens (the absolute lifetime). */
  readonly expiresAt: Date;
  /** The person's access token (fresh when the session was read with refresh). Never send it to the browser. */
  readonly accessToken: string;
}

interface Rec {
  v: 1;
  sub: string;
  iss: string;
  sid?: string;
  profile: BffProfile;
  at: string;
  atExp: number;
  rt?: string;
  /** Kept only to be the end-session redirect's id_token_hint: it goes with the session. */
  idt?: string;
  created: number;
  absExp: number;
}

interface Flow {
  verifier: string;
  nonce: string;
  returnTo: string;
}

interface Disc {
  authorization_endpoint: string;
  token_endpoint: string;
  end_session_endpoint?: string;
  revocation_endpoint?: string;
}

export function createBff(o: BffOptions): Bff {
  return new Bff(o);
}

export class Bff {
  private readonly issuer: string;
  private readonly store: SessionStore;
  private readonly verifier: Verifier;
  private readonly f: typeof fetch;
  private readonly sessionCookie: CookieSpec;
  private readonly flowCookie: CookieSpec;
  private readonly csrf: string;
  private readonly scope: string;
  private readonly idle: number;
  private readonly absolute: number;
  private readonly skew: number;
  private readonly home: string;
  private readonly timeout: number;
  private readonly bcMaxAge: number;
  private readonly leeway: number;
  private readonly queue = new KeyedQueue();
  private readonly failedUntil = new Map<string, number>();
  private disc?: { at: number; d: Disc };

  constructor(private readonly o: BffOptions) {
    if (!o?.issuer || !secureUrl(o.issuer)) throw new Error("createBff: issuer must be an https:// address (http:// only for localhost)");
    if (!o.clientId) throw new Error("createBff: clientId is required");
    if (!o.redirectUri || !secureUrl(o.redirectUri)) throw new Error("createBff: redirectUri must be an absolute https:// address (http:// only for localhost)");
    this.issuer = o.issuer;
    this.f = o.fetch ?? globalThis.fetch.bind(globalThis);
    this.timeout = o.timeoutMs ?? 10_000;
    this.idle = o.idleSeconds ?? 3600;
    this.absolute = o.absoluteSeconds ?? 43_200;
    this.skew = o.refreshBeforeSeconds ?? 60;
    this.bcMaxAge = o.backChannelMaxAgeSeconds ?? 300;
    this.leeway = o.leewaySeconds ?? 60;
    if (!(this.idle > 0) || !(this.absolute > 0)) throw new Error("createBff: idleSeconds and absoluteSeconds must be positive");
    this.scope = o.scope ?? "openid profile email offline_access";
    if (!/(^|\s)openid(\s|$)/.test(this.scope)) throw new Error("createBff: scope must include openid");
    this.home = safeReturnTo(o.defaultReturnTo ?? "/", "");
    if (!this.home) throw new Error("createBff: defaultReturnTo must be a path on your site, like /");
    if (o.errorRedirect !== undefined && !safeReturnTo(o.errorRedirect, "")) throw new Error("createBff: errorRedirect must be a path on your site");
    if (o.postLogoutRedirectUri !== undefined && !secureUrl(o.postLogoutRedirectUri)) throw new Error("createBff: postLogoutRedirectUri must be an absolute https:// address");
    if (o.clientSecret) console.warn("qauth bff: clientSecret is ignored and never sent: an app people sign in to has no secret. Remove it.");
    this.csrf = (o.csrfHeader ?? "x-qauth-request").toLowerCase();
    const secure = o.cookie?.secure ?? true;
    this.sessionCookie = { name: o.cookie?.name ?? (secure ? "__Host-session" : "session"), path: o.cookie?.path ?? "/", secure, sameSite: o.cookie?.sameSite ?? "Lax" };
    this.flowCookie = { name: o.flowCookieName ?? (secure ? "__Host-qauth-flow" : "qauth-flow"), path: "/", secure, sameSite: "Lax" };
    checkCookieSpec(this.sessionCookie, "createBff session cookie");
    checkCookieSpec(this.flowCookie, "createBff flow cookie");
    if (this.sessionCookie.name === this.flowCookie.name) throw new Error("createBff: the session and flow cookies need different names");
    if (o.store) this.store = o.store;
    else {
      this.store = new MemorySessionStore({ now: () => this.nowMs() });
      const prod = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV === "production";
      if (prod) console.warn("qauth bff: using the in-memory session store. It is for development only: give createBff a real store (Redis, a database).");
    }
    this.verifier = new Verifier({
      issuers: o.issuer, clientIds: [o.clientId], fetch: this.f, clockToleranceSeconds: this.leeway, timeoutMs: this.timeout, now: o.now,
    });
  }

  // ---- sign in -------------------------------------------------------------

  /**
   * Start a sign-in: stores the PKCE verifier, state and nonce on the server,
   * binds the attempt to this browser with a short-lived cookie and redirects
   * to qAuth. `returnTo` (or ?returnTo=) must be a same-site path, else it is ignored.
   * `authorizeParams` may carry prompt, login_hint, max_age, ui_locales, acr_values.
   */
  async login(req: Request, opts: { returnTo?: string; authorizeParams?: Record<string, string> } = {}): Promise<Response> {
    if (req.method !== "GET" && req.method !== "HEAD") return errorJson(405, "METHOD_NOT_ALLOWED", "Method not allowed.", { allow: "GET" });
    let d: Disc;
    try {
      d = await this.discovery();
    } catch (e) {
      return this.failure(e);
    }
    const asked = opts.returnTo ?? new URL(req.url).searchParams.get("returnTo");
    const flow: Flow = { verifier: randomToken(32), nonce: randomToken(24), returnTo: safeReturnTo(asked, this.home) };
    const state = randomToken(32);
    try {
      await this.store.set(`f:${await sha256Hex(state)}`, JSON.stringify(flow), 600);
    } catch (e) {
      return this.failure(storeError(e));
    }
    const u = new URL(d.authorization_endpoint);
    const p = u.searchParams;
    for (const [k, v] of Object.entries(opts.authorizeParams ?? {})) {
      if (!AUTHORIZE_HINTS.has(k)) throw new Error(`login: authorizeParams may only carry ${[...AUTHORIZE_HINTS].join(", ")}`);
      p.set(k, v);
    }
    p.set("response_type", "code");
    p.set("client_id", this.o.clientId);
    p.set("redirect_uri", this.o.redirectUri);
    p.set("scope", this.scope);
    p.set("state", state);
    p.set("nonce", flow.nonce);
    p.set("code_challenge", b64url(await sha256(flow.verifier)));
    p.set("code_challenge_method", "S256");
    const h = new Headers({ location: u.toString(), "cache-control": "no-store" });
    h.append("set-cookie", setCookie(await this.flowFor(state), state, 600));
    return new Response(null, { status: 302, headers: h });
  }

  /** The flow cookie of one attempt: its name carries a short hash of the state, so two tabs signing in don't clash. */
  private async flowFor(state: string): Promise<CookieSpec> {
    return { ...this.flowCookie, name: `${this.flowCookie.name}-${(await sha256Hex(state)).slice(0, 12)}` };
  }

  /**
   * The redirect address's handler: checks state (against the cookie and the
   * stored attempt, once), exchanges the code, verifies the ID token, starts a
   * NEW session (an old session cookie is ended, never adopted) and redirects
   * to the safe returnTo.
   */
  async callback(req: Request): Promise<Response> {
    if (req.method !== "GET") return errorJson(405, "METHOD_NOT_ALLOWED", "Method not allowed.", { allow: "GET" });
    const q = new URL(req.url).searchParams;
    const cookies = parseCookies(req.headers.get("cookie"));
    const state = q.get("state") ?? "";
    const flowSpec = await this.flowFor(state);
    const bound = cookies.get(flowSpec.name) ?? "";
    const cleared = clearCookie(flowSpec);
    const fail = (status: number, code: string, message: string) => this.signInFailed(status, code, message, cleared);
    if (!/^[A-Za-z0-9_-]{20,128}$/.test(state) || !bound || !sameString(state, bound)) {
      return fail(400, "STATE_MISMATCH", "This sign-in was not started in this browser. Please try again.");
    }
    const h = await sha256Hex(state);
    const key = `f:${h}`;
    const marks = { underway: `f:u:${h}`, outcome: `f:o:${h}` };
    let raw: string | undefined | null;
    try {
      raw = await this.store.get(key);
      if (raw) {
        // an attempt works once. Said before it is taken: a load that finds the attempt gone finds this
        await this.mark(marks.underway, "1");
        raw = await this.take(key);
      }
    } catch (e) {
      return this.failure(storeError(e));
    }
    let flow: Flow | undefined;
    try {
      flow = raw ? (JSON.parse(raw) as Flow) : undefined;
    } catch {
      flow = undefined;
    }
    if (!flow) return this.secondLoad(req, marks, cleared);
    // the attempt is this load's alone now: a second one waits for what comes of it
    let signedIn = false;
    try {
      const res = await this.exchange(req, flow, cleared);
      signedIn = res.status === 302 && res.headers.getSetCookie().some((c) => c.startsWith(`${this.sessionCookie.name}=`));
      if (signedIn) {
        // `s`: the new session, hashed
        const id = res.headers.getSetCookie().find((c) => c.startsWith(`${this.sessionCookie.name}=`))!.split(";")[0].split("=")[1];
        await this.mark(marks.outcome, JSON.stringify({ r: flow.returnTo ?? "", s: await sha256Hex(id) }));
      }
      return res;
    } finally {
      if (!signedIn) await this.mark(marks.outcome, "{}");
    }
  }

  /** A callback's mark. A store that fails here costs a second load its page, nothing else. */
  private async mark(key: string, value: string): Promise<void> {
    try {
      await this.store.set(key, value, CALLBACK_KEEP);
    } catch {
      console.warn("qauth bff: the session store failed, so a second load of this sign-in cannot follow it");
    }
  }

  /** Read a value and delete it, so that of two callers only one gets it. */
  private async take(key: string): Promise<string | undefined> {
    if (this.store.take) return (await this.store.take(key)) ?? undefined;
    return this.indexed(key, async () => {
      const v = await this.store.get(key);
      if (v) {
        try {
          await this.store.delete(key);
        } catch {
          /* it expires, and qAuth takes a code once */
        }
      }
      return v;
    });
  }

  /**
   * A callback whose attempt another load has: the same browser (its cookie was checked), so where the person wanted
   * to go, but only if that load signed them in. It sets no session cookie: the session is the first load's to give.
   */
  private async secondLoad(req: Request, marks: { underway: string; outcome: string }, cleared: string): Promise<Response> {
    let keepCookie = false;
    try {
      for (const end = Date.now() + CALLBACK_WAIT_MS; ; ) {
        const raw = await this.store.get(marks.outcome);
        if (raw) {
          const { r, s } = JSON.parse(raw) as { r?: unknown; s?: unknown };
          if (typeof r === "string") {
            // an earlier session on this browser that still works (ending it may have failed): not sent on into it
            const old = await this.load(req, true);
            if (old && old.h !== s) break;
            return new Response(null, { status: 302, headers: { location: safeReturnTo(r, this.home), "cache-control": "no-store" } });
          }
          break;
        }
        if (!(await this.store.get(marks.underway)) || req.signal.aborted) break;
        if (Date.now() > end) {
          keepCookie = true; // still running: a reload can still find the outcome
          break;
        }
        await new Promise((ok) => setTimeout(ok, 100));
      }
    } catch (e) {
      return this.failure(storeError(e));
    }
    const err = new URL(req.url).searchParams.get("error");
    const kept = keepCookie ? undefined : cleared;
    if (err) return this.signInFailed(400, "SIGN_IN_REFUSED", refused(err), kept);
    return this.signInFailed(400, "STATE_EXPIRED", "This sign-in expired or was already used. Please try again.", kept);
  }

  private async exchange(req: Request, flow: Flow, cleared: string): Promise<Response> {
    const q = new URL(req.url).searchParams;
    const cookies = parseCookies(req.headers.get("cookie"));
    const fail = (status: number, code: string, message: string) => this.signInFailed(status, code, message, cleared);
    const err = q.get("error");
    if (err) return fail(400, "SIGN_IN_REFUSED", refused(err));
    const code = q.get("code");
    if (!code || code.length > 2048) return fail(400, "BAD_CALLBACK", "The sign-in answer has no code.");
    let tokens: Record<string, unknown>;
    let claims: Record<string, unknown>;
    try {
      const r = await this.tokenCall({ grant_type: "authorization_code", code, redirect_uri: this.o.redirectUri, code_verifier: flow.verifier });
      // qAuth's own trouble, not the code's
      if (r.status >= 500 || r.status === 429) return fail(503, "ISSUER_UNAVAILABLE", "qAuth could not be reached. Please try again.");
      if (r.status !== 200) return fail(400, "CODE_REFUSED", "qAuth refused the sign-in code. Please try again.");
      tokens = r.json;
      if (typeof tokens.access_token !== "string" || !tokens.access_token || typeof tokens.id_token !== "string") {
        return fail(502, "BAD_TOKEN_ANSWER", "qAuth's answer had no access token and ID token.");
      }
      if (typeof tokens.token_type === "string" && tokens.token_type.toLowerCase() !== "bearer") return fail(502, "BAD_TOKEN_ANSWER", "qAuth's answer is not a bearer token.");
      claims = (await this.verifier.verifySigned(tokens.id_token, { audience: this.o.clientId, types: ["", "jwt"] })) as Record<string, unknown>;
    } catch (e) {
      if (e instanceof QAuthError && e.status === 503) return fail(503, "ISSUER_UNAVAILABLE", "qAuth could not be reached. Please try again.");
      if (e instanceof QAuthError) return fail(400, "ID_TOKEN_REFUSED", "The ID token was refused.");
      return fail(502, "ISSUER_UNAVAILABLE", "qAuth could not be reached. Please try again.");
    }
    const aud = claims.aud;
    if (Array.isArray(aud) && aud.length > 1 && claims.azp !== this.o.clientId) return fail(400, "ID_TOKEN_REFUSED", "The ID token was refused.");
    if (claims.azp !== undefined && claims.azp !== this.o.clientId) return fail(400, "ID_TOKEN_REFUSED", "The ID token was refused.");
    if ("events" in claims) return fail(400, "ID_TOKEN_REFUSED", "The ID token was refused.");
    if (typeof claims.nonce !== "string" || !sameString(claims.nonce, flow.nonce)) return fail(400, "NONCE_MISMATCH", "The sign-in answer does not match this sign-in. Please try again.");
    if (typeof claims.sub !== "string" || !claims.sub) return fail(400, "ID_TOKEN_REFUSED", "The ID token names no person.");
    // session fixation: whatever session cookie the browser sent is ended, and a new id is made
    const old = cookies.get(this.sessionCookie.name);
    if (old && SESSION_ID.test(old)) {
      // the sign-in goes on either way: a new id is made
      await this.end(await sha256Hex(old)).catch(() => console.warn("qauth bff: the session store failed, so the old session was not ended at sign-in"));
    }
    const now = this.nowMs();
    const rec: Rec = {
      v: 1, sub: claims.sub, iss: this.issuer, sid: typeof claims.sid === "string" && claims.sid ? claims.sid : undefined,
      profile: profileOf(claims), at: tokens.access_token as string, atExp: now + expiresIn(tokens) * 1000,
      rt: typeof tokens.refresh_token === "string" && tokens.refresh_token ? tokens.refresh_token : undefined,
      idt: tokens.id_token as string, created: now, absExp: now + this.absolute * 1000,
    };
    const id = randomToken(32);
    try {
      await this.create(await sha256Hex(id), rec);
    } catch (e) {
      return this.failure(storeError(e));
    }
    const h = new Headers({ location: safeReturnTo(flow.returnTo, this.home), "cache-control": "no-store" });
    h.append("set-cookie", setCookie(this.sessionCookie, id, this.absolute));
    h.append("set-cookie", cleared);
    return new Response(null, { status: 302, headers: h });
  }

  // ---- the session ---------------------------------------------------------

  /**
   * The signed-in person, or null (no cookie, unknown, idle, past its absolute
   * lifetime, or qAuth refused the refresh token). With `refresh` (default) the
   * access token is renewed first when it is about to end; throws QAuthError 503
   * when it ended and qAuth can't be reached (the session is kept).
   */
  async getSession(req: Request, o: { refresh?: boolean } = {}): Promise<BffSession | null> {
    const l = await this.load(req);
    if (!l) return null;
    let rec: Rec | null = l.rec;
    if (o.refresh !== false) {
      rec = await this.fresh(l.h, l.rec);
      if (!rec) return null;
    }
    return sessionOf(rec);
  }

  /** Like getSession, but throws QAuthError (401) when nobody is signed in: answer with `errorResponse(e)`. */
  async requireSession(req: Request): Promise<BffSession> {
    const s = await this.getSession(req);
    if (!s) throw new QAuthError(401, TokenErrorCode.Missing, "Please sign in.");
    return s;
  }

  /**
   * A fresh access token for this request's session, or null when signed out.
   * With `rejected` (a token the API refused with 401) the token is renewed
   * once more even though it looked fine.
   */
  async accessTokenFor(req: Request, rejected?: string): Promise<string | null> {
    const l = await this.load(req);
    if (!l) return null;
    const rec = await this.fresh(l.h, l.rec, rejected);
    return rec?.at ?? null;
  }

  /** GET /me: who is signed in, safe fields only (never a token). 401 when nobody is. */
  async me(req: Request): Promise<Response> {
    if (req.method !== "GET") return errorJson(405, "METHOD_NOT_ALLOWED", "Method not allowed.", { allow: "GET" });
    let s: BffSession | null;
    try {
      s = await this.getSession(req, { refresh: false });
    } catch (e) {
      return this.failure(e);
    }
    if (!s) return errorJson(401, "UNAUTHORIZED", "Please sign in.");
    return jsonResponse(200, {
      success: true, status: 200, data: { authenticated: true, subject: s.subject, profile: s.profile, expiresAt: s.expiresAt.toISOString() },
    });
  }

  // ---- sign out ------------------------------------------------------------

  /**
   * End the session here and answer `{ data: { redirectTo } }`: qAuth's
   * end-session address when its discovery offers one (the person is signed out
   * of qAuth too), else your defaultReturnTo. POST with the CSRF header only
   * (a link or image on another site cannot sign people out).
   */
  async logout(req: Request): Promise<Response> {
    if (req.method !== "POST") return errorJson(405, "METHOD_NOT_ALLOWED", "Method not allowed.", { allow: "POST" });
    if (req.headers.get(this.csrf) !== "1") return errorJson(403, "FORBIDDEN", `Missing the ${this.csrf} header.`);
    let l: { h: string; rec: Rec } | null;
    let revoked = false;
    try {
      l = await this.load(req, true);
      if (l) {
        // the record is read again under the refresh queue and lock, so a refresh that just rotated the refresh token is the one revoked.
        // It is revoked as soon as the record is gone, before the tidying up: a store that hangs there can't delay it.
        const last = await this.endRec(l.h, async (rec) => {
          if (!rec.rt) return;
          revoked = true;
          await this.revoke(rec.rt);
        });
        l.rec = last ?? l.rec;
      }
    } catch (e) {
      // the store could not be read or written: nothing is claimed ended, and the cookie stays
      return this.failure(storeError(e));
    }
    if (!revoked && l?.rec.rt) await this.revoke(l.rec.rt);
    let redirectTo = this.home;
    try {
      const d = await this.discovery();
      if (d.end_session_endpoint) {
        // qAuth ends the sign-in (and tells the other apps) only when the browser brings a verifiable id_token_hint:
        // an ID token is not an access credential; it is kept only until now, and the session is already gone
        const u = new URL(d.end_session_endpoint);
        if (l?.rec.idt) u.searchParams.set("id_token_hint", l.rec.idt);
        u.searchParams.set("state", randomToken(16));
        u.searchParams.set("client_id", this.o.clientId);
        if (this.o.postLogoutRedirectUri) u.searchParams.set("post_logout_redirect_uri", this.o.postLogoutRedirectUri);
        redirectTo = u.toString();
      }
    } catch {
      /* qAuth out of reach: the local session is gone, which is what matters */
    }
    return jsonResponse(200, { success: true, status: 200, data: { redirectTo } }, { "set-cookie": clearCookie(this.sessionCookie) });
  }

  /**
   * OpenID Connect Back-Channel Logout: qAuth POSTs `logout_token=...` here when
   * a sign-in session ends. The token is verified (signature, issuer, audience =
   * your client, typ logout+jwt, the logout event, no nonce, iat fresh, jti never
   * seen before) and the matching sessions end (by sid, else by sub). Answers 200,
   * also when no session matched; 400 for a token that is not valid.
   */
  async backChannelLogout(req: Request): Promise<Response> {
    const bad = (why: string) => jsonResponse(400, { error: "invalid_request", error_description: why });
    if (req.method !== "POST") return errorJson(405, "METHOD_NOT_ALLOWED", "Method not allowed.", { allow: "POST" });
    if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded")) return bad("Send logout_token as a form.");
    const body = await readCapped(req, 16 * 1024);
    if (body === "too-large") return bad("Too large.");
    const token = new URLSearchParams(new TextDecoder().decode(body)).get("logout_token");
    if (!token) return bad("No logout_token.");
    let c: Record<string, unknown>;
    try {
      c = (await this.verifier.verifySigned(token, { audience: this.o.clientId, types: ["logout+jwt"] })) as Record<string, unknown>;
    } catch (e) {
      if (e instanceof QAuthError && e.status === 503) return errorJson(503, "KEYS_UNAVAILABLE", "Try again.", { "retry-after": "5" });
      return bad("The logout token is not valid.");
    }
    const ev = c.events;
    if (!ev || typeof ev !== "object" || !(LOGOUT_EVENT in (ev as object))) return bad("Not a logout event.");
    if ("nonce" in c) return bad("A logout token has no nonce.");
    const sid = typeof c.sid === "string" && c.sid ? c.sid : undefined;
    const sub = typeof c.sub === "string" && c.sub ? c.sub : undefined;
    if (!sid && !sub) return bad("The logout token names no session or person.");
    const now = this.nowMs() / 1000;
    const iat = c.iat as number;
    if (typeof iat !== "number" || iat > now + this.leeway || iat < now - this.bcMaxAge) return bad("The logout token is too old.");
    const jti = c.jti;
    if (typeof jti !== "string" || !jti || jti.length > 512) return bad("The logout token has no jti.");
    const jkey = `j:${await sha256Hex(`${this.issuer}\n${jti}`)}`;
    // the token id is recorded only after the sessions ended: a store failure answers an error and the retry of the same token still works.
    // The lock outlives the worst case of ending sessions (each may wait for a refresh lock of up to 30 s)
    let seen: boolean;
    try {
      seen = await this.indexed(jkey, async () => {
        if ((await this.store.get(jkey)) !== undefined) return true;
        if (sid) await this.endBySid(sid, sub);
        else await this.endBySub(sub!);
        await this.store.set(jkey, "1", this.bcMaxAge * 2 + this.leeway);
        return false;
      }, LOGOUT_LOCK_SECONDS);
    } catch (e) {
      return this.failure(storeError(e));
    }
    if (seen) return bad("This logout token was already used.");
    return new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
  }

  // ---- forwarding & routing -----------------------------------------------

  /** The forwarder to your product APIs (see ForwardOptions): mount its handler on a catch-all route. */
  forwarder(opts: ForwardOptions): (req: Request) => Promise<Response> {
    return createForwarder({ accessTokenFor: (r, rejected) => this.accessTokenFor(r, rejected), csrfHeader: this.csrf }, opts);
  }

  /**
   * One handler for the five routes under `basePath` (default "/auth"):
   * GET /login, GET /callback, POST /logout, GET /me, POST /backchannel-logout.
   * The redirectUri must be basePath + "/callback".
   */
  handler(basePath = "/auth"): (req: Request) => Promise<Response> {
    const trimmed = basePath.replace(/^\/+|\/+$/g, "");
    const base = trimmed ? "/" + trimmed : "";
    return async (req) => {
      const path = new URL(req.url).pathname.replace(/\/+$/, "") || "/";
      switch (path) {
        case `${base}/login`: return this.login(req);
        case `${base}/callback`: return this.callback(req);
        case `${base}/logout`: return this.logout(req);
        case `${base}/me`: return this.me(req);
        case `${base}/backchannel-logout`: return this.backChannelLogout(req);
        default: return errorJson(404, "RESOURCE_NOT_FOUND", "Not found.");
      }
    };
  }

  // ---- internals -----------------------------------------------------------

  private nowMs(): number {
    return (this.o.now?.() ?? new Date()).getTime();
  }

  /** `clearFlow` undefined: the attempt's cookie is left as it is. */
  private signInFailed(status: number, code: string, message: string, clearFlow: string | undefined): Response {
    if (this.o.errorRedirect) {
      // error= goes into the query, before any #fragment
      const u = new URL(safeReturnTo(this.o.errorRedirect, "/"), "https://placeholder.invalid");
      u.searchParams.set("error", code);
      const h = new Headers({ location: u.pathname + u.search + u.hash, "cache-control": "no-store" });
      if (clearFlow) h.append("set-cookie", clearFlow);
      return new Response(null, { status: 302, headers: h });
    }
    return errorJson(status, code, message, clearFlow ? { "set-cookie": clearFlow } : {});
  }

  private failure(e: unknown): Response {
    if (e instanceof QAuthError) return errorJson(e.status || 502, e.code, e.status === 401 ? "Please sign in." : e.message);
    return errorJson(502, "ISSUER_UNAVAILABLE", "qAuth could not be reached.");
  }

  private async discovery(): Promise<Disc> {
    const now = this.nowMs();
    if (this.disc && now - this.disc.at < 3_600_000) return this.disc.d;
    let doc: Record<string, unknown>;
    try {
      const res = await this.f(`${this.issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`, {
        headers: { accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(this.timeout),
      });
      if (!res.ok) throw new Error(`discovery answered HTTP ${res.status}`);
      doc = (await res.json()) as Record<string, unknown>;
    } catch (e) {
      throw new QAuthError(503, TokenErrorCode.KeysUnavailable, "Could not read qAuth's sign-in settings. Please try again.", undefined, undefined, undefined, { cause: e });
    }
    const ok = (v: unknown): v is string => typeof v === "string" && secureUrl(v);
    if (doc.issuer !== this.issuer || !ok(doc.authorization_endpoint) || !ok(doc.token_endpoint)) {
      throw new QAuthError(503, TokenErrorCode.KeysUnavailable, "qAuth's sign-in settings are not usable.");
    }
    const d: Disc = {
      authorization_endpoint: doc.authorization_endpoint, token_endpoint: doc.token_endpoint,
      end_session_endpoint: ok(doc.end_session_endpoint) ? doc.end_session_endpoint : undefined,
      revocation_endpoint: ok(doc.revocation_endpoint) ? doc.revocation_endpoint : undefined,
    };
    this.disc = { at: now, d };
    return d;
  }

  /** RFC 7009: tell qAuth the refresh token is finished (best effort: logout never waits long on it or fails because of it, but says so in the log). */
  private async revoke(rt: string): Promise<void> {
    const failed = (why: string) => console.warn(`qauth bff: the refresh token was not revoked at sign-out: ${why}`);
    try {
      const d = await this.discovery();
      if (!d.revocation_endpoint) return;
      const body = new URLSearchParams({ token: rt, token_type_hint: "refresh_token", client_id: this.o.clientId });
      const headers = { "content-type": "application/x-www-form-urlencoded" };
      const res = await this.f(d.revocation_endpoint, { method: "POST", headers, body: body.toString(), redirect: "manual", signal: AbortSignal.timeout(Math.min(this.timeout, 3000)) });
      await res.body?.cancel().catch(() => undefined);
      if (!res.ok) failed(`qAuth answered HTTP ${res.status}`);
    } catch {
      failed("qAuth could not be reached"); // never the error itself: it may carry what was sent
    }
  }

  /** A call to the token endpoint, with the client's authentication. */
  private async tokenCall(params: Record<string, string>): Promise<{ status: number; json: Record<string, unknown> }> {
    const d = await this.discovery();
    const body = new URLSearchParams({ ...params, client_id: this.o.clientId });
    const headers = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
    const res = await this.f(d.token_endpoint, { method: "POST", headers, body: body.toString(), redirect: "manual", signal: AbortSignal.timeout(this.timeout) });
    let json: Record<string, unknown> = {};
    try {
      const j = await res.json();
      if (j && typeof j === "object") json = j as Record<string, unknown>;
    } catch {
      /* no body */
    }
    return { status: res.status, json };
  }

  private async readRec(h: string): Promise<Rec | null> {
    const raw = await this.store.get(`s:${h}`);
    if (!raw) return null;
    try {
      const r = JSON.parse(raw) as Rec;
      return r && r.v === 1 && typeof r.at === "string" ? r : null;
    } catch {
      return null;
    }
  }

  private async writeRec(h: string, rec: Rec): Promise<void> {
    const ttl = (rec.absExp - this.nowMs()) / 1000;
    if (ttl <= 0) return void (await this.destroy(h, rec));
    await this.store.set(`s:${h}`, JSON.stringify(rec), ttl);
  }

  private async create(h: string, rec: Rec): Promise<void> {
    const ttl = this.absolute;
    await this.store.set(`s:${h}`, JSON.stringify(rec), ttl);
    await this.store.set(`seen:${h}`, String(this.nowMs()), this.idle);
    const evicted: string[] = [];
    const add = async (k: string) =>
      this.indexed(k, async () => {
        const live: string[] = [];
        for (const x of await this.readList(k)) if (x !== h && (await this.store.get(`s:${x}`)) !== undefined) live.push(x);
        live.push(h);
        // the oldest sessions past the cap end (below): one that fell out of the list could no longer be ended by a logout token
        if (live.length > INDEX_CAP) evicted.push(...live.slice(0, live.length - INDEX_CAP));
        await this.store.set(k, JSON.stringify(live.slice(-INDEX_CAP)), ttl);
      });
    // several sessions here can share one qAuth session (a lost cookie, then a new sign-in): both indexes are lists
    if (rec.sid) await add(`sid:${await sha256Hex(`${rec.iss}\n${rec.sid}`)}`);
    await add(`sub:${await sha256Hex(`${rec.iss}\n${rec.sub}`)}`);
    for (const old of evicted) await this.end(old);
  }

  /** Change an index list (sid or sub): in turn in this process, and under the store's lock when it has one. */
  private indexed<T>(k: string, fn: () => Promise<T>, lockSeconds = 10): Promise<T> {
    return this.queue.run(k, async () => {
      const release = this.store.lock ? await this.store.lock(`lock:${k}`, lockSeconds) : undefined;
      try {
        return await fn();
      } finally {
        await this.unlock(release);
      }
    });
  }

  /** Give a store lock back. A release that fails doesn't undo what was done under the lock, which ends by its own lifetime. */
  private async unlock(release?: () => void | Promise<void>): Promise<void> {
    try {
      await release?.();
    } catch {
      console.warn("qauth bff: a session store lock was not released");
    }
  }

  private async readList(k: string): Promise<string[]> {
    const raw = (await this.store.get(k)) ?? "[]"; // a store that fails is not an empty list
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  /** The session of this request, ended when idle or past its absolute lifetime. `quiet`: no touch. */
  private async load(req: Request, quiet = false): Promise<{ h: string; rec: Rec } | null> {
    const id = parseCookies(req.headers.get("cookie")).get(this.sessionCookie.name);
    if (!id || !SESSION_ID.test(id)) return null;
    const h = await sha256Hex(id);
    const rec = await this.readRec(h);
    if (!rec) return null;
    const now = this.nowMs();
    const seenRaw = await this.store.get(`seen:${h}`);
    const seen = seenRaw === undefined ? NaN : Number(seenRaw);
    if (rec.absExp <= now || !(now - seen < this.idle * 1000)) {
      await this.end(h);
      return null;
    }
    // only the small "seen" entry is rewritten: a touch never overwrites tokens a refresh just stored
    if (!quiet && now - seen > Math.min(30, this.idle / 4) * 1000) await this.store.set(`seen:${h}`, String(now), this.idle);
    return { h, rec };
  }

  /** End a session after any refresh of it that is running (a refresh that finishes later never brings it back). */
  private async end(h: string): Promise<void> {
    await this.endRec(h);
  }

  /** `end`, answering the record as it was when it ended (null when already gone): the one to revoke, whatever a refresh did meanwhile. */
  private endRec(h: string, onGone?: (rec: Rec) => Promise<void>): Promise<Rec | null> {
    return this.queue.run(`refresh:${h}`, async () => {
      // another instance's refresh holds this lock: wait for it, so it can't bring the session back
      const release = this.store.lock ? await this.store.lock(`lock:${h}`, 30) : undefined;
      try {
        const rec = await this.readRec(h);
        await this.destroy(h, rec, onGone);
        return rec;
      } finally {
        await this.unlock(release);
      }
    });
  }

  /**
   * Delete a session. Once its record is gone the session is over: a failure
   * before that throws (nothing has ended, try again), and what is left to tidy
   * up after it never does, so sign-out goes on to revoke the refresh token.
   * A delete that reports a failure may still have happened, so the record is
   * read again. `onGone` runs once it is gone, before the tidying up.
   * A list entry left behind is skipped by back-channel logout.
   */
  private async destroy(h: string, rec?: Rec | null, onGone?: (rec: Rec) => Promise<void>): Promise<void> {
    rec ??= await this.readRec(h);
    try {
      await this.store.delete(`s:${h}`);
    } catch (e) {
      let left: string | undefined;
      try {
        left = await this.store.get(`s:${h}`);
      } catch {
        throw e; // can't tell: nothing is claimed ended
      }
      if (left) throw e;
      console.warn("qauth bff: the session store reported a failure, but the session is deleted");
    }
    if (rec) await onGone?.(rec);
    const tidy = async (fn: () => unknown) => {
      try {
        await fn();
      } catch {
        console.warn("qauth bff: the session ended, but the store failed while tidying up after it");
      }
    };
    await tidy(() => this.store.delete(`seen:${h}`));
    if (!rec) return;
    const drop = async (k: string) =>
      this.indexed(k, async () => {
        const rest = (await this.readList(k)).filter((x) => x !== h);
        if (rest.length) await this.store.set(k, JSON.stringify(rest), this.absolute);
        else await this.store.delete(k);
      });
    const { iss, sid, sub } = rec;
    if (sid) await tidy(async () => drop(`sid:${await sha256Hex(`${iss}\n${sid}`)}`));
    await tidy(async () => drop(`sub:${await sha256Hex(`${iss}\n${sub}`)}`));
  }

  private async endBySid(sid: string, sub?: string): Promise<void> {
    const k = `sid:${await sha256Hex(`${this.issuer}\n${sid}`)}`;
    for (const h of await this.readList(k)) {
      const rec = await this.readRec(h);
      if (rec && (!sub || rec.sub === sub)) await this.end(h);
    }
  }

  private async endBySub(sub: string): Promise<void> {
    const sk = `sub:${await sha256Hex(`${this.issuer}\n${sub}`)}`;
    for (const h of await this.readList(sk)) await this.end(h);
    await this.store.delete(sk);
  }

  /**
   * The record with a fresh access token. Refresh happens at most once at a time
   * per session: callers queue, and each re-reads the stored record before it
   * decides, so a token another request (or instance, with store.lock) just
   * renewed is used, never spent again. The rotated refresh token replaces the old.
   */
  private async fresh(h: string, seen: Rec, rejected?: string): Promise<Rec | null> {
    const due = (r: Rec) => (rejected !== undefined ? r.at === rejected : r.atExp - this.nowMs() < this.skew * 1000);
    if (!due(seen)) return seen;
    return this.queue.run(`refresh:${h}`, async () => {
      const release = this.store.lock ? await this.store.lock(`lock:${h}`, 30) : undefined;
      try {
        const rec = await this.readRec(h);
        if (!rec) return null;
        if (!due(rec)) return rec;
        const now = this.nowMs();
        let stillGood = rec.atExp > now;
        if (!rec.rt) {
          if (stillGood) return rec;
          await this.destroy(h, rec); // nothing to renew with
          return null;
        }
        // a token the API just refused is no good to hand back, however long it has left
        stillGood &&= rejected === undefined;
        if ((this.failedUntil.get(h) ?? 0) > now) {
          if (stillGood) return rec;
          throw new QAuthError(503, "REFRESH_UNAVAILABLE", "qAuth could not renew the session. Please try again.", undefined, undefined, 5);
        }
        let r: { status: number; json: Record<string, unknown> };
        try {
          r = await this.tokenCall({ grant_type: "refresh_token", refresh_token: rec.rt });
        } catch (e) {
          return this.refreshFailed(h, rec, stillGood, e);
        }
        if (r.status === 200 && typeof r.json.access_token === "string" && r.json.access_token) {
          this.failedUntil.delete(h);
          const next: Rec = {
            ...rec, at: r.json.access_token, atExp: now + expiresIn(r.json) * 1000,
            rt: typeof r.json.refresh_token === "string" && r.json.refresh_token ? r.json.refresh_token : rec.rt, // rotation
            idt: typeof r.json.id_token === "string" && r.json.id_token ? r.json.id_token : rec.idt,
          };
          if ((await this.store.get(`s:${h}`)) === undefined) return null; // ended (here or on another instance) while we asked qAuth
          await this.writeRec(h, next);
          return next;
        }
        if (r.json.error === "invalid_grant") {
          await this.destroy(h, rec); // qAuth ended the session or refused the token: signed out
          return null;
        }
        return this.refreshFailed(h, rec, stillGood, new Error(`token endpoint answered HTTP ${r.status}`));
      } finally {
        await this.unlock(release);
      }
    });
  }

  private refreshFailed(h: string, rec: Rec, stillGood: boolean, cause: unknown): Rec {
    this.failedUntil.set(h, this.nowMs() + 5000);
    if (this.failedUntil.size > 10_000) this.failedUntil.clear();
    if (stillGood) return rec;
    throw new QAuthError(503, "REFRESH_UNAVAILABLE", "qAuth could not renew the session. Please try again.", undefined, undefined, 5, { cause });
  }
}

const SESSION_ID = /^[A-Za-z0-9_-]{43}$/;

function expiresIn(t: Record<string, unknown>): number {
  const n = Number(t.expires_in);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 86_400) : 300;
}

function profileOf(c: Record<string, unknown>): BffProfile {
  const s = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 512) : undefined);
  const p: BffProfile = {
    name: s(c.name), givenName: s(c.given_name), familyName: s(c.family_name), email: s(c.email),
    emailVerified: typeof c.email_verified === "boolean" ? c.email_verified : undefined, picture: s(c.picture), locale: s(c.locale),
  };
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) as BffProfile;
}

function sessionOf(r: Rec): BffSession {
  const s = {
    subject: r.sub, issuer: r.iss, sessionId: r.sid, profile: r.profile, createdAt: new Date(r.created), expiresAt: new Date(r.absExp),
  } as BffSession;
  Object.defineProperty(s, "accessToken", { value: r.at, enumerable: false });
  return s;
}

/** A failure of the session store, as the 503 the page can retry. */
function storeError(e: unknown): QAuthError {
  if (e instanceof QAuthError) return e;
  console.warn("qauth bff: the session store failed"); // never the error itself: it may name keys or values
  return new QAuthError(503, "STORE_UNAVAILABLE", "The session store is not available. Please try again.", undefined, undefined, undefined, { cause: e });
}
