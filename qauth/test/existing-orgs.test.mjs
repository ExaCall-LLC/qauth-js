// A person's existing organizations and a first admin without an email (EXA-2603), against a fake qAuth fetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QAuth } from "../dist/index.js";

function fake(data) {
  const q = {
    calls: [],
    fetch: async (input, init) => {
      const url = new URL(String(input));
      q.calls.push({ method: init?.method, path: url.pathname, query: url.search, body: init?.body ? JSON.parse(init.body) : undefined });
      return new Response(JSON.stringify({ success: true, status: 200, data, pagination: { page: 1, total_pages: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
    },
  };
  return q;
}

const org = (q) => new QAuth({ baseUrl: "https://qauth.test", apiKey: "qak_x", fetch: q.fetch }).org("t1");

test("existingOrgs.find posts the email in the body, never in the address; bringIn puts the levels", async () => {
  const q = fake([{ orgId: "c1", name: "Acme", hasAccess: false, levels: [], underThisParent: false, canBringIn: true, ownerEmailProven: true }]);
  const found = await org(q).existingOrgs.find("sam@acme.test", "api-1");
  assert.equal(found[0].canBringIn, true);
  assert.equal(found[0].ownerEmailProven, true);
  await org(q).existingOrgs.bringIn("c 1", "api-1", ["l1"]);
  assert.deepEqual(q.calls[0], { method: "POST", path: "/v1/orgs/t1/existing-orgs/search", query: "", body: { email: "sam@acme.test", api: "api-1" } });
  assert.deepEqual(q.calls[1], { method: "PUT", path: "/v1/orgs/t1/existing-orgs/c%201/levels/api-1", query: "", body: { levelIds: ["l1"] } });
});

test("sendInvitation false is sent only when asked, on create and on naming the first admin", async () => {
  const q = fake({ orgId: "c1", userId: "u1", adminExisting: false, invitationStatus: "not_sent" });
  const out = await org(q).subOrgs.inviteFirstAdmin("c1", "boss@x.test", { sendInvitation: false });
  assert.equal(out.invitationStatus, "not_sent");
  await org(q).subOrgs.create({ name: "Acme", adminEmail: "boss@x.test", sendInvitation: false });
  await org(q).subOrgs.inviteFirstAdmin("c1", "boss@x.test");
  assert.deepEqual(q.calls[0].body, { email: "boss@x.test", sendInvitation: false });
  assert.deepEqual(q.calls[1].body, { name: "Acme", adminEmail: "boss@x.test", sendInvitation: false });
  assert.deepEqual(q.calls[2].body, { email: "boss@x.test" });
});

test("the management-token client: the same calls under /tenant, and no invite with sendInvitation false", async () => {
  const q = fake({ orgId: "c1", adminExisting: false });
  const backend = new QAuth({ baseUrl: "https://qauth.test", fetch: q.fetch }).withToken("qak_tok");
  await backend.org("t1").existingOrgs.find("sam@acme.test", "api-1");
  await backend.org("c1").inviteFirstAdmin("boss@x.test", { sendInvitation: false });
  await backend.org("c1").inviteFirstAdmin("boss@x.test");
  assert.equal(q.calls[0].path, "/tenant/orgs/t1/existing-orgs/search");
  assert.deepEqual(q.calls[1].body, { email: "boss@x.test", sendInvitation: false });
  assert.deepEqual(q.calls[2].body, { email: "boss@x.test", invite: true });
});
