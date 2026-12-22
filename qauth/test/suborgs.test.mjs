// A child without adminEmail, and the externalId look-up (EXA-1136), against a fake qAuth fetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QAuth } from "../dist/index.js";

function fake(data) {
  const q = {
    calls: [],
    fetch: async (input, init) => {
      const url = new URL(String(input));
      q.calls.push({ method: init?.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body: init?.body ? JSON.parse(init.body) : undefined });
      return new Response(JSON.stringify({ success: true, status: 200, data, pagination: { page: 1, total_pages: 1 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  };
  return q;
}

test("subOrgs.create without adminEmail sends none; byExternalId filters the list", async () => {
  const q = fake({ org: { id: "c1", name: "Acme" }, adminExisting: false, noAdmin: true });
  const org = new QAuth({ baseUrl: "https://qauth.test", apiKey: "qak_x", fetch: q.fetch }).org("p1");
  const out = await org.subOrgs.create({ name: "Acme", externalId: "x-1" }, { idempotencyKey: "k1" });
  assert.equal(out.org.id, "c1");
  assert.deepEqual(q.calls[0], { method: "POST", path: "/v1/orgs/p1/suborgs", query: {}, body: { name: "Acme", externalId: "x-1" } });
  const q2 = fake([{ id: "c1", externalId: "x 1" }]);
  const page = await new QAuth({ baseUrl: "https://qauth.test", apiKey: "qak_x", fetch: q2.fetch }).org("p1").subOrgs.byExternalId("x 1");
  assert.equal(page.items.length, 1);
  assert.deepEqual(q2.calls[0], { method: "GET", path: "/v1/orgs/p1/suborgs", query: { externalId: "x 1" }, body: undefined });
});

test("subOrgs.inviteFirstAdmin, resendFirstAdmin and cancelFirstAdmin (EXA-1137)", async () => {
  const q = fake({ orgId: "c 1", adminExisting: false, invited: true, invitationId: "inv-1" });
  const org = new QAuth({ baseUrl: "https://qauth.test", apiKey: "qak_x", fetch: q.fetch }).org("p1");
  const out = await org.subOrgs.inviteFirstAdmin("c 1", "boss@x.test");
  assert.equal(out.invited, true);
  assert.equal(out.invitationId, "inv-1");
  await org.subOrgs.resendFirstAdmin("c 1");
  await org.subOrgs.cancelFirstAdmin("c 1");
  assert.deepEqual(q.calls[0], { method: "POST", path: "/v1/orgs/p1/suborgs/c%201/first-admin", query: {}, body: { email: "boss@x.test" } });
  assert.deepEqual(q.calls[1], { method: "POST", path: "/v1/orgs/p1/suborgs/c%201/first-admin/resend", query: {}, body: undefined });
  assert.deepEqual(q.calls[2], { method: "DELETE", path: "/v1/orgs/p1/suborgs/c%201/first-admin", query: {}, body: undefined });
});

test("subOrgs.inviteFirstAdmin sends the idempotency key header only when asked", async () => {
  const seen = [];
  const f = async (input, init) => {
    seen.push(new Headers(init?.headers).get("idempotency-key"));
    return new Response(JSON.stringify({ success: true, status: 201, data: { orgId: "c1", invited: true } }), { status: 201, headers: { "content-type": "application/json" } });
  };
  const org = new QAuth({ baseUrl: "https://qauth.test", apiKey: "qak_x", fetch: f }).org("p1");
  await org.subOrgs.inviteFirstAdmin("c1", "a@x.test", { idempotencyKey: "retry-1" });
  await org.subOrgs.inviteFirstAdmin("c1", "a@x.test");
  assert.deepEqual(seen, ["retry-1", null]);
});

test("subOrgs.inviteFirstAdmin carries the person's name, language and phone; create carries adminName, adminLanguage, adminPhone (EXA-1601)", async () => {
  const q = fake({ orgId: "c1", adminExisting: false, invited: true, invitationId: "inv-1" });
  const org = new QAuth({ baseUrl: "https://qauth.test", apiKey: "qak_x", fetch: q.fetch }).org("p1");
  await org.subOrgs.inviteFirstAdmin("c1", "boss@x.test", { name: "Sara Harbi", language: "ar", phone: "+966501234821" });
  assert.deepEqual(q.calls[0].body, { email: "boss@x.test", name: "Sara Harbi", language: "ar", phone: "+966501234821" });
  await org.subOrgs.create({ name: "Acme", adminEmail: "boss@x.test", adminName: "Sara Harbi", adminLanguage: "en", adminPhone: "+966501234821" });
  assert.deepEqual(q.calls[1].body, { name: "Acme", adminEmail: "boss@x.test", adminName: "Sara Harbi", adminLanguage: "en", adminPhone: "+966501234821" });
});

test("subOrgs.inviteFirstAdmin sends appId only when named (EXA-1906)", async () => {
  const q = fake({ orgId: "c1", adminExisting: false, invited: true, invitationId: "inv-1" });
  const org = new QAuth({ baseUrl: "https://qauth.test", apiKey: "qak_x", fetch: q.fetch }).org("p1");
  await org.subOrgs.inviteFirstAdmin("c1", "boss@x.test", { appId: "app-9" });
  await org.subOrgs.inviteFirstAdmin("c1", "boss@x.test");
  assert.deepEqual(q.calls[0].body, { email: "boss@x.test", appId: "app-9" });
  assert.deepEqual(q.calls[1].body, { email: "boss@x.test" });
});

test("subOrgs.create carries adminAppId (EXA-1915)", async () => {
  const q = fake({ org: { id: "c1", name: "Acme" }, adminExisting: false });
  const org = new QAuth({ baseUrl: "https://qauth.test", apiKey: "qak_x", fetch: q.fetch }).org("p1");
  await org.subOrgs.create({ name: "Acme", adminEmail: "boss@x.test", adminAppId: "app-9" });
  assert.deepEqual(q.calls[0].body, { name: "Acme", adminEmail: "boss@x.test", adminAppId: "app-9" });
});
