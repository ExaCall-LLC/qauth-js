// The tenant API with a management token (EXA-1782), against the real qAuth
// handlers (tools/sdk-testserver, over in-memory stores).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QAuth, QAuthError } from "../dist/index.js";

let seed, proc, dir, backend, reader;

before(async () => {
  let bin = process.env.QAUTH_SDK_TESTSERVER;
  if (!bin) {
    dir = mkdtempSync(join(tmpdir(), "qauth-backend-"));
    bin = join(dir, "sdk-testserver");
    execFileSync("go", ["build", "-o", bin, "./tools/sdk-testserver"], { cwd: new URL("../../..", import.meta.url), stdio: "inherit" });
  }
  proc = spawn(bin, ["-addr", "127.0.0.1:0"], { stdio: ["ignore", "pipe", "inherit"] });
  seed = await new Promise((resolve, reject) => {
    createInterface({ input: proc.stdout }).once("line", (l) => resolve(JSON.parse(l)));
    proc.once("exit", (code) => reject(new Error(`sdk-testserver exited ${code}`)));
  });
  const q = new QAuth({ baseUrl: seed.baseUrl });
  backend = q.withToken(seed.mgmtToken);
  reader = q.withToken(seed.mgmtReadToken);
});

after(() => {
  proc?.kill();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const status = (n) => (e) => e instanceof QAuthError && e.status === n;

test("organizations, roles, members and checkAccess", async () => {
  const api = seed.deskApi;
  const made = await backend.orgs.create({ name: "TS Backend Co", noAdmin: true, externalId: "ts-1" });
  assert.equal(made.noAdmin, true);
  const id = made.org.id;
  const org = backend.org(id);
  assert.equal((await backend.orgs.byExternalId("ts-1")).id, id);
  assert.ok((await backend.orgs.list()).items.some((o) => o.id === id));
  assert.equal((await org.rename("TS Backend Ltd")).name, "TS Backend Ltd");
  assert.equal((await org.setExternalId("ts-2")).externalId, "ts-2");
  assert.equal((await reader.org(id).get()).externalId, "ts-2");

  const perm = (await backend.roles.permissions(api)).items.find((p) => p.id === seed.deskPermission);
  assert.equal(perm.key, "tickets:close");
  const role = await backend.roles.create(api, { name: "TS approver", permissions: [perm.id] });
  assert.equal((await backend.roles.update(role.id, { name: "TS approvers", permissions: [perm.id] })).name, "TS approvers");
  assert.ok((await backend.roles.list(api)).items.some((r) => r.id === role.id));
  assert.ok((await backend.roles.list(api, { orgId: id })).items.some((r) => r.id === role.id));
  assert.ok((await backend.apiLevels(api)).items.some((l) => l.id === seed.deskLevel));
  await org.setLevels(api, [seed.deskLevel]);
  assert.deepEqual((await org.levels()).levels[api], [seed.deskLevel]);
  assert.ok((await org.givableRoles()).some((r) => r.id === role.id));

  const added = await org.members.add({ email: "ts-person@backend.test", roleIds: [role.id] });
  const userId = added.user.id;
  assert.ok((await org.members.list()).items.some((m) => m.id === userId));
  for (const who of [{ userId }, { email: "ts-person@backend.test" }]) {
    const got = await reader.checkAccess(api, { orgId: id, ...who, permission: perm.key });
    assert.equal(got.allowed, true, JSON.stringify(got));
    assert.ok(got.permissions.includes(perm.key));
  }
  const nobody = await reader.checkAccess(api, { orgId: id, userId: "shop-member", permission: perm.key });
  assert.equal(nobody.allowed, false);
  assert.equal(nobody.deactivated, false);
  assert.deepEqual([nobody.permissions, nobody.roles, nobody.orgPermissions], [[], [], []]);

  // what tenant.read reads on its own, as the docs say it
  const view = reader.org(id);
  await reader.orgs.list();
  await reader.orgs.byExternalId("ts-2");
  await view.levels();
  await view.givableRoles();
  await view.members.list();
  await view.invitations.list();
  await view.assignments.list(api);
  await view.subOrgs.list();
  await assert.rejects(view.subOrgs.byExternalId("none"), { status: 404, code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(backend.orgs.byExternalId("none"), { status: 404, code: "RESOURCE_NOT_FOUND" });
  await reader.apiLevels(api);
  await reader.roles.list(api, { orgId: id });
  await assert.rejects(reader.roles.permissions(api), status(403));
  // and changes nothing
  await assert.rejects(view.rename("x"), status(403));
  await assert.rejects(view.setLevels(api, []), status(403));
  await assert.rejects(view.members.add({ email: "no@backend.test" }), status(403));
  await assert.rejects(view.members.setRoles(userId, []), status(403));
  await assert.rejects(view.assignments.set({ apiId: api, userId, roleIds: [] }), status(403));
  await assert.rejects(view.invitations.create({ email: "no@backend.test" }), status(403));
  await assert.rejects(view.inviteFirstAdmin("no@backend.test"), status(403));

  assert.equal((await org.members.setRoles(userId, [])).updated, true);
  assert.equal((await reader.checkAccess(api, { orgId: id, userId, permission: perm.key })).allowed, false);
  assert.equal((await org.assignments.set({ apiId: api, userId, roleIds: [role.id] })).updated, true);
  assert.deepEqual((await org.assignments.list(api)).items.find((p) => p.userId === userId).roleIds, [role.id]);
  assert.equal((await org.members.remove(userId)).removed, true);
  assert.equal((await reader.checkAccess(api, { orgId: id, userId, permission: perm.key })).allowed, false);
  await backend.roles.remove(role.id);

  await assert.rejects(reader.orgs.create({ name: "No", noAdmin: true }), status(403));
  await assert.rejects(reader.roles.list(api), status(403));
  await assert.rejects(reader.checkAccess(api, { orgId: id }), status(422));
});

test("invitations, first admin and sub-organizations", async () => {
  const org = backend.org((await backend.orgs.create({ name: "TS Parent", noAdmin: true })).org.id);
  const inv = await org.invitations.create({ email: "ts-invited@backend.test", send: false });
  assert.equal(inv.sent, false);
  assert.ok(inv.acceptUrl);
  assert.ok((await org.invitations.list()).items.some((i) => i.id === inv.invitation.id));
  assert.ok((await org.invitations.resend(inv.invitation.id, { send: false })).acceptUrl);
  await org.invitations.revoke(inv.invitation.id);

  const first = await org.inviteFirstAdmin("ts-boss@backend.test", { name: "Boss" });
  assert.equal(first.invited, true);
  // resending and cancelling are for organizations with Owners: this server's
  // tenant has none, and says so as the typed error
  await assert.rejects(org.resendFirstAdmin(), status(422));
  await assert.rejects(org.cancelFirstAdmin(), status(422));

  // child organizations need a level with one below it: the parent gets the top one (the docs' example)
  await org.setLevels(seed.deskApi, [seed.deskLevel]);
  const child = await org.subOrgs.create({ name: "TS Child", noAdmin: true, externalId: "ts-child" }, { idempotencyKey: "ts-child-1" });
  const again = await org.subOrgs.create({ name: "TS Child", noAdmin: true, externalId: "ts-child" }, { idempotencyKey: "ts-child-1" });
  assert.equal(again.org.id, child.org.id);
  assert.equal((await org.subOrgs.list()).items.length, 1);
  assert.equal((await org.subOrgs.byExternalId("ts-child")).id, child.org.id);

  // an empty external id would match everything: refused before anything is sent
  const person = new QAuth({ baseUrl: seed.baseUrl, apiKey: seed.orgKey }).org(seed.shop);
  for (const call of [() => backend.orgs.byExternalId(""), () => org.subOrgs.byExternalId(""), () => person.subOrgs.byExternalId("")]) {
    await assert.rejects(call(), { status: 400, code: "VALIDATION_ERROR" });
  }
});

test("the docs' example works for a new customer", async () => {
  const backend = new QAuth({ baseUrl: seed.baseUrl }).withToken(seed.mgmtToken);
  const made = await backend.orgs.create({ name: "Example TS", noAdmin: true, externalId: "cus_42" });
  const org = backend.org(made.org.id);
  const levels = (await backend.apiLevels(seed.deskApi)).items;
  const top = levels.find((l) => !l.isInternal);
  assert.ok(top && levels.some((l) => l.depth > top.depth));
  await org.setLevels(seed.deskApi, [top.id]);
  const role = (await org.givableRoles()).find((r) => r.canGive);
  assert.ok(role);
  const invited = await org.invitations.create({ email: "sara@example-ts.test", roleIds: [role.id], send: false });
  assert.ok(invited.acceptUrl);
  await org.subOrgs.create({ name: "Example TS Riyadh", noAdmin: true }, { idempotencyKey: "cus_42-riyadh" });
});
