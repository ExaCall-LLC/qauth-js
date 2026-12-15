// EXA-1160: an app sets a member's phone (saved unconfirmed), narrows the ways, a person picks one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QAuth } from "../dist/index.js";

function fake(data) {
  const q = {
    calls: [],
    fetch: async (input, init) => {
      const url = new URL(String(input));
      q.calls.push({ method: init?.method, path: url.pathname, body: init?.body ? JSON.parse(init.body) : undefined });
      return new Response(JSON.stringify({ success: true, status: 200, data }), { status: 200, headers: { "content-type": "application/json" } });
    },
  };
  return q;
}

test("members.setPhone / removePhone, add with a phone, setSecondStepMethods", async () => {
  const q = fake({ number: "+966501234821", confirmed: false, setBy: "app" });
  const org = new QAuth({ baseUrl: "https://qauth.test", apiKey: "qak_x", fetch: q.fetch }).org("o1");
  const ph = await org.members.setPhone("u 1", "+966501234821");
  assert.equal(ph.confirmed, false);
  assert.deepEqual(q.calls[0], { method: "PUT", path: "/v1/orgs/o1/members/u%201/phone", body: { phone: "+966501234821" } });
  await org.members.removePhone("u 1");
  assert.deepEqual(q.calls[1], { method: "DELETE", path: "/v1/orgs/o1/members/u%201/phone", body: undefined });
  await org.members.add({ email: "a@x.test", phone: "+966501234821" });
  assert.equal(q.calls[2].body.phone, "+966501234821");
  await org.setSecondStepMethods(["sms", "email"]);
  assert.deepEqual(q.calls[3], { method: "PUT", path: "/v1/orgs/o1/security", body: { secondStepMethods: ["sms", "email"] } });
  await org.setSecondStepMethods(null);
  assert.deepEqual(q.calls[4].body, { secondStepMethods: null });
});

test("account.setPreferredSecondStep", async () => {
  const q = fake({ preferred: "sms" });
  const me = new QAuth({ baseUrl: "https://qauth.test", fetch: q.fetch }).as("tok");
  await me.account.setPreferredSecondStep("sms");
  assert.deepEqual(q.calls[0], { method: "PUT", path: "/v1/me/second-step/preferred", body: { method: "sms" } });
});
