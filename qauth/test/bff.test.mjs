// The BFF kit: sign-in, session, refresh, logout, back-channel logout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { safeReturnTo, QAuthError, errorResponse } from "../dist/index.js";
import { setup, request, Jar, SITE, REDIRECT, ISSUER, CLIENT } from "./bff-helpers.mjs";

const cookieLine = (res, name) => res.headers.getSetCookie().find((c) => c.startsWith(name + "=") || (name.endsWith("qauth-flow") && c.startsWith(name + "-")));

// what a sign-in's callback leaves for a second load of it: two entries that expire by themselves
const CALLBACK_MARKS = 2;

test("login: a PKCE S256 redirect with state and nonce, bound to the browser by a flow cookie", async () => {
  const s = await setup({ secret: "sh" });
  const res = await s.bff.login(request("/auth/login"));
  assert.equal(res.status, 302);
  const u = new URL(res.headers.get("location"));
  assert.equal(u.origin + u.pathname, `${ISSUER}/oauth/v2/authorize`);
  const q = u.searchParams;
  assert.equal(q.get("response_type"), "code");
  assert.equal(q.get("client_id"), CLIENT);
  assert.equal(q.get("redirect_uri"), REDIRECT);
  assert.equal(q.get("code_challenge_method"), "S256");
  assert.match(q.get("code_challenge"), /^[A-Za-z0-9_-]{43}$/);
  assert.ok(q.get("state").length >= 40 && q.get("nonce").length >= 20);
  assert.match(q.get("scope"), /openid/);
  const c = cookieLine(res, "__Host-qauth-flow");
  assert.match(c, /^__Host-qauth-flow-[0-9a-f]{12}=/);
  assert.ok(c.includes(`=${q.get("state")};`));
  for (const a of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=600"]) assert.ok(c.includes(a), a);
  assert.ok(!c.includes("Domain"));
  // every attempt is different
  const again = new URL((await s.bff.login(request("/auth/login"))).headers.get("location")).searchParams;
  assert.notEqual(again.get("state"), q.get("state"));
  assert.notEqual(again.get("code_challenge"), q.get("code_challenge"));
});

test("login: only GET, and only known authorize hints", async () => {
  const s = await setup();
  assert.equal((await s.bff.login(request("/auth/login", { method: "POST" }))).status, 405);
  const ok = await s.bff.login(request("/auth/login"), { authorizeParams: { prompt: "login" } });
  assert.equal(new URL(ok.headers.get("location")).searchParams.get("prompt"), "login");
  await assert.rejects(s.bff.login(request("/auth/login"), { authorizeParams: { state: "x" } }), /may only carry/);
  await assert.rejects(s.bff.login(request("/auth/login"), { authorizeParams: { redirect_uri: "https://evil" } }), /may only carry/);
});

// an app people sign in to has no secret: one that is set is never sent (EXA-2060)
test("sign-in with a secret set: it is never sent; a session cookie is set; /me has no token", async () => {
  const s = await setup({ secret: "sh" });
  const res = await s.signIn({ returnTo: "/reports?x=1" });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/reports?x=1");
  const sc = cookieLine(res, "__Host-session");
  for (const a of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=43200"]) assert.ok(sc.includes(a), a);
  assert.match(sc.split(";")[0].split("=")[1], /^[A-Za-z0-9_-]{43}$/);
  assert.ok(cookieLine(res, "__Host-qauth-flow").includes("Max-Age=0"), "the flow cookie is cleared");
  assert.equal([...s.jar.m.keys()].filter((k) => k.startsWith("__Host-qauth-flow")).length, 0);
  const call = s.fake.tokenCalls.at(-1);
  assert.equal(call.params.grant_type, "authorization_code");
  assert.equal(call.params.redirect_uri, REDIRECT);
  assert.ok(call.params.code_verifier.length >= 43);
  assert.equal(call.auth, undefined);
  assert.equal(call.params.client_id, CLIENT);
  assert.equal(call.params.client_secret, undefined);

  const me = await s.bff.me(request("/auth/me", { jar: s.jar }));
  assert.equal(me.status, 200);
  const text = await me.text();
  const body = JSON.parse(text);
  assert.equal(body.data.subject, "user-1");
  assert.equal(body.data.profile.email, "sara@example.com");
  assert.ok(!/eyJ|rt-|access|refresh|token/i.test(text), "no token in /me");
  const session = await s.bff.getSession(request("/x", { jar: s.jar }));
  assert.equal(session.subject, "user-1");
  assert.ok(session.accessToken.startsWith("eyJ"));
  assert.ok(!JSON.stringify(session).includes(session.accessToken), "the token is not enumerable");
  assert.equal((await s.bff.me(request("/auth/me"))).status, 401);
});

test("sign-in (public client): PKCE only, client_id in the body, no secret", async () => {
  const s = await setup();
  assert.equal((await s.signIn()).status, 302);
  const call = s.fake.tokenCalls.at(-1);
  assert.equal(call.auth, undefined);
  assert.equal(call.params.client_id, CLIENT);
  assert.ok(call.params.code_verifier);
  assert.ok(await s.bff.getSession(request("/x", { jar: s.jar })));
});

test("callback: state mismatches are refused and nothing is signed in", async () => {
  const s = await setup();
  const l = await s.bff.login(request("/auth/login"));
  const loc = l.headers.get("location");
  const state = new URL(loc).searchParams.get("state");
  const cb = s.fake.authorize(loc);
  const flow = l.headers.getSetCookie()[0].split(";")[0];
  const no = async (path, cookie, code) => {
    const r = await s.bff.callback(new Request(SITE + path, { headers: cookie ? { cookie } : {} }));
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error.code, code);
    assert.ok(!cookieLine(r, "__Host-session"));
  };
  await no(cb.slice(SITE.length), undefined, "STATE_MISMATCH"); // another browser: no flow cookie (login CSRF)
  await no(cb.slice(SITE.length), flow.split("=")[0] + "=" + "a".repeat(43), "STATE_MISMATCH"); // someone else's state
  await no(cb.slice(SITE.length).replace(state, "b".repeat(43)), flow, "STATE_MISMATCH"); // state in the URL altered (no flow cookie of that state)
  await no(cb.slice(SITE.length).replace(/state=[^&]+/, ""), flow, "STATE_MISMATCH");
  // the genuine one still works, once
  const good = await s.bff.callback(new Request(SITE + cb.slice(SITE.length), { headers: { cookie: flow } }));
  assert.equal(good.status, 302);
  // loaded again by the same browser: on to the page, with no new session (EXA-2251)
  const again = await s.bff.callback(new Request(SITE + cb.slice(SITE.length), { headers: { cookie: flow } }));
  assert.equal(again.status, 302);
  assert.deepEqual(again.headers.getSetCookie(), []);
  s.clk.advance(61);
  await no(cb.slice(SITE.length), flow, "STATE_EXPIRED"); // later: a replay
});

test("callback: an error from qAuth, a missing code and a refused code give no session", async () => {
  const s = await setup();
  const start = async () => {
    const l = await s.bff.login(request("/auth/login"));
    const u = new URL(l.headers.get("location"));
    return { state: u.searchParams.get("state"), loc: l.headers.get("location"), flow: l.headers.getSetCookie()[0].split(";")[0] };
  };
  let a = await start();
  let r = await s.bff.callback(new Request(`${REDIRECT}?error=access_denied&state=${a.state}`, { headers: { cookie: a.flow } }));
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error.code, "SIGN_IN_REFUSED");
  a = await start();
  r = await s.bff.callback(new Request(`${REDIRECT}?state=${a.state}`, { headers: { cookie: a.flow } }));
  assert.equal((await r.json()).error.code, "BAD_CALLBACK");
  a = await start();
  r = await s.bff.callback(new Request(`${REDIRECT}?code=forged&state=${a.state}`, { headers: { cookie: a.flow } }));
  assert.equal((await r.json()).error.code, "CODE_REFUSED");
});

