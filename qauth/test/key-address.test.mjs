// EXA-1293: a key with an address list: the caller's address on a key check,
// the two codes as QAuthError, and a cache that never reuses an answer for
// another address.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QAuth, QAuthError, KeyAddressErrorCode } from "../dist/index.js";

const BASE = "https://qauth.test";

function fake() {
  const q = {
    calls: 0,
    seen: [],
    fetch: async (input, init) => {
      const h = new Headers(init?.headers);
      q.calls++;
      q.seen.push(h.get("x-qauth-client-ip"));
      const env = (data, status = 200) =>
        new Response(JSON.stringify(status < 400 ? { success: true, status, data } : { success: false, status, error: data, meta: { request_id: "r" } }), {
          status,
          headers: { "content-type": "application/json" },
        });
      const key = h.get("x-api-key");
      const ip = h.get("x-qauth-client-ip");
      if (key === "qak_plain") return env({ valid: true, key: { id: "k1", scopes: [], apps: ["a"] } });
      if (key === "qak_lim") {
        if (!ip) return env({ code: "IP_REQUIRED", message: "no address" }, 401);
        if (!ip.startsWith("203.0.113.")) return env({ code: "IP_NOT_ALLOWED", message: `not from ${ip}` }, 401);
        return env({ valid: true, key: { id: "k2", scopes: [], apps: ["a"], addressLimited: true } });
      }
      return env({ code: "UNAUTHORIZED", message: "no" }, 401);
    },
  };
  return q;
}

test("validateKey: a key with a list is judged by clientIp; both codes are typed errors", async () => {
  const q = fake();
  const qa = new QAuth({ baseUrl: BASE, fetch: q.fetch, keyCacheSeconds: 30 });
  await assert.rejects(qa.validateKey("qak_lim"), (e) => e instanceof QAuthError && e.status === 401 && e.code === KeyAddressErrorCode.Required);
  await assert.rejects(qa.validateKey("qak_lim", { clientIp: "198.51.100.9" }), (e) => e instanceof QAuthError && e.code === "IP_NOT_ALLOWED");
  const ok = await qa.validateKey("qak_lim", { clientIp: "203.0.113.5" });
  assert.equal(ok.valid, true);
  assert.equal(ok.key.addressLimited, true);
});

test("validateKey: the cache is per key and address for a key with a list, per key without", async () => {
  const q = fake();
  const qa = new QAuth({ baseUrl: BASE, fetch: q.fetch, keyCacheSeconds: 30 });
  await qa.validateKey("qak_lim", { clientIp: "203.0.113.5" });
  const n = q.calls;
  await qa.validateKey("qak_lim", { clientIp: "203.0.113.5" });
  await qa.validateKey("qak_lim", { clientIp: "::ffff:203.0.113.5" });
  assert.equal(q.calls, n, "the same address is kept");
  // another address, or none, never gets this answer
  await assert.rejects(qa.validateKey("qak_lim", { clientIp: "198.51.100.9" }), (e) => e.code === "IP_NOT_ALLOWED");
  await assert.rejects(qa.validateKey("qak_lim"), (e) => e.code === "IP_REQUIRED");
  // refusals are never kept
  const m = q.calls;
  await assert.rejects(qa.validateKey("qak_lim", { clientIp: "198.51.100.9" }));
  assert.equal(q.calls, m + 1);
  // a key without a list: one answer, whatever the address
  const p = q.calls;
  for (const ip of [undefined, "1.1.1.1", "2.2.2.2", "junk"]) assert.equal((await qa.validateKey("qak_plain", { clientIp: ip })).valid, true);
  assert.equal(q.calls, p + 1);
  // a wrong key is wrong from every address
  const w = q.calls;
  for (const ip of [undefined, "1.1.1.1"]) assert.equal((await qa.validateKey("qak_nope", { clientIp: ip })).valid, false);
  assert.equal(q.calls, w + 1);
});

test("validateKey: without clientIp nothing is sent (code that does not know it is unchanged)", async () => {
  const q = fake();
  const qa = new QAuth({ baseUrl: BASE, fetch: q.fetch });
  assert.equal((await qa.validateKey("qak_plain")).valid, true);
  assert.deepEqual(q.seen, [null]);
});
