import { describe, it, expect, afterEach } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QAuthScreens, RecordAccess, ScreenError, createTransport } from "../dist/index.js";
import { recordAr, recordEn } from "../dist/i18nRecords.js";
import { ORG_FOLD_OVER, arrange, canGive, dayRuns, draftFrom, draftProblem, draftToConditions, draftWithin, emptyDraft, ipInside, isForbidden, isLocked, limitProblems, noOneGiven, readGiving, roleChoices, notNow, originOf, parseRef, recErrorKey, recordPath, refLabel, staysAfter, workingKeys } from "../dist/recordAccessRules.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// Radix (Select, Combobox) in jsdom
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.scrollIntoView ??= () => {};
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

function fakeTransport(routes, onSend, metas) {
  const calls = [];
  const tr = {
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
  // the envelope's meta (an older server sends none: then there is no getWithMeta to call)
  if (metas) tr.getWithMeta = async (p) => ({ data: await tr.get(p), meta: metas[p] });
  return tr;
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
const buttonsOf = (root, text) => buttons(root).filter((b) => b.textContent.trim() === text);
const lastDialog = () => [...document.querySelectorAll('[role="dialog"]')].pop();
const setValue = (input, v) => {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(input, v);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
afterEach(() => { document.body.innerHTML = ""; });
const radios = (d) => [...d.querySelectorAll('[role="radio"][value]')].map((r) => r.getAttribute("value"));
const click = (el) => act(async () => el.click());

async function pick(d, text) {
  const trigger = d.querySelector('[role="combobox"]');
  await act(async () => { trigger.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, ctrlKey: false })); trigger.click(); });
  await wait();
  const item = [...document.querySelectorAll('[role="option"], [cmdk-item]')].find((o) => o.textContent.includes(text));
  expect(item, text).toBeTruthy();
  await click(item);
  await wait();
}


const BASE = "/v1/orgs/o1/records/project/p_1";
const ACCESS = BASE + "/access";
const person = (id, name) => ({ type: "user", id, name });
const row = (o) => ({ inherited: false, on: "project:p_1", ...o });

// a weekday that is never today in this zone, so a schedule on it is "outside its hours" at any moment of the test
function otherDays(tz) {
  const now = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(new Date()).slice(0, 3).toLowerCase();
  return ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].filter((d) => d !== now);
}
const ALL_DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const NOT_NOW = { timeZone: "Asia/Riyadh", windows: [{ days: otherDays("Asia/Riyadh"), from: "08:00", to: "18:00" }] };
const ALWAYS = { timeZone: "Asia/Riyadh", windows: [{ days: ALL_DAYS, from: "00:00", to: "24:00" }] };

const rows = [
  row({ subject: person("u_sara", "Sara Ali"), role: "Builder" }),
  row({ subject: { type: "key", id: "k_bot", name: "Deploy bot" }, role: "Viewer", conditions: { ipRanges: ["203.0.113.0/24"] } }),
  row({ subject: person("u_nour", "Nour Fahad"), role: "Builder", conditions: { validFrom: "2026-12-15T00:00:00Z", validUntil: "2099-12-31T00:00:00Z", schedule: NOT_NOW } }),
  row({ subject: { type: "key", id: "k_fin", name: "Finance agent" }, role: "Builder", conditions: { rule: "attrs.amount < 10000", schedule: ALWAYS } }),
  row({ subject: person("u_yousef", "Yousef Amin"), role: "Viewer", expired: true, conditions: { validUntil: "2026-11-30T00:00:00Z", ipRanges: ["10.0.0.0/8"] } }),
  row({ subject: person("u_omar", "Omar Haddad"), role: "Admin", inherited: true, on: "workspace:ws_1" }),
  row({ subject: person("u_khaled", "Khaled Nasser"), role: "Admin", inherited: true, on: "organization" }),
];
const routes = (r = rows, extra = {}) => ({ [ACCESS]: r, [BASE]: { type: "project", id: "p_1", org: "o1", parent: "workspace:ws_1", chain: ["workspace:ws_1", "organization"] }, ...extra });
const screen = (tr, props = {}, locale = "en") => (
  <QAuthScreens transport={tr} locale={locale}><RecordAccess orgId="o1" record="project:p_1" labels={{ "project:p_1": "Spring launch", "workspace:ws_1": "Marketing" }} {...props} /></QAuthScreens>
);