test("callback: PKCE is enforced end to end (a different verifier at the token endpoint fails)", async () => {
  const s = await setup();
  const l = await s.bff.login(request("/auth/login"));
  const cb = s.fake.authorize(l.headers.get("location"));
  // a thief with the code but without the verifier: ask the token endpoint directly
  const code = new URL(cb).searchParams.get("code");
  const res = await s.fake.iss.fetch(`${ISSUER}/oauth/v2/token`, {
    method: "POST", headers: {}, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: "x".repeat(50), client_id: CLIENT }).toString(),
  });
  assert.equal(res.status, 400);
});

test("callback: the ID token must be right (nonce, audience, issuer, expiry, signature, type, azp)", async () => {
  const now = Math.floor(Date.now() / 1000);
  const cases = {
    "nonce differs": [{ nonce: "other" }, {}, "NONCE_MISMATCH"],
    "no nonce": [{ nonce: undefined }, {}, "NONCE_MISMATCH"],
    "wrong audience": [{ aud: "someone-else", azp: undefined }, {}, "ID_TOKEN_REFUSED"],
    "two audiences, azp not ours": [{ aud: [CLIENT, "x"], azp: "x" }, {}, "ID_TOKEN_REFUSED"],
    "two audiences, no azp": [{ aud: [CLIENT, "x"], azp: undefined }, {}, "ID_TOKEN_REFUSED"],
    "azp not ours": [{ azp: "x" }, {}, "ID_TOKEN_REFUSED"],
    "wrong issuer": [{ iss: "https://evil.example" }, {}, "ID_TOKEN_REFUSED"],
    expired: [{ exp: now - 600, iat: now - 1200 }, {}, "ID_TOKEN_REFUSED"],
    "no subject": [{ sub: "" }, {}, "ID_TOKEN_REFUSED"],
    "a logout token": [{ events: { "http://schemas.openid.net/event/backchannel-logout": {} } }, {}, "ID_TOKEN_REFUSED"],
    "typ at+jwt": [{}, { typ: "at+jwt" }, "ID_TOKEN_REFUSED"],
  };
  for (const [name, [claims, sign, code]] of Object.entries(cases)) {
    const s = await setup();
    s.fake.idOverrides = claims;
    s.fake.idSignOpts = sign;
    // nonce: the helper mints with the real nonce unless overridden
    const res = await s.signIn();
    assert.equal(res.status, 400, name);
    assert.equal((await res.json()).error.code, code, name);
    assert.equal(s.jar.m.has("__Host-session"), false, name);
  }
  // signed with a key qAuth does not publish
  const s = await setup();
  await s.fake.iss.addKey("rogue", "RS256", { publish: false });
  s.fake.idSignOpts = { kid: "rogue" };
  const res = await s.signIn();
  assert.equal(res.status, 400);
  assert.equal(s.jar.m.has("__Host-session"), false);
});

