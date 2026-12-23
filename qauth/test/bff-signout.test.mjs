// Sign-out against a store that fails at any one of its calls (EXA-2190), and
// with a client secret set (EXA-2060).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createBff } from "../dist/index.js";
import { setup, request, Jar, SITE, REDIRECT, ISSUER, CLIENT } from "./bff-helpers.mjs";

/** `store` behind a lock, failing one call: the n-th after arm(n) (0 = none). A lock's release counts too. */
function nthStore(store) {
  let calls = 0, failAt = 0;
  const s = {
    failed: false,
    arm(n) { calls = 0; failAt = n; s.failed = false; },
  };
  const step = () => {
    if (++calls !== failAt) return;
    s.failed = true;
    throw new Error("store down");
  };
  s.get = async (k) => (step(), store.get(k));
  s.set = async (k, v, ttl) => (step(), store.set(k, v, ttl));
  s.delete = async (k) => (step(), store.delete(k));
  s.lock = async () => (step(), async () => step());
  return s;
}

/** Two browsers of one person on one qAuth session (or one browser), behind a store that can be told to fail. */
async function rig({ both = true, bff: opts = {} } = {}) {
  const s = await setup({ bff: opts });
  s.fake.offerRevocation();
  const flaky = nthStore(s.store);
  const bff = createBff({ issuer: ISSUER, clientId: CLIENT, redirectUri: REDIRECT, store: flaky, fetch: s.fake.iss.fetch, now: s.clk.now, ...opts });
  const signIn = async (browser) => {
    const l = await bff.login(request("/auth/login", { jar: browser }));
    browser.take(l);
    const cb = s.fake.authorize(l.headers.get("location"), { sub: "user-1", sid: "sid-1" });
    browser.take(await bff.callback(request(cb.slice(SITE.length), { jar: browser })));
  };
  const jar = new Jar(), other = new Jar();
  await signIn(jar);
  if (both) await signIn(other);
  const logout = () => bff.logout(request("/auth/logout", { method: "POST", jar, headers: { "x-qauth-request": "1" } }));
  const live = () => [...s.fake.refresh.values()].filter((r) => !r.used).length;
  const signedIn = async (j) => !!(await bff.getSession(request("/x", { jar: j })));
  const token = (claims) => s.fake.iss.sign(
    { aud: CLIENT, jti: randomUUID(), events: { "http://schemas.openid.net/event/backchannel-logout": {} }, client_id: undefined, sub: undefined, ...claims },
    { typ: "logout+jwt" },
  );
  const idToken = async (j) => {
    const id = /(?:^|; )__Host-session=([^;]+)/.exec(request("/x", { jar: j }).headers.get("cookie"))[1];
    const idt = JSON.parse(await s.store.get(`s:${createHash("sha256").update(id).digest("hex")}`)).idt;
    assert.ok(idt);
    return idt;
  };
  const backChannel = (t) => bff.backChannelLogout(new Request(SITE + "/auth/backchannel-logout", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ logout_token: t }).toString(),
  }));
  return { s, bff, flaky, jar, other, logout, live, signedIn, token, backChannel, idToken };
}

for (const [name, both] of [["the only session", false], ["one of two sessions", true]]) {
  test(`logout with a store that fails at any one call (${name})`, async () => {
    for (let n = 1; ; n++) {
      const r = await rig({ both });
      const before = r.live();
      const idt = await r.idToken(r.jar);
      r.flaky.arm(n);
      let res = await r.logout();
      const failed = r.flaky.failed;
      r.flaky.arm(0);
      if (res.status === 503) {
        assert.equal(res.headers.get("set-cookie"), null, `call ${n}: the cookie is kept`);
        assert.equal(r.live(), before, `call ${n}`);
        res = await r.logout();
      }
      assert.equal(res.status, 200, `call ${n}`);
      const to = new URL((await res.json()).data.redirectTo);
      assert.equal(to.searchParams.get("id_token_hint"), idt, `call ${n}: the hint is this session's ID token`);
      assert.equal(r.live(), before - 1, `call ${n}: the refresh token is revoked`);
      assert.equal(await r.signedIn(r.jar), false, `call ${n}`);
      if (both) { // what was left of the lists still reaches the other session
        assert.equal((await r.backChannel(await r.token({ sub: "user-1" }))).status, 200, `call ${n}`);
        assert.equal(await r.signedIn(r.other), false, `call ${n}: the other session`);
      }
      if (!failed) return;
    }
  });
}

for (const [name, claims] of [["by sid", { sid: "sid-1" }], ["by sub", { sub: "user-1" }]]) {
  test(`back-channel logout with a store that fails at any one call (${name})`, async () => {
    for (let n = 1; ; n++) {
      const r = await rig();
      const t = await r.token(claims);
      r.flaky.arm(n);
      let res = await r.backChannel(t);
      const failed = r.flaky.failed;
      r.flaky.arm(0);
      if (res.status === 503) res = await r.backChannel(t);
      assert.equal(res.status, 200, `call ${n}`);
      assert.equal(await r.signedIn(r.jar), false, `call ${n}`);
      assert.equal(await r.signedIn(r.other), false, `call ${n}: the other session`);
      if (!failed) return;
    }
  });
}