describe("the rules", () => {
  it("a record ref, where a row comes from, the paths (with ?app= when the app is named)", () => {
    expect(parseRef("project:p_1")).toEqual({ type: "project", id: "p_1" });
    expect(parseRef("nonsense")).toBeNull();
    expect(originOf(row({ subject: person("a") }))).toBe("here");
    expect(originOf(row({ subject: person("a"), inherited: true, on: "workspace:ws_1" }))).toBe("parent");
    expect(originOf(row({ subject: person("a"), inherited: true, on: "organization" }))).toBe("org");
    expect(recordPath("o 1", "project:p_1")).toBe("/v1/orgs/o%201/records/project/p_1");
    expect(recordPath("o1", "project:p_1", "api1", "/access")).toBe(ACCESS + "?app=api1");
    expect(recordPath("o1", "project:p_1", "api1", "/access", { subjectType: "user", subjectId: "u/1", role: "Builder" })).toBe(ACCESS + "?subjectType=user&subjectId=u%2F1&role=Builder&app=api1");
    expect(refLabel("workspace:ws_1", { "workspace:ws_1": "Marketing" })).toBe("Marketing");
    expect(refLabel("workspace:ws_1")).toBe("ws_1");
  });

  it("rows: given here, then a parent, org-wide last; many org-wide rows fold", () => {
    const org = (n) => Array.from({ length: n }, (_, i) => row({ subject: person("o" + i), role: "Admin", inherited: true, on: "organization" }));
    const mixed = [...org(2), rows[5], rows[0]];
    expect(arrange(mixed, false).shown.map((r) => originOf(r))).toEqual(["here", "parent", "org", "org"]);
    expect(arrange(org(ORG_FOLD_OVER), false)).toMatchObject({ hidden: 0, orgCount: ORG_FOLD_OVER });
    const folded = arrange(org(5), false);
    expect(folded.shown.length).toBe(1);
    expect(folded.hidden).toBe(4);
    expect(arrange(org(5), true).hidden).toBe(0);
    expect(arrange(org(5), true).shown.length).toBe(5);
  });

  it("nobody given: org-wide roles don't count; what a person keeps after a take-away", () => {
    expect(noOneGiven([])).toBe(true);
    expect(noOneGiven([rows[6]])).toBe(true);
    expect(noOneGiven([rows[5]])).toBe(false);
    const sara = [rows[0], row({ subject: person("u_sara", "Sara Ali"), role: "Viewer", inherited: true, on: "workspace:ws_1" }), rows[1]];
    expect(staysAfter(sara, sara[0])).toEqual(["Viewer"]);
    expect(staysAfter([rows[0]], rows[0])).toEqual([]);
  });

  it("a schedule is judged on its own time zone's clock: inside, outside, the edges, another zone, a bad zone", () => {
    const sched = { timeZone: "Asia/Riyadh", windows: [{ days: ["sun", "mon", "tue", "wed", "thu"], from: "08:00", to: "18:00" }] };
    // 2026-12-13 is a Sunday; Riyadh is UTC+3
    expect(notNow(sched, new Date("2026-12-13T07:00:00Z"))).toBe(false); // 10:00 Sunday
    expect(notNow(sched, new Date("2026-12-13T05:00:00Z"))).toBe(false); // 08:00 sharp: from is included
    expect(notNow(sched, new Date("2026-12-13T04:59:00Z"))).toBe(true); // 07:59
    expect(notNow(sched, new Date("2026-12-13T15:00:00Z"))).toBe(true); // 18:00 sharp: to is not included
    expect(notNow(sched, new Date("2026-12-11T07:00:00Z"))).toBe(true); // Friday 10:00
    // the same instant is a different day and hour in another zone
    expect(notNow({ ...sched, timeZone: "America/Los_Angeles" }, new Date("2026-12-13T07:00:00Z"))).toBe(true); // Saturday 23:00
    expect(notNow({ ...sched, timeZone: "Not/AZone" }, new Date("2026-12-13T07:00:00Z"))).toBe(false); // can't be told: never claims "Not now"
    expect(notNow(undefined)).toBe(false);
  });

  it("days: three or more in a row are a range", () => {
    expect(dayRuns(["thu", "sun", "mon", "tue", "wed"])).toEqual([{ days: ["sun", "thu"], range: true }]);
    expect(dayRuns(["sun", "mon", "wed"])).toEqual([{ days: ["sun"], range: false }, { days: ["mon"], range: false }, { days: ["wed"], range: false }]);
  });

  it("the form becomes the API's conditions: only what is set, nothing when nothing is", () => {
    expect(draftToConditions(emptyDraft("Asia/Riyadh"))).toBeUndefined();
    const d = { ...emptyDraft("Asia/Riyadh"), from: "2026-12-15T00:00", until: "2026-12-31T23:59", windows: [{ days: ["thu", "sun"], from: "08:00", to: "18:00" }], ips: "203.0.113.0/24, 2001:db8::/32\n10.0.0.1", rule: " attrs.region == 'SA' " };
    expect(draftToConditions(d)).toEqual({
      validFrom: new Date("2026-12-15T00:00").toISOString(),
      validUntil: new Date("2026-12-31T23:59").toISOString(),
      schedule: { timeZone: "Asia/Riyadh", windows: [{ days: ["sun", "thu"], from: "08:00", to: "18:00" }] },
      ipRanges: ["203.0.113.0/24", "2001:db8::/32", "10.0.0.1"],
      rule: "attrs.region == 'SA'",
    });
    expect(Object.keys(draftToConditions({ ...emptyDraft("UTC"), rule: "x" }))).toEqual(["rule"]);
    // a stored grant comes back as the same form; renewing clears the end date that has passed
    const stored = { validUntil: "2026-11-30T10:00:00Z", ipRanges: ["10.0.0.0/8"], schedule: { timeZone: "Asia/Riyadh", windows: [{ days: ["sun"], from: "08:00", to: "09:00" }] } };
    expect(draftToConditions(draftFrom(stored, "UTC"))).toEqual({ ...stored, validUntil: new Date("2026-11-30T10:00:00Z").toISOString().replace(/:00\.000Z$/, ":00.000Z") });
    expect(draftToConditions(draftFrom(stored, "UTC", true))).toEqual({ ipRanges: ["10.0.0.0/8"], schedule: stored.schedule });
  });

  it("the form can be sent only when a subject and a role are chosen and nothing is half-filled", () => {
    const ok = { subjectId: "u1", role: "Builder", draft: emptyDraft("UTC"), busy: false };
    expect(canGive(ok)).toBe(true);
    expect(canGive({ ...ok, subjectId: " " })).toBe(false);
    expect(canGive({ ...ok, role: "" })).toBe(false);
    expect(canGive({ ...ok, busy: true })).toBe(false);
    expect(draftProblem({ ...emptyDraft("UTC"), windows: [{ days: [], from: "08:00", to: "09:00" }] })).toBe("window");
    expect(draftProblem({ ...emptyDraft(""), windows: [{ days: ["sun"], from: "08:00", to: "09:00" }] })).toBe("zone");
    expect(canGive({ ...ok, draft: { ...emptyDraft("UTC"), windows: [{ days: ["sun"], from: "", to: "09:00" }] } })).toBe(false);
  });

  it("only working keys are offered", () => {
    const now = new Date("2026-12-10T00:00:00Z");
    const ks = [{ id: "a" }, { id: "b", revokedAt: "2026-01-01T00:00:00Z" }, { id: "c", pausedAt: "2026-01-01T00:00:00Z" }, { id: "d", expiresAt: "2026-01-01T00:00:00Z" }, { id: "e", expiresAt: "2099-01-01T00:00:00Z" }];
    expect(workingKeys(ks, now).map((k) => k.id)).toEqual(["a", "e"]);
  });

  it("refusals have plain words; a refusal to change at all is told from one about a single role", () => {
    for (const c of ["ESCALATION", "SUBJECT_NOT_MEMBER", "ROLE_NOT_ALLOWED_ON_TYPE", "RECORD_NOT_FOUND", "CONDITION_INVALID", "CONDITIONS_DISABLED"]) expect(recErrorKey(403, c)).toBe("rec.err." + c);
    expect(recErrorKey(403, "FORBIDDEN")).toBe("rec.err.forbidden");
    expect(recErrorKey(401, "X")).toBe("rec.err.signedOut");
    expect(recErrorKey(500, "X")).toBe("rec.err.other");
    expect(recErrorKey(401, "SESSION_ENDED")).toBe("ended.body");
    expect(recErrorKey(403, "TOKEN_NEEDS_CLIENT")).toBe("needsClient.body");
    expect(isForbidden(403, "TOKEN_NEEDS_CLIENT")).toBe(false);
    expect(recErrorKey(undefined, undefined)).toBe("");
    expect(isForbidden(403, "FORBIDDEN")).toBe(true);
    expect(isForbidden(403, "ESCALATION")).toBe(false);
    expect(isForbidden(409, "SUBJECT_NOT_MEMBER")).toBe(false);
  });
});

describe("the words", () => {
  const params = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  it("English and Arabic are paired, carry the same {parameters}, and Arabic is Arabic", () => {
    expect(Object.keys(recordEn).sort()).toEqual(Object.keys(recordAr).sort());
    for (const [k, en] of Object.entries(recordEn)) {
      const ar = recordAr[k];
      expect(params(ar).filter((p) => p !== "n"), k).toEqual(params(en).filter((p) => p !== "n"));
      expect(/[؀-ۿ]/.test(ar), k).toBe(true);
    }
  });
  it("the counted message has all six forms in both languages", () => {
    for (const f of ["zero", "one", "two", "few", "many", "other"]) {
      expect(recordEn[`rec.more.${f}`], f).toBeTruthy();
      expect(recordAr[`rec.more.${f}`], f).toBeTruthy();
    }
  });
});