test("safeReturnTo: same-site paths only", () => {
  for (const ok of ["/", "/reports", "/a/b?x=1&y=2#top", "/%2F/x", "/a%20b"]) assert.equal(safeReturnTo(ok), ok, ok);
  const bad = [
    "//evil.com", "///evil.com", "/\\evil.com", "\\\\evil.com", "https://evil.com", "http://evil.com/", "javascript:alert(1)", "evil.com", "",
    "/\t/evil.com", "/\n/evil.com", "/\r/evil.com", "/ /evil.com".replace(" ", "\u0000"), "/.//evil.com", "/a/..//evil.com", "/..//evil.com",
    "/a\\b", "/x" + "a".repeat(3000), undefined, null, 5, ["/ok"],
  ];
  for (const v of bad) assert.equal(safeReturnTo(v, "/home"), "/home", String(v));
  assert.equal(safeReturnTo("/a/../b"), "/b");
});

test("returnTo: an open-redirect attempt ends on the default page", async () => {
  for (const evil of ["//evil.com/x", "https://evil.com", "/\\evil.com", "/.//evil.com"]) {
    const s = await setup({ bff: { defaultReturnTo: "/home" } });
    const res = await s.signIn({ returnTo: evil });
    assert.equal(res.headers.get("location"), "/home", evil);
  }
});

test("session fixation: the sign-in never adopts a session cookie the browser already has, and ends it", async () => {
  const s = await setup();
  await s.signIn({ sub: "alice" });
  const alice = s.jar.m.get("__Host-session");
  // an attacker plants a cookie on a victim's browser: a made-up value, then a real other session's value
  for (const planted of ["x".repeat(43), alice]) {
    const victim = new Jar();
    victim.m.set("__Host-session", planted);
    const res = await s.signIn({ sub: "victim", browser: victim });
    assert.equal(res.status, 302);
    const fresh = victim.m.get("__Host-session");
    assert.notEqual(fresh, planted, "a new id");
    assert.match(fresh, /^[A-Za-z0-9_-]{43}$/);
  }
  // alice's session id was used by the planted-cookie sign-in: it is ended, not shared
  const old = new Jar();
  old.m.set("__Host-session", alice);
  assert.equal(await s.bff.getSession(request("/x", { jar: old })), null);
});

test("sessions: the id is random and the store never holds it", async () => {
  const s = await setup();
  await s.signIn();
  const id = s.jar.m.get("__Host-session");
  const keys = [...s.store.m.keys()];
  assert.ok(keys.length >= 3);
  assert.ok(keys.every((k) => !k.includes(id)));
  const other = new Jar();
  await s.signIn({ browser: other });
  assert.notEqual(other.m.get("__Host-session"), id);
});

test("idle and absolute lifetimes", async () => {
  const s = await setup({ bff: { idleSeconds: 600, absoluteSeconds: 3600 } });
  s.fake.expiresIn = 86400; // no refresh in the way
  await s.signIn();
  const get = () => s.bff.getSession(request("/x", { jar: s.jar }));
  // activity keeps it alive past the idle time
  for (let i = 0; i < 4; i++) {
    s.clk.advance(500);
    assert.ok(await get(), `still in at ${i}`);
  }
  // idle: nothing for longer than idleSeconds
  s.clk.advance(601);
  assert.equal(await get(), null);
  assert.equal(s.store.size, CALLBACK_MARKS, "the ended session leaves nothing behind");
  // absolute: activity cannot keep it alive forever
  const t = await setup({ bff: { idleSeconds: 600, absoluteSeconds: 1800 } });
  t.fake.expiresIn = 86400;
  await t.signIn();
  const get2 = () => t.bff.getSession(request("/x", { jar: t.jar }));
  for (let i = 0; i < 3; i++) {
    t.clk.advance(500);
    assert.ok(await get2());
  }
  t.clk.advance(500); // 2000 s since sign-in
  assert.equal(await get2(), null);
  // the browser keeps no session for longer either: the cookie's own lifetime is the absolute one
  assert.ok((await (await setup({ bff: { absoluteSeconds: 1800 } })).signIn()).headers.getSetCookie().some((c) => c.includes("Max-Age=1800")));
});

