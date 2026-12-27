// Editing keys and personal tokens (EXA-1083): the calls and bodies, against a fake qAuth fetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QAuth } from "../dist/index.js";

function fake() {
  const q = {
    calls: [],
    fetch: async (input, init) => {
      const url = new URL(String(input));
      q.calls.push({ method: init?.method, path: url.pathname, body: init?.body ? JSON.parse(init.body) : undefined });
      return new Response(JSON.stringify({ success: true, status: 200, data: { id: "k1", name: "n" } }), { status: 200, headers: { "content-type": "application/json" } });
    },
  };
  return q;
}

test("apiKeys.update carries expiresAt and noExpiry", async () => {
  const q = fake();
  const org = new QAuth({ baseUrl: "https://qauth.test", fetch: q.fetch }).as("tok").org("o1");
  await org.apiKeys.update("k1", { expiresAt: "2027-01-01T00:00:00Z", password: "pw" });
  await org.apiKeys.update("k1", { noExpiry: true });
  assert.deepEqual(q.calls[0], { method: "PATCH", path: "/v1/orgs/o1/api-keys/k1", body: { expiresAt: "2027-01-01T00:00:00Z" } }); // the ignored proof field is never sent
  assert.deepEqual(q.calls[1].body, { noExpiry: true });
});

test("tokens.update, disable and enable", async () => {
  const q = fake();
  const me = new QAuth({ baseUrl: "https://qauth.test", fetch: q.fetch }).as("tok");
  await me.tokens.update("t 1", { name: "CLI", permissions: ["p1"], code: "123456" });
  await me.tokens.disable("t 1");
  await me.tokens.enable("t 1");
  assert.deepEqual(q.calls, [
    { method: "PATCH", path: "/v1/me/tokens/t%201", body: { name: "CLI", permissions: ["p1"] } }, // the ignored proof field is never sent
    { method: "POST", path: "/v1/me/tokens/t%201/disable", body: undefined },
    { method: "POST", path: "/v1/me/tokens/t%201/enable", body: undefined },
  ]);
});

test("the screens proxy passes PATCH (edit a key or token) with the CSRF header", async () => {
  const { qauthProxy } = await import("../dist/index.js");
  const seen = [];
  const proxy = qauthProxy({ baseUrl: "https://qauth.test", mount: "/qauth", accessToken: () => "tok", fetch: async (url, init) => (seen.push([init.method, String(url)]), new Response("{}", { status: 200 })) });
  const req = (h) => new Request("https://app.test/qauth/v1/me/tokens/t1", { method: "PATCH", headers: h, body: "{}" });
  assert.equal((await proxy(req({}))).status, 403);
  assert.equal((await proxy(req({ "x-qauth-request": "1" }))).status, 200);
  assert.deepEqual(seen, [["PATCH", "https://qauth.test/v1/me/tokens/t1"]]);
});

test("no proof is sent (EXA-1384): password, code and phoneCode never leave; emailCode does", async () => {
  const q = fake();
  const me = new QAuth({ baseUrl: "https://qauth.test", fetch: q.fetch }).as("tok").account;
  const legacy = { password: "pw", code: "123456", phoneCode: "654321" };
  await me.authenticator.start({ ...legacy, emailCode: "111111" });
  await me.authenticator.remove(legacy);
  await me.phone.add("+966512345678", { ...legacy, emailCode: "222222" });
  await me.phone.remove(legacy);
  await me.passkeys.remove("p1", legacy);
  await me.recoveryCodes({ ...legacy, emailCode: "333333" });
  await me.sessions.endAll(legacy);
  await me.devices.signOutAll({ type: "tv" }, legacy);
  await me.changePassword("old", "new-pass");
  assert.deepEqual(q.calls.map((c) => [c.method, c.path, c.body]), [
    ["POST", "/v1/me/authenticator", { emailCode: "111111" }],
    ["DELETE", "/v1/me/authenticator", {}],
    ["POST", "/v1/me/phone", { phone: "+966512345678", emailCode: "222222" }],
    ["DELETE", "/v1/me/phone", {}],
    ["DELETE", "/v1/me/passkeys/p1", {}],
    ["POST", "/v1/me/recovery-codes", { emailCode: "333333" }],
    ["DELETE", "/v1/me/sessions", {}],
    ["DELETE", "/v1/me/devices", {}],
    ["PUT", "/v1/me/password", { current: "old", new: "new-pass" }],
  ]);
  // keys and tokens: the old fields stay out of the body too
  await new QAuth({ baseUrl: "https://qauth.test", fetch: q.fetch }).as("tok").tokens.create({ orgId: "o1", name: "x", permissions: ["p"], ...legacy });
  assert.deepEqual(q.calls.at(-1).body, { orgId: "o1", name: "x", permissions: ["p"] });
});
