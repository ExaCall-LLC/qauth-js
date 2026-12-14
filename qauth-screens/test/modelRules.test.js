import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  isLastOwner, ownerCount, maySetBuiltIn, roleChangeBlock, removeBlock, isWaiting, canSignIn, signInWhy, mayGiveAccess, mayManageAccess,
  mayAddLevel, addLevelOffByApp, levelRows, mayChildrenFollow, waitingText, waitingActions, askedBy, heldChanges, heldNotListed, formatHeld, selfLockout, isSelfDemotion, timeLeft, cloneBody, ownerWaiting, roleOf, parentOutcomeKey,
} from "../dist/modelRules.js";

const people = (...roles) => roles.map((r, i) => ({ id: `u${i + 1}`, builtInRole: r }));

describe("owner rules (EXA-858)", () => {
  it("the last Owner can't be removed or changed, with the reason", () => {
    const one = people("owner", "admin", "member");
    expect(ownerCount(one)).toBe(1);
    expect(isLastOwner(one, "u1")).toBe(true);
    expect(isLastOwner(one, "u2")).toBe(false);
    expect(roleChangeBlock(one, "owner", "u1")).toBe("lastOwner");
    expect(removeBlock(one, "owner", "u1")).toBe("lastOwner");
    const two = people("owner", "owner", "member");
    expect(isLastOwner(two, "u1")).toBe(false);
    expect(roleChangeBlock(two, "owner", "u1")).toBe("");
    expect(removeBlock(two, "owner", "u1")).toBe("");
  });
  it("only an Owner gives a built-in role or removes an Owner; nobody else is blocked here", () => {
    const p = people("owner", "owner", "admin", "member");
    for (const role of ["admin", "member", "", undefined, "bogus"]) {
      expect(maySetBuiltIn(role)).toBe(false);
      expect(roleChangeBlock(p, role, "u3")).toBe("notOwner");
      expect(removeBlock(p, role, "u1")).toBe("ownerOnly");
      expect(removeBlock(p, role, "u3")).toBe("");
    }
    expect(maySetBuiltIn("owner")).toBe(true);
    expect(removeBlock(p, "owner", "unknown")).toBe("");
  });
  it("a waiting answer is told from the body: pending, or removed:false", () => {
    expect(isWaiting({ role: "owner", pending: { id: "pa_1" } })).toBe(true);
    expect(isWaiting({ removed: false, pending: { id: "pa_2" } })).toBe(true);
    expect(isWaiting({ removed: true })).toBe(false);
    expect(isWaiting({ role: "admin", before: "member" })).toBe(false);
    expect(isWaiting(undefined)).toBe(false);
    expect(isWaiting("pending")).toBe(false);
  });
  it("a role outside the three is no role", () => {
    expect(roleOf("owner")).toBe("owner");
    expect(roleOf("root")).toBe("");
    expect(roleOf(undefined)).toBe("");
  });
});

describe("app access, levels", () => {
  const limited = { appId: "a", name: "Voice", limited: true, people: ["u2"] };
  it("who signs in", () => {
    expect(canSignIn(limited, "u1", "owner")).toBe(true);
    expect(canSignIn(limited, "u2", "member")).toBe(true);
    expect(canSignIn(limited, "u3", "admin")).toBe(false);
    expect(canSignIn({ ...limited, limited: false }, "u3", "member")).toBe(true);
    expect(signInWhy(limited, "u1", "owner")).toBe("owner");
    expect(signInWhy(limited, "u2", "member")).toBe("listed");
    expect(signInWhy(limited, "u3", "member")).toBe("");
    expect(signInWhy({ ...limited, limited: false }, "u3", "member")).toBe("everyone");
  });
  it("an Admin who lacks an app can't give it; Owners always can", () => {
    expect(mayGiveAccess(limited, "u3", "admin")).toBe(false);
    expect(mayGiveAccess(limited, "u2", "admin")).toBe(true);
    expect(mayGiveAccess(limited, "u9", "owner")).toBe(true);
    expect(mayManageAccess("member")).toBe(false);
    expect(mayManageAccess("admin")).toBe(true);
  });
  it("adding a level is for Owners and Admins; children follow for Owners only", () => {
    expect([mayAddLevel(true, true), mayAddLevel(true, undefined), mayAddLevel(true, false), mayAddLevel(false, true), mayAddLevel(undefined, true)]).toEqual([true, true, false, false, false]);
    expect([mayChildrenFollow("owner"), mayChildrenFollow("admin"), mayChildrenFollow("member")]).toEqual([true, false, false]);
  });
});