test("refresh: shortly before expiry, rotated refresh token kept, single-flight per session", async () => {
  const s = await setup({ secret: "sh" });
  await s.signIn();
  const get = () => s.bff.getSession(request("/x", { jar: s.jar }));
  const first = (await get()).accessToken;
  assert.equal(s.fake.refreshCalls, 0, "no refresh while the token is fresh");
  s.clk.advance(250); // 50 s left of 300: inside the 60 s lead
  s.fake.refreshDelayMs = 40;
  const all = await Promise.all(Array.from({ length: 8 }, get));
  assert.equal(s.fake.refreshCalls, 1, "eight requests, one refresh");
  assert.ok(all.every((x) => x.accessToken === all[0].accessToken));
  assert.notEqual(all[0].accessToken, first);
  assert.equal(s.fake.tokenCalls.at(-1).params.grant_type, "refresh_token");
  // the rotated token was stored: the next refresh uses it (the fake kills the family on reuse)
  s.clk.advance(250);
  const again = await get();
  assert.ok(again);
  assert.equal(s.fake.refreshCalls, 2);
  s.clk.advance(250);
  assert.ok(await get(), "still signed in after a third rotation");
});

test("refresh: separate sessions refresh on their own", async () => {
  const s = await setup();
  const b = new Jar();
  await s.signIn();
  await s.signIn({ browser: b, sub: "user-2" });
  s.clk.advance(250);
  await Promise.all([s.bff.getSession(request("/x", { jar: s.jar })), s.bff.getSession(request("/x", { jar: b }))]);
  assert.equal(s.fake.refreshCalls, 2);
});

test("refresh: qAuth ending the session (invalid_grant) signs the person out here", async () => {
  const s = await setup();
  await s.signIn();
  for (const r of s.fake.refresh.values()) r.used = true; // the refresh token is no longer good
  s.clk.advance(250);
  assert.equal(await s.bff.getSession(request("/x", { jar: s.jar })), null);
  assert.equal(s.store.size, CALLBACK_MARKS);
});

test("refresh: qAuth unreachable keeps the session (503 only once the token ended)", async () => {
  const s = await setup();
  await s.signIn();
  s.fake.failRefresh = 100;
  s.clk.advance(250);
  const ok = await s.bff.getSession(request("/x", { jar: s.jar })); // still valid for 50 s: served
  assert.ok(ok);
  s.clk.advance(100); // ended
  await assert.rejects(s.bff.getSession(request("/x", { jar: s.jar })), (e) => e instanceof QAuthError && e.status === 503 && e.code === "REFRESH_UNAVAILABLE");
  assert.equal(errorResponse(await s.bff.getSession(request("/x", { jar: s.jar })).catch((e) => e)).status, 503);
  // qAuth is back: the same session recovers
  s.fake.failRefresh = 0;
  s.clk.advance(10);
  assert.ok(await s.bff.getSession(request("/x", { jar: s.jar })));
});

test("refresh: a session without a refresh token ends when its access token does", async () => {
  const s = await setup({ bff: { scope: "openid" } });
  s.fake.refresh.clear();
  const mint = s.fake.mint;
  s.fake.mint = async (...a) => {
    const { refresh_token, ...rest } = await mint(...a);
    return rest;
  };
  await s.signIn();
  assert.ok(await s.bff.getSession(request("/x", { jar: s.jar })));
  s.clk.advance(290);
  assert.ok(await s.bff.getSession(request("/x", { jar: s.jar })), "still valid");
  s.clk.advance(20);
  assert.equal(await s.bff.getSession(request("/x", { jar: s.jar })), null);
});

test("requireSession: 401 when nobody is signed in", async () => {
  const s = await setup();
  await assert.rejects(s.bff.requireSession(request("/x")), (e) => e instanceof QAuthError && e.status === 401);
  await s.signIn();
  assert.equal((await s.bff.requireSession(request("/x", { jar: s.jar }))).subject, "user-1");
});

