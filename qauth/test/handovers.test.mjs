// The admin handover calls (org.handovers.*, EXA-1100), against a fake qAuth fetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QAuth } from "../dist/index.js";

const BASE = "https://qauth.test";

function fake(reply) {
  const q = {
    calls: [],
    fetch: async (input, init) => {
      const url = new URL(String(input));
      q.calls.push({ method: init?.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body: init?.body ? JSON.parse(init.body) : undefined });
      return new Response(JSON.stringify({ success: true, status: 200, data: reply(), pagination: { page: 1, total_pages: 1 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  };
  return q;
}

test("handovers: start, list, cancel hit the right method, path, query and body", async () => {
  const h = { id: "h1", orgId: "o1", status: "pending" };
  const q = fake(() => ({ handover: h, adminExisting: false, invited: true }));
  const org = new QAuth({ baseUrl: BASE, apiKey: "qak_x", fetch: q.fetch }).org("o 1");
  const st = await org.handovers.start({ email: "n@x.test", then: "member", outgoing: "u1" });
  assert.equal(st.handover.id, "h1");
  assert.deepEqual(q.calls[0], { method: "POST", path: "/v1/orgs/o%201/handovers", query: {}, body: { email: "n@x.test", then: "member", outgoing: "u1" } });
  await org.handovers.list(true);
  assert.deepEqual(q.calls[1].query, { status: "open" });
  assert.equal(q.calls[1].method, "GET");
  await org.handovers.cancel("h 1");
  assert.equal(q.calls[2].method, "DELETE");
  assert.equal(q.calls[2].path, "/v1/orgs/o%201/handovers/h%201");
});
