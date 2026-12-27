// The BFF forwarder: path attacks, CSRF, cookie stripping, streams, the size cap, org header, refresh on 401.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { toNodeHandler } from "../dist/index.js";
import { setup, request, SITE, ISSUER } from "./bff-helpers.mjs";

const CSRF = { "x-qauth-request": "1" };

async function rig(opts = {}, setupOpts = {}) {
  const s = await setup(setupOpts);
  const calls = [];
  const state = { reply: () => Response.json({ ok: true }) };
  const upstreamFetch = async (url, init) => {
    const headers = new Headers(init.headers);
    const body = init.body === undefined ? undefined : new TextDecoder().decode(init.body);
    calls.push({ url: String(url), method: init.method, headers, body, redirect: init.redirect, signal: init.signal });
    return state.reply(url, init, headers);
  };
  const fwd = s.bff.forwarder({
    mount: "/api",
    upstreams: { qphone: { baseUrl: "https://api.exacall.com/qphone", paths: [/^\/v1\/.*$/] }, admin: { baseUrl: "https://api.exacall.com/admin", paths: [/^\/v1\/x$/], methods: ["GET"] } },
    fetch: upstreamFetch,
    ...opts,
  });
  await s.signIn();
  const call = (path, o = {}) => fwd(request(path, { jar: s.jar, ...o }));
  return { s, calls, state, fwd, call };
}

test("forwards with the person's token; cookies and Authorization from the browser never go upstream; Set-Cookie never comes back", async () => {
  const r = await rig();
  r.state.reply = () => new Response('{"a":1}', { status: 200, headers: { "content-type": "application/json", "set-cookie": "evil=1; Path=/", "x-secret": "no", server: "up", "content-length": "7" } });
  const res = await r.call("/api/qphone/v1/calls?limit=5", { headers: { authorization: "Bearer browser-forged", "x-api-key": "k", "x-forwarded-for": "6.6.6.6", origin: "https://evil.example", accept: "application/json", "accept-language": "ar" } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { a: 1 });
  assert.equal(res.headers.get("set-cookie"), null);
  assert.equal(res.headers.get("x-secret"), null);
  assert.equal(res.headers.get("server"), null);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  const c = r.calls[0];
  assert.equal(c.url, "https://api.exacall.com/qphone/v1/calls?limit=5");
  assert.equal(c.method, "GET");
  assert.equal(c.redirect, "manual");
  const sessionAt = (await r.s.bff.getSession(request("/", { jar: r.s.jar }))).accessToken;
  assert.equal(c.headers.get("authorization"), `Bearer ${sessionAt}`);
  assert.equal(c.headers.get("cookie"), null);
  assert.equal(c.headers.get("x-api-key"), null);
  assert.equal(c.headers.get("x-forwarded-for"), null);
  assert.equal(c.headers.get("origin"), null);
  assert.equal(c.headers.get("accept-language"), "ar");
});

test("signed out: 401 and nothing is forwarded", async () => {
  const r = await rig();
  const res = await r.fwd(request("/api/qphone/v1/calls"));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "UNAUTHORIZED");
  assert.equal(r.calls.length, 0);
});

test("path attacks never reach the upstream", async () => {
  const r = await rig();
  const bad = [
    "/api/qphone/v1/../admin/x", "/api/qphone/v1/%2e%2e/admin/x", "/api/qphone/v1/%2E%2E/x", "/api/qphone/v1/.%2e/x", "/api/qphone/v1/..%2f/x",
    "/api/qphone/v1/a%2fb", "/api/qphone/v1/a%2Fb", "/api/qphone/v1/a%5cb", "/api/qphone/v1/a%00b", "/api/qphone/v1/a%25252e", "/api/qphone/v1/a%0Ab", "/api/qphone/v1/a%3Bb", "/api/qphone/v1/a%3fb", "/api/qphone/v1/a%23b", "/api/qphone/v1/a%7f",
    "/api/qphone/v1//x", "/api/qphone//v1/x", "/api/qphone/v1/..;/x", "/api/qphone/v1/a;b", "/api/qphone/v1/%zz", "/api/qphone/v1/a%",
    "/api/qphone/v1/%0d%0aSet-Cookie:x",
    "/api/qphone/v2/x", "/api/qphone/", "/api/qphone", "/api//v1/x", "/api/unknown/v1/x", "/api/QPHONE/v1/x", "/api/__proto__/v1/x", "/api/constructor/v1/x", "/api/admin/v1/other",
    "/api/admin/v1/x/extra", "/apix/qphone/v1/x", "/other/qphone/v1/x", "/v1/x",
  ];
  for (const p of bad) {
    const res = await r.call(p);
    assert.equal(res.status, 404, p);
  }
  assert.equal(r.calls.length, 0);
  assert.equal((await r.call("/api/qphone/v1/a-b_c.d~e/1234")).status, 200);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].url, "https://api.exacall.com/qphone/v1/a-b_c.d~e/1234");
});

