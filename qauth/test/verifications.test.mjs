// The backend's verification calls (withToken, EXA-1159), against a fake qAuth fetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QAuth } from "../dist/index.js";

const BASE = "https://qauth.test";

function fake(reply) {
  const q = {
    calls: [],
    fetch: async (input, init) => {
      const url = new URL(String(input));
      q.calls.push({ method: init?.method, path: url.pathname, auth: new Headers(init?.headers).get("authorization"), body: init?.body ? JSON.parse(init.body) : undefined });
      return new Response(JSON.stringify({ success: true, status: 200, data: reply(), pagination: { page: 1, total_pages: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
    },
  };
  return q;
}

test("startVerification, resendVerification and checkVerification send the management token and the right body", async () => {
  const q = fake(() => ({ id: "ver_1", requestId: "ver_1", via: "whatsapp", verdict: "approved", status: "verified", triesLeft: 0 }));
  const b = new QAuth({ baseUrl: BASE, fetch: q.fetch }).withToken("qak_mgmt");
  const st = await b.startVerification({ to: "+966512345678", via: "whatsapp", app: "Voice AI Agent" });
  assert.equal(st.id, "ver_1");
  assert.deepEqual(q.calls[0], { method: "POST", path: "/v1/verifications", auth: "Bearer qak_mgmt", body: { to: "+966512345678", via: "whatsapp", app: "Voice AI Agent" } });
  await b.resendVerification("ver 1", "sms");
  assert.deepEqual(q.calls[1], { method: "POST", path: "/v1/verifications/ver%201/resend", auth: "Bearer qak_mgmt", body: { via: "sms" } });
  await b.resendVerification("ver_1");
  assert.deepEqual(q.calls[2].body, {});
  const r = await b.checkVerification("ver_1", "123456");
  assert.equal(r.verdict, "approved");
  assert.deepEqual(q.calls[3], { method: "POST", path: "/v1/verifications/ver_1/check", auth: "Bearer qak_mgmt", body: { code: "123456" } });
  assert.throws(() => new QAuth({ baseUrl: BASE, fetch: q.fetch }).withToken(""), /management token is required/);
});