describe("the access list", () => {
  it("one table: given here, from a parent record and from the organization, each saying where it comes from", async () => {
    const tr = fakeTransport(routes());
    const el = await render(screen(tr));
    for (const s of ["Access to project Spring launch", "In workspace Marketing", "Sara Ali", "Deploy bot", "API key", "Omar Haddad", "Khaled Nasser", "From workspace Marketing", "From the organization", "Change it on workspace Marketing", "An organization role"]) expect(el.textContent, s).toContain(s);
    expect(buttonsOf(el, "Give access").length).toBe(1);
    // order: given here first, the organization last
    const t = el.textContent;
    expect(t.indexOf("Sara Ali")).toBeLessThan(t.indexOf("Omar Haddad"));
    expect(t.indexOf("Omar Haddad")).toBeLessThan(t.indexOf("Khaled Nasser"));
    // five rows given here (Take away), none on rows from elsewhere
    expect(buttonsOf(el, "Take away").length).toBe(5);
    expect(tr.calls).toContainEqual(["GET", ACCESS]);
  });

  it("without labels the ids are shown", async () => {
    const el = await render(<QAuthScreens transport={fakeTransport(routes())}><RecordAccess orgId="o1" record="project:p_1" /></QAuthScreens>);
    expect(el.textContent).toContain("Access to project p_1");
    expect(el.textContent).toContain("From workspace ws_1");
  });

  it("conditions show as labels under the role: dates, schedule, addresses, rule; outside its hours says Not now", async () => {
    const el = await render(screen(fakeTransport(routes())));
    const text = el.textContent;
    expect(text).toContain("Asia/Riyadh");
    expect(text).toContain("203.0.113.0/24");
    expect(text).toContain("Rule: attrs.amount < 10000");
    expect(text).toMatch(/Dec 2026 → 31 Dec 2099|Dec 15, 2026 → Dec 31, 2099|15 Dec 2026 → 31 Dec 2099/);
    // Nour's schedule is on other days only: Not now. The finance agent's covers every hour: no label for it
    expect(text.split("Not now").length - 1).toBe(1);
    const nour = [...el.querySelectorAll("tr")].find((r) => r.textContent.includes("Nour Fahad"));
    expect(nour.textContent).toContain("Not now");
    const finance = [...el.querySelectorAll("tr")].find((r) => r.textContent.includes("Finance agent"));
    expect(finance.textContent).not.toContain("Not now");
    expect(finance.textContent).toContain("00:00–24:00");
  });

  it("an expired grant stays listed, says Expired, offers Renew (not Edit) and Take away", async () => {
    const el = await render(screen(fakeTransport(routes())));
    const yousef = [...el.querySelectorAll("tr")].find((r) => r.textContent.includes("Yousef Amin"));
    expect(yousef.textContent).toContain("Expired");
    expect(yousef.textContent).toContain("2026");
    expect(button(yousef, "Renew")).toBeTruthy();
    expect(button(yousef, "Edit conditions")).toBeUndefined();
    expect(button(yousef, "Take away")).toBeTruthy();
    expect(buttonsOf(el, "Renew").length).toBe(1);
    expect(buttonsOf(el, "Edit conditions").length).toBe(4);
  });

  it("Renew gives the same role again: the same person and role, the new end date, the other conditions kept", async () => {
    const tr = fakeTransport(routes());
    const el = await render(screen(tr));
    await click(button([...el.querySelectorAll("tr")].find((r) => r.textContent.includes("Yousef Amin")), "Renew"));
    await wait();
    const d = lastDialog();
    expect(d.textContent).toContain("Renew Viewer for Yousef Amin");
    const [from, until] = d.querySelectorAll('input[type="datetime-local"]');
    expect(until.value).toBe(""); // the end date that passed is cleared
    await act(async () => setValue(until, "2099-06-30T12:00"));
    await click(button(d, "Renew"));
    await wait();
    const put = tr.calls.filter((c) => c[0] === "PUT");
    expect(put).toEqual([["PUT", ACCESS, { subject: { type: "user", id: "u_yousef" }, role: "Viewer", conditions: { validUntil: new Date("2099-06-30T12:00").toISOString(), ipRanges: ["10.0.0.0/8"] } }]]);
    expect(from.value).toBe("");
    expect(tr.calls.filter((c) => c[0] === "GET" && c[1] === ACCESS).length).toBe(2); // the list is read again: what was stored may differ
  });

  it("Edit conditions sends the same role again with the new conditions (PUT), and a cleared form sends conditions: null", async () => {
    const tr = fakeTransport(routes());
    const el = await render(screen(tr));
    const bot = [...el.querySelectorAll("tr")].find((r) => r.textContent.includes("Deploy bot"));
    await click(button(bot, "Edit conditions"));
    await wait();
    let d = lastDialog();
    const [ips, rule] = d.querySelectorAll("textarea");
    expect(ips.value).toBe("203.0.113.0/24");
    await act(async () => setValue(ips, "198.51.100.0/24\n2001:db8::/32"));
    await act(async () => setValue(rule, "attrs.region == 'SA'"));
    await click(button(d, "Save conditions"));
    await wait();
    expect(tr.calls.find((c) => c[0] === "PUT")).toEqual(["PUT", ACCESS, { subject: { type: "key", id: "k_bot" }, role: "Viewer", conditions: { ipRanges: ["198.51.100.0/24", "2001:db8::/32"], rule: "attrs.region == 'SA'" } }]);
    // empty the form: null removes them (left out, qAuth would keep the old ones)
    await click(button([...el.querySelectorAll("tr")].find((r) => r.textContent.includes("Deploy bot")), "Edit conditions"));
    await wait();
    d = lastDialog();
    await act(async () => setValue(d.querySelectorAll("textarea")[0], ""));
    await click(button(d, "Save conditions"));
    await wait();
    expect(tr.calls.filter((c) => c[0] === "PUT").pop()).toEqual(["PUT", ACCESS, { subject: { type: "key", id: "k_bot" }, role: "Viewer", conditions: null }]);
  });

  it("saving unchanged conditions leaves conditions out, so qAuth keeps them as they are", async () => {
    const tr = fakeTransport(routes());
    const el = await render(screen(tr));
    for (const name of ["Deploy bot", "Nour Fahad", "Sara Ali"]) {
      await click(button([...el.querySelectorAll("tr")].find((r) => r.textContent.includes(name)), "Edit conditions"));
      await wait();
      await click(button(lastDialog(), "Save conditions"));
      await wait();
    }
    const puts = tr.calls.filter((c) => c[0] === "PUT");
    expect(puts.length).toBe(3);
    for (const p of puts) expect(p[2]).not.toHaveProperty("conditions");
  });

  it("the people picker says Loading… while the list loads, and a list that fails (not a refusal) says so and takes an id", async () => {
    const tr = fakeTransport(routes(rows, { "/v1/orgs/o1/members": new Promise(() => {}) }));
    const el = await render(screen(tr));
    await click(button(el, "Give access"));
    await wait();
    const trigger = lastDialog().querySelector('[role="combobox"]');
    await act(async () => { trigger.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })); trigger.click(); });
    await wait();
    expect(document.body.textContent).toContain("Loading…");
    expect(document.body.textContent).not.toContain("Nobody matches.");
    document.body.innerHTML = "";
    const broken = fakeTransport(routes(rows, { "/v1/orgs/o1/members": new ScreenError(500, "INTERNAL", "boom") }));
    const el2 = await render(screen(broken));
    await click(button(el2, "Give access"));
    await wait();
    const d = lastDialog();
    expect(d.textContent).toContain("The list of people and keys couldn't be loaded.");
    expect(d.textContent).not.toContain("isn't available to you here");
    expect(d.querySelector('[role="combobox"]')).toBeNull();
    expect(d.querySelector("input")).toBeTruthy();
  });

  it("the address and rule fields say they are judged only when your backend checks with its organization key, in English and Arabic", async () => {
    for (const [locale, edit, words] of [["en", "Edit conditions", ["only when your backend checks with its organization key", "never trusted"]], ["ar", "تعديل الشروط", ["بمفتاح مؤسسته", "لا يُوثق أبدًا"]]]) {
      document.body.innerHTML = "";
      const el = await render(screen(fakeTransport(routes()), {}, locale));
      await click(buttonsOf(el, edit)[0]);
      await wait();
      const text = lastDialog().textContent;
      for (const w of words) expect(text.split(w).length - 1, locale + ": " + w).toBe(2); // under the addresses and under the rule
    }
  });

  it("conditions switched off on qAuth (409 CONDITIONS_DISABLED) say so in plain words", async () => {
    const tr = fakeTransport(routes(), (m) => { if (m === "PUT") throw new ScreenError(409, "CONDITIONS_DISABLED", "Conditions on record roles are switched off"); });
    const el = await render(screen(tr));
    const bot = [...el.querySelectorAll("tr")].find((r) => r.textContent.includes("Deploy bot"));
    await click(button(bot, "Edit conditions"));
    await wait();
    await click(button(lastDialog(), "Save conditions"));
    await wait();
    expect(lastDialog().textContent).toContain("Conditions are turned off on this qAuth for now.");
    expect(lastDialog().textContent).not.toContain("switched off");
    expect(button(el, "Give access")).toBeTruthy(); // not a reason to lock the screen
  });

  it("an app is named on every call when it is given", async () => {
    const tr = fakeTransport({ [ACCESS + "?app=api1"]: [rows[0]], [BASE + "?app=api1"]: { parent: "organization" } });
    const el = await render(screen(tr, { app: "api1" }));
    await click(button(el, "Take away"));
    await wait();
    await click(buttonsOf(lastDialog(), "Take away").pop());
    await wait();
    expect(tr.calls).toContainEqual(["DELETE", ACCESS + "?subjectType=user&subjectId=u_sara&role=Builder&app=api1", undefined]);
    expect(tr.calls.every((c) => c[1].endsWith("app=api1"))).toBe(true);
  });

  it("Take away asks first, says what the person keeps, then sends DELETE with the subject and role", async () => {
    const withSara = [...rows, row({ subject: person("u_sara", "Sara Ali"), role: "Viewer", inherited: true, on: "workspace:ws_1" })];
    const tr = fakeTransport(routes(withSara));
    const el = await render(screen(tr));
    const sara = [...el.querySelectorAll("tr")].find((r) => r.textContent.includes("Sara Ali") && r.textContent.includes("Builder"));
    await click(button(sara, "Take away"));
    await wait();
    const d = lastDialog();
    expect(d.textContent).toContain("Take Builder from Sara Ali?");
    expect(d.textContent).toContain("Sara Ali keeps Viewer, which comes from elsewhere.");
    expect(tr.calls.some((c) => c[0] === "DELETE")).toBe(false); // nothing is sent before the confirm
    await click(buttonsOf(d, "Take away").pop());
    await wait();
    expect(tr.calls.filter((c) => c[0] === "DELETE")).toEqual([["DELETE", ACCESS + "?subjectType=user&subjectId=u_sara&role=Builder", undefined]]);
    expect(tr.calls.filter((c) => c[0] === "GET" && c[1] === ACCESS).length).toBe(2);
  });

  it("a refused take-away says so in plain words inside the dialog", async () => {
    const tr = fakeTransport(routes([rows[0]]), () => { throw new ScreenError(403, "ESCALATION", "You may not give or take that role"); });
    const el = await render(screen(tr));
    await click(button(el, "Take away"));
    await wait();
    await click(buttonsOf(lastDialog(), "Take away").pop());
    await wait();
    expect(lastDialog().textContent).toContain("You can give or take only roles you hold on this record or above it.");
    expect(button(el, "Give access")).toBeTruthy(); // ESCALATION is about this role, not about the whole screen
  });

  it("many organization-wide rows are folded, with a count and Show", async () => {
    const org = Array.from({ length: 5 }, (_, i) => row({ subject: person("o" + i, "Org Person " + i), role: "Admin", inherited: true, on: "organization" }));
    const el = await render(screen(fakeTransport(routes([rows[0], ...org]))));
    expect(el.textContent).toContain("Org Person 0");
    expect(el.textContent).not.toContain("Org Person 1");
    expect(el.textContent).toContain("+ 4 more from the organization · Show");
    await click(button(el, "+ 4 more from the organization · Show"));
    for (let i = 0; i < 5; i++) expect(el.textContent).toContain("Org Person " + i);
    expect(button(el, "Hide")).toBeTruthy();
  });

  it("nothing given yet: says so (organization-wide roles don't count), with the type's own word", async () => {
    const org = [row({ subject: person("o1", "Org Person"), role: "Admin", inherited: true, on: "organization" })];
    const el = await render(screen(fakeTransport(routes(org))));
    expect(el.textContent).toContain("No one has been given access to this project");
    expect(el.textContent).toContain("Org Person");
    const some = await render(screen(fakeTransport(routes([rows[0]]))));
    expect(some.textContent).not.toContain("No one has been given access");
  });

  it("names and emails only when the server sends them: without, the id and the role", async () => {
    const bare = [
      row({ subject: { type: "user", id: "u_anon1", name: "" }, role: "Builder" }),
      row({ subject: { type: "key", id: "k_anon2", name: "" }, role: "Viewer" }),
      row({ subject: { type: "user", id: "u_anon3" }, role: "Admin", inherited: true, on: "organization" }),
    ];
    const tr = fakeTransport(routes(bare));
    const el = await render(screen(tr));
    for (const s of ["u_anon1", "k_anon2", "u_anon3", "Builder", "Viewer", "Admin"]) expect(el.textContent, s).toContain(s);
    expect(el.textContent).not.toMatch(/@/);
    // no list of people or keys is read to fill names in: not on load, not for anyone
    expect(tr.calls.filter((c) => /members|api-keys|users/.test(c[1]))).toEqual([]);
  });

  it("read-only: no Give access, no Take away, no Edit or Renew, and the line that says why; the rows still show", async () => {
    const el = await render(screen(fakeTransport(routes()), { readOnly: true }));
    expect(el.textContent).toContain("You can see who has access; ask an admin to change it.");
    expect(el.textContent).toContain("Sara Ali");
    expect(button(el, "Give access")).toBeUndefined();
    for (const b of ["Take away", "Edit conditions", "Renew"]) expect(buttonsOf(el, b).length, b).toBe(0);
    const editable = await render(screen(fakeTransport(routes())));
    expect(editable.textContent).not.toContain("ask an admin to change it");
  });

  it("a FORBIDDEN answer to a change turns the screen read-only, in plain words", async () => {
    const tr = fakeTransport(routes([rows[0]]), () => { throw new ScreenError(403, "FORBIDDEN", "Not allowed"); });
    const el = await render(screen(tr));
    await click(button(el, "Take away"));
    await wait();
    await click(buttonsOf(lastDialog(), "Take away").pop());
    await wait();
    expect(lastDialog().textContent).toContain("You can't change who has access here. Ask an admin.");
    await act(async () => lastDialog().querySelector("button[aria-label], button").click()); // close
    await wait();
    expect(el.textContent).toContain("ask an admin to change it");
    expect(button(el, "Give access")).toBeUndefined();
    expect(buttonsOf(el, "Take away").length).toBe(0);
  });

  it("a FORBIDDEN answer to Edit conditions turns the screen read-only too", async () => {
    const tr = fakeTransport(routes([rows[1]]), () => { throw new ScreenError(403, "FORBIDDEN", "Not allowed"); });
    const el = await render(screen(tr));
    await click(button(el, "Edit conditions"));
    await wait();
    await click(button(lastDialog(), "Save conditions"));
    await wait();
    expect(lastDialog().textContent).toContain("You can't change who has access here. Ask an admin.");
    await act(async () => lastDialog().querySelector("button[aria-label]").click());
    await wait();
    expect(el.textContent).toContain("ask an admin to change it");
    expect(buttonsOf(el, "Edit conditions").length).toBe(0);
  });

  it("a list that can't be read says so", async () => {
    const el = await render(screen(fakeTransport({ [ACCESS]: new ScreenError(404, "RECORD_NOT_FOUND", "No such record"), [BASE]: new ScreenError(404, "RECORD_NOT_FOUND", "x") })));
    expect(el.textContent).toContain("The list of who has access couldn't be loaded. No such record");
    expect(el.textContent).not.toContain("No one has been given access");
  });
});

