import { describe, it, expect } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QAuthScreens, OrgOrphanedKeys, OrgApiKeys, ScreenError } from "../dist/index.js";
import { keysAr, keysEn } from "../dist/i18nKeys.js";
import { adoptBodyKey, adoptNeedsFresh, canCreate, canRevokeHere, daysToPause, defaultEnd, endBody, errorWordsKey, expiryChoices, expiryFromDays, itemsOf, keyState, pickSections, powerNames, tickEnabled } from "../dist/orgKeysRules.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
const openSelect = (d) => act(async () => { const t = d.querySelector('[role="combobox"]'); t.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })); t.click(); });

function fakeTransport(routes, onSend) {
  const calls = [];
  return {
    calls,
    get: async (p) => {
      calls.push(["GET", p]);
      const r = routes[p];
      if (r instanceof Error) throw r;
      if (!(p in routes)) throw new Error("no route " + p);
      return r;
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
const buttons = (root) => [...root.querySelectorAll("button")];
const button = (root, text) => buttons(root).find((b) => b.textContent.trim() === text);
const lastDialog = () => [...document.querySelectorAll('[role="dialog"]')].pop();
const setValue = (input, v) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, v);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

const orphans = [
  { id: "k1", kind: "api", name: "Billing sync", prefix: "qak_abc123", powers: ["org.read", "org.unknown.future"], maker: "u9", makerName: "gone@shop.test", orphanedAt: "2026-11-30T10:00:00Z", ownerCapable: false, paused: false },
  { id: "k2", kind: "api", name: "Owner robot", prefix: "qak_def456", powers: ["org.owners.manage"], maker: "u9", orphanedAt: "2026-11-30T10:00:00Z", ownerCapable: true, pausesAt: "2099-01-01T00:00:00Z", paused: false },
  { id: "k3", kind: "setup", name: "CI setup", prefix: "qsk_ghi789", powers: [], maker: "", orphanedAt: "2026-11-30T10:00:00Z", ownerCapable: false, paused: false },
];
const names = [{ key: "org.read", name: "Read the organization" }, { key: "org.owners.manage", name: "Appoint and remove owners" }];

describe("the rules", () => {
  it("a key's state, strongest first", () => {
    const now = new Date("2026-12-02T12:00:00Z");
    expect(keyState({}, now)).toBe("active");
    expect(keyState({ revokedAt: "2026-12-01T00:00:00Z", pausedAt: "2026-12-01T00:00:00Z" }, now)).toBe("revoked");
    expect(keyState({ expiresAt: "2026-12-01T00:00:00Z" }, now)).toBe("expired");
    expect(keyState({ orphanedAt: "2026-11-30T00:00:00Z", pausedAt: "2026-12-01T00:00:00Z" }, now)).toBe("orphaned");
    expect(keyState({ pausedAt: "2026-12-01T00:00:00Z" }, now)).toBe("paused");
  });
  it("powers show as names, unknown ones are counted never printed", () => {
    expect(powerNames(["org.read", "x.y", "org.owners.manage"], names)).toEqual({ names: ["Read the organization", "Appoint and remove owners"], unknown: 1 });
  });
  it("adopt asks a fresh sign-in only for a key that appoints Owners, never a setup key", () => {
    expect(adoptNeedsFresh({ kind: "api", ownerCapable: true })).toBe(true);
    expect(adoptNeedsFresh({ kind: "api", ownerCapable: false })).toBe(false);
    expect(adoptNeedsFresh({ kind: "setup", ownerCapable: true })).toBe(false);
    expect(adoptBodyKey({ kind: "setup" })).toBe("okeys.orphan.adoptSetupBody");
    expect(adoptBodyKey({ kind: "api", ownerCapable: true })).toBe("okeys.orphan.adoptOwnersBody");
    expect(adoptBodyKey({ kind: "api" })).toBe("okeys.orphan.adoptBody");
  });
  it("days to pause", () => {
    const now = new Date("2026-12-02T12:00:00Z");
    expect(daysToPause(undefined, now)).toBeNull();
    expect(daysToPause("2026-12-05T12:00:00Z", now)).toBe(3);
    expect(daysToPause("2026-11-01T00:00:00Z", now)).toBe(0);
  });
  it("a new key needs a name, a permission or power and an end (a day count or never); only keys an app made are revoked here", () => {
    const ok = { name: "A", permissions: ["p1"], powers: [], end: 90, busy: false };
    expect(canCreate(ok)).toBe(true);
    expect(canCreate({ ...ok, permissions: [], powers: ["org.read"] })).toBe(true);
    expect(canCreate({ ...ok, end: "never" })).toBe(true);
    expect(canCreate({ ...ok, name: " " })).toBe(false);
    expect(canCreate({ ...ok, permissions: [] })).toBe(false);
    expect(canCreate({ ...ok, end: 0 })).toBe(false);
    expect(canCreate({ ...ok, end: null })).toBe(false);
    expect(canCreate({ ...ok, busy: true })).toBe(false);
    // the server decides which keys the calling app may revoke (revocableHere); the screen never maps ids
    expect(canRevokeHere({ revocableHere: true })).toBe(true);
    expect(canRevokeHere({ revocableHere: false })).toBe(false);
    expect(canRevokeHere({})).toBe(false);
    expect(canRevokeHere({ revocableHere: true, revokedAt: "2026-12-01T00:00:00Z" })).toBe(false);
    expect(errorWordsKey(403, "FRESH_SIGN_IN_REQUIRED")).toBe("fresh.body");
    expect(errorWordsKey(403, "X")).toBe("okeys.err.forbidden");
    expect(errorWordsKey(404, "X")).toBe("okeys.err.gone");
    expect(errorWordsKey(422, "X")).toBe("okeys.err.refused");
    expect(errorWordsKey(undefined, undefined)).toBe("");
    expect(expiryFromDays(30, new Date("2026-12-02T00:00:00Z"))).toBe("2027-01-01T00:00:00.000Z");
  });
  it("the end choices come from what the server says: nothing fixed, Never only when it is allowed", () => {
    expect(expiryChoices(365, true)).toEqual([30, 90, 180, 365, "never"]);
    expect(expiryChoices(365, false)).toEqual([30, 90, 180, 365]);
    expect(expiryChoices(45, false)).toEqual([30, 45]);
    expect(expiryChoices(10, false)).toEqual([10]);
    expect(expiryChoices(700, true)).toEqual([30, 90, 180, 365, 700, "never"]);
    expect(defaultEnd(expiryChoices(365, true))).toBe(90);
    expect(defaultEnd(expiryChoices(45, false))).toBe(45);
    expect(defaultEnd(expiryChoices(10, false))).toBe(10);
    expect(endBody("never")).toEqual({ noExpiry: true });
    expect(Date.parse(endBody(365).expiresAt)).toBeGreaterThan(Date.now() + 364 * 86_400_000);
  });
  it("the picker groups per API, then per permission group; the organization's own permissions are last; what you don't hold can't be ticked", () => {
    const o = {
      permissions: [
        { id: "b1", key: "invoices:read", name: "Read invoices", group: "Billing", apiId: "api2", apiName: "qPhone", canGive: true },
        { id: "a1", key: "jobs:run", name: "Run jobs", group: "Jobs", apiId: "api1", apiName: "Portal", canGive: true },
        { id: "a2", key: "jobs:read", name: "Read jobs", group: "Jobs", apiId: "api1", apiName: "Portal", canGive: false },
        { id: "a3", key: "reports", name: "Reports", group: "Reports", apiId: "api1", apiName: "Portal", canGive: true },
      ],
      powers: [{ key: "org.people.invite", name: "Invite people", group: "People", canGive: true }, { key: "org.roles.define", name: "Define roles", group: "Roles", canGive: false }],
    };
    const sections = pickSections(o);
    expect(sections.map((s) => s.id)).toEqual(["api1", "api2", "org"]);
    expect(sections[0].groups.map((g) => [g.name, g.items.map((i) => i.value)])).toEqual([["Jobs", ["a1", "a2"]], ["Reports", ["a3"]]]);
    expect(pickSections(o, ["api2"]).map((s) => s.id)).toEqual(["api2", "org"]);
    expect(itemsOf(sections, "power").map((i) => i.value)).toEqual(["org.people.invite", "org.roles.define"]);
    const a2 = itemsOf(sections, "permission").find((i) => i.value === "a2");
    expect(tickEnabled(a2, [])).toBe(false);
    expect(tickEnabled(a2, ["a2"])).toBe(true);
  });
});

describe("the words", () => {
  const params = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  it("English and Arabic are paired, carry the same {parameters}, and Arabic is Arabic", () => {
    expect(Object.keys(keysEn).sort()).toEqual(Object.keys(keysAr).sort());
    for (const [k, en] of Object.entries(keysEn)) {
      const ar = keysAr[k];
      expect(params(ar).filter((p) => p !== "n"), k).toEqual(params(en).filter((p) => p !== "n"));
      expect(/[؀-ۿ]/.test(ar), k).toBe(true);
    }
  });
  it("counted messages have all six forms in both languages", () => {
    for (const base of ["okeys.orphan.pausesIn", "okeys.allows.perms", "okeys.allows.other"]) for (const f of ["zero", "one", "two", "few", "many", "other"]) {
      expect(keysEn[`${base}.${f}`], `${base}.${f}`).toBeTruthy();
      expect(keysAr[`${base}.${f}`], `${base}.${f}`).toBeTruthy();
    }
  });
});

describe("orphaned keys", () => {
  const base = "/v1/orgs/o1/orphaned-keys";
  const routes = { [base]: orphans, "/v1/orgs/o1/org-permissions": names };

  it("lists them with the maker, the reason and what each allows as names; paused-in days; Arabic is right-to-left", async () => {
    const el = await render(<QAuthScreens transport={fakeTransport(routes)}><OrgOrphanedKeys orgId="o1" /></QAuthScreens>);
    for (const s of ["Orphaned keys", "Billing sync", "Made by gone@shop.test", "Read the organization", "1 other power", "Appoints Owners", "Setup key", "Appoint and remove owners"]) expect(el.textContent).toContain(s);
    expect(el.textContent).toMatch(/Pauses in \d+ days if nobody adopts it/);
    expect(el.textContent).not.toContain("org.owners.manage");
    expect(el.textContent).not.toContain("org.unknown.future");
    const ar = await render(<QAuthScreens transport={fakeTransport(routes)} locale="ar"><OrgOrphanedKeys orgId="o1" /></QAuthScreens>);
    expect(ar.querySelector('[dir="rtl"]')).not.toBeNull();
    for (const s of ["المفاتيح اليتيمة", "تبنّي", "إلغاء"]) expect(ar.textContent).toContain(s);
  });

  it("adopting asks first, says what it means, then posts", async () => {
    const tr = fakeTransport(routes);
    const el = await render(<QAuthScreens transport={tr}><OrgOrphanedKeys orgId="o1" /></QAuthScreens>);
    await act(async () => buttons(el).filter((b) => b.textContent.trim() === "Adopt")[0].click());
    await wait();
    const d = lastDialog();
    expect(d.textContent).toContain("Adopt Billing sync?");
    expect(d.textContent).toContain("never stronger than its maker");
    await act(async () => buttons(d).filter((b) => b.textContent.trim() === "Adopt").pop().click());
    await wait();
    expect(tr.calls).toContainEqual(["POST", base + "/k1/adopt", {}]);
    expect(el.textContent).toContain("You adopted Billing sync.");
  });

  it("a key that appoints Owners says so, and a stale sign-in becomes 'sign in again', not a code", async () => {
    const tr = fakeTransport(routes, (m, p) => {
      if (p.endsWith("/k2/adopt")) throw new ScreenError(403, "FRESH_SIGN_IN_REQUIRED", "Making a key ... FRESH", undefined);
      return {};
    });
    let signedAgain = 0;
    const el = await render(<QAuthScreens transport={tr} onSignInAgain={() => signedAgain++}><OrgOrphanedKeys orgId="o1" /></QAuthScreens>);
    await act(async () => buttons(el).filter((b) => b.textContent.trim() === "Adopt")[1].click());
    await wait();
    let d = lastDialog();
    expect(d.textContent).toContain("appoints and removes Owners");
    expect(d.textContent).toContain("recent sign-in");
    await act(async () => buttons(d).filter((b) => b.textContent.trim() === "Adopt").pop().click());
    await wait();
    d = lastDialog();
    expect(d.textContent).toContain("Sign in again");
    expect(document.body.textContent).not.toContain("FRESH_SIGN_IN_REQUIRED");
    await act(async () => buttons(d).find((b) => /sign in/i.test(b.textContent)).click());
    expect(signedAgain).toBe(1);
  });

  it("revoking asks first, then posts", async () => {
    const tr = fakeTransport(routes);
    const el = await render(<QAuthScreens transport={tr}><OrgOrphanedKeys orgId="o1" /></QAuthScreens>);
    await act(async () => buttons(el).filter((b) => b.textContent.trim() === "Revoke")[2].click());
    await wait();
    const d = lastDialog();
    expect(d.textContent).toContain("Revoke CI setup?");
    await act(async () => buttons(d).filter((b) => b.textContent.trim() === "Revoke").pop().click());
    await wait();
    expect(tr.calls).toContainEqual(["POST", base + "/k3/revoke", {}]);
  });

  it("someone who is not an Owner gets words, in Arabic too; nothing waiting says so", async () => {
    const refused = new ScreenError(403, "FORBIDDEN", "Only an Owner of the organization, signed in, handles its orphaned keys.");
    const el = await render(<QAuthScreens transport={fakeTransport({ [base]: refused, "/v1/orgs/o1/org-permissions": names })}><OrgOrphanedKeys orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("Only an Owner of this organization");
    const ar = await render(<QAuthScreens locale="ar" transport={fakeTransport({ [base]: refused, "/v1/orgs/o1/org-permissions": names })}><OrgOrphanedKeys orgId="o1" /></QAuthScreens>);
    expect(ar.textContent).toContain("إلا أحد ملّاكها");
    const none = await render(<QAuthScreens transport={fakeTransport({ [base]: [], "/v1/orgs/o1/org-permissions": names })}><OrgOrphanedKeys orgId="o1" /></QAuthScreens>);
    expect(none.textContent).toContain("No keys are waiting for an Owner.");
  });
});

describe("the organization's API keys", () => {
  const base = "/v1/orgs/o1";
  const keys = [
    { id: "a", name: "Made by this app", prefix: "qak_aaa", permissions: ["p1", "p2"], effectivePowers: ["org.read"], expiresAt: "2099-01-01T00:00:00Z", revocableHere: true },
    { id: "b", name: "Made in the Console", prefix: "qak_bbb", permissions: [], effectivePowers: ["org.read", "org.owners.manage"], expiresAt: "2099-01-01T00:00:00Z", revocableHere: false },
    { id: "c", name: "Paused one", prefix: "qak_ccc", permissions: [], effectivePowers: [], pausedAt: "2026-12-01T00:00:00Z", revocableHere: false },
  ];
  const options = {
    permissions: [{ id: "p1", key: "jobs:run", name: "Run jobs", group: "Jobs", apiId: "app1", apiName: "Portal", canGive: true }, { id: "p2", key: "jobs:read", name: "Read jobs", group: "Jobs", apiId: "app1", apiName: "Portal", canGive: true }],
    powers: [{ key: "org.people.invite", name: "Invite people", group: "People", canGive: true }, { key: "org.roles.define", name: "Define roles", group: "Roles", canGive: false }],
    apis: [{ apiId: "app1", apiName: "Portal", maxDays: 365 }], maxDays: 365, neverOk: true,
  };
  const routes = { [`${base}/api-keys`]: keys, [`${base}/org-permissions`]: names, [`${base}/key-options?apps=app1`]: options };

  it("shows each key as what it allows, revoke only where the server allows it", async () => {
    const el = await render(<QAuthScreens transport={fakeTransport(routes)}><OrgApiKeys orgId="o1" appId="app1" /></QAuthScreens>);
    for (const s of ["API keys", "Made by this app", "Read the organization", "2 API permissions", "Appoint and remove owners", "Paused", "Made in the Console or another app: revoke it there."]) expect(el.textContent).toContain(s);
    expect(buttons(el).filter((b) => b.textContent.trim() === "Revoke").length).toBe(1);
    expect(el.textContent).not.toContain("org.owners.manage");
  });

  it("a refused revoke says it in the person's language, not the raw English", async () => {
    const tr = fakeTransport(routes, () => { throw new ScreenError(403, "FORBIDDEN", "This key was made in the qAuth Console or by another app; revoke it there"); });
    const ar = await render(<QAuthScreens locale="ar" transport={tr}><OrgApiKeys orgId="o1" appId="app1" /></QAuthScreens>);
    await act(async () => buttons(ar).find((b) => b.textContent.trim() === "إلغاء").click());
    await wait();
    let d = lastDialog();
    await act(async () => buttons(d).filter((b) => b.textContent.trim() === "إلغاء").pop().click());
    await wait();
    d = lastDialog();
    expect(d.textContent).toContain("لا يمكنك فعل هذا");
    expect(d.textContent).not.toContain("made in the qAuth Console");
  });

  it("makes a key from API permissions: no scopes, no powers unless ticked, an end date, and what 'confirm it's you' asks", async () => {
    const tr = fakeTransport(routes, (m, p, b) => {
      if (p.endsWith("/api-keys") && m === "POST" && !b.password) throw new ScreenError(403, "CONFIRM_NEEDED", "x", { email: "boss@shop.test", password: true, code: false, passkey: false });
      return { secret: "qak_secret_value" };
    });
    const el = await render(<QAuthScreens transport={tr}><OrgApiKeys orgId="o1" appId="app1" /></QAuthScreens>);
    await act(async () => button(el, "New API key").click());
    await wait();
    let d = lastDialog();
    expect(button(d, "Create key").disabled).toBe(true);
    await act(async () => setValue(d.querySelector("input[type=text], input:not([type])"), "Backend"));
    await act(async () => d.querySelectorAll('[role="checkbox"], input[type="checkbox"]')[0].click());
    await act(async () => button(d, "Create key").click());
    await wait();
    d = lastDialog();
    expect(d.textContent).toContain("Current password");
    await act(async () => setValue(d.querySelector('input[type="password"]'), "pw-1"));
    await act(async () => button(d, "Continue").click());
    await wait();
    const post = tr.calls.filter((c) => c[0] === "POST" && c[1] === `${base}/api-keys`).pop()[2];
    expect(post.name).toBe("Backend");
    expect(post.permissions).toEqual(["p1"]);
    expect(post.password).toBe("pw-1");
    expect("scopes" in post || "powers" in post || "fromRole" in post).toBe(false);
    expect(Date.parse(post.expiresAt)).toBeGreaterThan(Date.now());
    expect([...lastDialog().querySelectorAll("input")].some((i) => i.value === "qak_secret_value")).toBe(true);
  });

  it("the new-key form: a section per API with its groups, the organization's own permissions last, the limit from the server, Never", async () => {
    const two = {
      ...options,
      permissions: [...options.permissions, { id: "q1", key: "calls:read", name: "Read calls", group: "Calls", apiId: "app2", apiName: "qPhone", canGive: true }],
      apis: [...options.apis, { apiId: "app2", apiName: "qPhone", maxDays: 365 }],
    };
    const r2 = { ...routes, [`${base}/key-options?apps=app1,app2`]: two };
    const tr = fakeTransport(r2, () => ({ secret: "qak_s" }));
    const el = await render(<QAuthScreens transport={tr}><OrgApiKeys orgId="o1" appIds={["app1", "app2"]} /></QAuthScreens>);
    // one list of keys, loaded once, and one options call for both APIs
    expect(tr.calls.filter((c) => c[1] === `${base}/api-keys`).length).toBe(1);
    expect(tr.calls).toContainEqual(["GET", `${base}/key-options?apps=app1,app2`]);
    expect(tr.calls.filter((c) => c[1].includes("/apps/")).length).toBe(0);
    await act(async () => button(el, "New API key").click());
    await wait();
    let d = lastDialog();
    const legends = [...d.querySelectorAll("legend")].map((l) => l.textContent);
    expect(legends).toEqual(["Portal", "qPhone", "Organization (qAuth)"]);
    for (const s of ["Jobs", "Calls", "People", "Run jobs", "Read calls", "Invite people"]) expect(d.textContent).toContain(s);
    // what the person doesn't hold is shown but can't be ticked
    const roles = [...d.querySelectorAll("label")].find((l) => l.textContent.includes("Define roles"));
    expect(roles.querySelector('[role="checkbox"], input[type="checkbox"]').disabled || roles.querySelector('[role="checkbox"]')?.getAttribute("aria-disabled") === "true" || roles.querySelector('[role="checkbox"]')?.hasAttribute("data-disabled")).toBe(true);
    // the end: only what the server says, with Never
    const ends = d.querySelector('[role="combobox"], select');
    expect(d.textContent).toContain("up to 365 days, or never end");
    await act(async () => setValue(d.querySelector("input[type=text], input:not([type])"), "Both"));
    const box = (text) => [...d.querySelectorAll("label")].find((l) => l.textContent.includes(text)).querySelector('[role="checkbox"], input[type="checkbox"]');
    await act(async () => box("Run jobs").click());
    await act(async () => box("Read calls").click());
    await act(async () => box("Invite people").click());
    expect(ends).not.toBeNull();
    await act(async () => button(d, "Create key").click());
    await wait();
    const post = tr.calls.filter((c) => c[0] === "POST" && c[1] === `${base}/api-keys`).pop()[2];
    expect(post.permissions.sort()).toEqual(["p1", "q1"]);
    expect(post.powers).toEqual(["org.people.invite"]);
    expect(Date.parse(post.expiresAt)).toBeGreaterThan(Date.now());
  });

  it("a lowered limit: only the choices within it, and no Never", async () => {
    const low = { ...options, maxDays: 45, neverOk: false, apis: [{ apiId: "app1", apiName: "Portal", maxDays: 45 }] };
    const el = await render(<QAuthScreens transport={fakeTransport({ ...routes, [`${base}/key-options?apps=app1`]: low })}><OrgApiKeys orgId="o1" appId="app1" /></QAuthScreens>);
    await act(async () => button(el, "New API key").click());
    await wait();
    const d = lastDialog();
    expect(d.textContent).toContain("The longest it may last is 45 days.");
    expect(d.textContent).not.toContain("never end");
    await openSelect(d);
    await wait();
    const text = document.body.textContent;
    expect(text).toContain("45 days");
    expect(text).not.toContain("365 days");
    expect(text).not.toContain("Never");
  });

  it("Never sends noExpiry, no end date", async () => {
    const tr = fakeTransport(routes, () => ({ secret: "qak_s" }));
    const el = await render(<QAuthScreens transport={tr}><OrgApiKeys orgId="o1" appId="app1" /></QAuthScreens>);
    await act(async () => button(el, "New API key").click());
    await wait();
    const d = lastDialog();
    await act(async () => setValue(d.querySelector("input[type=text], input:not([type])"), "Forever"));
    await act(async () => d.querySelectorAll('[role="checkbox"], input[type="checkbox"]')[0].click());
    await openSelect(d);
    await wait();
    const never = [...document.querySelectorAll('[role="option"], option')].find((o) => o.textContent.trim() === "Never");
    expect(never).toBeTruthy();
    await act(async () => never.click());
    await act(async () => button(lastDialog(), "Create key").click());
    await wait();
    const post = tr.calls.filter((c) => c[0] === "POST" && c[1] === `${base}/api-keys`).pop()[2];
    expect(post.noExpiry).toBe(true);
    expect("expiresAt" in post).toBe(false);
  });

  it("Arabic and right-to-left", async () => {
    const el = await render(<QAuthScreens locale="ar" transport={fakeTransport(routes)}><OrgApiKeys orgId="o1" appId="app1" /></QAuthScreens>);
    expect(el.querySelector('[dir="rtl"]')).not.toBeNull();
    for (const s of ["مفاتيح API", "مفتاح API جديد", "صلاحيتا واجهة"]) expect(el.textContent).toContain(s);
  });
});
