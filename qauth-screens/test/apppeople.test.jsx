import { describe, it, expect } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QAuthScreens, OrgMembers, ScreenError } from "../dist/index.js";
import { appPeopleAr, appPeopleEn } from "../dist/i18nApp.js";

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
const tab = (el, text) => [...el.querySelectorAll("button,[role=radio],[role=tab]")].find((b) => b.textContent.trim() === text);
const base = "/v1/orgs/o1";

const omniRole = { id: "r1", name: "Omni viewer", space: "api1", spaceName: "Omni" };
const lina = { id: "u1", login: "lina@shop.test", name: "Lina", role: "admin", roles: [omniRole], managed: false, canUse: true };
const omar = { id: "u2", login: "omar@shop.test", name: "Omar", role: "member", roles: [], managed: false, canUse: true };
const sara = { id: "u3", login: "sara@shop.test", name: "Sara", role: "member", roles: [], managed: false, canUse: false };
const app = (over = {}) => ({ id: "api1", name: "Omni", apis: ["api1"], limited: true, canGiveAccess: true, ...over });

function routes({ q = "", people = [lina, omar, sara], appInfo = app(), org = { name: "Shop" } } = {}) {
  return {
    [`${base}/org-model`]: { newOrgModel: false },
    [`${base}/members${q}`]: people,
    [`${base}/invitations`]: [],
    [`${base}/givable-roles${q}`]: appInfo ? { roles: [], app: appInfo } : { roles: [] },
    [base]: org,
  };
}