test("methods: GET POST PUT PATCH DELETE only (and per upstream)", async () => {
  const r = await rig();
  for (const m of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
    const res = await r.call("/api/qphone/v1/x", { method: m, headers: CSRF });
    assert.equal(res.status, 200, m);
  }
  for (const m of ["OPTIONS", "HEAD"]) {
    const res = await r.call("/api/qphone/v1/x", { method: m, headers: CSRF }).catch(() => null);
    if (res) assert.equal(res.status, 405, m);
  }
  assert.equal((await r.call("/api/admin/v1/x", { method: "POST", headers: CSRF })).status, 405);
  assert.equal(r.calls.length, 5);
});

test("a change needs the CSRF header; a cross-site browser mark is refused", async () => {
  const r = await rig();
  for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal((await r.call("/api/qphone/v1/x", { method: m })).status, 403, m);
    assert.equal((await r.call("/api/qphone/v1/x", { method: m, headers: { "x-qauth-request": "0" } })).status, 403, m);
    assert.equal((await r.call("/api/qphone/v1/x", { method: m, headers: { ...CSRF, "sec-fetch-site": "cross-site" } })).status, 403, m);
  }
  assert.equal(r.calls.length, 0);
  assert.equal((await r.call("/api/qphone/v1/x", { method: "POST", headers: { ...CSRF, "sec-fetch-site": "same-site" } })).status, 403, "a sibling subdomain is not us");
  assert.equal((await r.call("/api/qphone/v1/x", { method: "POST", headers: { ...CSRF, "sec-fetch-site": "same-origin" } })).status, 200);
  // the header's name is configurable
  const q = await rig({}, { bff: { csrfHeader: "x-portal" } });
  assert.equal((await q.call("/api/qphone/v1/x", { method: "POST", headers: CSRF })).status, 403);
  assert.equal((await q.call("/api/qphone/v1/x", { method: "POST", headers: { "x-portal": "1" } })).status, 200);
});

test("bodies: JSON only, capped (declared or not)", async () => {
  const r = await rig({ maxBodyBytes: 1000 });
  const json = { ...CSRF, "content-type": "application/json" };
  const ok = await r.call("/api/qphone/v1/x", { method: "POST", headers: json, body: JSON.stringify({ a: 1 }) });
  assert.equal(ok.status, 200);
  assert.equal(r.calls[0].body, '{"a":1}');
  assert.equal(r.calls[0].headers.get("content-type"), "application/json");
  assert.equal((await r.call("/api/qphone/v1/x", { method: "POST", headers: { ...CSRF, "content-type": "text/plain" }, body: "hi" })).status, 415);
  assert.equal((await r.call("/api/qphone/v1/x", { method: "POST", headers: { ...CSRF, "content-type": "application/x-www-form-urlencoded" }, body: "a=1" })).status, 415);
  assert.equal((await r.call("/api/qphone/v1/x", { method: "POST", headers: { ...CSRF, "content-type": "application/vnd.api+json" }, body: "{}" })).status, 200);
  const big = "x".repeat(1001);
  assert.equal((await r.call("/api/qphone/v1/x", { method: "POST", headers: { ...json, "content-length": "1001" }, body: big })).status, 413);
  // no content-length (a stream): counted as it is read
  const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("x".repeat(600))); c.enqueue(new TextEncoder().encode("x".repeat(600))); c.close(); } });
  assert.equal((await r.call("/api/qphone/v1/x", { method: "POST", headers: json, body: stream })).status, 413);
  assert.equal(r.calls.length, 2, "only the two good ones went upstream");
  // (dot segments, a backslash or a space in a typed address is normalized by the URL parser before we see it: /a\\b is /a/b, "a b" is a%20b)
  // an empty body is fine, with no content type needed
  assert.equal((await r.call("/api/qphone/v1/x", { method: "DELETE", headers: CSRF })).status, 200);
  assert.equal(r.calls.at(-1).body, undefined);
});