test("logout: POST with the header ends the session and points at qAuth's end-session address", async () => {
  const s = await setup({ bff: { postLogoutRedirectUri: "https://portal.example.com/bye" } });
  const ended = new Set();
  s.fake.iss.route(`${ISSUER}/oidc/v1/end_session`, async (url) => {
    const hint = url.searchParams.get("id_token_hint");
    if (hint) {
      const { jwtVerify, createLocalJWKSet } = await import("jose");
      const { payload } = await jwtVerify(hint, createLocalJWKSet(s.fake.iss.jwks()), { issuer: ISSUER, audience: CLIENT });
      ended.add(payload.sid);
    }
    return new Response(null, { status: 302, headers: { location: "https://portal.example.com/bye" } });
  });
  await s.signIn({ sid: "sid-1" });
  assert.equal((await s.bff.logout(request("/auth/logout", { jar: s.jar }))).status, 405);
  const noHeader = await s.bff.logout(request("/auth/logout", { method: "POST", jar: s.jar }));
  assert.equal(noHeader.status, 403);
  assert.ok(await s.bff.getSession(request("/x", { jar: s.jar })), "a refused logout leaves the session");
  const res = await s.bff.logout(request("/auth/logout", { method: "POST", jar: s.jar, headers: { "x-qauth-request": "1" } }));
  assert.equal(res.status, 200);
  assert.ok(cookieLine(res, "__Host-session").includes("Max-Age=0"));
  const to = new URL((await res.json()).data.redirectTo);
  assert.equal(to.origin + to.pathname, `${ISSUER}/oidc/v1/end_session`);
  assert.ok(to.searchParams.get("state").length >= 16);
  // qAuth's real end_session ends the sign-in only for a verifiable id_token_hint of this client: a fake that insists on it
  const hint = to.searchParams.get("id_token_hint");
  assert.ok(hint, "the hint comes with the redirect");
  assert.equal(ended.size, 0);
  await s.fake.iss.fetch(to.toString());
  assert.deepEqual([...ended], ["sid-1"], "the sign-in at qAuth ended");
  // the same without the hint only redirects
  ended.clear();
  await s.fake.iss.fetch(`${ISSUER}/oidc/v1/end_session?client_id=${CLIENT}`);
  assert.equal(ended.size, 0);
  assert.equal(to.searchParams.get("client_id"), CLIENT);
  assert.equal(to.searchParams.get("post_logout_redirect_uri"), "https://portal.example.com/bye");
  const stale = new Jar();
  stale.m = new Map([["__Host-session", s.jar.m.get("__Host-session")]]);
  assert.equal(await s.bff.getSession(request("/x", { jar: stale })), null);
  assert.equal(s.store.size, CALLBACK_MARKS);
});

test("logout: without an end-session address in discovery it only ends the local session", async () => {
  const s = await setup();
  s.fake.iss.setDiscovery({ authorization_endpoint: `${ISSUER}/oauth/v2/authorize`, token_endpoint: `${ISSUER}/oauth/v2/token` });
  await s.signIn();
  const res = await s.bff.logout(request("/auth/logout", { method: "POST", jar: s.jar, headers: { "x-qauth-request": "1" } }));
  assert.equal((await res.json()).data.redirectTo, "/");
  assert.equal(await s.bff.getSession(request("/x", { jar: s.jar })), null);
});

// ---- back-channel logout ----------------------------------------------------

const EVENT = "http://schemas.openid.net/event/backchannel-logout";
async function logoutToken(s, over = {}, sign = {}) {
  return s.fake.iss.sign(
    { aud: CLIENT, sid: "sid-1", sub: "user-1", jti: randomUUID(), events: { [EVENT]: {} }, client_id: undefined, ...over },
    { typ: "logout+jwt", ...sign },
  );
}
const post = (s, token) =>
  s.bff.backChannelLogout(new Request(SITE + "/auth/backchannel-logout", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ logout_token: token }).toString(),
  }));
const signedIn = async (s, jar) => !!(await s.bff.getSession(request("/x", { jar })));

test("back-channel logout: a good token ends the session with that sid", async () => {
  const s = await setup();
  const other = new Jar();
  await s.signIn({ sid: "sid-1" });
  await s.signIn({ sid: "sid-2", browser: other });
  const res = await post(s, await logoutToken(s));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(await signedIn(s, s.jar), false);
  assert.equal(await signedIn(s, other), true, "another sid is untouched");
});

test("back-channel logout: the same token twice is refused (jti replay)", async () => {
  const s = await setup();
  await s.signIn({ sid: "sid-1" });
  const t = await logoutToken(s);
  assert.equal((await post(s, t)).status, 200);
  await s.signIn({ sid: "sid-1" });
  const again = await post(s, t);
  assert.equal(again.status, 400);
  assert.equal(await signedIn(s, s.jar), true, "the replay changed nothing");
  // two at once: one wins
  const t2 = await logoutToken(s, { jti: "same" });
  const r = await Promise.all([post(s, t2), post(s, t2)]);
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 400]);
});

