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
  assert.deepEqual(q.calls[0], { method: "PATCH", path: "/v1/orgs/o1/api-keys/k1", body: { expiresAt: "2027-01-01T00:00:00Z", password: "pw" } });
  assert.deepEqual(q.calls[1].body, { noExpiry: true });
});

test("tokens.update, disable and enable", async () => {
  const q = fake();
  const me = new QAuth({ baseUrl: "https://qauth.test", fetch: q.fetch }).as("tok");
  await me.tokens.update("t 1", { name: "CLI", permissions: ["p1"], code: "123456" });
  await me.tokens.disable("t 1");
  await me.tokens.enable("t 1");
  assert.deepEqual(q.calls, [
    { method: "PATCH", path: "/v1/me/tokens/t%201", body: { name: "CLI", permissions: ["p1"], code: "123456" } },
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