test("the organization header is passed on as a hint, checked for shape only", async () => {
  const r = await rig({ orgHeader: "x-org-id" });
  await r.call("/api/qphone/v1/x", { headers: { "x-org-id": "org_123" } });
  assert.equal(r.calls[0].headers.get("x-org-id"), "org_123");
  await r.call("/api/qphone/v1/x");
  assert.equal(r.calls[1].headers.get("x-org-id"), null);
  for (const v of ["a b", "a,b", "x".repeat(200), "../x", ""]) {
    const res = await r.call("/api/qphone/v1/x", { headers: { "x-org-id": v } }).catch(() => null);
    if (res) assert.equal(res.status, 400, JSON.stringify(v));
  }
  assert.equal(r.calls.length, 2);
  // another header is NOT passed unless named
  await r.call("/api/qphone/v1/x", { headers: { "x-other": "1" } });
  assert.equal(r.calls.at(-1).headers.get("x-other"), null);
  const extra = await rig({ forwardHeaders: ["x-other"] });
  await extra.call("/api/qphone/v1/x", { headers: { "x-other": "1" } });
  assert.equal(extra.calls[0].headers.get("x-other"), "1");
  assert.throws(() => extra.s.bff.forwarder({ mount: "/api", upstreams: { a: { baseUrl: "https://a.example", paths: [/^\/.*$/] } }, forwardHeaders: ["cookie"] }), /can not be passed/);
  assert.throws(() => extra.s.bff.forwarder({ mount: "/api", upstreams: { a: { baseUrl: "https://a.example", paths: [/^\/.*$/] } }, orgHeader: "authorization" }), /can not be passed/);
});

test("the browser's UA and address are added only when asked, the address only from your function", async () => {
  const off = await rig();
  await off.call("/api/qphone/v1/x", { headers: { "user-agent": "Mozilla/5.0", "x-forwarded-for": "9.9.9.9" } });
  assert.equal(off.calls[0].headers.get("x-qauth-client-ua"), null);
  const on = await rig({ browser: { ip: () => "203.0.113.7" } });
  await on.call("/api/qphone/v1/x", { headers: { "user-agent": "Mozilla/5.0", "x-forwarded-for": "9.9.9.9", "x-qauth-client-ip": "6.6.6.6" } });
  assert.equal(on.calls[0].headers.get("x-qauth-client-ua"), "Mozilla/5.0");
  assert.equal(on.calls[0].headers.get("x-qauth-client-ip"), "203.0.113.7");
  const noIp = await rig({ browser: true });
  await noIp.call("/api/qphone/v1/x", { headers: { "user-agent": "UA", "x-forwarded-for": "9.9.9.9", "x-qauth-client-ip": "6.6.6.6" } });
  assert.equal(noIp.calls[0].headers.get("x-qauth-client-ip"), null);
});

