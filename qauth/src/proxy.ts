/**
 * The proxy for qAuth's ready-made screens (@isdlc.ai/qauth-screens): mount
 * it on YOUR backend (e.g. at /qauth). The screens call it from the
 * browser; it forwards to qAuth with the signed-in person's access token
 * from your server session. Tokens never reach the browser, and people never
 * talk to qAuth directly.
 *
 *   // Next.js route handler app/qauth/[...path]/route.ts
 *   const proxy = qauthProxy({ baseUrl: process.env.QAUTH_URL!, mount: "/qauth",
 *     accessToken: async (req) => (await getSession(req))?.accessToken ?? null });
 *   export const GET = proxy, POST = proxy, PUT = proxy, PATCH = proxy, DELETE = proxy;
 *
 * Rules: only qAuth's /v1/me/* and /v1/orgs/* paths, starting,
 * resending and checking an action verification (never consuming one: that
 * is your backend's own call), and sending a one-time code for an action
 * (POST /v1/codes; never checking one: your backend checks it, in the same
 * request that does the action, and names the purpose itself); no "..", no encoded
 * slashes or dots; a request that changes something must carry the header
 * "x-qauth-request: 1" (a cross-site form cannot add it: CSRF protection);
 * only JSON goes through (and a 429's Retry-After), no cookies either way. One exception: a session's
 * stream (GET /v1/me/sessions/{sid}/events, instant sign-out) is passed
 * through as it comes (text/event-stream, never buffered), and ends when the
 * browser goes. Your host must not buffer it either (on Next.js, Node
 * runtime route handlers stream; behind nginx the answer says
 * X-Accel-Buffering: no).
 */

import { QAuthError } from "./errors.js";
import { checkedPageOrigin } from "./verify.js";

export interface ProxyOptions {
  /** qAuth's address, e.g. https://auth.example.com */
  baseUrl: string;
  /** Where the proxy is mounted on your site, e.g. "/qauth". */
  mount: string;
  /** The signed-in person's access token from YOUR session (null = not signed in). */
  accessToken: (req: Request) => Promise<string | null> | string | null;
  fetch?: typeof fetch;
  /**
   * Your app's own public address (e.g. "https://app.example.com"), for an app
   * behind a reverse proxy: qAuth is told it as the page a change is for, so it
   * offers only second steps that work there. It must be your fixed public
   * address: never build it from the request (Host, Origin, X-Forwarded-*).
   * Default: the request's Origin header.
   */
  pageOrigin?: string;
}

const allowed = /^\/v1\/(me|orgs)(\/[A-Za-z0-9._~-]+)*\/?$|^\/v1\/verifications(\/[A-Za-z0-9_-]+\/(resend|check))?\/?$|^\/v1\/codes\/?$/;

function json(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ success: false, status, message: code, error: { code, message } }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export function qauthProxy(o: ProxyOptions): (req: Request) => Promise<Response> {
  const base = o.baseUrl.replace(/\/+$/, "");
  const mount = "/" + o.mount.replace(/^\/+|\/+$/g, "");
  const f = o.fetch ?? globalThis.fetch.bind(globalThis);
  const fixed = checkedPageOrigin(o.pageOrigin);
  return async (req: Request) => {
    const url = new URL(req.url);
    const raw = url.pathname; // still percent-encoded
    if (!raw.startsWith(mount + "/")) return json(404, "RESOURCE_NOT_FOUND", "Not found.");
    const path = raw.slice(mount.length);
    if (/%2f|%5c|%2e|%00|\\|\/\.\.?(\/|$)|\/\//i.test(path) || !allowed.test(path)) {
      return json(404, "RESOURCE_NOT_FOUND", "Not found.");
    }
    const method = req.method.toUpperCase();
    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) return json(405, "METHOD_NOT_ALLOWED", "Method not allowed.");
    if (method !== "GET" && req.headers.get("x-qauth-request") !== "1") {
      return json(403, "FORBIDDEN", "Missing the x-qauth-request header.");
    }
    let token: string | null | undefined;
    try {
      token = await o.accessToken(req);
    } catch (e) {
      // no token right now (the refresh could not be done) is not "signed out"
      if (!(e instanceof QAuthError) || e.status === 401) throw e;
      const res = json(e.status || 503, e.code, e.message);
      if (e.retryAfter !== undefined) res.headers.set("retry-after", String(e.retryAfter));
      return res;
    }
    if (!token) return json(401, "UNAUTHORIZED", "Please sign in.");
    const stream = method === "GET" && /^\/v1\/me\/sessions\/[A-Za-z0-9._~-]+\/events\/?$/.test(path);
    const headers: Record<string, string> = { accept: stream ? "text/event-stream" : "application/json", authorization: `Bearer ${token}` };
    const language = req.headers.get("accept-language"); // qAuth writes its texts in it
    if (language) headers["accept-language"] = language;
    let body: string | undefined;
    // which page a change is for: qAuth then offers only second steps that work there
    const page = method === "GET" ? null : (fixed ?? req.headers.get("origin"));
    if (page) headers["x-qauth-page-origin"] = page;
    if (method !== "GET") {
      body = await req.text();
      if (body) headers["content-type"] = "application/json";
    }
    const res = await f(base + path + url.search, { method, headers, body, redirect: "manual", signal: stream ? req.signal : undefined });
    if (stream && res.ok && res.body && (res.headers.get("content-type") ?? "").startsWith("text/event-stream")) {
      return new Response(res.body, {
        status: res.status,
        headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" },
      });
    }
    const out = new Headers({ "content-type": res.headers.get("content-type") ?? "application/json", "cache-control": "no-store" });
    const wait = res.headers.get("retry-after");
    if (wait && /^\d+$/.test(wait.trim())) out.set("retry-after", wait.trim()); // a 429's wait, so the screens can count it down
    const bodiless = res.status === 204 || res.status === 205 || res.status === 304; // a Response of these takes no body
    return new Response(bodiless ? null : await res.text(), { status: res.status, headers: out });
  };
}
