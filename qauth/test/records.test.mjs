// The records API (org.records.*) and record-level permissions()/can(), against a fake qAuth fetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QAuth } from "../dist/index.js";

const BASE = "https://qauth.test";

/** Records every request; answers with `reply(call)` (or a canned 200). */
function fake(reply) {
  const q = {
    calls: [],
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const call = {
        method: init?.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        body: init?.body ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get("x-api-key"),
      };
      q.calls.push(call);
      const data = reply(call);
      return new Response(JSON.stringify({ success: true, status: 200, data, pagination: { page: 1, total_pages: 1 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  };
  return q;
}

const view = { type: "project", id: "p_1", org: "o1", parent: "workspace:ws_1", chain: ["workspace:ws_1", "organization"], createdAt: "t", updatedAt: "t" };

test("records: put, get, delete hit the right method, path, query and body", async () => {
  const q = fake((c) => (c.method === "DELETE" ? { deleted: ["workspace:ws_1", "project:p_1"] } : view));
  const org = new QAuth({ baseUrl: BASE, fetch: q.fetch, apiKey: "qak_x" }).org("o 1");

  assert.deepEqual(await org.records.put("project:p_1", { parent: "workspace:ws_1", app: "api1" }), view);
  assert.deepEqual(q.calls[0], { method: "PUT", path: "/v1/orgs/o%201/records/project/p_1", query: { app: "api1" }, body: { parent: "workspace:ws_1" }, key: "qak_x" });

  await org.records.put("workspace:ws_1");
  assert.deepEqual(q.calls[1].body, { parent: "" });
  assert.deepEqual(q.calls[1].query, {});

  assert.deepEqual(await org.records.get("project:p_1"), view);
  assert.equal(q.calls[2].method, "GET");
  assert.equal(q.calls[2].path, "/v1/orgs/o%201/records/project/p_1");
  assert.equal(q.calls[2].body, undefined);

  assert.deepEqual(await org.records.delete("workspace:ws_1", { cascade: true, app: "api1" }), { deleted: ["workspace:ws_1", "project:p_1"] });
  assert.deepEqual(q.calls[3].query, { cascade: "true", app: "api1" });
  assert.equal(q.calls[3].method, "DELETE");
  await org.records.delete("workspace:ws_1");
  assert.deepEqual(q.calls[4].query, {});
});

test("records.access: list page, grant, revoke", async () => {
  const row = { subject: { type: "user", id: "u1", name: "Ann" }, role: "Builder", on: "workspace:ws_1", inherited: true };
  const q = fake((c) => (c.method === "GET" ? [row] : c.method === "PUT" ? { granted: true, created: true } : { revoked: true }));
  const org = new QAuth({ baseUrl: BASE, fetch: q.fetch, apiKey: "k" }).org("o1");

  const page = await org.records.access.list("project:p_1", { app: "a" });
  assert.deepEqual(page.items, [row]);
  assert.equal(page.pagination.totalPages, 1);
  assert.deepEqual([q.calls[0].method, q.calls[0].path, q.calls[0].query], ["GET", "/v1/orgs/o1/records/project/p_1/access", { app: "a" }]);

  assert.deepEqual(await org.records.access.grant("project:p_1", { user: "u1" }, "Builder"), { granted: true, created: true });
  assert.deepEqual([q.calls[1].method, q.calls[1].path, q.calls[1].body], ["PUT", "/v1/orgs/o1/records/project/p_1/access", { subject: { type: "user", id: "u1" }, role: "Builder" }]);
  await org.records.access.grant("project:p_1", { key: "k1" }, "Viewer");
  assert.deepEqual(q.calls[2].body.subject, { type: "key", id: "k1" });

  assert.deepEqual(await org.records.access.revoke("project:p_1", { key: "k1" }, "Viewer", { app: "a" }), { revoked: true });
  assert.deepEqual([q.calls[3].method, q.calls[3].path, q.calls[3].query, q.calls[3].body], ["DELETE", "/v1/orgs/o1/records/project/p_1/access", { subjectType: "key", subjectId: "k1", role: "Viewer", app: "a" }, undefined]);
});

test("records.check and lookup", async () => {
  const q = fake((c) => (c.method === "POST" ? { results: [{ allowed: true }, { allowed: false, error: "RECORD_NOT_FOUND" }] } : { ids: ["p_1"], nextCursor: "c2" }));
  const org = new QAuth({ baseUrl: BASE, fetch: q.fetch, apiKey: "k" }).org("o1");

  const checks = [{ permission: "project:write", record: "project:p_1" }, { permission: "project:read", record: "project:zz" }];
  assert.deepEqual(await org.records.check(checks, { subject: { user: "u1" }, app: "a" }), [{ allowed: true }, { allowed: false, error: "RECORD_NOT_FOUND" }]);
  assert.deepEqual([q.calls[0].method, q.calls[0].path, q.calls[0].query, q.calls[0].body], ["POST", "/v1/orgs/o1/check", { app: "a" }, { subject: { type: "user", id: "u1" }, checks }]);
  await org.records.check(checks);
  assert.equal(q.calls[1].body.subject, undefined);

  assert.deepEqual(await org.records.lookup("project", { permission: "project:read", subject: { key: "k1" }, limit: 10, cursor: "c1", app: "a" }), { ids: ["p_1"], nextCursor: "c2" });
  assert.deepEqual([q.calls[2].method, q.calls[2].path, q.calls[2].query], ["GET", "/v1/orgs/o1/records/project", { permission: "project:read", subject: "key:k1", limit: "10", cursor: "c1", app: "a" }]);
  await org.records.lookup("project", { permission: "project:read" });
  assert.deepEqual(q.calls[3].query, { permission: "project:read" });
});

test("records: a malformed record or subject throws before any request", async () => {
  const q = fake(() => ({}));
  const org = new QAuth({ baseUrl: BASE, fetch: q.fetch, apiKey: "k" }).org("o1");
  for (const bad of ["project", "project:", ":p_1", "Project:p_1", "project:p/1", "project:../x", "a:b:c", ""]) {
    assert.throws(() => org.records.get(bad), /is not a record/, bad);
  }
  await assert.rejects(org.records.check([{ permission: "p:r", record: "nope" }]), /is not a record/);
  assert.throws(() => org.records.lookup("Bad Type", { permission: "x" }), /is not a record/);
  assert.throws(() => org.records.access.grant("project:p_1", {}, "Builder"), /subject is/);
  assert.throws(() => org.records.access.grant("project:p_1", { user: "a", key: "b" }, "Builder"), /subject is/);
  assert.equal(q.calls.length, 0);
});

test("can/permissions with a record: sends record=, cached apart from the org-level answer", async () => {
  const calls = [];
  const f = async (input, init) => {
    const url = new URL(String(input));
    calls.push(url.search);
    const record = url.searchParams.get("record");
    const data = record
      ? { app: "api1", org: "o1", roles: ["Builder"], permissions: ["project:write"], record, recordRoles: [{ role: "Builder", on: "workspace:ws_1" }] }
      : { app: "api1", org: "o1", roles: [], permissions: [] };
    return new Response(JSON.stringify({ success: true, status: 200, data }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const qa = new QAuth({ baseUrl: BASE, fetch: f });
  const org = { app: "api1", org: "o1" };
  const rec = { ...org, record: "project:p_1" };

  assert.equal(await qa.can("tok", org, "project:write"), false);
  assert.equal(await qa.can("tok", rec, "project:write"), true);
  assert.deepEqual(calls, ["?app=api1&org=o1", "?app=api1&org=o1&record=project%3Ap_1"]);
  // both now cached, each apart
  assert.equal(await qa.can("tok", org, "project:write"), false);
  assert.equal(await qa.can("tok", rec, "project:write"), true);
  assert.equal(calls.length, 2);
  const e = await qa.permissions("tok", rec);
  assert.equal(e.record, "project:p_1");
  assert.deepEqual(e.recordRoles, [{ role: "Builder", on: "workspace:ws_1" }]);

  // the other order: record first
  calls.length = 0;
  const qb = new QAuth({ baseUrl: BASE, fetch: f });
  assert.equal(await qb.can("tok", rec, "project:write"), true);
  assert.equal(await qb.can("tok", org, "project:write"), false);
  assert.equal(calls.length, 2);
});

test("records: qauth.records.*(org, …) is the same call as qauth.org(org).records.*", async () => {
  const q = fake((c) =>
    c.path.endsWith("/check") ? { results: [{ allowed: true }] }
    : c.path === "/v1/orgs/o1/records/project" ? { ids: ["p_1"] }
    : c.method === "DELETE" && c.path.endsWith("/access") ? { revoked: true }
    : c.method === "PUT" && c.path.endsWith("/access") ? { granted: true, created: true }
    : c.method === "DELETE" ? { deleted: ["project:p_1"] }
    : c.path.endsWith("/access") ? [] : view);
  const qauth = new QAuth({ baseUrl: BASE, fetch: q.fetch, apiKey: "qak_x" });
  assert.deepEqual(await qauth.records.put("o1", "project:p_1", { parent: "workspace:ws_1" }), view);
  assert.deepEqual(await qauth.records.get("o1", "project:p_1"), view);
  assert.deepEqual(await qauth.records.delete("o1", "project:p_1", { cascade: true }), { deleted: ["project:p_1"] });
  await qauth.records.access.list("o1", "project:p_1");
  assert.deepEqual(await qauth.records.access.grant("o1", "project:p_1", { user: "u1" }, "Builder"), { granted: true, created: true });
  assert.deepEqual(await qauth.records.access.revoke("o1", "project:p_1", { key: "k1" }, "Builder"), { revoked: true });
  assert.deepEqual(await qauth.records.check("o1", [{ permission: "project:read", record: "project:p_1" }]), [{ allowed: true }]);
  assert.deepEqual(await qauth.records.lookup("o1", "project", { permission: "project:read" }), { ids: ["p_1"] });
  assert.deepEqual(q.calls.map((c) => `${c.method} ${c.path}`), [
    "PUT /v1/orgs/o1/records/project/p_1",
    "GET /v1/orgs/o1/records/project/p_1",
    "DELETE /v1/orgs/o1/records/project/p_1",
    "GET /v1/orgs/o1/records/project/p_1/access",
    "PUT /v1/orgs/o1/records/project/p_1/access",
    "DELETE /v1/orgs/o1/records/project/p_1/access",
    "POST /v1/orgs/o1/check",
    "GET /v1/orgs/o1/records/project",
  ]);
  assert.equal(q.calls[2].query.cascade, "true");
  assert.deepEqual(q.calls[5].query, { subjectType: "key", subjectId: "k1", role: "Builder" });
  assert.ok(q.calls.every((c) => c.key === "qak_x"));
});

test("records.access.grant sends conditions and returns them as stored; list rows carry conditions and expired", async () => {
  const conditions = { validUntil: "2027-01-31T23:59:59Z", ipRanges: ["203.0.113.0/24"], rule: "attrs.amount < 10000" };
  const stored = { ...conditions, schedule: { timeZone: "Asia/Riyadh", windows: [{ days: ["sun", "mon"], from: "08:00", to: "17:00" }] } };
  const row = { subject: { type: "user", id: "u1", name: "Ann" }, role: "Builder", on: "project:p_1", inherited: false, conditions: stored, expired: true, deactivated: true };
  const q = fake((c) => (c.method === "PUT" ? { granted: true, created: false, conditions: stored } : [row]));
  const org = new QAuth({ baseUrl: BASE, fetch: q.fetch, apiKey: "k" }).org("o1");

  assert.deepEqual(await org.records.access.grant("project:p_1", { user: "u1" }, "Builder", { conditions }), { granted: true, created: false, conditions: stored });
  assert.deepEqual(q.calls[0].body, { subject: { type: "user", id: "u1" }, role: "Builder", conditions });
  assert.deepEqual((await org.records.access.list("project:p_1")).items, [row]);

  // the top-level form delegates the option too
  const qauth = new QAuth({ baseUrl: BASE, fetch: q.fetch, apiKey: "k" });
  await qauth.records.access.grant("o1", "project:p_1", { key: "k1" }, "Viewer", { app: "a", conditions: { ipRanges: ["10.0.0.1"] } });
  assert.deepEqual(q.calls[2].body, { subject: { type: "key", id: "k1" }, role: "Viewer", conditions: { ipRanges: ["10.0.0.1"] } });
  assert.deepEqual(q.calls[2].query, { app: "a" });

  // given again: null removes the conditions, left out keeps them (no key sent at all)
  await org.records.access.grant("project:p_1", { user: "u1" }, "Builder", { conditions: null });
  assert.ok("conditions" in q.calls[3].body && q.calls[3].body.conditions === null, JSON.stringify(q.calls[3].body));
  await org.records.access.grant("project:p_1", { user: "u1" }, "Builder");
  assert.ok(!("conditions" in q.calls[4].body), JSON.stringify(q.calls[4].body));
});

test("records.check sends context and surfaces needs", async () => {
  const results = [{ allowed: false, needs: ["ip", "attrs.amount"] }, { allowed: true }];
  const q = fake(() => ({ results }));
  const org = new QAuth({ baseUrl: BASE, fetch: q.fetch, apiKey: "k" }).org("o1");
  const checks = [{ permission: "project:write", record: "project:p_1" }, { permission: "project:read", record: "project:p_1" }];
  const context = { ip: "203.0.113.7", attrs: { amount: 25000, vip: true, region: "sa" } };

  assert.deepEqual(await org.records.check(checks, { context }), results);
  assert.deepEqual(q.calls[0].body, { checks, context });
  await org.records.check(checks);
  assert.equal(q.calls[1].body.context, undefined);
});

test("records.lookup encodes the context as ip and attr.<name> params", async () => {
  const q = fake(() => ({ ids: [] }));
  const org = new QAuth({ baseUrl: BASE, fetch: q.fetch, apiKey: "k" }).org("o1");
  await org.records.lookup("project", { permission: "project:read", context: { ip: "203.0.113.7", attrs: { amount: 2500, vip: true, region: "sa" } } });
  assert.deepEqual(q.calls[0].query, { permission: "project:read", ip: "203.0.113.7", "attr.amount": "2500", "attr.vip": "true", "attr.region": "sa" });
  await org.records.lookup("project", { permission: "project:read", context: {} });
  assert.deepEqual(q.calls[1].query, { permission: "project:read" });
});

test("permissions/can with a context: sends ip and attr.* params, exposes conditional, and is never cached", async () => {
  const calls = [];
  const f = async (input) => {
    const url = new URL(String(input));
    calls.push(Object.fromEntries(url.searchParams));
    const data = {
      app: "api1", org: "o1", roles: ["Builder"], permissions: ["project:read"], record: "project:p_1",
      recordRoles: [{ role: "Builder", on: "project:p_1", conditions: { ipRanges: ["203.0.113.0/24"] } }],
      conditional: [{ permission: "project:write", on: "project:p_1", needs: ["ip"] }],
    };
    return new Response(JSON.stringify({ success: true, status: 200, data }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const qa = new QAuth({ baseUrl: BASE, fetch: f });
  const scope = { app: "api1", org: "o1", record: "project:p_1", context: { ip: "203.0.113.7", attrs: { amount: 5 } } };

  const e = await qa.permissions("tok", scope);
  assert.deepEqual(e.conditional, [{ permission: "project:write", on: "project:p_1", needs: ["ip"] }]);
  assert.deepEqual(e.recordRoles[0].conditions, { ipRanges: ["203.0.113.0/24"] });
  assert.deepEqual(calls[0], { app: "api1", org: "o1", record: "project:p_1", ip: "203.0.113.7", "attr.amount": "5" });
  assert.equal(await qa.can("tok", scope, "project:read"), true);
  assert.equal(calls.length, 2, "two calls with a context are two fetches");

  // a context answer is not written to the cache either: the context-free call still asks qAuth
  const plain = { app: "api1", org: "o1", record: "project:p_1" };
  await qa.permissions("tok", plain);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2], { app: "api1", org: "o1", record: "project:p_1" });
  await qa.permissions("tok", plain);
  assert.equal(calls.length, 3, "context-free answers stay cached");
  await qa.permissions("tok", scope);
  assert.equal(calls.length, 4, "and a context call ignores that cache");
});

test("a person call with a context sends the org key as X-API-Key too; without a context it does not", async () => {
  const seen = [];
  const f = async (input, init) => {
    const h = new Headers(init?.headers);
    const url = new URL(String(input));
    seen.push({ path: url.pathname, auth: h.get("authorization"), key: h.get("x-api-key") });
    const data = url.pathname === "/v1/me/permissions" ? { app: "a", org: "o1", roles: [], permissions: [] }
      : url.pathname.endsWith("/check") ? { results: [{ allowed: false, needs: ["trusted_context"] }] } : { ids: [] };
    return new Response(JSON.stringify({ success: true, status: 200, data }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const qa = new QAuth({ baseUrl: BASE, fetch: f, apiKey: "qak_x" });
  const ctx = { ip: "1.2.3.4" };
  const check = [{ permission: "p:r", record: "project:p_1" }];

  await qa.permissions("tok", { app: "a", org: "o1", record: "project:p_1", context: ctx });
  await qa.as("tok").permissions({ app: "a", org: "o1", record: "project:p_1", context: { attrs: { n: 1 } } });
  assert.deepEqual(await qa.as("tok").org("o1").records.check(check, { context: ctx }), [{ allowed: false, needs: ["trusted_context"] }]);
  await qa.as("tok").org("o1").records.lookup("project", { permission: "p:r", context: ctx });
  assert.equal(seen.length, 4);
  for (const c of seen) assert.deepEqual([c.auth, c.key], ["Bearer tok", "qak_x"], c.path);

  seen.length = 0;
  await qa.permissions("tok", { app: "a", org: "o1", record: "project:p_1" });
  await qa.as("tok").permissions({ app: "a", org: "o1", context: {} });
  await qa.as("tok").org("o1").records.check(check);
  await qa.as("tok").org("o1").records.lookup("project", { permission: "p:r" });
  assert.equal(seen.length, 4);
  for (const c of seen) assert.deepEqual([c.auth, c.key], ["Bearer tok", null], c.path);

  // no apiKey configured: the context is still sent (the server answers trusted_context), no key header
  seen.length = 0;
  const bare = new QAuth({ baseUrl: BASE, fetch: f });
  await bare.permissions("tok", { app: "a", org: "o1", record: "project:p_1", context: ctx });
  assert.deepEqual(seen.map((c) => [c.auth, c.key]), [["Bearer tok", null]]);
});

test("records.access.listWithGiving returns the rows and meta.giving; list is unchanged", async () => {
  const row = { subject: { type: "user", id: "u1", name: "Ann" }, role: "Builder", on: "project:p_1", inherited: false };
  const giving = { roles: ["Builder", "Viewer"], mayGive: [{ role: "Viewer", within: { ipRanges: ["10.0.0.0/8"] } }], canGive: true };
  const f = async () => new Response(JSON.stringify({ success: true, status: 200, data: [row], pagination: { page: 1, total_pages: 1 }, meta: { giving } }), { status: 200, headers: { "content-type": "application/json" } });
  const org = new QAuth({ baseUrl: BASE, fetch: f, apiKey: "k" }).org("o1");

  const r = await org.records.access.listWithGiving("project:p_1");
  assert.deepEqual(r.rows.items, [row]);
  assert.equal(r.rows.pagination.totalPages, 1);
  assert.deepEqual(r.giving, giving);
  assert.deepEqual((await org.records.access.list("project:p_1")).items, [row]);

  const old = new QAuth({ baseUrl: BASE, fetch: fake(() => [row]).fetch, apiKey: "k" }).org("o1");
  assert.equal((await old.records.access.listWithGiving("project:p_1")).giving, undefined);
});