describe("give access", () => {
  const members = [{ id: "u_lina", login: "lina@acme.sa", name: "Lina Saeed" }, { id: "u_hadi", login: "hadi@acme.sa", name: "Hadi Mansour" }];
  const apiKeys = [{ id: "k_ci", name: "CI key", prefix: "qak_ci1" }, { id: "k_old", name: "Old key", prefix: "qak_old", revokedAt: "2026-01-01T00:00:00Z" }];
  const extra = { "/v1/orgs/o1/members": members, "/v1/orgs/o1/api-keys": apiKeys };

  it("reads people and keys only when the dialog opens; gives a role the type takes to a person, with no conditions unless asked", async () => {
    const tr = fakeTransport(routes(rows, extra));
    const el = await render(screen(tr, { roles: ["Admin", "Builder", "Viewer"] }));
    expect(tr.calls.some((c) => c[1].includes("/members"))).toBe(false);
    await click(button(el, "Give access"));
    await wait();
    expect(tr.calls).toContainEqual(["GET", "/v1/orgs/o1/members"]);
    const d = lastDialog();
    expect(d.textContent).toContain("Give access to Spring launch");
    expect(button(d, "Give access").disabled).toBe(true);
    await pick(d, "Lina Saeed");
    await click(d.querySelector('[role="radio"][value="Builder"]'));
    expect(button(d, "Give Builder").disabled).toBe(false);
    await click(button(d, "Give Builder"));
    await wait();
    expect(tr.calls.filter((c) => c[0] === "PUT")).toEqual([["PUT", ACCESS, { subject: { type: "user", id: "u_lina" }, role: "Builder" }]]);
    expect(document.querySelector('[role="dialog"]')).toBeNull(); // closed
    expect(tr.calls.filter((c) => c[0] === "GET" && c[1] === ACCESS).length).toBe(2);
  });

  it("an API key of the organization: only working keys; only the roles the type takes are offered", async () => {
    const tr = fakeTransport(routes(rows, extra));
    const el = await render(screen(tr, { roles: ["Builder", "Viewer"] }));
    await click(button(el, "Give access"));
    await wait();
    const d = lastDialog();
    await click(button(d, "An API key"));
    await wait();
    expect(tr.calls).toContainEqual(["GET", "/v1/orgs/o1/api-keys"]);
    expect(radios(d)).toEqual(["Builder", "Viewer"]);
    const trigger = d.querySelector('[role="combobox"]');
    await act(async () => { trigger.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })); trigger.click(); });
    await wait();
    const options = [...document.querySelectorAll('[role="option"], [cmdk-item]')].map((o) => o.textContent);
    expect(options.some((o) => o.includes("CI key"))).toBe(true);
    expect(options.some((o) => o.includes("Old key"))).toBe(false);
  });

  it("conditions are folded under Add conditions and sent as the API's body, with more than one window", async () => {
    const tr = fakeTransport(routes(rows, extra));
    const el = await render(screen(tr, { roles: ["Builder"] }));
    await click(button(el, "Give access"));
    await wait();
    const d = lastDialog();
    expect(d.querySelector('input[type="datetime-local"]')).toBeNull(); // folded
    await pick(d, "Hadi Mansour");
    await click(d.querySelector('[role="radio"][value="Builder"]'));
    await click(buttons(d).find((b) => b.textContent.startsWith("Add conditions")));
    await wait();
    const [from, until] = d.querySelectorAll('input[type="datetime-local"]');
    await act(async () => setValue(from, "2026-12-15T00:00"));
    await act(async () => setValue(until, "2026-12-31T23:59"));
    await click(button(d, "Add days and hours"));
    await click(button(d, "Add days and hours"));
    const [t1, t2, t3, t4] = d.querySelectorAll('input[type="time"]');
    await act(async () => { setValue(t1, "08:00"); setValue(t2, "12:00"); setValue(t3, "14:00"); setValue(t4, "18:00"); });
    const zoneInput = [...d.querySelectorAll("input")].find((i) => i.value === Intl.DateTimeFormat().resolvedOptions().timeZone);
    await act(async () => setValue(zoneInput, "Asia/Riyadh"));
    await act(async () => setValue(d.querySelectorAll("textarea")[0], "203.0.113.0/24, 2001:db8::/32"));
    await act(async () => setValue(d.querySelectorAll("textarea")[1], "attrs.region == 'SA'"));
    await click(button(d, "Give Builder"));
    await wait();
    expect(tr.calls.find((c) => c[0] === "PUT")).toEqual(["PUT", ACCESS, {
      subject: { type: "user", id: "u_hadi" },
      role: "Builder",
      conditions: {
        validFrom: new Date("2026-12-15T00:00").toISOString(),
        validUntil: new Date("2026-12-31T23:59").toISOString(),
        schedule: { timeZone: "Asia/Riyadh", windows: [{ days: ["sun", "mon", "tue", "wed", "thu"], from: "08:00", to: "12:00" }, { days: ["sun", "mon", "tue", "wed", "thu"], from: "14:00", to: "18:00" }] },
        ipRanges: ["203.0.113.0/24", "2001:db8::/32"],
        rule: "attrs.region == 'SA'",
      },
    }]);
  });

  it("someone who can't list people types the id; without a role list the role is typed", async () => {
    const tr = fakeTransport(routes(rows, { "/v1/orgs/o1/members": new ScreenError(403, "FORBIDDEN", "no") }));
    const el = await render(screen(tr, { roles: undefined }));
    await click(button(el, "Give access"));
    await wait();
    const d = lastDialog();
    expect(d.textContent).toContain("The list of people and keys isn't available to you here: enter the id.");
    expect(d.querySelector('[role="combobox"]')).toBeNull();
    // no roles prop and no app: the roles already on the record are offered
    expect(radios(d).sort()).toEqual(["Admin", "Builder", "Viewer"]);
    const id = d.querySelector("input");
    await act(async () => setValue(id, "u_typed"));
    await click(d.querySelector('[role="radio"][value="Viewer"]'));
    await click(button(d, "Give Viewer"));
    await wait();
    expect(tr.calls.find((c) => c[0] === "PUT")).toEqual(["PUT", ACCESS, { subject: { type: "user", id: "u_typed" }, role: "Viewer" }]);
  });

  it("with an app and no role list, the app's roles are the choice", async () => {
    const tr = fakeTransport({ [ACCESS + "?app=api1"]: [], [BASE + "?app=api1"]: {}, "/v1/orgs/o1/members": members, "/v1/orgs/o1/apps/api1/roles": [{ id: "r1", name: "Owner" }, { id: "r2", name: "Builder" }] });
    const el = await render(screen(tr, { app: "api1" }));
    await click(button(el, "Give access"));
    await wait();
    expect(radios(lastDialog())).toEqual(["Owner", "Builder"]);
  });

  const refuse = (code, message, status = 409) => fakeTransport(routes(rows, extra), (m) => { if (m === "PUT") throw new ScreenError(status, code, message); return {}; });
  async function giveWith(tr, props = {}) {
    const el = await render(screen(tr, { roles: ["Builder", "Owner"], ...props }));
    await click(button(el, "Give access"));
    await wait();
    const d = lastDialog();
    await pick(d, "Lina Saeed");
    await click(d.querySelector('[role="radio"][value="Owner"]'));
    await click(button(d, "Give Owner"));
    await wait();
    return { el, d: lastDialog() };
  }

  it("a refusal is said in plain words inside the dialog, which stays open", async () => {
    const cases = [
      ["ESCALATION", "You may not give that role", 403, "You can give or take only roles you hold on this record or above it."],
      ["SUBJECT_NOT_MEMBER", "not a member", 409, "This person or key isn't part of this organization, so they can't get access to its records."],
      ["ROLE_NOT_ALLOWED_ON_TYPE", "\"Owner\" can't be given on a project. A project takes: Admin, Builder, Viewer.", 409, "Owner can't be given on a project. Pick one of the roles a project takes."],
      ["RECORD_NOT_FOUND", "No such record", 404, "This project isn't known to qAuth yet. The app registers it first."],
    ];
    for (const [code, msg, status, words] of cases) {
      const { d } = await giveWith(refuse(code, msg, status));
      expect(d.textContent, code).toContain(words);
      expect(d.textContent, code).not.toContain(code);
      expect(button(d, "Give Owner"), code).toBeTruthy(); // still open, can be fixed and sent again
      document.body.innerHTML = "";
    }
  });

  it("CONDITION_INVALID shows the server's message; in Arabic the sentence is Arabic around it", async () => {
    const msg = "The rule doesn't read: attrs.amount < needs a value after <.";
    const { d } = await giveWith(refuse("CONDITION_INVALID", msg, 422));
    expect(d.textContent).toContain("The conditions don't hold together: " + msg);
    document.body.innerHTML = "";
    const el = await render(screen(refuse("CONDITION_INVALID", msg, 422), { roles: ["Builder"] }, "ar"));
    await click(button(el, "منح صلاحية"));
    await wait();
    const ar = lastDialog();
    await pick(ar, "Lina Saeed");
    await click(ar.querySelector('[role="radio"][value="Builder"]'));
    await click(button(ar, "منح Builder"));
    await wait();
    expect(lastDialog().textContent).toContain("الشروط لا تتوافق معًا: " + msg);
  });

  it("a FORBIDDEN answer in the dialog turns the screen read-only when it is closed", async () => {
    const { el, d } = await giveWith(refuse("FORBIDDEN", "no", 403));
    expect(d.textContent).toContain("You can't change who has access here. Ask an admin.");
    await act(async () => d.querySelector("button[aria-label], button").click());
    await wait();
    expect(el.textContent).toContain("ask an admin to change it");
    expect(button(el, "Give access")).toBeUndefined();
  });
});