describe("OrgMembers inside an app (EXA-1072)", () => {
  it("asks for the app, shows who has access, and the others in the organization on their own tab", async () => {
    const tr = fake(routes({ q: "?app=api1" }));
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" appId="api1" /></QAuthScreens>);
    expect(tr.calls.some((c) => c[1] === `${base}/members?app=api1`)).toBe(true);
    expect(tr.calls.some((c) => c[1] === `${base}/givable-roles?app=api1`)).toBe(true);
    expect(el.textContent).toContain("With access");
    expect(el.textContent).toContain("Others in Shop");
    expect(el.textContent).toContain("lina@shop.test");
    expect(el.textContent).toContain("omar@shop.test");
    expect(el.textContent).not.toContain("sara@shop.test");
    await act(async () => tab(el, "Others in Shop").click());
    await wait();
    expect(el.textContent).toContain("sara@shop.test");
    expect(el.textContent).not.toContain("lina@shop.test");
    expect(buttons(el, "Give access").length).toBe(1);
  });

  it("derives the app when qAuth names it, with no appId", async () => {
    const tr = fake(routes());
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("With access");
    expect(el.textContent).toContain("Others in Shop");
    expect(el.textContent).not.toContain("sara@shop.test");
  });

  it("Give access is there only when the caller may manage that app's access", async () => {
    const tr = fake(routes({ appInfo: app({ canGiveAccess: false }) }));
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" /></QAuthScreens>);
    await act(async () => tab(el, "Others in Shop").click());
    await wait();
    expect(el.textContent).toContain("sara@shop.test");
    expect(buttons(el, "Give access").length).toBe(0);
  });

  it("Give access lets the person in to the app and reads the list again", async () => {
    const tr = fake(routes());
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" /></QAuthScreens>);
    await act(async () => tab(el, "Others in Shop").click());
    await wait();
    await act(async () => buttons(el, "Give access")[0].click());
    await wait();
    expect(tr.calls.find((c) => c[0] === "PUT")).toEqual(["PUT", `${base}/apps/api1/access/people/u3`, { allowed: true }]);
    expect(el.textContent).toContain("Sara can now use Omni.");
    expect(tr.calls.filter((c) => c[1] === `${base}/members`).length).toBeGreaterThan(1);
  });

  it("removing in an app removes access to this app and the roles in it, never the person from the organization", async () => {
    const tr = fake(routes());
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" /></QAuthScreens>);
    expect(buttons(el, "Remove from Omni").length).toBe(2);
    expect(buttons(el, "Remove").length).toBe(0); // no bare, ambiguous Remove
    await act(async () => buttons(el, "Remove from Omni")[0].click()); // Lina, who holds an Omni role
    await wait();
    expect(document.body.textContent).toContain("Remove Lina from Omni?");
    expect(tr.calls.some((c) => c[0] !== "GET")).toBe(false); // it asks first
    const confirm = [...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Remove" && b.closest("[role=alertdialog]"));
    await act(async () => confirm[0].click());
    await wait();
    const sent = tr.calls.filter((c) => c[0] !== "GET");
    expect(sent).toEqual([
      ["PUT", `${base}/app-roles`, { appId: "api1", userId: "u1", roleIds: [] }],
      ["PUT", `${base}/apps/api1/access/people/u1`, { allowed: false }],
    ]);
    expect(el.textContent).toContain("Lina was removed from Omni.");
  });

  it("removing from the organization is its own, labelled action", async () => {
    const tr = fake(routes());
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" /></QAuthScreens>);
    expect(buttons(el, "Remove from organization").length).toBeGreaterThan(0);
    await act(async () => buttons(el, "Remove from organization")[1].click()); // Omar
    await wait();
    expect(tr.calls.find((c) => c[0] === "DELETE")).toEqual(["DELETE", `${base}/members/u2`, undefined]);
  });

  it("an app the organization doesn't limit has nobody in 'Others', and removal is of roles only", async () => {
    const tr = fake(routes({ people: [lina, omar].map((m) => ({ ...m })), appInfo: app({ limited: false }) }));
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" /></QAuthScreens>);
    expect(buttons(el, "Remove from Omni").length).toBe(1); // only Lina holds a role of the app
    await act(async () => tab(el, "Others in Shop").click());
    await wait();
    expect(el.textContent).toContain("Everyone in Shop already has access.");
  });

  it("inviting someone already in the organization says access was given, not invited", async () => {
    const tr = fake(routes(), (m, p) => (p.endsWith("/invitations") ? { outcome: "access_given", accessGiven: true, notified: true, member: { id: "u3" } } : {}));
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" /></QAuthScreens>);
    await act(async () => buttons(el, "Invite someone")[0].click());
    await wait();
    const input = document.querySelector("input[type=email]");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "sara@shop.test");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Continue").click());
    await wait();
    expect(tr.calls.find((c) => c[0] === "POST")).toEqual(["POST", `${base}/invitations`, { email: "sara@shop.test", roleIds: [] }]);
    expect(el.textContent).toContain("sara@shop.test is already in your organization. They now have access to Omni and were told by email.");
    expect(el.textContent).not.toContain("Invitation sent");
  });

  it("without an app it is exactly the whole-organization screen", async () => {
    const plain = [{ id: "u1", login: "lina@shop.test", name: "Lina", role: "admin", roles: [], managed: false }];
    const tr = fake(routes({ people: plain, appInfo: null }));
    const el = await render(<QAuthScreens transport={tr}><OrgMembers orgId="o1" /></QAuthScreens>);
    expect(el.textContent).not.toContain("With access");
    expect(buttons(el, "Remove").length).toBe(1);
    expect(tr.calls.some((c) => c[1] === base)).toBe(false); // no extra read
  });

  it("speaks Arabic", async () => {
    const tr = fake(routes());
    const el = await render(<QAuthScreens transport={tr} locale="ar"><OrgMembers orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain(appPeopleAr["app.with"]);
    expect(el.textContent).toContain(appPeopleAr["app.others"].replace("{org}", "Shop"));
    expect(el.textContent).toContain(appPeopleAr["app.removeFromApp"].replace("{app}", "Omni"));
  });
});

describe("the words of OrgMembers in an app", () => {
  const params = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  it("English and Arabic are paired, carry the same {parameters}, and Arabic is Arabic", () => {
    expect(Object.keys(appPeopleEn).sort()).toEqual(Object.keys(appPeopleAr).sort());
    for (const [k, en] of Object.entries(appPeopleEn)) {
      expect(params(appPeopleAr[k]), k).toEqual(params(en));
      expect(/[؀-ۿ]/.test(appPeopleAr[k]), k).toBe(true);
    }
  });
});
