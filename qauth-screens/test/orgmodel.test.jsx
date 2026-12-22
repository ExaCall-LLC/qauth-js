import { describe, it, expect, afterEach, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QAuthScreens, OrgMembers, OrgRoles, OrgWaitingChanges, OrgAskToParent, OrgAppAccess, OrgLevels, OrgUndoLinks, ScreenError } from "../dist/index.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** A fake transport: GET answers from `routes` (an Error value is thrown); every change is recorded and answered by `answer`. */
function fake(routes, answer = () => ({})) {
  const calls = [];
  return {
    calls,
    get: async (p) => {
      calls.push(["GET", p]);
      if (!(p in routes)) throw new ScreenError(404, "NOT_FOUND", "Not found.");
      const v = routes[p];
      if (v instanceof Error) throw v;
      return v;
    },
    send: async (m, p, b) => {
      calls.push([m, p, b]);
      return answer(m, p, b);
    },
  };
}

async function render(ui) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(ui); });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  return el;
}
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const buttons = (el, text) => [...el.querySelectorAll("button")].filter((b) => b.textContent.trim() === text);
const base = "/v1/orgs/o1";

const lina = { id: "u1", login: "lina@shop.test", name: "Lina", role: "admin", roles: [], managed: false, builtInRole: "owner" };
const omar = { id: "u2", login: "omar@shop.test", name: "Omar", role: "member", roles: [], managed: false, builtInRole: "owner" };
const sara = { id: "u3", login: "sara@shop.test", name: "Sara", role: "member", roles: [], managed: false, builtInRole: "member" };

function peopleRoutes(model, members) {
  return {
    [`${base}/org-model`]: model,
    [`${base}/members`]: members,
    [`${base}/invitations`]: [],
    [`${base}/givable-roles`]: { roles: [] },
    [`${base}/pending-actions`]: [],
    [`${base}/owner-undo`]: [],
    [`${base}/api-keys`]: [],
  };
}

afterEach(() => vi.useRealTimers());