describe("self-protection (EXA-858 review)", () => {
  it("giving up your own Owner role is a self-demotion; nobody else's, and no change of Owner to Owner, is", () => {
    expect(isSelfDemotion("u1", "u1", "owner", "admin")).toBe(true);
    expect(isSelfDemotion("u1", "u1", "owner", "member")).toBe(true);
    expect(isSelfDemotion("u1", "u1", "owner", "owner")).toBe(false);
    expect(isSelfDemotion("u1", "u2", "owner", "member")).toBe(false);
    expect(isSelfDemotion("u1", "u1", "admin", "member")).toBe(false);
    expect(isSelfDemotion("", "", "owner", "admin")).toBe(false);
  });
  it("limiting an open app locks out an Admin who has no seat of their own; not an Owner, not a listed Admin", () => {
    const open = { appId: "a", name: "Voice", limited: false, people: ["u5"] };
    expect(selfLockout(open, "u2", "admin")).toBe(true);
    expect(selfLockout(open, "u5", "admin")).toBe(false);
    expect(selfLockout(open, "u1", "owner")).toBe(false);
    expect(selfLockout({ ...open, limited: true }, "u2", "admin")).toBe(false);
  });
});

describe("waiting changes", () => {
  const base = { id: "pa_1", orgId: "o1", target: "u2", why: "delay", requestedBy: "key:k1", keyMaker: "u1", runAt: "2026-12-03T10:00:00Z", status: "pending" };
  it("reads as words, never a raw kind", () => {
    const who = (id) => ({ u2: "Lina" })[id] ?? "x";
    expect(waitingText({ ...base, kind: "owner_change", payload: { role: "owner" } }, who)).toEqual({ key: "om.wait.becomesOwner", params: { name: "Lina", role: "owner" } });
    expect(waitingText({ ...base, kind: "owner_change", payload: { role: "member" } }, who).key).toBe("om.wait.leavesOwner");
    expect(waitingText({ ...base, kind: "owner_remove" }, who).key).toBe("om.wait.removeOwner");
    expect(waitingText({ ...base, kind: "something_new" }, who).key).toBe("om.wait.other");
  });
  it("what may be done is what the server said; the platform's request is read-only", () => {
    expect(waitingActions({ ...base, kind: "owner_change", you: { cancel: true, approve: false } })).toEqual({ cancel: true, approve: false });
    expect(waitingActions({ ...base, kind: "owner_change" })).toEqual({ cancel: false, approve: false });
    expect(waitingActions({ ...base, kind: "name_owner", you: { cancel: true, approve: true } })).toEqual({ cancel: false, approve: false });
    expect(waitingActions({ ...base, kind: "owner_change", status: "done", you: { cancel: true, approve: true } })).toEqual({ cancel: false, approve: false });
  });
  it("who asked: a key by name, a stranger never by id", () => {
    const person = (id) => ({ u1: "Omar" })[id];
    const key = (id) => ({ k1: "Billing" })[id];
    expect(askedBy({ ...base, kind: "owner_change" }, person, key)).toEqual({ kind: "key", name: "Billing", maker: "Omar" });
    expect(askedBy({ ...base, kind: "owner_change", requestedBy: "key:zz" }, person, key).kind).toBe("keyUnknown");
    expect(askedBy({ ...base, kind: "owner_change", requestedBy: "user:u1" }, person, key).kind).toBe("person");
    const out = askedBy({ ...base, kind: "owner_change", requestedBy: "user:someone-else", keyMaker: undefined }, person, key);
    expect(out).toEqual({ kind: "outsider", name: "", maker: "" });
    expect(askedBy({ ...base, kind: "setup_apply", requestedBy: "setupkey:s1" }, person, key).kind).toBe("setupKey");
  });
  it("held lines: risky and removing ones stand out; unlisted ones block approval", () => {
    const w = { ...base, kind: "setup_apply", payload: { count: 250, changes: [{ op: "+", kind: "role", key: "r1" }, { op: "-", kind: "level", key: "l1" }, { op: "~", kind: "setting", key: "s", weakens: true }] } };
    const lines = heldChanges(w);
    expect(lines.map((l) => l.highlight)).toEqual([false, true, true]);
    expect(heldNotListed(w)).toBe(247);
    expect(heldNotListed({ ...base, kind: "owner_change" })).toBe(0);
    expect(heldChanges({ ...base, kind: "owner_change" })).toEqual([]);
    const t = (k, p = {}) => `${k}|${Object.values(p).join(",")}`;
    expect(formatHeld(lines[0], t)).toContain("om.wait.held.add");
  });
  it("the Owners' banner lists only pending owner changes", () => {
    const items = [{ ...base, kind: "owner_change" }, { ...base, id: "2", kind: "setup_apply" }, { ...base, id: "3", kind: "owner_remove", status: "done" }];
    expect(ownerWaiting(items).map((w) => w.id)).toEqual(["pa_1"]);
  });
  it("time left never goes negative", () => {
    expect(timeLeft("2026-12-03T10:00:00Z", Date.parse("2026-12-03T08:30:00Z"))).toEqual({ hours: 1, minutes: 30 });
    expect(timeLeft("2026-12-03T10:00:00Z", Date.parse("2026-12-04T00:00:00Z"))).toEqual({ hours: 0, minutes: 0 });
  });
});

