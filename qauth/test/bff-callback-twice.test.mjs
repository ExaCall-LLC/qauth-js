// The callback loaded twice at once (EXA-2251): one load sends the code; the
// other goes where the person wanted only if that sign-in worked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBff, MemorySessionStore } from "../dist/index.js";
import { setup, request, Jar, SITE, ISSUER, CLIENT, REDIRECT } from "./bff-helpers.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Holds the first two reads of a sign-in attempt until both are there. */
function together(inner) {
  const waiting = [];
  let seen = 0;
  return async (k) => {
    if (k.startsWith("f:") && k.length === 66 && seen < 2) {
      seen++;
      await new Promise((ok) => {
        waiting.push(ok);
        if (waiting.length === 2) waiting.forEach((f) => f());
      });
    }
    return inner(k);
  };
}

/** A started sign-in whose token call takes `ms`; `load()` is one load of the callback. */
async function attempt({ store: shape = "take", ms = 100, barrier = true, returnTo = "/calls" } = {}) {
  const s = await setup();
  const mem = new MemorySessionStore({ now: s.clk.ms });
  const get = barrier ? together((k) => mem.get(k)) : (k) => mem.get(k);
  const tails = new Map();
  // without take or lock: both have read the attempt before either deletes it
  const atDelete = shape === "old" ? together(async (k) => mem.delete(k)) : (k) => mem.delete(k);
  const store = { get, set: (k, v, t) => mem.set(k, v, t), delete: atDelete };
  if (shape === "take") store.take = (k) => mem.take(k);
  if (shape === "lock") {
    store.lock = async (k) => {
      const before = tails.get(k) ?? Promise.resolve();
      let release;
      tails.set(k, new Promise((ok) => (release = ok)));
      await before;
      return release;
    };
  }
  const tokens = [];
  const fetch = async (url, init) => {
    if (String(url).endsWith("/token")) {
      tokens.push(1);
      await sleep(typeof ms === "function" ? ms(tokens.length) : ms);
    }
    return s.fake.iss.fetch(url, init);
  };
  // two instances of the app over one store
  const bffs = [0, 1].map(() => createBff({ issuer: ISSUER, clientId: CLIENT, redirectUri: REDIRECT, store, fetch, now: s.clk.now }));
  const jar = new Jar();
  const l = await bffs[0].login(request(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`, { jar }));
  jar.take(l);
  const cb = s.fake.authorize(l.headers.get("location")).slice(SITE.length);
  const load = (i = 0, extra = "") => bffs[i].callback(request(cb + extra, { jar }));
  return { ...s, load, tokens, jar, cb, bffs };
}

const session = (res) => res.headers.getSetCookie().filter((c) => /session=[^;]+/i.test(c) && !/max-age=0/i.test(c));

function assertOneSignIn(a, two, returnTo = "/calls") {
  assert.equal(a.tokens.length, 1, "the code was sent once");
  assert.deepEqual(two.map((r) => [r.status, r.headers.get("location")]), [[302, returnTo], [302, returnTo]]);
  assert.equal(two.filter((r) => r.headers.getSetCookie().length).length, 1, "only the load that signed in sets cookies");
}

for (const shape of ["take", "lock"]) {
  test(`two loads at the same moment send the code once (store with ${shape})`, async () => {
    const a = await attempt({ store: shape });
    assertOneSignIn(a, await Promise.all([a.load(0), a.load(1)]));
  });
}

test("a load while the first is still exchanging waits for it", async () => {
  const a = await attempt({ barrier: false, ms: 500 });
  const first = a.load(0);
  await sleep(100);
  assertOneSignIn(a, await Promise.all([first, a.load(1)]));
});

test("a load after a sign-in that worked, with the attempt's cookie still there, goes to the page", async () => {
  const a = await attempt({ barrier: false, ms: 0 });
  const first = await a.load(0);
  assertOneSignIn(a, [first, await a.load(1)]);
});

test("a second load of a sign-in that failed is not sent on", async () => {
  const a = await attempt({ ms: 100 });
  a.fake.codes.clear(); // qAuth refuses the code
  const two = await Promise.all([a.load(0), a.load(1)]);
  assert.equal(a.tokens.length, 1);
  assert.deepEqual(two.map((r) => r.status), [400, 400]);
  assert.deepEqual((await Promise.all(two.map((r) => r.json()))).map((b) => b.error.code).sort(), ["CODE_REFUSED", "STATE_EXPIRED"]);
});

test("another browser's load of the same address gets nothing", async () => {
  const a = await attempt({ barrier: false, ms: 0 });
  await a.load(0);
  const other = await a.bffs[1].callback(request(a.cb));
  assert.equal(other.status, 400);
  assert.equal((await other.json()).error.code, "STATE_MISMATCH");
});

test("a first load that takes too long: the second says to sign in again and keeps the attempt's cookie", async () => {
  const a = await attempt({ barrier: false, ms: 6_000 });
  const first = a.load(0);
  await sleep(100);
  const second = await a.load(1);
  assert.equal(second.status, 400);
  assert.equal((await second.json()).error.code, "STATE_EXPIRED");
  assert.deepEqual(second.headers.getSetCookie(), []);
  assert.equal((await first).status, 302);
  assert.equal((await a.load(1)).status, 302, "a later reload finds the sign-in");
});

test("a store with neither take nor lock: two instances can still both send the code, as before", async () => {
  const a = await attempt({ store: "old" });
  await Promise.all([a.load(0), a.load(1)]);
  assert.equal(a.tokens.length, 2);
});

test("the in-memory store takes a value once", () => {
  const m = new MemorySessionStore();
  m.set("k", "v", 60);
  assert.equal(m.take("k"), "v");
  assert.equal(m.take("k"), undefined);
});

// An earlier session on the browser: if it still works (ending it failed) the second load doesn't go on into it.
for (const ends of [true, false]) {
  test(`a second load with an earlier session that ${ends ? "was ended goes to the page" : "still works is not sent on into it"}`, async () => {
    const s = await setup();
    await s.signIn({ sub: "earlier" });
    const l = await s.bff.login(request("/auth/login?returnTo=%2Fcalls", { jar: s.jar }));
    s.jar.take(l);
    if (!ends) {
      const del = s.store.delete.bind(s.store);
      s.store.delete = (k) => {
        if (k.startsWith("s:")) throw new Error("down");
        return del(k);
      };
    }
    const cb = s.fake.authorize(l.headers.get("location"), { sub: "later" }).slice(SITE.length);
    assert.equal((await s.bff.callback(request(cb, { jar: s.jar }))).status, 302);
    // the first answer is lost: the browser still has what it had
    const again = await s.bff.callback(request(cb, { jar: s.jar }));
    assert.equal(again.status, ends ? 302 : 400);
    if (!ends) assert.equal((await again.json()).error.code, "STATE_EXPIRED");
  });
}
