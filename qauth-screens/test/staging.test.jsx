import { describe, it, expect, afterEach } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QAuthScreens, MyAccount, MyDevices, RecentActivity, IdleWarning, ScreenError, signedOutByYou } from "../dist/index.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const wait = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
let mounted = [];
async function render(ui) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(ui); });
  await wait();
  mounted.push({ unmount: () => act(async () => { root.unmount(); el.remove(); }) });
  return { el };
}
afterEach(async () => { for (const m of mounted) await m.unmount(); mounted = []; document.body.innerHTML = ""; delete window.matchMedia; });
const button = (text) => [...document.body.querySelectorAll("button")].find((b) => b.textContent === text);
const click = async (b) => { expect(b).toBeTruthy(); await act(async () => { b.click(); }); await wait(); };
const at = "2026-12-01T10:00:00Z";

const row = async (event, locale = "en") => {
  const { el } = await render(<QAuthScreens locale={locale} transport={{ get: async () => [{ id: 1, at, ...event }], send: async () => ({}) }}><RecentActivity /></QAuthScreens>);
  return el.querySelector("tbody tr td:nth-child(2)").textContent;
};

// whatever was tried against the account is named, with what became of it
describe("0.32.4: what was tried is always named, and \"Refused\" only where something was refused (EXA-2621)", () => {
  const STEP = "Not done: second step needed", CODE = "Not done: code needed";
  it.each([
    [{ type: "accounts.second_steps.reset_unnotified", result: "failed" }, "Second steps reset without telling the person first"],
    [{ type: "accounts.second_steps.reenrol_unchecked", result: "failed" }, "Email check skipped after a reset"],
    [{ type: "me.passkeys.removed", result: "refused", reason: "STEP_NEEDED" }, "Passkey removed" + STEP],
    [{ type: "me.authenticator.removed", result: "refused", reason: "STEP_NEEDED" }, "Authenticator app removed" + STEP],
    [{ type: "me.recovery-codes", result: "refused", reason: "STEP_NEEDED" }, "New recovery codes" + STEP],
    [{ type: "me.password.updated", result: "refused", reason: "CODE_NEEDED" }, "Password changed" + CODE],
    [{ type: "me.authenticator.created", result: "refused", reason: "EMAIL_CHECK_NEEDED" }, "Authenticator app setup started" + CODE],
    [{ type: "me.passkeys.removed", result: "refused", reason: "FORBIDDEN" }, "Passkey removedRefused"],
    [{ type: "accounts.second_steps.reset_burst", result: "refused" }, "Many second-step resets by one personRefused"],
    [{ type: "me.passkeys.removed", result: "failed", reason: "HTTP_500" }, "Passkey removedDid not work"],
  ])("%o", async (event, text) => {
    expect(await row(event)).toBe(text);
  });
  it("in Arabic", async () => {
    expect(await row({ type: "me.passkeys.removed", result: "refused", reason: "STEP_NEEDED" }, "ar")).toBe("إزالة مفتاح مرورلم يتم: تلزم الخطوة الثانية");
    expect(await row({ type: "me.password.updated", result: "refused", reason: "CODE_NEEDED" }, "ar")).toBe("تغيير كلمة المرورلم يتم: يلزم رمز");
    expect(await row({ type: "me.passkeys.removed", result: "failed" }, "ar")).toContain("لم ينجح");
  });
});

// a watcher whose session ends when `end` is called
function watching() {
  let over = null;
  const state = () => ({ sessionId: "s1", idleMinutes: 30, maxMinutes: 0, idleSecondsLeft: 1800, maxSecondsLeft: -1, ...(over ? { ended: over } : {}) });
  const session = { id: "s2", createdAt: at, lastUsed: at, device: "Test Mac" };
  return {
    end: () => { over = "signed_out"; },
    get: async (p) => {
      if (p.endsWith("/state")) return state();
      if (p === "/v1/me/security") return { email: "s@acme.test", hasPassword: true, companyManaged: false, authenticator: false, recoveryCodes: 0, passkeys: [], offered: {} };
      if (p === "/v1/me/sessions") return [session];
      if (p.startsWith("/v1/me/devices")) return { devices: [{ id: "d1", name: "This Mac", type: "computer", appName: "A", place: "", lastActiveAt: at, current: true }], apps: [] };
      return [];
    },
    send: async function () { over = "signed_out"; return {}; },
  };
}
const look = async () => { await act(async () => { document.dispatchEvent(new Event("visibilitychange")); }); await wait(50); };
const app = (tr, locale = "en") => (
  <QAuthScreens transport={tr} locale={locale}>
    <IdleWarning sessionId="s1" onEnded={() => {}} onSignOut={() => {}} onSignIn={() => {}} returnAfterSeconds={0} />
    <MyAccount tokens={false} activity={false} />
    <MyDevices />
  </QAuthScreens>
);