describe("cloning a role", () => {
  it("sends the permissions only when some were unticked, never one the original lacks", () => {
    expect(cloneBody("  Lead (copy) ", ["p1", "p2"], ["p2", "p1"])).toEqual({ name: "Lead (copy)" });
    expect(cloneBody("x", ["p1", "p2"], ["p1"])).toEqual({ name: "x", permissions: ["p1"] });
    expect(cloneBody("x", ["p1", "p2"], ["p1", "pX"])).toEqual({ name: "x", permissions: ["p1"] });
    expect(cloneBody("x", ["p1"], [])).toEqual({ name: "x", permissions: [] });
  });
});

describe("messages", () => {
  // the screens call the messages through a loose type, so the compiler can't see a missing one: read every key the model screens use
  const src = ["OrgModel.tsx", "modelRules.ts", "Org.tsx"].map((f) => readFileSync(join(process.cwd(), "src", f), "utf8")).join("\n");
  const i18n = readFileSync(join(process.cwd(), "src", "i18n.ts"), "utf8");
  const [enPart, arPart] = i18n.split("const ar:");
  const has = (part, k) => part.includes(`"${k}":`);
  const used = [...new Set([...src.matchAll(/"(om\.[A-Za-z0-9.]+)"/g)].map((m) => m[1]))];
  it("every message the screens use exists in English and Arabic", () => {
    expect(used.length).toBeGreaterThan(40);
    // a counted message is used by its base name; its plural forms are checked below
    const missing = used.filter((k) => !has(enPart, `${k}.other`) && (!has(enPart, k) || !has(arPart, k)));
    expect(missing).toEqual([]);
  });
  it("the built-in names and dynamic families are complete in both languages", () => {
    const fam = [
      ...["owner", "admin", "member"].map((r) => `om.role.${r}`),
      ...["last", "told", "key", "undo"].map((r) => `om.rules.${r}`),
      ...["owner", "listed", "everyone", "no"].map((r) => `om.access.why.${r}`),
      ...["zero", "one", "two", "few", "many", "other"].flatMap((f) => [`om.access.limitedText.${f}`, `om.wait.heldTitle.${f}`, `om.wait.notListed.${f}`]),
      ...["api", "level", "permission", "role", "setting", "app", "redirect", "client", "resource"].map((k) => `om.wait.kind.${k}`),
      ...["add", "change", "remove", "adopt", "other", "withDetail"].map((k) => `om.wait.held.${k}`),
    ];
    expect(fam.filter((k) => !has(enPart, k) || !has(arPart, k))).toEqual([]);
  });
  it("the Arabic texts keep every {placeholder} of the English", () => {
    const grab = (part) => new Map([...part.matchAll(/"(om\.[A-Za-z0-9.]+)": "((?:[^"\\]|\\.)*)"/g)].map((m) => [m[1], [...m[2].matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort().join(",")]));
    const en = grab(enPart), ar = grab(arPart);
    const bad = [...en].filter(([k, v]) => ar.has(k) && ar.get(k) !== v && !/\.(zero|one|two)$/.test(k));
    expect(bad).toEqual([]);
  });
});

