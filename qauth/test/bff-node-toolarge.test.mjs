// A request body the forwarder refuses as too large (EXA-2032): the browser
// gets the 413 and then the connection closes, whatever the browser goes on
// sending. Raw sockets against a real node:http server: a dropped connection
// and a late answer must both show.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { toNodeHandler } from "../dist/index.js";
import { setup, SITE } from "./bff-helpers.mjs";

const MAX = 64 * 1024;

/** `wrap` puts something in front of the forwarder; `other` serves another handler of the kit instead. */
async function start(t, wrap, other) {
  const s = await setup();
  const fwd = s.bff.forwarder({
    mount: "/api",
    upstreams: { a: { baseUrl: "https://api.example.com", paths: [/^\/v1\/.*$/] } },
    maxBodyBytes: MAX,
    fetch: async () => new Response("{}", { headers: { "content-type": "application/json" } }),
  });
  await s.signIn();
  const handler = other ? other(s.bff) : wrap ? (req) => wrap(req, fwd) : fwd;
  const node = toNodeHandler(handler, { origin: SITE });
  let done = 0;
  const server = http.createServer((req, res) => void node(req, res).then(() => done++));
  /** At least `n` of the handler's promises have come back. */
  const settled = async (n) => {
    for (let i = 0; i < 100 && done < n; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(done >= n, `${done} handler promises settled`);
  };
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const open = () => new Promise((ok) => server.getConnections((_, n) => ok(n)));
  const head = (length) =>
    `POST /api/a/v1/x HTTP/1.1\r\nhost: x\r\norigin: ${SITE}\r\nsec-fetch-site: same-origin\r\nx-qauth-request: 1\r\ncookie: ${s.jar.header()}\r\ncontent-type: application/json\r\n` +
    (length === undefined ? "transfer-encoding: chunked\r\n\r\n" : `content-length: ${length}\r\n\r\n`);
  return { port: server.address().port, head, open, settled };
}

const chunk = (n) => `${n.toString(16)}\r\n${"x".repeat(n)}\r\n`;

/** A client that reads what comes; `closed` is how long the connection lasted. */
function client(port) {
  const sock = net.connect(port, "127.0.0.1");
  const got = [];
  const since = Date.now();
  sock.on("data", (d) => got.push(d));
  sock.on("error", () => {});
  const closed = new Promise((ok) => sock.once("close", () => ok(Date.now() - since)));
  return { sock, closed, text: () => Buffer.concat(got).toString() };
}

/** The whole 413: the status, and the body as long as the header says. */
function assert413(text) {
  const [head, body] = text.split("\r\n\r\n");
  assert.match(head ?? "", /^HTTP\/1\.1 413 /);
  assert.match(head, /\r\nconnection: close/i);
  assert.equal(body?.length, Number(/\r\ncontent-length: (\d+)/i.exec(head)?.[1]));
  assert.equal(JSON.parse(body).error.code, "PAYLOAD_TOO_LARGE");
}

test("a chunked body over the limit reads the 413, then the connection closes", async (t) => {
  const s = await start(t);
  for (let i = 0; i < 20; i++) {
    const c = client(s.port);
    c.sock.write(s.head() + chunk(MAX) + chunk(MAX) + "0\r\n\r\n");
    assert.ok((await c.closed) < 1_500, "closed as soon as the request ended");
    assert413(c.text());
  }
});

test("a body with a stated length over the limit: the same", async (t) => {
  const s = await start(t);
  const c = client(s.port);
  c.sock.write(s.head(10 ** 12) + "x".repeat(MAX));
  assert.ok((await c.closed) < 4_000);
  assert413(c.text());
});

test("a client that never stops sending is closed", async (t) => {
  const s = await start(t);
  const c = client(s.port);
  c.sock.write(s.head());
  const more = chunk(MAX);
  let sent = 0;
  const flood = () => {
    while (!c.sock.destroyed && c.sock.write(more)) if ((sent += MAX) > 64 << 20) return;
    if (!c.sock.destroyed) c.sock.once("drain", flood);
  };
  flood();
  const ms = await c.closed;
  assert.ok(ms < 4_000, `closed after ${ms} ms`);
  assert413(c.text());
  assert.ok(sent < 32 << 20, `the server took ${sent} bytes`);
});

test("a client that sends slowly for ever is closed at the deadline", async (t) => {
  const s = await start(t);
  const c = client(s.port);
  c.sock.write(s.head() + chunk(MAX) + chunk(MAX));
  const drip = setInterval(() => c.sock.write(chunk(1)), 100);
  t.after(() => clearInterval(drip));
  const ms = await c.closed;
  assert.ok(ms > 1_500 && ms < 4_000, `closed after ${ms} ms`);
  assert413(c.text());
});

test("a client that never reads, and never ends its request, is closed", async (t) => {
  const s = await start(t);
  const sock = net.connect(s.port, "127.0.0.1");
  sock.on("error", () => {});
  t.after(() => sock.destroy());
  sock.pause();
  sock.write(s.head() + chunk(MAX) + chunk(MAX));
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(await s.open(), 1);
  await new Promise((r) => setTimeout(r, 2_500));
  assert.equal(await s.open(), 0);
});

test("a body under the limit is forwarded and the connection is used again", async (t) => {
  const s = await start(t);
  const c = client(s.port);
  const one = s.head() + chunk(2) + "0\r\n\r\n";
  c.sock.write(one.replace(`${chunk(2)}`, "2\r\n{}\r\n"));
  c.sock.write(one.replace(`${chunk(2)}`, "2\r\n{}\r\n"));
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(c.text().match(/HTTP\/1\.1 200 /g)?.length, 2);
  assert.equal(await s.open(), 1);
  c.sock.destroy();
});

test("a refusal whose body never ends: closed at the deadline, the stream cancelled", async (t) => {
  let cancelled = false;
  let settled = false;
  const node = toNodeHandler(async (req) => {
    await req.body.cancel();
    return new Response(new ReadableStream({ cancel: () => void (cancelled = true) }), { status: 502 });
  }, { origin: SITE });
  const server = http.createServer((req, res) => void node(req, res).then(() => (settled = true)));
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const c = client(server.address().port);
  c.sock.write("POST /x HTTP/1.1\r\nhost: x\r\ntransfer-encoding: chunked\r\n\r\n1\r\nx\r\n");
  const ms = await c.closed;
  assert.ok(ms < 4_000, `closed after ${ms} ms`);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(cancelled && settled, `cancelled ${cancelled}, settled ${settled}`);
});

// the kit runs under other adapters too: cancelling there could drop the connection
test("a stated length over the limit is refused without touching the body", async (t) => {
  const s = await setup();
  const fwd = s.bff.forwarder({ mount: "/api", upstreams: { a: { baseUrl: "https://api.example.com", paths: [/^\/v1\/.*$/] } }, maxBodyBytes: MAX });
  await s.signIn();
  let cancelled = false;
  const body = new ReadableStream({ cancel: () => void (cancelled = true) });
  const res = await fwd(new Request(`${SITE}/api/a/v1/x`, {
    method: "POST", body, duplex: "half",
    headers: { "x-qauth-request": "1", "content-type": "application/json", "content-length": String(MAX + 1), cookie: s.jar.header() },
  }));
  assert.equal(res.status, 413);
  assert.equal(cancelled, false);
});

// the second answer has no socket while the first is still being written
test("an over-limit POST behind a slow request on the same connection is closed too", async (t) => {
  const s = await start(t, async (req, fwd) => {
    if (!req.url.endsWith("/slow")) return fwd(req);
    await new Promise((r) => setTimeout(r, 8_000).unref());
    return new Response("late");
  });
  const c = client(s.port);
  c.sock.write("GET /slow HTTP/1.1\r\nhost: x\r\n\r\n" + s.head() + chunk(MAX) + chunk(MAX));
  const ms = await c.closed;
  assert.ok(ms > 1_500 && ms < 4_000, `closed after ${ms} ms`);
  await s.settled(1);
});

// refusals that never read the body: the same bound
test("another refusal of a request that never ends is closed too", async (t) => {
  const s = await start(t);
  const cases = {
    403: s.head().replace("x-qauth-request: 1\r\n", ""),
    404: s.head().replace("/api/a/v1/x", "/api/a/other"),
    405: s.head().replace("POST", "PROPFIND"),
  };
  await Promise.all(Object.entries(cases).map(async ([status, head]) => {
    const c = client(s.port);
    c.sock.write(head + chunk(10));
    const ms = await c.closed;
    assert.ok(ms < 4_000, `${status} closed after ${ms} ms`);
    assert.match(c.text(), new RegExp(`^HTTP/1\\.1 ${status} [\\s\\S]*connection: close`, "i"));
  }));
});

test("back-channel logout's refusal of a stated length that never comes is closed too", async (t) => {
  const s = await start(t, undefined, (b) => (req) => b.backChannelLogout(req));
  const c = client(s.port);
  c.sock.write("POST /x HTTP/1.1\r\nhost: x\r\ncontent-type: application/x-www-form-urlencoded\r\ncontent-length: 1000000\r\n\r\nlogout_token=");
  assert.ok((await c.closed) < 4_000);
  assert.match(c.text(), /^HTTP\/1\.1 400 /);
});

test("a refusal of a request that has all arrived keeps the connection", async (t) => {
  const s = await start(t);
  const c = client(s.port);
  const one = s.head().replace("x-qauth-request: 1\r\n", "") + "2\r\n{}\r\n0\r\n\r\n";
  c.sock.write(one);
  c.sock.write(one);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(c.text().match(/HTTP\/1\.1 403 /g)?.length, 2);
  assert.equal(await s.open(), 1);
  c.sock.destroy();
});

test("a refusal with no body from the app's own handler arrives before the connection closes", async (t) => {
  for (const status of [403, 429]) {
    const s = await start(t, async () => new Response(null, { status }));
    const c = client(s.port);
    const since = Date.now();
    const first = new Promise((ok) => c.sock.once("data", () => ok(Date.now() - since)));
    c.sock.write(s.head() + chunk(1024)); // the request never ends
    const lasted = await c.closed;
    assert.match(c.text(), new RegExp(`^HTTP/1\\.1 ${status} `), "the refusal was not lost");
    assert.ok((await first) < 1_000, "sent at once, not after the wait");
    assert.ok(lasted < 4_000, "and the connection still closed");
  }
});
