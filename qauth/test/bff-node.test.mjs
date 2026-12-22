// toNodeHandler against a real node:http server (EXA-1991): a broken stream is
// not ended as a whole one, nothing is left listening or open, and the
// handler's promise never rejects.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { toNodeHandler, qauthProxy } from "../dist/index.js";
import { setup, SITE } from "./bff-helpers.mjs";

const until = async (what, ok) => {
  for (let i = 0; i < 500; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`timed out: ${what}`);
};

async function listen(t, onRequest) {
  const server = http.createServer(onRequest);
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

/** The handler behind node:http; `runs` holds what each call's promise came to. */
async function serve(t, handler, before) {
  const node = toNodeHandler(handler, { origin: SITE });
  const runs = [];
  const base = await listen(t, (req, res) => {
    before?.(req, res);
    const run = { settled: false, error: undefined };
    runs.push(run);
    node(req, res).then(() => (run.settled = true), (e) => Object.assign(run, { settled: true, error: e }));
  });
  const settled = async () => {
    await until("every handler promise settled", () => runs.every((r) => r.settled));
    assert.deepEqual(runs.filter((r) => r.error), [], "no handler promise rejected");
  };
  return { base, runs, settled };
}

/** A signed-in forwarder whose API is a real server at `local`, and the browser's headers. */
async function forwarder(local) {
  const s = await setup();
  const fwd = s.bff.forwarder({
    mount: "/api",
    upstreams: { a: { baseUrl: "https://api.example.com", paths: [/^\/v1\/.*$/] } },
    fetch: (url, init) => fetch(local + new URL(url).pathname, init),
  });
  await s.signIn();
  return { fwd, headers: { cookie: s.jar.header() } };
}

/** An upstream that sends the start of an answer and then waits to be told to drop it. */
async function droppable(t, type, first) {
  const up = { drop: null, closed: 0 };
  up.url = await listen(t, (_req, res) => {
    res.writeHead(200, { "content-type": type });
    res.write(first);
    res.on("close", () => up.closed++);
    up.drop = () => res.destroy();
  });
  return up;
}

async function dropsMidStream(t, up, handler, path, headers) {
  const app = await serve(t, handler);
  const res = await fetch(app.base + path, { headers, signal: AbortSignal.timeout(5000) });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), "data: one\n\n");
  up.drop();
  await assert.rejects(async () => {
    while (!(await reader.read()).done);
  }, "a cut-off stream must not look complete");
  await app.settled();
}

test("the upstream drops a forwarded stream: the browser's read fails", async (t) => {
  const up = await droppable(t, "text/event-stream", "data: one\n\n");
  const { fwd, headers } = await forwarder(up.url);
  await dropsMidStream(t, up, fwd, "/api/a/v1/events", headers);
});

test("the upstream drops a /qauth stream: the browser's read fails", async (t) => {
  const up = await droppable(t, "text/event-stream", "data: one\n\n");
  const proxy = qauthProxy({ baseUrl: up.url, mount: "/qauth", accessToken: () => "t" });
  await dropsMidStream(t, up, proxy, "/qauth/v1/me/sessions/s1/events", {});
});

test("the browser leaving mid-stream cancels the upstream", async (t) => {
  const up = await droppable(t, "text/event-stream", "data: one\n\n");
  const proxy = qauthProxy({ baseUrl: up.url, mount: "/qauth", accessToken: () => "t" });
  const app = await serve(t, proxy);
  const ac = new AbortController();
  const res = await fetch(`${app.base}/qauth/v1/me/sessions/s1/events`, { signal: ac.signal });
  await res.body.getReader().read();
  ac.abort();
  await until("the upstream connection closed", () => up.closed === 1);
  await app.settled();
});

test("the browser leaving before the answer, many times: every stream is cancelled", async (t) => {
  let asked = 0;
  let cancelled = 0;
  // an upstream call that does not watch the signal and answers after the browser has gone
  const app = await serve(t, async (req) => {
    asked++;
    await new Promise((ok) => req.signal.addEventListener("abort", ok, { once: true }));
    return new Response(new ReadableStream({ cancel: () => void cancelled++ }), { headers: { "content-type": "text/event-stream" } });
  });
  for (let i = 0; i < 20; i++) {
    const ac = new AbortController();
    const gone = assert.rejects(fetch(app.base, { signal: ac.signal }));
    await until("the backend was asked", () => asked === i + 1);
    ac.abort();
    await gone;
  }
  await until("every stream cancelled", () => cancelled === 20);
  await app.settled();
});

