/**
 * The forwarder: the page calls YOUR backend (/api/qphone/v1/...) with its
 * session cookie; this forwards the call to the product API with the
 * person's access token. It follows qauthProxy's rules:
 *
 * - only the named upstreams, and on each only paths its allow-list names;
 *   no "..", no encoded slashes, dots, percent signs or NUL, no backslash,
 *   no ";", no "//";
 * - GET, POST, PUT, PATCH, DELETE; a change must carry the CSRF header
 *   (default "x-qauth-request: 1") and may not come from another site (Sec-Fetch-Site must be same-origin or none when sent);
 * - the browser's cookies and Authorization header never go upstream, and
 *   Set-Cookie never comes back; only a short list of safe headers goes
 *   upstream, and a short list comes back;
 * - request bodies are JSON, capped (default 1 MiB); answers are streamed
 *   through (text/event-stream unbuffered, never held) and may only be of the
 *   listed types, so an upstream cannot serve a page from your origin;
 * - redirects from the upstream are never followed or passed on.
 */
import { QAuthError } from "./errors.js";
import { checkedPageOrigin, secureUrl } from "./verify.js";
import { errorJson, readCapped } from "./bff-util.js";

export interface Upstream {
  /** The API's address, e.g. https://api.exacall.com/qphone (https://, or http:// on localhost). */
  baseUrl: string;
  /**
   * Paths (below baseUrl, no query, e.g. "/v1/calls/123") the page may reach. At least one.
   * Each pattern must be anchored at both ends (`^...$`, no top-level `|`): an unanchored one would match a piece in the middle
   * of a path, and `forwarder` refuses it. For a whole subtree write `/^\/v1\/.*$/`.
   */
  paths: RegExp[];
  /** Methods allowed here. Default: all five. */
  methods?: string[];
}

export interface ForwardOptions {
  /** Where the forwarder is mounted on your site, e.g. "/api": a call to /api/qphone/v1/x goes to the upstream "qphone". */
  mount: string;
  /** Named upstreams. */
  upstreams: Record<string, Upstream>;
  /** Longest request body in bytes. Default 1048576. */
  maxBodyBytes?: number;
  /**
   * A header that carries the organization the page works in (e.g. "x-org-id"),
   * passed to the API as it came. It is a HINT chosen by the browser: the API
   * must check the person belongs to that organization (qAuth's /v1/me/permissions does).
   */
  orgHeader?: string;
  /** More request headers to pass on (lower case). Cookie, Authorization, Host and the like are never passed. */
  forwardHeaders?: string[];
  /**
   * Add the person's browser to the call (x-qauth-client-ua, x-qauth-client-ip), as
   * qAuth's SDK does for `as(token, { userAgent, ip })`. The address comes only from
   * `ip(req)`: you know which proxy header your platform sets; it is never guessed.
   */
  browser?: boolean | { ip?: (req: Request) => string | undefined };
  /** Media types an answer may have. Default: JSON, text/event-stream, text/plain, text/csv, application/octet-stream. */
  responseTypes?: RegExp[];
  /**
   * Longest answer in bytes that is not an event stream: a longer one is refused with 502 UPSTREAM_TOO_LARGE
   * (event streams are never capped). Such answers are read whole before they go on. Default 10485760 (10 MiB).
   */
  maxResponseBytes?: number;
  /** Timeout of a call that is not a stream, in ms. Default 30000. */
  timeoutMs?: number;
  /**
   * Your app's own public address (e.g. "https://app.example.com"), for an app
   * behind a reverse proxy: qAuth is told it as the page a change is for, so it
   * offers only second steps that work there. It must be your fixed public
   * address: never build it from the request (Host, Origin, X-Forwarded-*).
   * Default: the request's Origin header.
   */
  pageOrigin?: string;
  fetch?: typeof fetch;
}