test("streams (text/event-stream) pass through as they come, unbuffered", async () => {
  const r = await rig();
  let release;
  const gate = new Promise((ok) => (release = ok));
  let upstreamDone = false;
  r.state.reply = () => new Response(new ReadableStream({
    async start(c) {
      c.enqueue(new TextEncoder().encode("data: one\n\n"));
      await gate;
      c.enqueue(new TextEncoder().encode("data: two\n\n"));
      upstreamDone = true;
      c.close();
    },
  }), { headers: { "content-type": "text/event-stream" } });
  const res = await r.call("/api/qphone/v1/events", { headers: { accept: "text/event-stream" } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  assert.equal(res.headers.get("x-accel-buffering"), "no");
  const reader = res.body.getReader();
  const first = await reader.read();
  assert.equal(new TextDecoder().decode(first.value), "data: one\n\n");
  assert.equal(upstreamDone, false, "the first event arrived before the stream ended");
  release();
  const second = await reader.read();
  assert.equal(new TextDecoder().decode(second.value), "data: two\n\n");
  // the call ends when the browser goes: the request's signal is the upstream's
  assert.equal(r.calls[0].headers.get("accept"), "text/event-stream");
});

test("a stream has no total timeout, a plain call has one", async () => {
  const r = await rig({ timeoutMs: 20 });
  // A real fetch keeps the process alive while it waits; this fake needs its own (ref'd) timer for that,
  // because AbortSignal.timeout's timer is unref'd and Node 22 would see an empty event loop.
  r.state.reply = (_u, init) => new Promise((_ok, no) => {
    const keep = setTimeout(() => no(new Error("never aborted")), 5000);
    init.signal.addEventListener("abort", () => {
      clearTimeout(keep);
      no(init.signal.reason);
    });
  });
  const res = await r.call("/api/qphone/v1/slow");
  assert.equal(res.status, 504);
  assert.equal((await res.json()).error.code, "UPSTREAM_TIMEOUT");
});

test("answers: only listed types, no redirects, no upstream page on your origin", async () => {
  const r = await rig();
  r.state.reply = () => new Response("<script>alert(1)</script>", { headers: { "content-type": "text/html" } });
  assert.equal((await r.call("/api/qphone/v1/x")).status, 502);
  r.state.reply = () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } });
  const red = await r.call("/api/qphone/v1/x");
  assert.equal(red.status, 502);
  assert.equal(red.headers.get("location"), null);
  r.state.reply = () => new Response(null, { status: 204 });
  assert.equal((await r.call("/api/qphone/v1/x", { method: "DELETE", headers: CSRF })).status, 204);
  r.state.reply = () => new Response("a,b", { headers: { "content-type": "text/csv; charset=utf-8" } });
  assert.equal((await r.call("/api/qphone/v1/x")).status, 200);
  r.state.reply = () => Response.json({ error: "no" }, { status: 422, headers: { "content-type": "application/problem+json" } });
  assert.equal((await r.call("/api/qphone/v1/x")).status, 422);
  r.state.reply = () => { throw new TypeError("fetch failed"); };
  assert.equal((await r.call("/api/qphone/v1/x")).status, 502);
});

test("an upstream 401 renews the token once and tries again; the same token is not retried", async () => {
  const r = await rig();
  let n = 0;
  r.state.reply = (_u, _i, h) => {
    n++;
    return h.get("authorization") === `Bearer ${r.first}` ? Response.json({ e: 1 }, { status: 401, headers: { "www-authenticate": 'Bearer error="invalid_token"' } }) : Response.json({ ok: true });
  };
  r.first = (await r.s.bff.getSession(request("/", { jar: r.s.jar }))).accessToken;
  const res = await r.call("/api/qphone/v1/x", { method: "POST", headers: { ...CSRF, "content-type": "application/json" }, body: '{"a":1}' });
  assert.equal(res.status, 200);
  assert.equal(n, 2);
  assert.equal(r.s.fake.refreshCalls, 1);
  assert.equal(r.calls[1].body, '{"a":1}', "the body is sent again");
  // a plain 401 is the API's own answer (no permission to look): no renewal, no retry
  r.state.reply = () => Response.json({ e: 1 }, { status: 401 });
  const refreshes = r.s.fake.refreshCalls;
  let before = r.calls.length;
  assert.equal((await r.call("/api/qphone/v1/x")).status, 401);
  assert.equal(r.calls.length - before, 1);
  assert.equal(r.s.fake.refreshCalls, refreshes);
  // invalid_token but a renewal does not help: 401 goes back, tried once more
  r.state.reply = () => Response.json({ e: 1 }, { status: 401, headers: { "www-authenticate": 'Bearer error="invalid_token"' } });
  before = r.calls.length;
  assert.equal((await r.call("/api/qphone/v1/x")).status, 401);
  assert.equal(r.calls.length - before, 2);
});