test("a slow reader over many chunks: the listener count stays flat", async (t) => {
  const chunk = new Uint8Array(256 * 1024);
  const chunks = 64;
  const seen = { close: [], drain: [], waits: 0 };
  let out;
  let sent = 0;
  const warnings = [];
  const warn = (w) => warnings.push(w.name);
  process.on("warning", warn);
  t.after(() => process.off("warning", warn));
  const app = await serve(t, async () => new Response(new ReadableStream({
    pull(c) {
      seen.close.push(out.listenerCount("close"));
      seen.drain.push(out.listenerCount("drain"));
      if (sent++ === chunks) c.close();
      else c.enqueue(chunk);
    },
  })), (_req, res) => {
    out = res;
    const once = res.once.bind(res);
    res.once = (ev, fn) => {
      if (ev === "drain") seen.waits++;
      return once(ev, fn);
    };
  });
  const got = await new Promise((ok, bad) => {
    http.get(app.base, (res) => {
      let n = 0;
      res.on("data", (d) => {
        n += d.length;
        res.pause();
        setTimeout(() => res.resume(), 1);
      });
      res.on("end", () => ok(n));
      res.on("error", bad);
    }).on("error", bad);
  });
  assert.equal(got, chunks * chunk.length);
  assert.ok(seen.waits > 10, `the reader was slow: ${seen.waits} waits`);
  const spread = (a) => Math.max(...a) - Math.min(...a);
  assert.ok(spread(seen.close) <= 1, `close listeners: ${seen.close}`);
  assert.ok(spread(seen.drain) <= 1, `drain listeners: ${seen.drain}`);
  assert.deepEqual(warnings.filter((w) => w === "MaxListenersExceededWarning"), []);
  await app.settled();
});

test("a JSON answer the upstream drops is a 502", async (t) => {
  const up = await droppable(t, "application/json", '{"a":');
  const { fwd, headers } = await forwarder(up.url);
  const app = await serve(t, fwd);
  const answer = fetch(`${app.base}/api/a/v1/x`, { headers });
  await until("the upstream was asked", () => up.drop);
  await new Promise((r) => setTimeout(r, 50));
  up.drop();
  const res = await answer;
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error.code, "UPSTREAM_UNAVAILABLE");
  await app.settled();
});

test("headers that cannot be used answer 500; the promise does not reject", async (t) => {
  let cancelled = 0;
  // request side: a name that Headers refuses
  const asked = await serve(t, async () => new Response("ok"), (req) => (req.headers[":path"] = "/"));
  assert.equal((await fetch(asked.base, { signal: AbortSignal.timeout(5000) })).status, 500);
  await asked.settled();
  // answer side: a value Headers allows and node:http refuses
  const answered = await serve(t, async () => new Response(new ReadableStream({ cancel: () => void cancelled++ }), {
    headers: { "set-cookie": "a=1", "x-first": "1", "x-bad": "a\u0001b" },
  }));
  const res = await fetch(answered.base, { signal: AbortSignal.timeout(5000) });
  assert.equal(res.status, 500);
  assert.equal((await res.json()).error.code, "INTERNAL");
  assert.equal(res.headers.get("x-first"), null);
  assert.equal(res.headers.get("set-cookie"), null);
  assert.equal(cancelled, 1);
  await answered.settled();
});

/** A request written by hand (HTTP/1.0 has no chunked framing); resolves to the answer and how the connection ended. */
function raw(base, request) {
  return new Promise((ok) => {
    let text = "";
    let error;
    const s = net.connect(Number(new URL(base).port), "127.0.0.1", () => s.write(request));
    s.setTimeout(5000, () => s.destroy(new Error("timeout")));
    s.on("data", (d) => (text += d));
    s.on("error", (e) => (error = e.code ?? e.message));
    s.on("close", () => ok({ text, error }));
  });
}

test("HTTP/1.0: a stream the upstream drops resets the connection; a whole one closes cleanly", async (t) => {
  const up = await droppable(t, "text/event-stream", "data: one\n\n");
  const proxy = qauthProxy({ baseUrl: up.url, mount: "/qauth", accessToken: () => "t" });
  const app = await serve(t, proxy);
  const cut = raw(app.base, "GET /qauth/v1/me/sessions/s1/events HTTP/1.0\r\n\r\n");
  await until("the upstream was asked", () => up.drop);
  await new Promise((r) => setTimeout(r, 100));
  up.drop();
  const got = await cut;
  assert.match(got.text, /data: one/);
  assert.equal(got.error, "ECONNRESET");
  await app.settled();
  const whole = await serve(t, async () => new Response("all"));
  const done = await raw(whole.base, "GET / HTTP/1.0\r\n\r\n");
  assert.equal(done.error, undefined);
  assert.match(done.text, /\r\n\r\nall$/);
});

test("a handler that answers nothing is a 500", async (t) => {
  const app = await serve(t, async () => undefined);
  const res = await fetch(app.base, { signal: AbortSignal.timeout(5000) });
  assert.equal(res.status, 500);
  assert.equal((await res.json()).error.code, "INTERNAL");
  await app.settled();
});

test("a stream that breaks before its first byte has a status and fails; it is not an empty reply", async (t) => {
  let drop;
  const app = await serve(t, async () => new Response(new ReadableStream({ start: (c) => void (drop = () => c.error(new Error("upstream"))) })));
  const answer = fetch(app.base, { signal: AbortSignal.timeout(5000) });
  await until("asked", () => drop);
  await new Promise((r) => setTimeout(r, 50));
  drop();
  const res = await answer;
  assert.equal(res.status, 200);
  await assert.rejects(res.text());
  await app.settled();
});

