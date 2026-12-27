// One-time codes for the actions an app chooses to confirm (EXA-1384): the person's own token, the right
// method, path and body, the typed answers, and the errors (rate limited with retryAfter, no way to send),
// against a fake qAuth fetch that answers with the server's own envelopes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QAuth, QAuthError, isNoWayToSendCode, qauthProxy } from "../dist/index.js";

const BASE = "https://qauth.test";

function fake(answer) {
  const q = {
    calls: [],
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const body = init?.body ? JSON.parse(init.body) : undefined;
      q.calls.push({ method: init?.method, path: url.pathname, auth: new Headers(init?.headers).get("authorization"), body });
      const a = answer(body);
      const headers = { "content-type": "application/json", ...(a.headers ?? {}) };
      return new Response(JSON.stringify(a.envelope), { status: a.status ?? 200, headers });
    },
  };
  return q;
}
const good = (data) => ({ envelope: { success: true, status: 200, message: "OK", data, meta: { request_id: "req_1" } } });
const bad = (status, code, message, data = null, headers) => ({ status, headers, envelope: { success: false, status, message, data, error: { code, message }, meta: { request_id: "req_2" } } });

test("codes.send asks with the person's token and answers where the code went", async () => {
  const q = fake(() => good({ id: "cod_8f2", via: "phone", to: "+966•••••0001", purpose: "Transfer 500 SAR", expiresAt: "2026-12-17T10:05:00Z" }));
  const p = new QAuth({ baseUrl: BASE, fetch: q.fetch }).as("tok_ann");
  const sent = await p.codes.send({ purpose: "Transfer 500 SAR", via: "phone", lang: "ar" });
  assert.deepEqual(sent, { id: "cod_8f2", via: "phone", to: "+966•••••0001", purpose: "Transfer 500 SAR", expiresAt: "2026-12-17T10:05:00Z" });
  assert.deepEqual(q.calls[0], { method: "POST", path: "/v1/codes", auth: "Bearer tok_ann", body: { purpose: "Transfer 500 SAR", via: "phone", lang: "ar" } });
  await p.codes.send({ purpose: "Pay" });
  assert.deepEqual(q.calls[1].body, { purpose: "Pay" });
});

test("codes.check sends the id, the code and the purpose, and types every answer", async () => {
  const answers = [{ valid: true }, { valid: false, reason: "wrong", triesLeft: 4 }, { valid: false, reason: "too_many_tries", triesLeft: 0 }, { valid: false, reason: "expired" }, { valid: false, reason: "used" }, { valid: false, reason: "not_found" }];
  let n = 0;
  const q = fake(() => good(answers[n++]));
  const p = new QAuth({ baseUrl: BASE, fetch: q.fetch }).as("tok_ann");
  const got = [];
  for (let i = 0; i < answers.length; i++) got.push(await p.codes.check({ id: "cod_8f2", code: "123456", purpose: "Transfer 500 SAR" }));
  assert.deepEqual(got, answers);
  assert.deepEqual(q.calls[0], { method: "POST", path: "/v1/codes/check", auth: "Bearer tok_ann", body: { id: "cod_8f2", code: "123456", purpose: "Transfer 500 SAR" } });
  // the narrowing the types promise (a compile-time claim, checked by the build of docs samples too)
  const r = got[1];
  if (!r.valid && r.reason === "wrong") assert.equal(r.triesLeft, 4);
});

test("a send or a check that comes too soon is a QAuthError 429 with retryAfter", async () => {
  const q = fake(() => bad(429, "RATE_LIMITED", "A code was just sent to this person; wait a moment before asking for another.", null, { "retry-after": "27" }));
  const p = new QAuth({ baseUrl: BASE, fetch: q.fetch }).as("tok_ann");
  for (const call of [() => p.codes.send({ purpose: "slow" }), () => p.codes.check({ id: "x", code: "1", purpose: "slow" })]) {
    await assert.rejects(call, (e) => e instanceof QAuthError && e.status === 429 && e.code === "RATE_LIMITED" && e.retryAfter === 27 && !isNoWayToSendCode(e));
  }
});

test("isNoWayToSendCode tells a person with no address for the way from every other refusal", async () => {
  const noWay = bad(422, "VALIDATION_ERROR", "This person has no verified email that can receive a code now.", { reason: "no_way" });
  const q = fake((body) => (body.purpose === "noway" ? noWay : body.purpose === "" ? bad(422, "VALIDATION_ERROR", "Say what the code is for: `purpose`, 1 to 64 characters") : bad(403, "FORBIDDEN", "Send the person's access token from your app.")));
  const p = new QAuth({ baseUrl: BASE, fetch: q.fetch }).as("tok_ann");
  await assert.rejects(p.codes.send({ purpose: "noway", via: "phone" }), (e) => e instanceof QAuthError && e.status === 422 && isNoWayToSendCode(e));
  await assert.rejects(p.codes.check({ id: "x", code: "1", purpose: "" }), (e) => e.status === 422 && !isNoWayToSendCode(e));
  await assert.rejects(p.codes.send({ purpose: "x" }), (e) => e.status === 403 && !isNoWayToSendCode(e));
  for (const v of [undefined, null, "no_way", new Error("no_way"), { status: 422, data: { reason: "no_way" } }]) assert.equal(isNoWayToSendCode(v), false);
});