test("back-channel logout: wrong audience, issuer, signature, type, claims or age are refused", async () => {
  const s = await setup();
  await s.signIn({ sid: "sid-1" });
  const now = Math.floor(Date.now() / 1000);
  await s.fake.iss.addKey("rogue", "RS256", { publish: false });
  const bad = {
    "wrong aud": await logoutToken(s, { aud: "other-client" }),
    "wrong iss": await logoutToken(s, { iss: "https://evil.example" }),
    "unpublished key": await logoutToken(s, {}, { kid: "rogue" }),
    "an ID token used as a logout token": await logoutToken(s, { events: undefined, nonce: "n" }, { typ: "JWT" }),
    "typ JWT": await logoutToken(s, {}, { typ: "JWT" }),
    "typ at+jwt": await logoutToken(s, {}, { typ: "at+jwt" }),
    "no typ": await logoutToken(s, {}, { typ: undefined }),
    "no events": await logoutToken(s, { events: undefined }),
    "other event": await logoutToken(s, { events: { "http://example.com/other": {} } }),
    "with a nonce": await logoutToken(s, { nonce: "n" }),
    "no jti": await logoutToken(s, { jti: undefined }),
    "no sid and no sub": await logoutToken(s, { sid: undefined, sub: undefined }),
    "too old": await logoutToken(s, { iat: now - 3600, exp: now + 60 }),
    "from the future": await logoutToken(s, { iat: now + 3600, exp: now + 7200 }),
    expired: await logoutToken(s, { iat: now - 7200, exp: now - 3600 }),
    "not a token": "abc.def.ghi",
  };
  for (const [name, t] of Object.entries(bad)) {
    const r = await post(s, t);
    assert.equal(r.status, 400, name);
    assert.equal(await signedIn(s, s.jar), true, `${name}: the session stays`);
  }
  // not a form / GET / too large / no token
  assert.equal((await s.bff.backChannelLogout(new Request(SITE + "/x", { method: "GET" }))).status, 405);
  assert.equal((await s.bff.backChannelLogout(new Request(SITE + "/x", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }))).status, 400);
  assert.equal((await s.bff.backChannelLogout(new Request(SITE + "/x", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "logout_token=" + "a".repeat(40_000) }))).status, 400);
  assert.equal((await s.bff.backChannelLogout(new Request(SITE + "/x", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "x=1" }))).status, 400);
});

test("back-channel logout: by sub ends every session of the person; a sid of another person ends nothing; unknown is 200", async () => {
  const s = await setup();
  const a2 = new Jar();
  const b = new Jar();
  await s.signIn({ sub: "alice", sid: "sid-a1" });
  await s.signIn({ sub: "alice", sid: "sid-a2", browser: a2 });
  await s.signIn({ sub: "bob", sid: "sid-b", browser: b });
  // sid of alice but sub of bob: the session is not bob's
  assert.equal((await post(s, await logoutToken(s, { sid: "sid-a1", sub: "bob" }))).status, 200);
  assert.equal(await signedIn(s, s.jar), true);
  assert.equal((await post(s, await logoutToken(s, { sid: "nobody", sub: "nobody" }))).status, 200);
  // sub only
  assert.equal((await post(s, await logoutToken(s, { sid: undefined, sub: "alice" }))).status, 200);
  assert.equal(await signedIn(s, s.jar), false);
  assert.equal(await signedIn(s, a2), false);
  assert.equal(await signedIn(s, b), true);
});

test("handler routes the five endpoints under a base path", async () => {
  const s = await setup();
  const h = s.bff.handler("/auth");
  assert.equal((await h(request("/auth/login"))).status, 302);
  assert.equal((await h(request("/auth/me"))).status, 401);
  assert.equal((await h(request("/auth/nope"))).status, 404);
  assert.equal((await h(request("/other"))).status, 404);
});

test("options are checked", async () => {
  const base = { issuer: ISSUER, clientId: CLIENT, redirectUri: REDIRECT };
  const { createBff } = await import("../dist/index.js");
  assert.throws(() => createBff({ ...base, issuer: "http://id.example.com" }), /issuer/);
  assert.throws(() => createBff({ ...base, redirectUri: "/auth/callback" }), /redirectUri/);
  assert.throws(() => createBff({ ...base, scope: "email" }), /openid/);
  assert.throws(() => createBff({ ...base, cookie: { name: "__Host-s", path: "/app" } }), /__Host-/);
  assert.throws(() => createBff({ ...base, cookie: { name: "__Host-s", secure: false } }), /__Host-/);
  assert.throws(() => createBff({ ...base, defaultReturnTo: "//evil.com" }), /defaultReturnTo/);
  assert.throws(() => createBff({ ...base, cookie: { name: "__Host-qauth-flow" } }), /different names/);
  assert.doesNotThrow(() => createBff({ ...base, redirectUri: "http://localhost:3000/auth/callback", issuer: "http://localhost:9000", cookie: { secure: false } }));
});