describe("Arabic", () => {
  it("is right-to-left, every label Arabic, the app's own words (roles, ids, the type) as they are", async () => {
    const el = await render(screen(fakeTransport(routes()), {}, "ar"));
    expect(el.querySelector('[dir="rtl"]')).not.toBeNull();
    for (const s of ["الوصول إلى project Spring launch", "ضمن workspace Marketing", "منح صلاحية", "مَن", "الدور", "المصدر", "ممنوح هنا", "من workspace Marketing", "من المؤسسة", "دور على مستوى المؤسسة", "منتهية", "تجديد", "تعديل الشروط", "سحب", "ليس الآن", "بشرط: attrs.amount < 10000"]) expect(el.textContent, s).toContain(s);
    expect(el.textContent).toContain("Builder");
    expect(el.textContent).not.toContain("Given here");
    const none = await render(screen(fakeTransport(routes([])), {}, "ar"));
    expect(none.textContent).toContain("لم يُمنح أحد صلاحية على هذا project");
    const ro = await render(screen(fakeTransport(routes()), { readOnly: true }, "ar"));
    expect(ro.textContent).toContain("يمكنك رؤية من لديه صلاحية؛ اطلب من المسؤول تغييرها.");
  });

  it("a take-away asks in Arabic and sends the same DELETE", async () => {
    const tr = fakeTransport(routes([rows[0]]));
    const el = await render(screen(tr, {}, "ar"));
    await click(button(el, "سحب"));
    await wait();
    expect(lastDialog().textContent).toContain("هل تسحب دور Builder من Sara Ali؟");
    await click(buttonsOf(lastDialog(), "سحب").pop());
    await wait();
    expect(tr.calls.filter((c) => c[0] === "DELETE")).toEqual([["DELETE", ACCESS + "?subjectType=user&subjectId=u_sara&role=Builder", undefined]]);
  });
});

