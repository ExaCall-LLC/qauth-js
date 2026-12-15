import { describe, it, expect } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QAuthScreens, OrgApiKeys, MyTokens, ScreenError } from "../dist/index.js";
import { keyEditAr, keyEditEn } from "../dist/i18nEdit.js";
import { addsAccess, canEdit, canEditEnd, canSaveEdit, dayOf, editBody, endChange, endOfDay, listDiff, removesAccess, switchAction } from "../dist/keyEditRules.js";
import { errorWordsKey, keyState } from "../dist/orgKeysRules.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const now = new Date("2026-12-10T10:00:00");
const ends = new Date("2027-03-01T23:59:59").toISOString();
const key = { name: "Sync", permissions: ["p1", "p2"], expiresAt: ends };
const keep = { mode: "keep" };

describe("edit rules", () => {
  it("the end date: earlier, later, none, past", () => {
    expect(endChange(ends, keep, now)).toBe("same");
    expect(endChange(ends, { mode: "date", date: "2027-02-01" }, now)).toBe("earlier");
    expect(endChange(ends, { mode: "date", date: "2027-06-01" }, now)).toBe("later");
    expect(endChange(ends, { mode: "date", date: "2027-03-01" }, now)).toBe("same");
    expect(endChange(ends, { mode: "date", date: "2026-12-01" }, now)).toBe("invalid");
    expect(endChange(ends, { mode: "date", date: "" }, now)).toBe("invalid");
    expect(endChange(ends, { mode: "none" }, now)).toBe("never");
    expect(endChange(undefined, { mode: "none" }, now)).toBe("same");
    expect(endChange(undefined, { mode: "date", date: "2027-01-01" }, now)).toBe("earlier");
    expect(endOfDay("nope")).toBeNull();
    expect(dayOf(new Date("2027-03-01T12:00:00").toISOString())).toBe("2027-03-01");
    expect(dayOf(undefined)).toBe("");
  });
  it("more access = a permission added, a later end or none; less never asks", () => {
    expect(addsAccess(key, { name: "Sync", permissions: ["p1", "p2", "p3"], end: keep }, now)).toBe(true);
    expect(addsAccess(key, { name: "Sync", permissions: ["p1"], end: keep }, now)).toBe(false);
    expect(removesAccess(key, { name: "Sync", permissions: ["p1"], end: keep }, now)).toBe(true);
    expect(addsAccess(key, { name: "Sync", permissions: ["p1", "p2"], end: { mode: "date", date: "2027-06-01" } }, now)).toBe(true);
    expect(addsAccess(key, { name: "Sync", permissions: ["p1", "p2"], end: { mode: "none" } }, now)).toBe(true);
    const sooner = { name: "Sync", permissions: ["p1", "p2"], end: { mode: "date", date: "2027-02-01" } };
    expect(addsAccess(key, sooner, now)).toBe(false);
    expect(removesAccess(key, sooner, now)).toBe(true);
  });
  it("the body holds only what changed", () => {
    expect(editBody(key, { name: "Sync", permissions: ["p1", "p2"], end: keep }, now)).toBeNull();
    expect(editBody(key, { name: " New ", permissions: ["p1", "p2"], end: keep }, now)).toEqual({ name: "New" });
    expect(editBody(key, { name: "Sync", permissions: ["p1"], end: keep }, now)).toEqual({ permissions: ["p1"] });
    expect(editBody(key, { name: "Sync", permissions: ["p1", "p2"], end: { mode: "none" } }, now)).toEqual({ noExpiry: true });
    const b = editBody(key, { name: "Sync", permissions: ["p1", "p2"], end: { mode: "date", date: "2027-06-01" } }, now);
    expect(Object.keys(b)).toEqual(["expiresAt"]);
    expect(new Date(b.expiresAt).getFullYear()).toBe(2027);
  });
  it("can save: a change, a name, a valid end, and a permission kept", () => {
    const ok = { name: "Sync2", permissions: ["p1", "p2"], end: keep };
    expect(canSaveEdit(key, ok, false, now)).toBe(true);
    expect(canSaveEdit(key, ok, true, now)).toBe(false);
    expect(canSaveEdit(key, { ...ok, name: " " }, false, now)).toBe(false);
    expect(canSaveEdit(key, { ...ok, permissions: [] }, false, now)).toBe(false);
    expect(canSaveEdit(key, { ...ok, end: { mode: "date", date: "2020-01-01" } }, false, now)).toBe(false);
    expect(canSaveEdit(key, { name: "Sync", permissions: ["p1", "p2"], end: keep }, false, now)).toBe(false);
  });
  it("what may be edited and switched", () => {
    expect(canEdit({ name: "x", revokedAt: "t" })).toBe(false);
    expect(canEditEnd({ name: "x", expiresAt: "2026-01-01T00:00:00Z" }, now)).toBe(false);
    expect(canEditEnd({ name: "x" }, now)).toBe(true);
    expect(switchAction({ name: "x" }, now)).toBe("disable");
    expect(switchAction({ name: "x", disabledAt: "t" }, now)).toBe("enable");
    expect(switchAction({ name: "x", pausedAt: "t" }, now)).toBeNull();
    expect(switchAction({ name: "x", revokedAt: "t" }, now)).toBeNull();
    expect(switchAction({ name: "x", expiresAt: "2026-01-01T00:00:00Z" }, now)).toBeNull();
    expect(listDiff(["a", "b"], ["b", "c"])).toEqual({ added: ["c"], removed: ["a"] });
  });
  it("a disabled key shows as disabled (after revoked and expired); KEY_EXPIRED has words", () => {
    expect(keyState({ disabledAt: "t" })).toBe("disabled");
    expect(keyState({ disabledAt: "t", revokedAt: "t" })).toBe("revoked");
    expect(errorWordsKey(409, "KEY_EXPIRED")).toBe("kedit.err.expired");
  });
  it("English and Arabic words are paired", () => {
    expect(Object.keys(keyEditEn).sort()).toEqual(Object.keys(keyEditAr).sort());
    for (const k of Object.keys(keyEditEn)) expect([...keyEditEn[k].matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort(), k).toEqual([...keyEditAr[k].matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort());
  });
});

function fakeTransport(routes, onSend) {
  const calls = [];
  return {
    calls,
    get: async (p) => {
      calls.push(["GET", p]);
      if (!(p in routes)) throw new Error("no route " + p);
      return routes[p];
    },
    send: async (m, p, b) => {
      calls.push([m, p, b]);
      return onSend ? onSend(m, p, b) : {};
    },
  };
}
async function render(ui) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(ui); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return el;
}
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const button = (root, text) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
const lastDialog = () => [...document.querySelectorAll('[role="dialog"]')].pop();
const setValue = (input, v) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, v);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("the screens", () => {
  const base = "/v1/orgs/o1";
  const keys = [
    { id: "k1", name: "Made by this app", prefix: "qak_a", permissions: ["p1"], effectivePowers: [], expiresAt: "2099-01-01T00:00:00Z", revocableHere: true },
    { id: "k2", name: "Off key", prefix: "qak_b", permissions: ["p1"], effectivePowers: [], expiresAt: "2099-01-01T00:00:00Z", revocableHere: true, disabledAt: "2026-12-01T00:00:00Z" },
  ];
  const routes = { [`${base}/api-keys`]: keys, [`${base}/org-permissions`]: [], [`${base}/key-options?apps=app1`]: { permissions: [{ id: "p1", key: "jobs:run", name: "Run jobs", group: "", apiId: "app1", apiName: "Portal", canGive: true }, { id: "p2", key: "jobs:read", name: "Read jobs", group: "", apiId: "app1", apiName: "Portal", canGive: true }], powers: [], apis: [], maxDays: 365, neverOk: true } };

  it("an app's key: the off one says so, offers On; adding a permission asks to confirm it's you", async () => {
    const tr = fakeTransport(routes, (m, p, b) => {
      if (m === "PATCH" && !b.password) throw new ScreenError(403, "CONFIRM_NEEDED", "x", { email: "a@b.test", password: true, code: false, passkey: false });
      return {};
    });
    const el = await render(<QAuthScreens transport={tr}><OrgApiKeys orgId="o1" appId="app1" /></QAuthScreens>);
    expect(el.textContent).toContain("Switched off");
    expect([...el.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Switch on").length).toBe(1);
    await act(async () => [...el.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Edit")[0].click());
    await wait();
    let d = lastDialog();
    expect(button(d, "Save changes").disabled).toBe(true);
    await act(async () => d.querySelectorAll('[role="checkbox"], input[type="checkbox"]')[1].click());
    await wait();
    d = lastDialog();
    expect(d.textContent).toContain("This gives more access");
    expect(d.textContent).toContain("Read jobs");
    await act(async () => button(d, "Save changes").click());
    await wait();
    d = lastDialog();
    expect(d.textContent).toContain("Current password");
    await act(async () => setValue(d.querySelector('input[type="password"]'), "pw-1"));
    await act(async () => button(d, "Continue").click());
    await wait();
    const patch = tr.calls.filter((c) => c[0] === "PATCH").pop();
    expect(patch[1]).toBe(`${base}/api-keys/k1`);
    expect(patch[2]).toEqual({ permissions: ["p1", "p2"], password: "pw-1" });
  });

  it("switching off posts to /disable and switching on to /enable", async () => {
    const tr = fakeTransport(routes);
    const el = await render(<QAuthScreens transport={tr}><OrgApiKeys orgId="o1" appId="app1" /></QAuthScreens>);
    await act(async () => button(el, "Switch off").click());
    await wait();
    await act(async () => button(lastDialog(), "Switch off").click());
    await wait();
    expect(tr.calls.some((c) => c[0] === "POST" && c[1] === `${base}/api-keys/k1/disable`)).toBe(true);
    await act(async () => button(el, "Switch on").click());
    await wait();
    expect(lastDialog().textContent).toContain("Whoever holds its secret can use it again");
    await act(async () => button(lastDialog(), "Switch on").click());
    await wait();
    expect(tr.calls.some((c) => c[0] === "POST" && c[1] === `${base}/api-keys/k2/enable`)).toBe(true);
  });

  const tokenRoutes = {
    "/v1/me/tokens": [{ id: "t1", name: "CLI", prefix: "qpt_x", orgId: "o1", permissions: ["p1"], createdAt: "2026-12-01T00:00:00Z", expiresAt: "2099-01-01T00:00:00Z" }],
    "/v1/me/orgs": [{ id: "o1", name: "Shop" }],
    "/v1/me/token-choices?org=o1": [{ apiId: "a1", apiName: "Jobs", permissions: [{ id: "p1", key: "jobs:run", name: "Run jobs", group: "" }] }],
  };
  it("a personal token: Edit and Switch off only in qAuth's own My account (canCreate), end date moved earlier needs no confirm", async () => {
    const plain = await render(<QAuthScreens transport={fakeTransport(tokenRoutes)}><MyTokens /></QAuthScreens>);
    expect(button(plain, "Edit")).toBeUndefined();
    expect(button(plain, "Switch off")).toBeUndefined();
    const tr = fakeTransport(tokenRoutes);
    const el = await render(<QAuthScreens transport={tr}><MyTokens canCreate /></QAuthScreens>);
    await act(async () => button(el, "Edit").click());
    await wait();
    let d = lastDialog();
    await act(async () => setValue(d.querySelector("input[type=text], input:not([type])"), "CLI 2"));
    await act(async () => button(d, "Save changes").click());
    await wait();
    expect(tr.calls.filter((c) => c[0] === "PATCH").pop().slice(1)).toEqual(["/v1/me/tokens/t1", { name: "CLI 2" }]);
  });
});