test("back-channel logout: two sessions here for one qAuth session (a lost cookie, a new sign-in) both end", async () => {
  const s = await setup();
  const first = new Jar();
  await s.signIn({ sid: "sid-1", browser: first });
  await s.signIn({ sid: "sid-1" }); // a new browser, same qAuth session
  assert.equal((await post(s, await logoutToken(s))).status, 200);
  assert.equal(await signedIn(s, first), false);
  assert.equal(await signedIn(s, s.jar), false);
});

test("logout also tells qAuth to revoke the refresh token (best effort)", async () => {
  const s = await setup({ secret: "sh" });
  s.fake.iss.setDiscovery({
    authorization_endpoint: `${ISSUER}/oauth/v2/authorize`, token_endpoint: `${ISSUER}/oauth/v2/token`, revocation_endpoint: `${ISSUER}/oauth/v2/revoke`,
  });
  const seen = [];
  s.fake.iss.route(`${ISSUER}/oauth/v2/revoke`, async (_u, init) => {
    seen.push(String(init.body));
    return new Response(null, { status: 200 });
  });
  await s.signIn();
  const res = await s.bff.logout(request("/auth/logout", { method: "POST", jar: s.jar, headers: { "x-qauth-request": "1" } }));
  assert.equal(res.status, 200);
  assert.equal(seen.length, 1);
  assert.match(seen[0], /token=rt-/);
  assert.match(seen[0], /token_type_hint=refresh_token/);
  // a failing revocation never fails the logout
  const t = await setup();
  t.fake.iss.setDiscovery({ authorization_endpoint: `${ISSUER}/oauth/v2/authorize`, token_endpoint: `${ISSUER}/oauth/v2/token`, revocation_endpoint: `${ISSUER}/oauth/v2/revoke` });
  t.fake.iss.route(`${ISSUER}/oauth/v2/revoke`, async () => { throw new TypeError("down"); });
  await t.signIn();
  assert.equal((await t.bff.logout(request("/auth/logout", { method: "POST", jar: t.jar, headers: { "x-qauth-request": "1" } }))).status, 200);
});

test("two tabs signing in at once do not clash; handler('/') works", async () => {
  const s = await setup();
  const tab1 = await s.bff.login(request("/auth/login?returnTo=/one"));
  const tab2 = await s.bff.login(request("/auth/login?returnTo=/two"));
  const jar = new Jar();
  jar.take(tab1);
  jar.take(tab2);
  assert.equal(jar.m.size, 2);
  const cb1 = s.fake.authorize(tab1.headers.get("location"));
  const cb2 = s.fake.authorize(tab2.headers.get("location"));
  const r2 = await s.bff.callback(request(cb2.slice(SITE.length), { jar }));
  jar.take(r2);
  assert.equal(r2.headers.get("location"), "/two");
  const r1 = await s.bff.callback(request(cb1.slice(SITE.length), { jar }));
  assert.equal(r1.headers.get("location"), "/one");
  const root = s.bff.handler("/");
  assert.equal((await root(request("/login"))).status, 302);
  assert.equal((await root(request("/me"))).status, 401);
});

test("a refresh that finishes after logout does not bring the session back", async () => {
  const s = await setup();
  await s.signIn();
  s.clk.advance(250);
  s.fake.refreshDelayMs = 60;
  const pending = s.bff.getSession(request("/x", { jar: s.jar })); // refreshing at qAuth
  await new Promise((r) => setTimeout(r, 15));
  const out = await s.bff.logout(request("/auth/logout", { method: "POST", jar: s.jar, headers: { "x-qauth-request": "1" } }));
  assert.equal(out.status, 200);
  await pending.catch(() => null);
  assert.equal(await s.bff.getSession(request("/x", { jar: s.jar })), null);
  assert.equal(s.store.size, CALLBACK_MARKS, "nothing was written back");
});

test("a store with a lock is used for the indexes and the refresh", async () => {
  const s = await setup();
  const held = [];
  s.store.lock = async (key) => {
    held.push(key);
    return () => undefined;
  };
  await s.signIn({ sid: "sid-1" });
  assert.ok(held.some((k) => k.startsWith("lock:sid:")) && held.some((k) => k.startsWith("lock:sub:")));
  s.clk.advance(250);
  await s.bff.getSession(request("/x", { jar: s.jar }));
  assert.ok(held.some((k) => k.startsWith("lock:") && !k.startsWith("lock:sid:") && !k.startsWith("lock:sub:")), "refresh locked");
});