describe("0.32.4: after the person's own sign-out the window says so (EXA-2621)", () => {
  it("Sign out everywhere", async () => {
    const tr = watching();
    await render(app(tr));
    await click(button("Sign out everywhere"));
    await look();
    expect(document.body.textContent).toContain("You signed out everywhere.");
    expect(document.body.textContent).not.toContain("another device");
    expect(signedOutByYou()).toBe("everywhere");
  });
  it("in Arabic", async () => {
    const tr = watching();
    await render(app(tr, "ar"));
    await click(button("تسجيل الخروج من كل مكان"));
    await look();
    expect(document.body.textContent).toContain("سجّلت الخروج من كل الأجهزة.");
  });
  it("Sign out on this device's own row", async () => {
    const tr = watching();
    await render(app(tr));
    await click([...document.querySelectorAll("button")].filter((b) => b.textContent === "Sign out").pop());
    await look();
    expect(document.body.textContent).toContain("You signed out.");
    expect(document.body.textContent).not.toContain("another device");
  });
  it("a sign-out that did not happen is not the person's: the next end is from elsewhere", async () => {
    const tr = watching();
    tr.send = async () => { throw new ScreenError(500, "INTERNAL_ERROR", "no"); };
    await render(app(tr));
    await click(button("Sign out everywhere"));
    tr.end();
    await look();
    expect(document.body.textContent).toContain("You were signed out from another device.");
  });
});

describe("0.32.4: rows do not stay behind a signed-out window (EXA-2621)", () => {
  it("devices go on a 401", async () => {
    let over = false;
    const tr = watching();
    const get = tr.get;
    tr.get = async (p) => { if (over) throw new ScreenError(401, "UNAUTHORIZED", "x"); return get(p); };
    tr.send = async () => { over = true; return {}; };
    const { el } = await render(<QAuthScreens transport={tr}><MyDevices /></QAuthScreens>);
    expect(el.textContent).toContain("This Mac");
    await click([...el.querySelectorAll("button")].find((b) => b.textContent === "Sign out"));
    expect(el.textContent).not.toContain("This Mac");
  });
});

describe("0.32.4: on a phone \"Sign out\" is reachable without scrolling sideways (EXA-2621)", () => {
  for (const narrow of [true, false]) {
    it(narrow ? "narrow: the button sits under the device's name" : "wide: as before", async () => {
      window.matchMedia = (q) => ({ matches: narrow && q === "(max-width: 480px)", addEventListener() {}, removeEventListener() {} });
      const { el } = await render(<QAuthScreens transport={watching()}><MyAccount tokens={false} activity={false} /></QAuthScreens>);
      const cells = [...el.querySelector("table tbody tr").querySelectorAll("td")];
      expect(cells.length).toBe(narrow ? 1 : 3);
      expect(cells[0].textContent).toContain("Test Mac");
      expect(!!cells[0].querySelector("button")).toBe(narrow);
      if (narrow) expect(cells[0].textContent).toContain("Last used");
    });
  }
});

describe("0.32.4 review (EXA-2621)", () => {
  // the first read of a list is answered 401 while the session is alive
  const passing = (path) => {
    let failed = false;
    const tr = watching();
    const get = tr.get;
    tr.get = async (p) => {
      if (p.startsWith(path) && !failed) { failed = true; throw new ScreenError(401, "UNAUTHORIZED", "The caller could not be resolved."); }
      return get(p);
    };
    return tr;
  };
  for (const [what, path, Screen, row] of [["devices", "/v1/me/devices", <MyDevices />, "This Mac"], ["sessions", "/v1/me/sessions", <MyAccount tokens={false} activity={false} />, "Test Mac"]]) {
    it(`${what}: a 401 that passed loads the list again`, async () => {
      const { el } = await render(<QAuthScreens transport={passing(path)} onEnded={() => false}>{Screen}</QAuthScreens>);
      await wait(50);
      expect(el.textContent).toContain(row);
    });
    it(`${what}: and only once when it goes on`, async () => {
      let reads = 0;
      const tr = watching();
      const get = tr.get;
      tr.get = async (p) => { if (p.startsWith(path)) { reads++; throw new ScreenError(401, "UNAUTHORIZED", "x"); } return get(p); };
      await render(<QAuthScreens transport={tr} onEnded={() => false}>{Screen}</QAuthScreens>);
      await wait(100);
      expect(reads).toBe(2);
    });
  }

  it("a sign-out is told only to watchers of the same app", async () => {
    await render(<QAuthScreens transport={watching()} signOutScope="console"><MyDevices /></QAuthScreens>);
    await click([...document.querySelectorAll("button")].find((b) => b.textContent === "Sign out"));
    expect(signedOutByYou(undefined, 0, "console")).toBe("here");
    expect(signedOutByYou(undefined, 0, "portal")).toBeNull();
  });

  it("a sign-out made before the watcher began is not told as the person's", async () => {
    await render(<QAuthScreens transport={watching()}><MyAccount tokens={false} activity={false} /></QAuthScreens>);
    await click(button("Sign out everywhere"));
    await wait(30);
    const tr = watching();
    await render(<QAuthScreens transport={tr} endedNotice={false}><IdleWarning sessionId="s1" onEnded={() => {}} onSignOut={() => {}} onSignIn={() => {}} returnAfterSeconds={0} /></QAuthScreens>);
    tr.end();
    await look();
    expect(document.body.textContent).toContain("You were signed out from another device.");
  });
});