test("a quiet event stream is open before its first event", async (t) => {
  const app = await serve(t, async () => new Response(new ReadableStream({}), { headers: { "content-type": "text/event-stream" } }));
  const ac = new AbortController();
  const res = await fetch(app.base, { signal: AbortSignal.any([ac.signal, AbortSignal.timeout(2000)]) });
  assert.equal(res.status, 200);
  ac.abort();
  await app.settled();
});

test("good answers: the connection is used again; HEAD, 204, 304 and several cookies", async (t) => {
  const ports = new Set();
  const app = await serve(t, async (req) => {
    const what = new URL(req.url).pathname;
    if (what === "/204") return new Response(null, { status: 204 });
    if (what === "/304") return new Response(null, { status: 304, headers: { etag: '"a"' } });
    const headers = new Headers({ "content-type": "text/plain" });
    headers.append("set-cookie", "a=1; Path=/");
    headers.append("set-cookie", "b=2; Expires=Thu, 01 Jan 2099 00:00:00 GMT");
    return new Response("body", { headers });
  }, (req) => ports.add(req.socket.remotePort));
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());
  const get = (path, method = "GET") => new Promise((ok, bad) => {
    http.request(app.base + path, { agent, method, timeout: 5000 }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => ok({ status: res.statusCode, headers: res.headers, body }));
      res.on("error", bad);
    }).on("error", bad).end();
  });
  const first = await get("/a");
  assert.equal(first.body, "body");
  assert.deepEqual(first.headers["set-cookie"], ["a=1; Path=/", "b=2; Expires=Thu, 01 Jan 2099 00:00:00 GMT"]);
  for (const [path, status, body] of [["/204", 204, ""], ["/304", 304, ""], ["/a", 200, "body"]]) {
    const r = await get(path);
    assert.deepEqual([r.status, r.body], [status, body], path);
  }
  assert.equal(ports.size, 1, "one connection for all four");
  // HEAD: no body. (node:http itself then closes a HEAD answer of unstated length, so no claim about the connection.)
  const head = await get("/a", "HEAD");
  assert.deepEqual([head.status, head.body, head.headers["content-type"]], [200, "", "text/plain"]);
  await app.settled();
});

test("the browser leaving while the handler waits for it to read: the stream is cancelled", async (t) => {
  let cancelled = 0;
  let waiting = 0;
  const app = await serve(t, async () => new Response(new ReadableStream({
    pull: (c) => c.enqueue(new Uint8Array(256 * 1024)),
    cancel: () => void cancelled++,
  })), (_req, res) => {
    const once = res.once.bind(res);
    res.once = (ev, fn) => {
      if (ev === "drain") waiting++;
      return once(ev, fn);
    };
  });
  const req = http.get(app.base, (res) => res.pause()).on("error", () => undefined);
  await until("a drain wait", () => waiting > 0);
  await new Promise((r) => setTimeout(r, 100));
  req.destroy();
  await until("the stream cancelled", () => cancelled === 1);
  await app.settled();
});

test("qauthProxy passes a 204, 205 or 304 on with no body", async () => {
  for (const status of [204, 205, 304]) {
    const proxy = qauthProxy({ baseUrl: "https://qauth.example", mount: "/qauth", accessToken: () => "t", fetch: async () => new Response(null, { status }) });
    const res = await proxy(new Request("https://p.example/qauth/v1/me/handovers/h1/decline", { method: "POST", headers: { "x-qauth-request": "1" } }));
    assert.equal(res.status, status);
    assert.equal(res.body, null);
  }
});

test("what only looks like a Response, and null, are a 500; the promise does not reject", async (t) => {
  for (const answer of [{ statusCode: 200, headers: {}, body: "hi" }, { status: 200, headers: {} }, { status: 200, headers: new Headers(), body: "hi" }, null]) {
    const app = await serve(t, async () => answer);
    const res = await fetch(app.base, { signal: AbortSignal.timeout(5000) });
    assert.equal(res.status, 500, JSON.stringify(answer));
    assert.equal((await res.json()).error.code, "INTERNAL");
    await app.settled();
  }
  // by shape, not by class: a polyfill's answer passes
  const app = await serve(t, async () => ({ status: 201, headers: new Headers(), body: null }));
  assert.equal((await fetch(app.base, { signal: AbortSignal.timeout(5000) })).status, 201);
  await app.settled();
});

test("HEAD: the body is cancelled and the answer ends at once", async (t) => {
  let cancelled = 0;
  const app = await serve(t, async () => new Response(new ReadableStream({ cancel: () => void cancelled++ })));
  const res = await fetch(app.base, { method: "HEAD", signal: AbortSignal.timeout(2000) });
  assert.equal(res.status, 200);
  await res.arrayBuffer();
  assert.equal(cancelled, 1);
  await app.settled();
});

test("HTTP/1.0: an answer that fails before its headers are sent is closed, not reset", async (t) => {
  const app = await serve(t, async () => ({ status: 42, headers: new Headers(), body: null })); // node:http refuses the status
  const got = await raw(app.base, "GET / HTTP/1.0\r\n\r\n");
  assert.deepEqual(got, { text: "", error: undefined });
  await app.settled();
});