export interface ForwardDeps {
  accessTokenFor(req: Request, rejected?: string): Promise<string | null>;
  csrfHeader: string;
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const SAFE_IN = ["accept", "accept-language", "content-type", "if-match", "if-none-match", "if-modified-since", "idempotency-key", "x-request-id", "last-event-id"];
const NEVER = new Set([
  "cookie", "authorization", "proxy-authorization", "host", "connection", "content-length", "transfer-encoding", "upgrade", "te", "trailer",
  "forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "origin", "referer", "set-cookie",
]);
const SAFE_OUT = ["content-type", "content-language", "content-disposition", "etag", "last-modified", "retry-after", "x-request-id"];
const TYPES = [/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i, /^text\/event-stream(?:\s*;|$)/i, /^text\/(?:plain|csv)(?:\s*;|$)/i, /^application\/octet-stream(?:\s*;|$)/i];
const ORG = /^[A-Za-z0-9._:@-]{1,128}$/;
const NAME = /^[a-z0-9][a-z0-9_-]*$/;

/** Whether a raw (still percent-encoded) upstream path may be forwarded at all. */
export function pathIsClean(path: string): boolean {
  if (!path.startsWith("/") || path.length > 2048) return false;
  if (!/^[A-Za-z0-9._~!$&'()*+,=:@/%-]*$/.test(path)) return false; // no ";", "\", control characters, spaces
  if (/%(?![0-9A-Fa-f]{2})/.test(path)) return false;
  if (/%2f|%5c|%2e|%25|%3b|%3f|%23|%[01][0-9a-f]|%7f/i.test(path)) return false; // slash, backslash, dot, percent, ; ? #, control characters
  if (/\/\//.test(path)) return false;
  return !path.split("/").some((s) => /^\.+$/.test(s));
}

export function createForwarder(deps: ForwardDeps, o: ForwardOptions): (req: Request) => Promise<Response> {
  const f = o.fetch ?? globalThis.fetch.bind(globalThis);
  const mount = "/" + o.mount.replace(/^\/+|\/+$/g, "");
  const maxBody = o.maxBodyBytes ?? 1_048_576;
  const maxResponse = o.maxResponseBytes ?? 10 * 1_048_576;
  const timeout = o.timeoutMs ?? 30_000;
  const orgHeader = o.orgHeader?.toLowerCase();
  const fixedPage = checkedPageOrigin(o.pageOrigin);
  const csrf = deps.csrfHeader;
  const types = o.responseTypes ?? TYPES;
  const passIn = new Set([...SAFE_IN, ...(o.forwardHeaders ?? []).map((h) => h.toLowerCase())]);
  for (const h of [...passIn, orgHeader ?? "x-org-id"]) {
    if (NEVER.has(h) || !/^[a-z0-9-]+$/.test(h)) throw new Error(`forwarder: the header "${h}" can not be passed on`);
  }
  const ups = new Map<string, { base: URL; paths: RegExp[]; methods: Set<string> }>();
  for (const [name, u] of Object.entries(o.upstreams)) {
    if (!NAME.test(name)) throw new Error(`forwarder: upstream name "${name}" must be lower case letters, digits, - or _`);
    if (!secureUrl(u.baseUrl)) throw new Error(`forwarder: ${name}.baseUrl must be https:// (http:// only for localhost)`);
    if (!u.paths?.length) throw new Error(`forwarder: ${name}.paths needs at least one allowed path`);
    u.paths.forEach((r, i) => {
      if (!isAnchored(r)) throw new Error(`forwarder: ${name}.paths[${i}] ${r} is not anchored: write it as ^...$ (the whole path must match, e.g. /^\\/v1\\/calls$/ or /^\\/v1\\/.*$/)`);
    });
    const base = new URL(u.baseUrl);
    if (base.search || base.hash || base.username || base.password) throw new Error(`forwarder: ${name}.baseUrl must have no query, fragment or credentials`);
    const methods = (u.methods ?? METHODS).map((m) => m.toUpperCase());
    if (methods.some((m) => !METHODS.includes(m))) throw new Error(`forwarder: ${name}.methods may only be ${METHODS.join(", ")}`);
    ups.set(name, { base, paths: u.paths.map((r) => new RegExp(r.source, r.flags.replace(/[gy]/g, ""))), methods: new Set(methods) });
  }
  const ip = typeof o.browser === "object" ? o.browser.ip : undefined;
  // eslint-disable-next-line no-control-regex
  const clean = (v?: string | null) => (v ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 512).trim();
  const notFound = () => errorJson(404, "RESOURCE_NOT_FOUND", "Not found.");

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const raw = url.pathname; // still percent-encoded
    if (!raw.startsWith(mount + "/")) return notFound();
    const rest = raw.slice(mount.length + 1);
    const slash = rest.indexOf("/");
    if (slash < 1) return notFound();
    const up = ups.get(rest.slice(0, slash));
    const path = rest.slice(slash);
    if (!up || !pathIsClean(path) || !up.paths.some((re) => re.test(path))) return notFound();
    if (url.search.length > 8192) return errorJson(414, "URI_TOO_LONG", "The address is too long.");
    const method = req.method.toUpperCase();
    if (!METHODS.includes(method) || !up.methods.has(method)) return errorJson(405, "METHOD_NOT_ALLOWED", "Method not allowed.", { allow: [...up.methods].join(", ") });
    const changes = method !== "GET";
    if (changes) {
      if (req.headers.get(csrf) !== "1") return errorJson(403, "FORBIDDEN", `Missing the ${csrf} header.`);
      const site = req.headers.get("sec-fetch-site"); // browsers send it; a sibling subdomain is "same-site", not ours
      if (site !== null && site !== "same-origin" && site !== "none") return errorJson(403, "FORBIDDEN", "Requests from other sites are not accepted.");
    }
    let org: string | undefined;
    if (orgHeader) {
      const v = req.headers.get(orgHeader);
      if (v !== null) {
        if (!ORG.test(v)) return errorJson(400, "BAD_ORGANIZATION", `The ${orgHeader} header is not valid.`);
        org = v;
      }
    }
    let body: Uint8Array | undefined;
    if (changes && req.body) {
      const b = await readCapped(req, maxBody);
      if (b === "too-large") return errorJson(413, "PAYLOAD_TOO_LARGE", "The request body is too large.");
      if (b.byteLength) {
        if (!/^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i.test(req.headers.get("content-type") ?? "")) {
          return errorJson(415, "UNSUPPORTED_MEDIA_TYPE", "Only JSON is accepted.");
        }
        body = b;
      }
    }
    let token: string | null;
    try {
      token = await deps.accessTokenFor(req);
    } catch (e) {
      return refusal(e);
    }
    if (!token) return errorJson(401, "UNAUTHORIZED", "Please sign in.");

    const stream = method === "GET" && /text\/event-stream/i.test(req.headers.get("accept") ?? "");
    const target = new URL(up.base.href.replace(/\/+$/, "") + path + url.search);
    if (target.origin !== up.base.origin || !target.pathname.startsWith(up.base.pathname.replace(/\/+$/, "") + "/")) return notFound();

    const call = async (t: string): Promise<Response> => {
      const headers = new Headers();
      for (const h of passIn) {
        const v = req.headers.get(h);
        if (v !== null && !(h === "content-type" && !body)) headers.set(h, v);
      }
      if (!headers.has("accept")) headers.set("accept", "application/json");
      // which page a change is for (qAuth offers only second steps that work there); never the caller's own word for it
      headers.delete("x-qauth-page-origin");
      const page = method === "GET" ? null : (fixedPage ?? req.headers.get("origin"));
      if (page) headers.set("x-qauth-page-origin", page);
      if (org !== undefined && orgHeader) headers.set(orgHeader, org);
      if (o.browser) {
        const ua = clean(req.headers.get("user-agent"));
        if (ua) headers.set("x-qauth-client-ua", ua);
        const a = clean(ip?.(req));
        if (a) headers.set("x-qauth-client-ip", a);
      }
      headers.set("authorization", `Bearer ${t}`); // the person's token, set last: nothing above can replace it
      const signal = stream ? req.signal : AbortSignal.any([req.signal, AbortSignal.timeout(timeout)]);
      return f(target.href, { method, headers, body: body as BodyInit | undefined, redirect: "manual", signal });
    };

    let res: Response;
    try {
      res = await call(token);
      // only an API that says the token is the problem (WWW-Authenticate: Bearer error="invalid_token") gets a renewed token; any other 401 is the API's own answer
      if (res.status === 401 && /invalid_token/i.test(res.headers.get("www-authenticate") ?? "")) {
        // the API refused a token that looked fine (e.g. the session was ended at qAuth): renew once and retry
        // (when it can't be renewed right now this throws, and the page gets the 503, never the API's 401)
        let t2: string | null;
        try {
          t2 = await deps.accessTokenFor(req, token);
        } catch (e) {
          await res.body?.cancel().catch(() => undefined);
          throw e;
        }
        if (t2 && t2 !== token) {
          await res.body?.cancel().catch(() => undefined);
          res = await call(t2);
        }
      }
    } catch (e) {
      if (e instanceof QAuthError) return refusal(e);
      if ((e as { name?: string }).name === "TimeoutError") return errorJson(504, "UPSTREAM_TIMEOUT", "The service did not answer in time.");
      if (req.signal.aborted) return new Response(null, { status: 499 });
      return errorJson(502, "UPSTREAM_UNAVAILABLE", "The service could not be reached.");
    }
    if (res.status >= 300 && res.status < 400 && res.status !== 304) {
      await res.body?.cancel().catch(() => undefined);
      return errorJson(502, "UPSTREAM_REDIRECT", "The service answered with a redirect.");
    }
    const ct = res.headers.get("content-type");
    if (ct && !types.some((re) => re.test(ct))) {
      await res.body?.cancel().catch(() => undefined);
      return errorJson(502, "UPSTREAM_BAD_TYPE", "The service answered with a type that is not passed on.");
    }
    const out = new Headers({
      "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox",
    });
    for (const h of SAFE_OUT) {
      const v = res.headers.get(h);
      if (v !== null) out.set(h, v);
    }
    if (ct && /^text\/event-stream/i.test(ct)) out.set("x-accel-buffering", "no");
    const noBody = res.status === 204 || res.status === 205 || res.status === 304;
    if (noBody || (ct && /^text\/event-stream/i.test(ct))) return new Response(noBody ? null : res.body, { status: res.status, headers: out });
    // an answer that is not a stream is read whole, up to the cap, before anything is sent: a longer one is a 502, not a half answer
    const tooLarge = () => errorJson(502, "UPSTREAM_TOO_LARGE", "The service's answer is too large.");
    const len = res.headers.get("content-length");
    if (len !== null && /^\d+$/.test(len) && Number(len) > maxResponse) {
      await res.body?.cancel().catch(() => undefined);
      return tooLarge();
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      const reader = res.body?.getReader();
      for (;;) {
        const r = reader ? await reader.read() : { done: true as const, value: undefined };
        if (r.done) break;
        total += r.value.byteLength;
        if (total > maxResponse) {
          await reader?.cancel().catch(() => undefined);
          return tooLarge();
        }
        chunks.push(r.value);
      }
    } catch (e) {
      if ((e as { name?: string }).name === "TimeoutError") return errorJson(504, "UPSTREAM_TIMEOUT", "The service did not answer in time.");
      if (req.signal.aborted) return new Response(null, { status: 499 });
      return errorJson(502, "UPSTREAM_UNAVAILABLE", "The service could not be reached.");
    }
    const answer = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      answer.set(c, at);
      at += c.byteLength;
    }
    return new Response(answer, { status: res.status, headers: out });
  };
}

function refusal(e: unknown): Response {
  if (e instanceof QAuthError) {
    const h: Record<string, string> = e.retryAfter !== undefined ? { "retry-after": String(e.retryAfter) } : {};
    return errorJson(e.status === 401 ? 401 : 503, e.status === 401 ? "UNAUTHORIZED" : e.code, e.status === 401 ? "Please sign in." : e.message, h);
  }
  return errorJson(502, "UPSTREAM_UNAVAILABLE", "The service could not be reached.");
}

/** Whether a path pattern is anchored at both ends as a whole: `^...$`, no multi-line flag, no top-level `|` ("^a|b$" matches any path ending in b). */
export function isAnchored(r: RegExp): boolean {
  const src = r.source;
  if (r.flags.includes("m") || !src.startsWith("^") || !src.endsWith("$")) return false;
  let backslashes = 0;
  for (let i = src.length - 2; i >= 0 && src[i] === "\\"; i--) backslashes++;
  if (backslashes % 2 === 1) return false; // the "$" is escaped
  let depth = 0;
  let inClass = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") i++;
    else if (inClass) inClass = c !== "]";
    else if (c === "[") inClass = true;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "|" && depth === 0) return false;
  }
  return true;
}