describe("People under the new organization model (EXA-858)", () => {
  it("model off: the screen is as it was and asks nothing of the new model", async () => {
    const tr = fake(peopleRoutes({ newOrgModel: false }, [{ ...lina, builtInRole: undefined }]));
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("lina@shop.test");
    expect(el.textContent).not.toContain("Built-in role");
    expect(el.textContent).not.toContain("How Owner changes work");
    const gets = tr.calls.map((c) => c[1]);
    for (const p of ["pending-actions", "owner-undo", "app-access"]) expect(gets.some((g) => g.includes(p))).toBe(false);
    // the plain remove goes out as before
    await act(async () => buttons(el, "Remove")[0].click());
    await wait();
    expect(tr.calls.find((c) => c[0] === "DELETE")).toEqual(["DELETE", `${base}/members/u1`, undefined]);
  });

  it("model on, an Owner: roles and rules show; the last Owner can't be removed; a Member goes at once", async () => {
    const one = [lina, { ...omar, builtInRole: "admin" }, sara];
    const tr = fake(peopleRoutes({ newOrgModel: true, builtInRole: "owner" }, one));
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("Built-in role");
    expect(el.textContent).toContain("How Owner changes work");
    expect(el.textContent).toContain("the last Owner can't be removed");
    expect(el.textContent).toContain("waits 24 hours");
    // Lina is the only Owner: shown as a badge (no choice), her Remove is off, with the reason
    const removes = buttons(el, "Remove");
    expect(removes[0].disabled).toBe(true);
    expect(removes[0].title).toContain("Last Owner");
    expect(removes[1].disabled).toBe(false);
    await act(async () => removes[2].click()); // Sara, a Member: no question
    await wait();
    expect(tr.calls.find((c) => c[0] === "DELETE")[1]).toBe(`${base}/members/u3`);
    expect(el.textContent).toContain("Sara was removed.");
  });

  it("model on, two Owners: removing one asks, then a waiting answer reads as waiting, not done", async () => {
    const two = [lina, omar, sara];
    const tr = fake(peopleRoutes({ newOrgModel: true, builtInRole: "owner" }, two), (m) => (m === "DELETE" ? { removed: false, pending: { id: "pa_9" } } : {}));
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" /></QAuthScreens>);
    await act(async () => buttons(el, "Remove")[1].click()); // Omar, an Owner
    await wait();
    expect(document.body.textContent).toContain("Remove Omar?");
    expect(tr.calls.some((c) => c[0] === "DELETE")).toBe(false);
    const confirm = [...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Remove" && b.closest("[role=alertdialog]"));
    await act(async () => confirm[0].click());
    await wait();
    expect(tr.calls.find((c) => c[0] === "DELETE")[1]).toBe(`${base}/members/u2`);
    expect(el.textContent).toContain("waits: nothing has changed yet");
    expect(el.textContent).not.toContain("was removed");
  });

  it("model on, an Admin: no choice of role, no rules, no waiting list or undo links asked for", async () => {
    const tr = fake(peopleRoutes({ newOrgModel: true, builtInRole: "admin" }, [lina, omar, sara]));
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("Built-in role");
    expect(el.textContent).not.toContain("How Owner changes work");
    expect(el.querySelectorAll("[role=combobox]").length).toBe(0);
    const gets = tr.calls.map((c) => c[1]);
    expect(gets.some((g) => g.includes("pending-actions") || g.includes("owner-undo"))).toBe(false);
    // an Admin can't take out an Owner
    expect(buttons(el, "Remove")[0].disabled).toBe(true);
    expect(buttons(el, "Remove")[2].disabled).toBe(false);
  });

  it("when the model can't be read, nothing of the new model is shown", async () => {
    const routes = peopleRoutes({ newOrgModel: true, builtInRole: "owner" }, [lina]);
    routes[`${base}/org-model`] = new ScreenError(500, "ERROR", "boom");
    const tr = fake(routes);
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("lina@shop.test");
    expect(el.textContent).not.toContain("Built-in role");
  });

  it("a waiting Owner change shows as a warning with the buttons qAuth allowed, in words", async () => {
    // the clock stands still, so the time left is exact (with a real one it read 4 h 59 min, or 5 h within the same millisecond)
    vi.useFakeTimers({ toFake: ["Date"] });
    const routes = peopleRoutes({ newOrgModel: true, builtInRole: "owner" }, [lina, omar, sara]);
    routes[`${base}/pending-actions`] = [
      { id: "pa_1", orgId: "o1", kind: "owner_change", target: "u3", payload: { role: "owner" }, why: "delay", requestedBy: "key:k1", keyMaker: "u1", runAt: new Date(Date.now() + 5 * 3600_000).toISOString(), status: "pending", you: { cancel: true, approve: false } },
    ];
    routes[`${base}/api-keys`] = [{ id: "k1", name: "Billing sync" }];
    const tr = fake(routes);
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("Sara becomes an Owner");
    expect(el.textContent).toContain("Asked by the key \"Billing sync\" (made by Lina).");
    expect(el.textContent).toContain("It applies in 5 h 0 min unless");
    expect(el.textContent).not.toContain("owner_change");
    expect(buttons(el, "Cancel change").length).toBe(1);
    expect(buttons(el, "Approve").length).toBe(0);
    await act(async () => buttons(el, "Cancel change")[0].click());
    await wait();
    expect(tr.calls.find((c) => c[0] === "POST")).toEqual(["POST", `${base}/pending-actions/pa_1/cancel`, {}]);
  });
});

describe("Waiting changes, app access and levels (EXA-858)", () => {
  const owner = { [`${base}/org-model`]: { newOrgModel: true, builtInRole: "owner" } };
  it("model off: they show nothing and ask nothing more", async () => {
    const tr = fake({ [`${base}/org-model`]: { newOrgModel: false } });
    const el = await render(<QAuthScreens transport={tr}><OrgWaitingChanges orgId="o1" /><OrgAppAccess orgId="o1" /><OrgLevels orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toBe("");
    expect(tr.calls.every((c) => c[1].endsWith("/org-model"))).toBe(true);
  });

  it("waiting changes: a second person's approval, held lines flagged, and an Admin is told it is for Owners", async () => {
    const tr = fake({
      ...owner,
      [`${base}/members`]: [lina, omar],
      [`${base}/api-keys`]: new ScreenError(403, "FORBIDDEN", "no"),
      [`${base}/pending-actions`]: [
        { id: "pa_2", orgId: "o1", kind: "setup_apply", target: "api1", payload: { keyName: "CI", name: "Voice", count: 3, changes: [{ op: "-", kind: "role", key: "Agent" }] }, why: "approval", requestedBy: "setupkey:s1", keyMaker: "u1", runAt: new Date().toISOString(), status: "pending", you: { cancel: true, approve: true } },
      ],
    });
    const el = await render(<QAuthScreens transport={tr}><OrgWaitingChanges orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("Setup key CI wants to change Voice");
    expect(el.textContent).toContain("Look closely");
    expect(el.textContent).toContain("Remove role Agent");
    expect(el.textContent).toContain("and 2 more changes not listed");
    // lines the page doesn't show can't be approved from here
    expect(buttons(el, "Approve")[0].disabled).toBe(true);
    expect(buttons(el, "Cancel change")[0].disabled).toBe(false);

    const tr2 = fake({ [`${base}/org-model`]: { newOrgModel: true, builtInRole: "admin" } });
    const el2 = await render(<QAuthScreens transport={tr2}><OrgWaitingChanges orgId="o1" /></QAuthScreens>);
    expect(el2.textContent).toContain("Only this organization's Owners see and handle its waiting changes.");
    expect(tr2.calls.some((c) => c[1].includes("pending-actions"))).toBe(false);
  });

  it("app access: limit an app, give a person access; an Admin without the app can't give it", async () => {
    const routes = {
      [`${base}/org-model`]: { newOrgModel: true, builtInRole: "admin" },
      "/v1/me": { id: "u2" },
      [`${base}/members`]: [lina, { ...omar, builtInRole: "admin" }, sara],
      [`${base}/app-access`]: [{ appId: "a1", name: "Voice", limited: true, people: ["u3"] }, { appId: "a2", name: "Chat", limited: false, people: [] }],
    };
    const tr = fake(routes);
    const el = await render(<QAuthScreens transport={tr}><OrgAppAccess orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("Who signs in to each app");
    expect(el.textContent).toContain("Limited: Owners and 1 chosen person.");
    expect(el.textContent).toContain("You don't have access to this app yourself");
    const sw = (label) => el.querySelector(`[aria-label="${label}"]`);
    // Omar (an Admin, not listed) doesn't hold Voice: he can't open it or give it to Sara; Lina is an Owner: always in
    expect(sw("Limit Voice to chosen people").disabled || sw("Limit Voice to chosen people").getAttribute("data-disabled") !== null).toBe(true);
    expect(el.textContent).toContain("Owners always can.");
    // Chat is open: limiting it is allowed
    await act(async () => sw("Limit Chat to chosen people").click());
    await wait();
    // Omar holds Chat only because it is open: the warning comes first
    await act(async () => [...document.querySelectorAll("[role=alertdialog] button")].find((b) => b.textContent.trim() === "Limit it").click());
    await wait();
    expect(tr.calls.find((c) => c[0] === "PUT")).toEqual(["PUT", `${base}/apps/a2/access`, { limited: true }]);
  });

  it("levels: the next level down by name, children follow for Owners only, Arabic reads right to left", async () => {
    const lv = { apps: [{ appId: "a1", appName: "Voice", levels: ["Reseller"], parentName: "ExaCall", childrenFollow: false, nextLevel: "Customer", lowerLevelsApply: true }, { appId: "a2", appName: "Chat", levels: ["Customer"], childrenFollow: true, lowerLevelsApply: true }] };
    const tr = fake({ [`${base}/org-model`]: { newOrgModel: true, builtInRole: "owner", canAddLevel: true }, [`${base}/levels`]: lv });
    const el = await render(<QAuthScreens transport={tr}><OrgLevels orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("Parent: ExaCall");
    expect(el.textContent).toContain("Add the level Customer");
    expect(el.textContent).toContain("Lowest level: nothing to add");
    await act(async () => buttons(el, "Add the level Customer")[0].click());
    await wait();
    expect(tr.calls.find((c) => c[0] === "POST")).toEqual(["POST", `${base}/levels/a1/add`, {}]);

    const adminTr = fake({ [`${base}/org-model`]: { newOrgModel: true, builtInRole: "admin", canAddLevel: true }, [`${base}/levels`]: lv });
    const el2 = await render(<QAuthScreens transport={adminTr}><OrgLevels orgId="o1" /></QAuthScreens>);
    expect(el2.textContent).toContain("Only this organization's Owners turn \"children follow\" on or off.");
    expect(buttons(el2, "Add the level Customer")[0].disabled).toBe(false);

    const ar = await render(<QAuthScreens transport={tr} locale="ar"><OrgLevels orgId="o1" /></QAuthScreens>);
    expect(ar.firstElementChild.getAttribute("dir")).toBe("rtl");
    expect(ar.textContent).toContain("إضافة المستوى Customer");
    expect(ar.textContent).not.toContain("Add the level");
  });

  it("levels: with the app's setting off the button is disabled and says why; without the right it says that instead", async () => {
    const app = (apply) => ({ apps: [{ appId: "a1", appName: "Voice", levels: ["Reseller"], childrenFollow: false, nextLevel: "Customer", lowerLevelsApply: apply }] });
    const off = await render(<QAuthScreens transport={fake({ [`${base}/org-model`]: { newOrgModel: true, builtInRole: "owner", canAddLevel: true }, [`${base}/levels`]: app(false) })}><OrgLevels orgId="o1" /></QAuthScreens>);
    expect(buttons(off, "Add the level Customer")[0].disabled).toBe(true);
    expect(off.textContent).toContain("This app doesn't let an organization hold the levels below its own");
    const noRight = await render(<QAuthScreens transport={fake({ [`${base}/org-model`]: { newOrgModel: true, builtInRole: "member", canAddLevel: false }, [`${base}/levels`]: app(true) })}><OrgLevels orgId="o1" /></QAuthScreens>);
    expect(buttons(noRight, "Add the level Customer")[0].disabled).toBe(true);
    expect(noRight.textContent).toContain("Only people with the right to add a level");
    expect(noRight.textContent).not.toContain("doesn't let an organization");
  });

  it("a refusal is told in qAuth's words; a bare HTTP fault in plain ones", async () => {
    const tr = fake({ [`${base}/org-model`]: { newOrgModel: true, builtInRole: "owner", canAddLevel: true }, [`${base}/levels`]: { apps: [{ appId: "a1", appName: "Voice", levels: ["Reseller"], childrenFollow: false, nextLevel: "Customer", lowerLevelsApply: true }] } },
      (m, p) => { throw p.includes("add") ? new ScreenError(409, "CONFLICT", "Res already holds Customer, the lowest level of Voice.") : new ScreenError(502, "BAD_RESPONSE", "HTTP 502"); });
    const el = await render(<QAuthScreens transport={tr}><OrgLevels orgId="o1" /></QAuthScreens>);
    await act(async () => buttons(el, "Add the level Customer")[0].click());
    await wait();
    expect(el.textContent).toContain("Res already holds Customer, the lowest level of Voice.");
    await act(async () => el.querySelector("[aria-label='Children follow']").click());
    await wait();
    expect(el.textContent).toContain("Something went wrong. Try again in a moment.");
    expect(el.textContent).not.toContain("HTTP 502");
  });
});

describe("Clone a role (EXA-858)", () => {
  const roles = [{ id: "r1", orgId: "o1", name: "Shop lead", permissions: ["p1", "p2"] }, { id: "r0", name: "Agent", permissions: ["p1"] }];
  const perms = [{ id: "p1", key: "contacts:read", name: "Read contacts" }, { id: "p2", key: "contacts:write", name: "Write contacts" }];
  const routes = (role) => ({
    [`${base}/org-model`]: { newOrgModel: true, builtInRole: role },
    [`${base}/apps/a1/roles`]: roles, [`${base}/apps/a1/permissions`]: perms, [`${base}/org-permissions`]: [], [`${base}/app-roles?app=a1`]: [], [base]: { name: "Shop" },
  });
  it("model off or a Member: no Clone button; an Owner clones with only the ticked permissions", async () => {
    const off = await render(<QAuthScreens transport={fake({ ...routes("owner"), [`${base}/org-model`]: { newOrgModel: false } })}><OrgRoles orgId="o1" appId="a1" /></QAuthScreens>);
    expect(buttons(off, "Clone").length).toBe(0);
    const member = await render(<QAuthScreens transport={fake(routes("member"))}><OrgRoles orgId="o1" appId="a1" /></QAuthScreens>);
    expect(buttons(member, "Clone").length).toBe(0);

    const tr = fake(routes("owner"), () => ({ id: "r9", name: "Shop lead (copy)" }));
    const el = await render(<QAuthScreens transport={tr}><OrgRoles orgId="o1" appId="a1" /></QAuthScreens>);
    expect(buttons(el, "Clone").length).toBe(2);
    await act(async () => buttons(el, "Clone")[0].click());
    await wait();
    const dlg = document.querySelector("[role=dialog]");
    expect(dlg.textContent).toContain("The clone belongs to Shop only.");
    await act(async () => dlg.querySelector("[aria-label='contacts:write']").click());
    await act(async () => [...dlg.querySelectorAll("button")].find((b) => b.textContent === "Create role").click());
    await wait();
    expect(tr.calls.find((c) => c[0] === "POST")).toEqual(["POST", `${base}/roles/r1/clone`, { name: "Shop lead (copy)", permissions: ["p1"] }]);
    expect(el.textContent).toContain("The role Shop lead (copy) was created.");
  });
});

describe("review fixes (EXA-858)", () => {
  it("the person's own role is read again after an Owner change", async () => {
    let calls = 0;
    const routes = peopleRoutes({ newOrgModel: true, builtInRole: "owner" }, [lina, omar, sara]);
    const tr = fake(routes, () => ({ removed: true }));
    const get = tr.get;
    tr.get = async (p) => { if (p === `${base}/org-model` && ++calls > 1) return { newOrgModel: true, builtInRole: "admin" }; return get(p); };
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("How Owner changes work");
    await act(async () => buttons(el, "Remove")[2].click()); // Sara
    await wait();
    expect(calls).toBeGreaterThan(1);
    expect(el.textContent).not.toContain("How Owner changes work"); // no longer an Owner: the Owner parts are gone
  });

  it("a removed Owner's undo link the person may not end is disabled with the reason", async () => {
    const routes = { [`${base}/org-model`]: { newOrgModel: true, builtInRole: "owner" }, [`${base}/owner-undo`]: [
      { userId: "u7", name: "Nadia", removedBy: "Lina", createdAt: "2026-12-02T10:00:00Z", expiresAt: "2026-12-09T10:00:00Z", youMayRevoke: false, reasonCode: "remover" },
      { userId: "u8", name: "Tariq", removedBy: "Omar", createdAt: "2026-12-02T11:00:00Z", expiresAt: "2026-12-09T11:00:00Z", youMayRevoke: true },
    ] };
    const el = await render(<QAuthScreens transport={fake(routes)}><OrgUndoLinks orgId="o1" /></QAuthScreens>);
    const ends = buttons(el, "End the link");
    expect(ends.length).toBe(2);
    expect(ends[0].disabled).toBe(true);
    expect(ends[1].disabled).toBe(false);
    expect(el.textContent).toContain("You removed this person: another Owner decides about their way back.");
  });

  it("levels: a 403 is a sentence; a suspended organization says so in qAuth's words", async () => {
    const el = await render(<QAuthScreens transport={fake({ [`${base}/org-model`]: { newOrgModel: true, builtInRole: "member" }, [`${base}/levels`]: new ScreenError(403, "FORBIDDEN", "no") })}><OrgLevels orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("Only this organization's Owners and Admins see its levels.");
    const el2 = await render(<QAuthScreens transport={fake({ [`${base}/org-model`]: new ScreenError(403, "ORG_SUSPENDED", "This organization is suspended.") })}><OrgLevels orgId="o1" /></QAuthScreens>);
    expect(el2.textContent).toContain("This organization is suspended.");
    expect(el2.textContent).not.toContain("Couldn't tell");
  });

  it("an Admin limiting an app open to everyone is warned first and sends nothing until they confirm", async () => {
    const routes = {
      [`${base}/org-model`]: { newOrgModel: true, builtInRole: "admin" }, "/v1/me": { id: "u2" },
      [`${base}/members`]: [lina, { ...omar, builtInRole: "admin" }],
      [`${base}/app-access`]: [{ appId: "a2", name: "Chat", limited: false, people: [] }],
    };
    const tr = fake(routes);
    const el = await render(<QAuthScreens transport={tr}><OrgAppAccess orgId="o1" /></QAuthScreens>);
    await act(async () => el.querySelector("[aria-label='Limit Chat to chosen people']").click());
    await wait();
    expect(document.body.textContent).toContain("only an Owner can open it again");
    expect(tr.calls.some((c) => c[0] === "PUT")).toBe(false);
    const ok = [...document.querySelectorAll("[role=alertdialog] button")].find((b) => b.textContent.trim() === "Limit it");
    await act(async () => ok.click());
    await wait();
    expect(tr.calls.find((c) => c[0] === "PUT")).toEqual(["PUT", `${base}/apps/a2/access`, { limited: true }]);
  });
});

describe("A different parent in one app (EXA-852)", () => {
  const owner = { [`${base}/org-model`]: { newOrgModel: true, builtInRole: "owner" } };
  const req = { id: "pa_9", orgId: "o1", kind: "app_parent", target: "api1", payload: { parentOrgId: "rb", parentName: "Reseller B", appName: "Voice AI" }, why: "approval", requestedBy: "outsider", runAt: new Date().toISOString(), status: "pending", you: { cancel: true, approve: true } };

  it("the Owners see the request in words, approve it and are told the outcome; Reject says Reject", async () => {
    const tr = fake({ ...owner, [`${base}/members`]: [lina, omar], [`${base}/api-keys`]: new ScreenError(403, "FORBIDDEN", "no"), [`${base}/pending-actions`]: [req] },
      () => ({ status: "done", result: "done" }));
    const el = await render(<QAuthScreens transport={tr}><OrgWaitingChanges orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("Reseller B asks to be your parent in Voice AI");
    expect(buttons(el, "Cancel change").length).toBe(0);
    await act(async () => buttons(el, "Approve")[0].click());
    await wait();
    expect(tr.calls.find((c) => c[0] === "POST")).toEqual(["POST", `${base}/pending-actions/pa_9/approve`, {}]);
    expect(el.textContent).toContain("Approved: Reseller B is now your parent in Voice AI.");
    const tr2 = fake({ ...owner, [`${base}/members`]: [lina], [`${base}/api-keys`]: new ScreenError(403, "FORBIDDEN", "no"), [`${base}/pending-actions`]: [req] });
    const el2 = await render(<QAuthScreens transport={tr2}><OrgWaitingChanges orgId="o1" /></QAuthScreens>);
    await act(async () => buttons(el2, "Reject")[0].click());
    await wait();
    expect(tr2.calls.find((c) => c[0] === "POST")).toEqual(["POST", `${base}/pending-actions/pa_9/cancel`, {}]);
  });

  it("an approval that did not apply says why, never just disappears", async () => {
    const tr = fake({ ...owner, [`${base}/members`]: [lina], [`${base}/api-keys`]: new ScreenError(403, "FORBIDDEN", "no"), [`${base}/pending-actions`]: [req] },
      () => ({ status: "cancelled", result: "not_valid_now" }));
    const el = await render(<QAuthScreens transport={tr}><OrgWaitingChanges orgId="o1" /></QAuthScreens>);
    await act(async () => buttons(el, "Approve")[0].click());
    await wait();
    expect(el.textContent).toContain("Not applied");
  });

  it("an Owner or Admin asks to be a parent: finds the organization by its exact name, only the apps that fit", async () => {
    const q = `${base}/app-parent-candidates?name=Shop%20One`;
    const tr = fake({ ...owner, [`${base}/app-parent-requests`]: [{ id: "r1", orgId: "o9", orgName: "Clinic X", appName: "Voice AI", status: "pending", mine: true }],
      [q]: { organizations: [{ orgId: "o2", name: "Shop One", apps: [{ id: "api1", name: "Voice AI" }] }] } });
    const el = await render(<QAuthScreens transport={tr}><OrgAskToParent orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("Clinic X, in Voice AI: waiting for its Owners' answer");
    const input = el.querySelector("input");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "Shop One");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => buttons(el, "Find")[0].click());
    await wait();
    expect(el.textContent).toContain("Shop One: ask in");
    await act(async () => buttons(el, "Ask")[0].click());
    await wait();
    expect(tr.calls.find((c) => c[0] === "POST")).toEqual(["POST", `${base}/app-parent-requests`, { orgId: "o2", apiId: "api1" }]);
    await act(async () => buttons(el, "Withdraw")[0].click());
    await wait();
    expect(tr.calls.filter((c) => c[0] === "POST")[1][1]).toBe(`${base}/app-parent-requests/r1/cancel`);
  });

  it("a Member, a refusal, and the model off show nothing", async () => {
    for (const routes of [
      { [`${base}/org-model`]: { newOrgModel: true, builtInRole: "member" } },
      { ...owner, [`${base}/app-parent-requests`]: new ScreenError(403, "FORBIDDEN", "no") },
      { [`${base}/org-model`]: { newOrgModel: false } },
    ]) {
      const el = await render(<QAuthScreens transport={fake(routes)}><OrgAskToParent orgId="o1" /></QAuthScreens>);
      expect(el.textContent).toBe("");
    }
  });
});