test("login and the sign-in callback answer, never reject, whichever store call fails", async () => {
  for (let n = 1; ; n++) {
    const r = await rig({ both: false });
    r.flaky.arm(n);
    let l = await r.bff.login(request("/auth/login", { jar: r.jar })); // signed in already: the old session is ended too
    if (l.status === 503) l = await r.bff.login(request("/auth/login", { jar: r.jar })); // one call failed: the next goes through
    assert.equal(l.status, 302, `call ${n}: login`);
    r.jar.take(l);
    const cb = r.s.fake.authorize(l.headers.get("location"), { sub: "user-1", sid: "sid-1" });
    const res = await r.bff.callback(request(cb.slice(SITE.length), { jar: r.jar }));
    const failed = r.flaky.failed;
    r.flaky.arm(0);
    assert.ok(res.status === 302 || res.status === 503, `call ${n}: ${res.status}`);
    if (res.status === 302) {
      r.jar.take(res);
      assert.equal(await r.signedIn(r.jar), true, `call ${n}`);
    }
    if (!failed) return;
  }
});

/** A rig whose store deletes the session record and then reports a failure; `unreadable`: the next read of it fails too. */
async function appliedThenFailed(unreadable = false) {
  const r = await rig({ both: false });
  const { delete: del, get } = r.flaky;
  let deleted = false;
  r.flaky.delete = async (k) => {
    await del(k);
    if (k.startsWith("s:") && !deleted) {
      deleted = true;
      throw new Error("timed out: session-key-in-the-error");
    }
  };
  r.flaky.get = async (k) => {
    if (unreadable && deleted && k.startsWith("s:")) {
      unreadable = false;
      throw new Error("store down");
    }
    return get(k);
  };
  return r;
}

test("logout: a delete that applied and then reported a failure still revokes and sends the hint", async () => {
  const r = await appliedThenFailed();
  const idt = await r.idToken(r.jar);
  let res;
  const log = await warnings(async () => (res = await r.logout()));
  assert.equal(res.status, 200);
  assert.equal(new URL((await res.json()).data.redirectTo).searchParams.get("id_token_hint"), idt);
  assert.equal(r.live(), 0, "the refresh token still works");
  assert.match(log, /store reported a failure/);
  assert.ok(!log.includes("session-key-in-the-error"));
});

test("logout: a delete that failed and a record that can't be read answers 503", async () => {
  const r = await appliedThenFailed(true);
  let res;
  const log = await warnings(async () => (res = await r.logout()));
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("set-cookie"), null);
  assert.match(log, /the session store failed/);
});

test("logout: the refresh token is revoked before the tidying, so a store that hangs there can't delay it", async () => {
  const r = await rig({ both: false });
  const del = r.flaky.delete;
  let atTidy;
  r.flaky.delete = async (k) => {
    if (k.startsWith("seen:")) atTidy ??= r.live();
    return del(k);
  };
  await r.logout();
  assert.equal(atTidy, 0);
});

test("sign-in: an old session the store can't end is logged, and the sign-in goes on", async () => {
  const r = await rig({ both: false });
  const l = await r.bff.login(request("/auth/login", { jar: r.jar }));
  r.jar.take(l);
  const cb = r.s.fake.authorize(l.headers.get("location"), { sub: "user-1", sid: "sid-1" });
  const del = r.flaky.delete;
  r.flaky.delete = async (k) => {
    if (k.startsWith("s:")) throw new Error("store down");
    return del(k);
  };
  let res;
  const log = await warnings(async () => (res = await r.bff.callback(request(cb.slice(SITE.length), { jar: r.jar }))));
  assert.equal(res.status, 302);
  assert.match(log, /old session was not ended at sign-in/);
});

async function warnings(fn) {
  const out = [];
  const warn = console.warn;
  console.warn = (...a) => out.push(a.join(" "));
  try {
    await fn();
  } finally {
    console.warn = warn;
  }
  return out.join("\n");
}

test("logout with a secret set: the refresh token no longer works", async () => {
  const log = await warnings(async () => {
    const r = await rig({ both: false, bff: { clientSecret: "not-a-real-secret" } });
    assert.equal(await r.signedIn(r.jar), true);
    assert.equal(r.live(), 1);
    const rt = [...r.s.fake.refresh.keys()][0];
    await r.logout();
    const res = await r.s.fake.iss.fetch(`${ISSUER}/oauth/v2/token`, {
      method: "POST", headers: {}, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: rt, client_id: CLIENT }).toString(),
    });
    assert.equal((await res.json()).error, "invalid_grant", "the refresh token still works after sign-out");
  });
  assert.match(log, /clientSecret is ignored/);
  assert.ok(!log.includes("not-a-real-secret"));
});

test("logout: a revocation that fails is logged, without the token", async () => {
  const r = await rig({ both: false });
  r.s.fake.failRevoke = true;
  let status;
  const log = await warnings(async () => (status = (await r.logout()).status));
  assert.equal(status, 200);
  assert.match(log, /not revoked.*500/);
  assert.ok(!log.includes("rt-"));
});