describe("what the caller may give (meta.giving)", () => {
  const members = [{ id: "u_lina", login: "lina@acme.sa", name: "Lina Saeed" }];
  const within = { validUntil: "2099-12-31T20:59:00Z", schedule: { timeZone: "Asia/Riyadh", windows: [{ days: ["sun", "mon", "tue", "wed", "thu"], from: "08:00", to: "18:00" }] }, ipRanges: ["203.0.113.0/24"], rule: "attrs.region == 'SA'" };
  const giving = { roles: ["Admin", "Builder", "Viewer"], mayGive: [{ role: "Builder", within }, { role: "Viewer" }], canGive: true };
  const setup = (g = giving, r = rows) => fakeTransport(routes(r, { "/v1/orgs/o1/members": members }), undefined, { [ACCESS]: g === undefined ? undefined : { giving: g } });
  async function open(tr, props = {}, locale = "en") {
    const el = await render(screen(tr, props, locale));
    await click(buttons(el).find((b) => b.textContent.trim() === "Give access" || b.textContent.trim() === "منح صلاحية"));
    await wait();
    return { el, d: lastDialog() };
  }
  const radio = (d, v) => d.querySelector(`[role="radio"][value="${v}"]`);

  it("the rules: roles the caller may not give, the screen locks, the meta is read only when whole", () => {
    expect(readGiving(undefined)).toBeUndefined();
    expect(readGiving({})).toBeUndefined();
    expect(readGiving({ giving: { roles: [] } })).toBeUndefined();
    expect(readGiving({ giving })).toEqual(giving);
    expect(roleChoices(giving, undefined, [])).toEqual([{ role: "Admin", allowed: false }, { role: "Builder", allowed: true, within }, { role: "Viewer", allowed: true }]);
    expect(roleChoices(giving, ["Viewer", "Auditor"], []).map((c) => [c.role, c.allowed])).toEqual([["Viewer", true], ["Auditor", false]]);
    // qAuth lists one entry per grant that allows giving: a free one wins over limits, else the first limits
    const other = { validUntil: "2027-06-01T00:00:00Z" };
    const many = { roles: ["Builder", "Viewer"], mayGive: [{ role: "Builder", within }, { role: "Builder", within: other }, { role: "Viewer", within }, { role: "Viewer" }], canGive: true };
    expect(roleChoices(many, undefined, [])).toEqual([{ role: "Builder", allowed: true, within }, { role: "Viewer", allowed: true }]);
    expect(roleChoices(undefined, undefined, ["A", "B", "A"])).toEqual([{ role: "A", allowed: true }, { role: "B", allowed: true }]);
    expect(isLocked(false, false, undefined)).toBe(false);
    expect(isLocked(false, false, giving)).toBe(false);
    expect(isLocked(false, false, { ...giving, canGive: false })).toBe(true);
    expect(isLocked(true, false, giving)).toBe(true);
    expect(isLocked(false, true, undefined)).toBe(true);
  });

  it("the rules: only narrowing is inside the giver's limits", () => {
    const z = "Asia/Riyadh";
    const ok = draftWithin(within, "UTC");
    expect(ok.timeZone).toBe(z);
    expect(ok.rule).toBe(""); // qAuth adds the giver's rule; it is never copied into the form
    expect(limitProblems(ok, within)).toEqual([]);
    expect(limitProblems(emptyDraft(z), undefined)).toEqual([]);
    expect(limitProblems({ ...ok, until: "" }, within)).toEqual(["until"]);
    expect(limitProblems({ ...ok, until: "2100-01-02T00:00" }, within)).toEqual(["until"]);
    expect(limitProblems({ ...ok, until: "2099-06-01T00:00" }, within)).toEqual([]);
    expect(limitProblems({ ...ok, from: "2020-01-01T00:00" }, { ...within, validFrom: "2026-12-15T00:00:00Z" })).toEqual(["from"]);
    expect(limitProblems({ ...ok, windows: [{ days: ["sun", "fri"], from: "09:00", to: "17:00" }] }, within)).toEqual(["schedule"]);
    expect(limitProblems({ ...ok, windows: [{ days: ["sun"], from: "07:00", to: "17:00" }] }, within)).toEqual(["schedule"]);
    expect(limitProblems({ ...ok, windows: [{ days: ["sun"], from: "09:00", to: "18:00" }] }, within)).toEqual([]);
    expect(limitProblems({ ...ok, windows: [] }, within)).toEqual(["schedule"]);
    expect(limitProblems({ ...ok, timeZone: "UTC" }, within)).toEqual(["zone"]);
    expect(limitProblems({ ...ok, ips: "" }, within)).toEqual(["ips"]);
    expect(limitProblems({ ...ok, ips: "198.51.100.0/24" }, within)).toEqual(["ips"]);
    expect(limitProblems({ ...ok, ips: "203.0.113.0/25, 203.0.113.7" }, within)).toEqual([]);
    expect(ipInside("203.0.113.0/24", "203.0.113.0/25")).toBe(false);
    expect(ipInside("2001:db8:1::/48", "2001:db8::/32")).toBe(true);
    expect(ipInside("2001:db9::/32", "2001:db8::/32")).toBe(false);
    expect(ipInside("203.0.113.0/24", "2001:db8::/32")).toBe(false);
    expect(ipInside("nonsense", "10.0.0.0/8")).toBe(false);
  });

  it("a role the caller may not give is greyed and disabled, with the reason, in English and Arabic", async () => {
    const { d } = await open(setup());
    expect(radios(d)).toEqual(["Admin", "Builder", "Viewer"]);
    expect(radio(d, "Admin").disabled || radio(d, "Admin").getAttribute("aria-disabled") === "true" || radio(d, "Admin").hasAttribute("data-disabled")).toBe(true);
    expect(radio(d, "Builder").hasAttribute("data-disabled")).toBe(false);
    expect(d.textContent).toContain("You don't hold Admin here, so you can't give it.");
    expect(d.textContent).not.toContain("You don't hold Builder here");
    document.body.innerHTML = "";
    const ar = await open(setup(), {}, "ar");
    expect(ar.d.textContent).toContain("لا تملك دور Admin هنا، لذا لا يمكنك منحه.");
  });

  it("each greyed role is described by its reason (aria-describedby)", async () => {
    const { d } = await open(setup());
    const id = radio(d, "Admin").getAttribute("aria-describedby");
    expect(id).toBeTruthy();
    expect(document.getElementById(id).textContent).toBe("You don't hold Admin here, so you can't give it.");
    expect(radio(d, "Viewer").getAttribute("aria-describedby")).toBeNull();
  });

  it("Edit and Renew show only on roles the viewer may give; Take away stays", async () => {
    const admin = row({ subject: person("u_dina", "Dina Saleh"), role: "Admin", conditions: { ipRanges: ["10.0.0.0/8"] } });
    const oldAdmin = row({ subject: person("u_hadi", "Hadi Saleh"), role: "Admin", expired: true, conditions: { validUntil: "2026-11-30T00:00:00Z" } });
    const viewer = row({ subject: person("u_a", "A Person"), role: "Viewer" });
    const el = await render(screen(setup(giving, [admin, oldAdmin, viewer])));
    const tr = (name) => [...el.querySelectorAll("tr")].find((r) => r.textContent.includes(name));
    expect(button(tr("Dina"), "Edit conditions")).toBeUndefined();
    expect(button(tr("Hadi"), "Renew")).toBeUndefined();
    expect(button(tr("Dina"), "Take away")).toBeTruthy();
    expect(button(tr("A Person"), "Edit conditions")).toBeTruthy();
  });

  it("someone holding the role only under conditions can't remove every condition: Save stays disabled and nothing is sent", async () => {
    const mine = row({ subject: person("u_nour", "Nour Fahad"), role: "Builder", conditions: { validUntil: "2099-06-01T00:00:00Z", schedule: within.schedule, ipRanges: ["203.0.113.0/25"] } });
    const tr = setup(giving, [mine]);
    const el = await render(screen(tr));
    await click(button(el, "Edit conditions"));
    await wait();
    const d = lastDialog();
    await act(async () => setValue(d.querySelectorAll('input[type="datetime-local"]')[1], ""));
    await act(async () => setValue(d.querySelectorAll("textarea")[0], ""));
    expect(button(d, "Remove").disabled).toBe(true); // their only window can't go
    expect(button(d, "Save conditions").disabled).toBe(true);
    await click(button(d, "Save conditions"));
    await wait();
    expect(tr.calls.some((c) => c[0] === "PUT")).toBe(false);
  });

  it("a role held only under conditions says so, and starts as the giver's own limits, folded open", async () => {
    const { d } = await open(setup());
    await pick(d, "Lina Saeed");
    expect(d.querySelector('input[type="datetime-local"]')).toBeNull();
    await click(radio(d, "Builder"));
    expect(d.textContent).toContain("You hold Builder here only under these conditions:");
    expect(d.textContent).toContain("Asia/Riyadh");
    expect(d.textContent).toContain("You can give it within these limits or narrower.");
    expect(d.textContent).toContain("At most yours");
    expect(d.textContent).toContain("qAuth adds your own rule to the new one: attrs.region == 'SA'");
    const [, until] = d.querySelectorAll('input[type="datetime-local"]'); // open without a click
    expect(until.value).not.toBe("");
    expect([...d.querySelectorAll('input[type="time"]')].map((i) => i.value)).toEqual(["08:00", "18:00"]);
    expect(d.querySelector("textarea").value).toBe("203.0.113.0/24");
    expect(d.querySelectorAll("textarea")[1].value).toBe(""); // their rule is shown, not copied
    // a role without limits: no notice, an empty form
    await click(radio(d, "Viewer"));
    expect(d.textContent).not.toContain("You hold Viewer here only");
    expect(d.querySelector('input[type="datetime-local"]')).toBeNull();
  });

  it("the form only narrows: later, wider, other days, other hours, other ranges are refused before sending; narrower is sent", async () => {
    const tr = setup();
    const { d } = await open(tr);
    await pick(d, "Lina Saeed");
    await click(radio(d, "Builder"));
    const give = () => button(d, "Give Builder");
    expect(give().disabled).toBe(false); // their own limits are allowed as they are
    const [, until] = d.querySelectorAll('input[type="datetime-local"]');
    const before = until.value;
    expect(before.startsWith("2099-12-3")).toBe(true);
    await act(async () => setValue(until, "2100-02-01T00:00"));
    expect(give().disabled).toBe(true);
    expect(d.textContent).toContain("Until is needed, and can't be later than your own end.");
    await act(async () => setValue(until, ""));
    expect(give().disabled).toBe(true);
    await act(async () => setValue(until, "2099-06-01T12:00"));
    expect(give().disabled).toBe(false);
    const [from, to] = d.querySelectorAll('input[type="time"]');
    await act(async () => setValue(from, "07:00"));
    expect(give().disabled).toBe(true);
    expect(d.textContent).toContain("Days and hours must stay inside yours.");
    await act(async () => setValue(from, "09:00"));
    await act(async () => setValue(to, "17:00"));
    expect(give().disabled).toBe(false);
    const fri = buttons(d).find((b) => b.textContent.trim() === "Fri");
    expect(fri.disabled).toBe(true); // a day they don't have can't be picked
    const zone = [...d.querySelectorAll("input")].find((i) => i.value === "Asia/Riyadh");
    expect(zone.readOnly).toBe(true);
    const ips = d.querySelector("textarea");
    await act(async () => setValue(ips, "198.51.100.0/24"));
    expect(give().disabled).toBe(true);
    expect(d.textContent).toContain("Address ranges must stay inside yours.");
    await act(async () => setValue(ips, "203.0.113.0/25"));
    expect(give().disabled).toBe(false);
    await click(give());
    await wait();
    expect(tr.calls.find((c) => c[0] === "PUT")).toEqual(["PUT", ACCESS, {
      subject: { type: "user", id: "u_lina" },
      role: "Builder",
      conditions: { validUntil: new Date("2099-06-01T12:00").toISOString(), schedule: { timeZone: "Asia/Riyadh", windows: [{ days: ["sun", "mon", "tue", "wed", "thu"], from: "09:00", to: "17:00" }] }, ipRanges: ["203.0.113.0/25"] },
    }]);
  });

  it("Edit conditions and Renew respect the same limits", async () => {
    const mine = row({ subject: person("u_nour", "Nour Fahad"), role: "Builder", conditions: { validUntil: "2099-06-01T00:00:00Z", schedule: within.schedule, ipRanges: ["203.0.113.0/25"] } });
    const gone = row({ subject: person("u_yousef", "Yousef Amin"), role: "Builder", expired: true, conditions: { validUntil: "2026-11-30T00:00:00Z", schedule: within.schedule, ipRanges: ["203.0.113.0/25"] } });
    const tr = setup(giving, [mine, gone]);
    const el = await render(screen(tr));
    await click(button([...el.querySelectorAll("tr")].find((r) => r.textContent.includes("Nour")), "Edit conditions"));
    await wait();
    let d = lastDialog();
    expect(d.textContent).toContain("You hold Builder here only under these conditions:");
    const [, until] = d.querySelectorAll('input[type="datetime-local"]');
    expect(until.max).not.toBe("");
    await act(async () => setValue(until, "2100-06-01T00:00"));
    expect(button(d, "Save conditions").disabled).toBe(true);
    await act(async () => setValue(until, "2099-07-01T00:00"));
    expect(button(d, "Save conditions").disabled).toBe(false);
    document.body.innerHTML = "";
    const el2 = await render(screen(tr));
    await click(button([...el2.querySelectorAll("tr")].find((r) => r.textContent.includes("Yousef")), "Renew"));
    await wait();
    d = lastDialog();
    expect(d.textContent).toContain("You hold Builder here only under these conditions:");
    expect(button(d, "Renew").disabled).toBe(true); // the end date was cleared, and theirs asks for one
    await act(async () => setValue(d.querySelectorAll('input[type="datetime-local"]')[1], "2099-03-01T00:00"));
    expect(button(d, "Renew").disabled).toBe(false);
    await click(button(d, "Renew"));
    await wait();
    expect(tr.calls.find((c) => c[0] === "PUT")[2]).toMatchObject({ subject: { type: "user", id: "u_yousef" }, role: "Builder", conditions: { validUntil: new Date("2099-03-01T00:00").toISOString() } });
    // a role without limits has no notice in Edit conditions
    document.body.innerHTML = "";
    const free = await render(screen(setup(giving, [row({ subject: person("u_a", "A"), role: "Viewer", conditions: { rule: "x" } })])));
    await click(button(free, "Edit conditions"));
    await wait();
    expect(lastDialog().textContent).not.toContain("only under these conditions");
  });

  it("canGive false: read-only, with the line, and no Give access, Take away, Edit or Renew", async () => {
    const el = await render(screen(setup({ ...giving, mayGive: [], canGive: false })));
    expect(el.textContent).toContain("You can see who has access; ask an admin to change it.");
    expect(el.textContent).toContain("Sara Ali");
    expect(button(el, "Give access")).toBeUndefined();
    for (const b of ["Take away", "Edit conditions", "Renew"]) expect(buttonsOf(el, b).length, b).toBe(0);
    const yes = await render(screen(setup()));
    expect(yes.textContent).not.toContain("ask an admin to change it");
    expect(button(yes, "Give access")).toBeTruthy();
    expect(buttonsOf(yes, "Take away").length).toBe(5);
  });

  it("the app's props override: roles replaces the list shown, readOnly forces read-only", async () => {
    const { d } = await open(setup(), { roles: ["Viewer", "Auditor"] });
    expect(radios(d)).toEqual(["Viewer", "Auditor"]);
    expect(radio(d, "Auditor").hasAttribute("data-disabled")).toBe(true); // not one the caller may give
    expect(radio(d, "Viewer").hasAttribute("data-disabled")).toBe(false);
    document.body.innerHTML = "";
    const el = await render(screen(setup(), { readOnly: true }));
    expect(el.textContent).toContain("ask an admin to change it");
    expect(button(el, "Give access")).toBeUndefined();
  });

  it("an older server (no meta.giving): today's behaviour, every role offered, nothing greyed, nothing locked", async () => {
    const tr = fakeTransport(routes(rows, { "/v1/orgs/o1/members": members }), undefined, { [ACCESS]: {} });
    const { el, d } = await open(tr, { roles: ["Admin", "Builder"] });
    expect(radios(d)).toEqual(["Admin", "Builder"]);
    expect(radios(d).every((v) => !radio(d, v).hasAttribute("data-disabled"))).toBe(true);
    expect(d.textContent).not.toContain("so you can't give it");
    expect(el.textContent).not.toContain("ask an admin to change it");
  });

  it("through the real transport, meta.giving comes from the envelope", async () => {
    const f = async (url) => {
      const u = String(url);
      const body = u.includes("/access") ? { success: true, data: rows, meta: { giving: { ...giving, mayGive: [], canGive: false } } } : { success: true, data: { parent: "organization" } };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    };
    const el = await render(<QAuthScreens transport={createTransport("/qauth", f)}><RecordAccess orgId="o1" record="project:p_1" /></QAuthScreens>);
    expect(el.textContent).toContain("ask an admin to change it");
    expect(createTransport("/qauth", f).getWithMeta).toBeTypeOf("function");
  });
});