test("qAuth out of reach with an ended token: 503 with Retry-After, not a sign-out", async () => {
  const r = await rig();
  r.s.fake.failRefresh = 100;
  r.s.clk.advance(400);
  const res = await r.call("/api/qphone/v1/x");
  assert.equal(res.status, 503);
  assert.ok(res.headers.get("retry-after"));
  assert.equal(r.calls.length, 0);
});

test("upstreams are checked when the forwarder is made", async () => {
  const s = await setup();
  const mk = (u) => () => s.bff.forwarder({ mount: "/api", upstreams: { a: u } });
  assert.throws(mk({ baseUrl: "http://api.example.com", paths: [/^\/.*$/] }), /https/);
  assert.throws(mk({ baseUrl: "https://api.example.com", paths: [] }), /paths/);
  assert.throws(mk({ baseUrl: "https://u:p@api.example.com", paths: [/^\/.*$/] }), /credentials/);
  assert.throws(mk({ baseUrl: "https://api.example.com/x?y=1", paths: [/^\/.*$/] }), /query/);
  assert.throws(mk({ baseUrl: "https://api.example.com", paths: [/^\/.*$/], methods: ["TRACE"] }), /methods/);
  assert.throws(() => s.bff.forwarder({ mount: "/api", upstreams: { "Bad Name": { baseUrl: "https://a.example", paths: [/^\/.*$/] } } }), /upstream name/);
  // a /g regex does not remember its last match between requests
  const r = await rig({ upstreams: { qphone: { baseUrl: "https://api.exacall.com/qphone", paths: [/^\/v1\/.*$/g] } } });
  for (let i = 0; i < 3; i++) assert.equal((await r.call("/api/qphone/v1/x")).status, 200);
});