describe("a different parent in one app (EXA-852)", () => {
  const w = { id: "a1", orgId: "o1", kind: "app_parent", target: "api1", payload: { parentOrgId: "rb", parentName: "Reseller B", appName: "Voice AI" }, why: "approval", requestedBy: "u9", runAt: "2026-12-02T10:00:00Z", status: "pending" };
  it("reads as one line, and shows in the Owners' banner", () => {
    expect(waitingText(w, () => "x")).toEqual({ key: "om.wait.appParent", params: { parent: "Reseller B", app: "Voice AI" } });
    expect(ownerWaiting([w, { ...w, id: "a2", status: "done" }, { ...w, id: "a3", kind: "org_delete" }]).map((x) => x.id)).toEqual(["a1"]);
    expect(waitingActions({ ...w, you: { approve: true, cancel: true } })).toEqual({ approve: true, cancel: true });
  });
  it("how it ended is one of a few messages", () => {
    expect(parentOutcomeKey("done", "done")).toBe("om.par.out.done");
    expect(parentOutcomeKey("failed", "error")).toBe("om.par.out.failed");
    expect(parentOutcomeKey("cancelled", "expired")).toBe("om.par.out.expired");
    expect(parentOutcomeKey("cancelled", "not_valid_now")).toBe("om.par.out.invalid");
    expect(parentOutcomeKey("cancelled", "")).toBe("om.par.out.cancelled");
    expect(parentOutcomeKey("cancelled", "org_suspended")).toBe("om.par.out.suspended");
    expect(parentOutcomeKey("cancelled", "org_deleted")).toBe("om.par.out.deletedOrg");
  });
});

describe("levels with chains (EXA-1056)", () => {
  const levels = [{ id: "1", name: "Platform", depth: 0 }, { id: "2", name: "Tenant", depth: 1 }, { id: "3", name: "Company", depth: 2 }];
  it("a missing add is the app's setting when the person holds the right", () => {
    expect([addLevelOffByApp(true, false), addLevelOffByApp(false, false), addLevelOffByApp(true, true)]).toEqual([true, false, false]);
  });
  it("children also sit on a held level below another held one", () => {
    const rows = levelRows(levels, "x", [
      { orgId: "x", name: "ExaCall", parentOrgId: "t", levels: ["Tenant", "Company"] },
      { orgId: "k", name: "Kid", parentOrgId: "x", levels: ["Company"] },
    ]);
    expect(rows[1].state).toEqual({ kind: "mine" });
    expect(rows[2].state).toEqual({ kind: "mine", children: ["Kid"], childMore: 0 });
    expect(rows[0].state).toEqual({ kind: "none" });
  });
  it("several chains: a level directly below any held level is where children sit", () => {
    const four = [...levels, { id: "4", name: "Customer", depth: 3 }];
    const rows = levelRows(four, "y", [{ orgId: "y", name: "Y", levels: ["Platform", "Company"] }]);
    expect(rows[1].state).toEqual({ kind: "below", children: [], childMore: 0 });
    expect(rows[3].state).toEqual({ kind: "below", children: [], childMore: 0 });
  });
});