test("the screens' proxy sends a code for the signed-in person, and never checks one", async () => {
  const seen = [];
  const proxy = qauthProxy({
    baseUrl: BASE,
    mount: "/qauth",
    accessToken: (req) => (req.headers.get("cookie") === "s=ok" ? "tok_ann" : null),
    fetch: async (url, init) => (seen.push([init.method, String(url), init.headers.authorization]), new Response(JSON.stringify({ success: true, data: { id: "cod_1" } }), { status: 200, headers: { "content-type": "application/json" } })),
  });
  const at = (path, init = {}) => proxy(new Request("https://product.example" + path, { ...init, headers: { cookie: "s=ok", ...(init.headers ?? {}) } }));
  const send = { method: "POST", headers: { "x-qauth-request": "1" }, body: JSON.stringify({ purpose: "Pay" }) };
  let r = await at("/qauth/v1/codes", send);
  assert.equal(r.status, 200);
  assert.deepEqual(seen, [["POST", `${BASE}/v1/codes`, "Bearer tok_ann"]]);
  // the check is the backend's own call: a valid answer only the browser saw proves nothing
  for (const path of ["/qauth/v1/codes/check", "/qauth/v1/codes/cod_1", "/qauth/v1/codes/cod_1/check"]) assert.equal((await at(path, send)).status, 404, path);
  assert.equal((await at("/qauth/v1/codes", { method: "POST", body: "{}" })).status, 403, "a write without the CSRF header");
  assert.equal((await proxy(new Request("https://product.example/qauth/v1/codes", send))).status, 401, "no session, no code");
  assert.equal(seen.length, 1);
});

test("qauthProxy passes the browser's language on, and sends none when the browser named none", async () => {
  const seen = [];
  const proxy = qauthProxy({ baseUrl: "https://q.test", mount: "/qauth", accessToken: () => "t",
    fetch: async (url, init) => { seen.push(init.headers); return new Response("{}", { headers: { "content-type": "application/json" } }); } });
  await proxy(new Request("https://app.test/qauth/v1/me/security", { headers: { "accept-language": "ar" } }));
  await proxy(new Request("https://app.test/qauth/v1/me/security"));
  assert.equal(seen[0]["accept-language"], "ar");
  assert.equal("accept-language" in seen[1], false);
});

test("qauthProxy tells qAuth which page a change is for, so it offers only ways that work there (EXA-2621)", async () => {
  const seen = [];
  const proxy = qauthProxy({ baseUrl: "https://q.test", mount: "/qauth", accessToken: () => "t",
    fetch: async (url, init) => { seen.push(init.headers); return new Response("{}", { headers: { "content-type": "application/json" } }); } });
  await proxy(new Request("https://app.test/qauth/v1/me/authenticator", { method: "DELETE", headers: { "x-qauth-request": "1", origin: "https://app.test" } }));
  await proxy(new Request("https://app.test/qauth/v1/me/security", { headers: { "x-qauth-page-origin": "https://forged.test" } }));
  assert.equal(seen[0]["x-qauth-page-origin"], "https://app.test");
  assert.equal("origin" in seen[0], false);
  assert.equal("x-qauth-page-origin" in seen[1], false);
});

test("the page's address for qAuth: what the app set as Origin, or its fixed public address (EXA-2621)", async () => {
  const seen = [];
  const make = (extra) => qauthProxy({ baseUrl: "https://q.test", mount: "/qauth", accessToken: () => "t", ...extra,
    fetch: async (url, init) => { seen.push(init.headers); return new Response("{}", { headers: { "content-type": "application/json" } }); } });
  const change = (headers = {}) => new Request("http://10.0.0.5:3000/qauth/v1/me/authenticator", { method: "DELETE", headers: { "x-qauth-request": "1", ...headers } });
  // an app behind a reverse proxy that sets Origin before the proxy sees the request keeps working
  await make({})(change({ origin: "https://app.acme.test" }));
  assert.equal(seen.at(-1)["x-qauth-page-origin"], "https://app.acme.test");
  // or names its fixed public address once
  await make({ pageOrigin: "https://app.acme.test" })(change({ origin: "http://10.0.0.5:3000" }));
  assert.equal(seen.at(-1)["x-qauth-page-origin"], "https://app.acme.test");
  await make({ pageOrigin: "https://app.acme.test" })(change());
  assert.equal(seen.at(-1)["x-qauth-page-origin"], "https://app.acme.test");
  await make({ pageOrigin: "https://app.acme.test" })(new Request("http://10.0.0.5/qauth/v1/me/security"));
  assert.equal("x-qauth-page-origin" in seen.at(-1), false);
  for (const bad of ["app.acme.test", "https://app.acme.test/path", "http://app.acme.test", "https://*.acme.test", ""]) {
    assert.throws(() => make({ pageOrigin: bad }), /pageOrigin/, bad);
  }
});