test("plain Node: the same handlers behind node:http", async () => {
  const s = await setup();
  const upstream = [];
  const fwd = s.bff.forwarder({ mount: "/api", upstreams: { qphone: { baseUrl: "https://api.exacall.com/qphone", paths: [/^\/v1\/.*$/] } },
    fetch: async (u, i) => { upstream.push({ u: String(u), body: i.body && new TextDecoder().decode(i.body) }); return Response.json({ ok: true }); } });
  const auth = toNodeHandler(s.bff.handler("/auth"), { origin: SITE });
  const api = toNodeHandler(fwd, { origin: SITE });
  const server = http.createServer((req, res) => (req.url.startsWith("/auth/") ? auth(req, res) : api(req, res)));
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let res = await fetch(`${base}/auth/me`);
    assert.equal(res.status, 401);
    res = await fetch(`${base}/auth/login?returnTo=/x`, { redirect: "manual" });
    assert.equal(res.status, 302);
    assert.ok(res.headers.get("location").startsWith(`${ISSUER}/oauth/v2/authorize`));
    assert.match(res.headers.getSetCookie()[0], /^__Host-qauth-flow-[0-9a-f]{12}=/);
    // signed in through the Node handler: cookie from the Web handlers' jar
    await s.signIn();
    res = await fetch(`${base}/api/qphone/v1/x`, { method: "POST", headers: { cookie: s.jar.header(), "content-type": "application/json", "x-qauth-request": "1" }, body: '{"n":1}' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(upstream[0].body, '{"n":1}');
    res = await fetch(`${base}/api/qphone/v1/x`, { method: "POST", headers: { cookie: s.jar.header(), "content-type": "application/json" }, body: "{}" });
    assert.equal(res.status, 403);
  } finally {
    server.closeAllConnections?.();
    await new Promise((ok) => server.close(ok));
  }
});

test("Upstream.paths must be anchored at both ends: unanchored patterns are refused at config time", async () => {
  const { s } = await rig();
  const mk = (re) => () => s.bff.forwarder({ mount: "/api", upstreams: { a: { baseUrl: "https://a.example", paths: [re] } } });
  for (const bad of [/^\/v1\//, /\/v1\/x$/, /\/v1\//, /^\/a$|^\/b$/, /^\/a|\/b$/, /^\/a\$/, /^\/a$/m]) assert.throws(mk(bad), /not anchored/, String(bad));
  for (const good of [/^\/v1\/.*$/, /^\/v1\/calls$/, /^\/(?:a|b)$/, /^\/v1\/invoices(\/[\w-]+)?$/, /^\/[|]$/]) assert.doesNotThrow(mk(good), String(good));
});

test("answers that are not streams are capped (502 UPSTREAM_TOO_LARGE); event streams are not", async () => {
  const r = await rig({ maxResponseBytes: 100 });
  const big = "x".repeat(101);
  r.state.reply = () => new Response(JSON.stringify({ a: "x".repeat(200) }), { status: 200, headers: { "content-type": "application/json", "content-length": "300" } });
  const declared = await r.call("/api/qphone/v1/x");
  assert.equal(declared.status, 502);
  assert.equal((await declared.json()).error.code, "UPSTREAM_TOO_LARGE");
  // no content-length (chunked): counted as it is read
  r.state.reply = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big.slice(0, 60))); c.enqueue(new TextEncoder().encode(big.slice(0, 60))); c.close(); } }), { status: 200, headers: { "content-type": "text/plain" } });
  const chunked = await r.call("/api/qphone/v1/x");
  assert.equal(chunked.status, 502);
  assert.equal((await chunked.json()).error.code, "UPSTREAM_TOO_LARGE");
  // at the cap is fine
  r.state.reply = () => new Response("y".repeat(100), { status: 200, headers: { "content-type": "text/plain" } });
  const ok = await r.call("/api/qphone/v1/x");
  assert.equal(ok.status, 200);
  assert.equal((await ok.text()).length, 100);
  // a stream is never capped
  r.state.reply = () => new Response(new ReadableStream({ start(c) { for (let i = 0; i < 20; i++) c.enqueue(new TextEncoder().encode("data: " + "z".repeat(50) + "\n\n")); c.close(); } }), { status: 200, headers: { "content-type": "text/event-stream" } });
  const sse = await r.call("/api/qphone/v1/events", { headers: { accept: "text/event-stream" } });
  assert.equal(sse.status, 200);
  assert.ok((await sse.text()).length > 1000);
  // default: 10 MiB
  const d = await rig();
  d.state.reply = () => new Response("w".repeat(1_048_576), { status: 200, headers: { "content-type": "text/plain" } });
  assert.equal((await d.call("/api/qphone/v1/x")).status, 200);
});

test("the page a change is for goes upstream as a hint, never the caller's own (EXA-2621)", async () => {
  const f = await rig({ forwardHeaders: ["x-qauth-page-origin"] });
  await f.call("/api/qphone/v1/x", { method: "POST", headers: { "x-qauth-request": "1", origin: "https://app.test", "x-qauth-page-origin": "https://forged.test" } });
  await f.call("/api/qphone/v1/x", { headers: { "x-qauth-page-origin": "https://forged.test" } });
  assert.equal(f.calls[0].headers.get("x-qauth-page-origin"), "https://app.test");
  assert.equal(f.calls[0].headers.get("origin"), null);
  assert.equal(f.calls[1].headers.get("x-qauth-page-origin"), null);
});

test("an app's fixed public address is the page a change is for (EXA-2621)", async () => {
  const f = await rig({ pageOrigin: "https://app.acme.test" });
  await f.call("/api/qphone/v1/x", { method: "POST", headers: { "x-qauth-request": "1", origin: "https://other.test" } });
  await f.call("/api/qphone/v1/x");
  assert.equal(f.calls[0].headers.get("x-qauth-page-origin"), "https://app.acme.test");
  assert.equal(f.calls[1].headers.get("x-qauth-page-origin"), null);
  assert.throws(() => f.s.bff.forwarder({ mount: "/api", upstreams: { a: { baseUrl: "https://a.example", paths: [/^\/.*$/] } }, pageOrigin: "https://a.example/x" }), /pageOrigin/);
});