test("logout: a store that fails answers 503 STORE_UNAVAILABLE, keeps the cookie and claims nothing", async () => {
  const s = await setup();
  await s.signIn();
  const get = s.store.get.bind(s.store);
  s.store.get = async () => {
    throw new Error("store down");
  };
  const res = await s.bff.logout(request("/auth/logout", { method: "POST", jar: s.jar, headers: { "x-qauth-request": "1" } }));
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error.code, "STORE_UNAVAILABLE");
  assert.equal(res.headers.get("set-cookie"), null, "the cookie is not cleared");
  s.store.get = get;
  assert.equal(await signedIn(s, s.jar), true, "the session is still there: the person can try again");
});

test("logout: the refresh token revoked is the latest one, also when a refresh was running", async () => {
  const s = await setup({ secret: "sh" });
  s.fake.iss.setDiscovery({
    authorization_endpoint: `${ISSUER}/oauth/v2/authorize`, token_endpoint: `${ISSUER}/oauth/v2/token`, revocation_endpoint: `${ISSUER}/oauth/v2/revoke`,
  });
  const seen = [];
  s.fake.iss.route(`${ISSUER}/oauth/v2/revoke`, async (_u, init) => {
    seen.push(new URLSearchParams(String(init.body)).get("token"));
    return new Response(null, { status: 200 });
  });
  await s.signIn();
  const first = [...s.fake.refresh.keys()][0];
  s.clk.advance(250);
  s.fake.refreshDelayMs = 60;
  const pending = s.bff.getSession(request("/x", { jar: s.jar })); // rotating the refresh token at qAuth
  await new Promise((r) => setTimeout(r, 15));
  const out = await s.bff.logout(request("/auth/logout", { method: "POST", jar: s.jar, headers: { "x-qauth-request": "1" } }));
  assert.equal(out.status, 200);
  await pending.catch(() => null);
  const latest = [...s.fake.refresh].find(([, v]) => !v.used)[0];
  assert.notEqual(latest, first);
  assert.deepEqual(seen, [latest], "the rotated token, not the one the logout first read");
});

test("back-channel logout: the lock around the token id outlives the worst case of ending sessions", async () => {
  const s = await setup();
  const locks = new Map();
  s.store.lock = async (key, ttl) => {
    locks.set(key, ttl);
    return () => undefined;
  };
  await s.signIn({ sid: "sid-1" });
  assert.equal((await post(s, await logoutToken(s))).status, 200);
  const j = [...locks].find(([k]) => k.startsWith("lock:j:"));
  assert.ok(j && j[1] >= 60, `the token-id lock lives ${j?.[1]} s`);
  const idx = [...locks].find(([k]) => k.startsWith("lock:sid:"));
  assert.equal(idx[1], 10, "the index locks stay short");
});

test("back-channel logout: a store failure while ending sessions leaves the token usable for the retry", async () => {
  const s = await setup();
  await s.signIn({ sid: "sid-1" });
  const t = await logoutToken(s);
  const del = s.store.delete.bind(s.store);
  s.store.delete = async () => {
    throw new Error("store down");
  };
  assert.equal((await post(s, t)).status, 503);
  s.store.delete = del;
  assert.equal((await post(s, t)).status, 200, "the same token works once the store is back");
  assert.equal(await signedIn(s, s.jar), false);
});

test("errorRedirect: error= goes into the query, before any #fragment", async () => {
  for (const [target, want] of [
    ["/failed", "/failed?error=STATE_MISMATCH"],
    ["/failed#top", "/failed?error=STATE_MISMATCH#top"],
    ["/failed?x=1#top", "/failed?x=1&error=STATE_MISMATCH#top"],
  ]) {
    const s = await setup({ bff: { errorRedirect: target } });
    const res = await s.bff.callback(request("/auth/callback?state=x"));
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), want);
  }
});

test("the session-index cap ends the oldest sessions instead of leaving them out of reach of back-channel logout", async () => {
  const s = await setup();
  const jars = [];
  for (let i = 0; i < 52; i++) {
    const j = new Jar();
    jars.push(j);
    await s.signIn({ sub: "user-1", sid: "sid-shared", browser: j });
  }
  assert.equal(await signedIn(s, jars[0]), false, "the oldest was ended when the 51st signed in");
  assert.equal(await signedIn(s, jars[1]), false, "and the 52nd ended the next");
  assert.equal(await signedIn(s, jars[2]), true);
  assert.equal(await signedIn(s, jars[51]), true);
  const sessions = [...s.store.m?.keys?.() ?? []].filter((k) => k.startsWith("s:"));
  if (sessions.length) assert.equal(sessions.length, 50, "an ended session leaves nothing in the store");
  // every session still alive can be ended by a logout token
  assert.equal((await post(s, await logoutToken(s, { sid: "sid-shared" }))).status, 200);
  for (const j of jars) assert.equal(await signedIn(s, j), false);
});
