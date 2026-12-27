// EXA-2654: a renewal that fails on qAuth's side answers 503 and keeps the session; it never reads as signed out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { qauthProxy, pollDeviceToken, QAuthError } from "../dist/index.js";
import { setup, request, ISSUER } from "./bff-helpers.mjs";

const badToken = () => Response.json({ e: 1 }, { status: 401, headers: { "www-authenticate": 'Bearer error="invalid_token"' } });

async function rig() {
  const s = await setup();
  const state = { reply: badToken };
  const fwd = s.bff.forwarder({ mount: "/api", upstreams: { api: { baseUrl: "https://api.example.com", paths: [/^\/v1\/.*$/] } }, fetch: async () => state.reply() });
  await s.signIn();
  return { s, state, call: () => fwd(request("/api/api/v1/x", { jar: s.jar })) };
}

test("the API refuses the token and it can't be renewed now: 503, not the API's 401, and the session stays", async () => {
  const r = await rig();
  r.s.fake.failRefresh = 100;
  for (const again of [false, true]) { // the second call is inside the pause after a failure
    const res = await r.call();
    assert.equal(res.status, 503, `again ${again}`);
    assert.equal((await res.json()).error.code, "REFRESH_UNAVAILABLE");
    assert.ok(res.headers.get("retry-after"));
    assert.equal(res.headers.getSetCookie().length, 0);
  }
  assert.ok(await r.s.bff.getSession(request("/", { jar: r.s.jar })), "still signed in");
});

test("the API refuses the token and qAuth says invalid_grant: signed out, 401", async () => {
  const r = await rig();
  r.s.fake.refresh.clear();
  assert.equal((await r.call()).status, 401);
});

test("qauthProxy: a token that can't be had right now is a 503, not a crash", async () => {
  const proxy = qauthProxy({ baseUrl: "https://qauth.example", mount: "/qauth", accessToken: () => { throw new QAuthError(503, "REFRESH_UNAVAILABLE", "Try again.", undefined, undefined, 5); } });
  const res = await proxy(new Request("https://p.example/qauth/v1/me"));
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error.code, "REFRESH_UNAVAILABLE");
  assert.equal(res.headers.get("retry-after"), "5");
});

test("a device's poll waits out qAuth being unavailable", async () => {
  const answers = [Response.json({ error: "temporarily_unavailable" }, { status: 503 }), Response.json({ access_token: "a" })];
  const got = await pollDeviceToken({ issuer: "https://id.example", clientId: "tv", deviceCode: "d", interval: 0.01, fetch: async () => answers.shift() });
  assert.equal(got.access_token, "a");
});

test("a sign-in that returns while qAuth is down is not a refused code", async () => {
  const s = await setup();
  s.fake.iss.route(`${ISSUER}/oauth/v2/token`, async () => new Response("down", { status: 503 }));
  const res = await s.signIn();
  assert.equal(res.status, 503);
});
