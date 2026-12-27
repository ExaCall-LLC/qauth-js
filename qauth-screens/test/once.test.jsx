// EXA-2636: one change is sent once. A double press, Enter twice or a press
// during a slow answer must not send it again, and however the change ends
// (refused, network error, cancelled) the button works again.
import { describe, it, expect, afterEach } from "vitest";
import { createRoot } from "react-dom/client";
import { act, useState } from "react";
import { Table } from "@isdlc.ai/ui";
import { useColumns } from "../dist/columns.js";
import {
  QAuthScreens, MyAccount, MyTokens, MyDevices, DeviceApproval, MyHandovers, ConfirmAction, CodeStep, OrgMembers, OrgRoles, OrgSubOrgs,
  OrgHandover, ResetSecondSteps, OrgCompanySignIn, OrgBranding, OrgAppAccess, RecordAccess, useConfirm, useScreens, OrgApiKeys, OrgWaitingChanges, OrgAskToParent, OrgLevels, OrgUndoLinks, ScreenError,
} from "../dist/index.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

/** GETs answer from `routes`; every change waits until the test answers it (or answers at once, from `auto`). */
function world(routes, auto = {}) {
  const calls = [];
  const held = [];
  const slow = new Set();
  return {
    calls,
    auto,
    routes,
    /** GETs of these paths wait, like changes (settle them as `GET <path>`). */
    slow,
    get: async (p) => {
      if (slow.has(p)) return new Promise((resolve, reject) => held.push({ m: "GET", p, resolve, reject }));
      if (!(p in routes)) throw new ScreenError(404, "NOT_FOUND", "Not found.");
      if (routes[p] instanceof Error) throw routes[p];
      return routes[p];
    },
    send: (m, p, b) => {
      calls.push([m, p, b]);
      const now = auto[`${m} ${p}`];
      if (now) return Promise.resolve().then(() => (typeof now === "function" ? now(b) : now));
      return new Promise((resolve, reject) => held.push({ m, p, resolve, reject }));
    },
    count: (req) => calls.filter((c) => `${c[0]} ${c[1]}` === req).length,
    async answer(value) { await act(async () => { for (const h of held.splice(0)) h.resolve(value); }); await tick(); },
    /** Settles only the oldest waiting change of `req`. */
    async settle(req, how, value) {
      const i = held.findIndex((h) => `${h.m} ${h.p}` === req);
      expect(i, `a waiting ${req}`).toBeGreaterThanOrEqual(0);
      const [h] = held.splice(i, 1);
      await act(async () => { h[how](value); });
      await tick();
    },
    async fail(error = new ScreenError(409, "CONFLICT", "Not now.")) { await act(async () => { for (const h of held.splice(0)) h.reject(error); }); await tick(); },
  };
}

const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const mounted = [];
async function render(tr, ui, locale) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  const draw = async (next, lang) => {
    await act(async () => { root.render(<QAuthScreens transport={tr} locale={lang}>{next}</QAuthScreens>); });
    await tick();
  };
  el.show = draw; // the host draws its screen again, with other props
  await draw(ui, locale);
  mounted.push(async () => { await act(async () => { root.unmount(); }); el.remove(); });
  return el;
}
afterEach(async () => {
  for (const unmount of mounted.splice(0)) await unmount();
  document.body.innerHTML = "";
});

const all = (text, root = document.body) => [...root.querySelectorAll("button")].filter((b) => b.textContent.trim() === text);
const find = (text, root) => all(text, root)[0];
const dialog = () => [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].pop();
const click = async (b) => { expect(b, "button").toBeTruthy(); await act(async () => { b.click(); }); await tick(); };
/** Two presses before the page has drawn again. */
const twice = async (b) => { expect(b, "button").toBeTruthy(); expect(b.disabled, "enabled before the press").toBe(false); await act(async () => { b.click(); b.click(); }); await tick(); };
const fill = async (input, value) => {
  expect(input, "input").toBeTruthy();
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  await act(async () => { set.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
};
const esc = async () => { await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); }); await tick(); };
/** Opens the dialog behind `trigger` unless one is open, and gives it. */
const open = async (el, trigger, index = 0) => { if (!dialog()) await click(all(trigger, el)[index]); return dialog(); };
const inputs = (root) => [...root.querySelectorAll("input")];

/**
 * Presses twice at once, then again while the answer is slow: one request.
 * Then the change is refused, and later the network fails: each time the
 * button works again and sends one more.
 */
async function once(tr, req, press) {
  for (const [n, error] of [undefined, new TypeError("Failed to fetch")].entries()) {
    const button = await press();
    const before = tr.count(req);
    await twice(button);
    expect(tr.count(req), `two presses at once (round ${n})`).toBe(before + 1);
    if (button.isConnected) {
      expect(button.disabled, "shown as disabled while running").toBe(true);
      await click(button);
    }
    expect(tr.count(req), "a press during a slow answer").toBe(before + 1);
    await tr.fail(error);
  }
  const before = tr.count(req);
  await click(await press());
  expect(tr.count(req), "works again after a refusal and a network error").toBe(before + 1);
  await tr.fail();
}

const security = { email: "s@acme.test", hasPassword: true, companyManaged: false, authenticator: true, recoveryCodes: 3, phone: "+966•••••5678", passkeys: [{ id: "pk1", name: "Mac" }, { id: "pk2", name: "Key" }], passkeysHere: true, offered: { authenticator: true, phone: true, phoneEdit: true } };
const account = (over = {}, more = {}) => world({ "/v1/me/security": { ...security, ...over }, "/v1/me/sessions": [{ id: "s1", createdAt: "2026-11-15T10:00:00Z", lastUsed: "2026-11-15T11:00:00Z" }], "/v1/me/handovers": [], ...more });
const page = <MyAccount sessions={false} tokens={false} activity={false} />;

const passkeys = (create) => {
  Object.defineProperty(window.navigator, "credentials", { configurable: true, value: { create, get: create } });
  window.PublicKeyCredential = window.PublicKeyCredential || function () {};
};

describe("My account sends one change once (EXA-2636)", () => {
  const simple = [
    ["new recovery codes", "POST /v1/me/recovery-codes", {}, async (el) => find("Make new codes", el)],
    ["removing the authenticator", "DELETE /v1/me/authenticator", {}, async (el) => all("Remove", el)[0]],
    ["removing the phone", "DELETE /v1/me/phone", {}, async (el) => all("Remove", el)[1]],
    ["removing a passkey", "DELETE /v1/me/passkeys/pk1", {}, async (el) => all("Remove", el)[2]],
    ["setting up an authenticator", "POST /v1/me/authenticator", { authenticator: false }, async (el) => find("Set up", el)],
    ["the preferred way", "PUT /v1/me/second-step/preferred", { ways: [{ method: "sms", status: "ready", preferred: false }] }, async (el) => find("Make preferred", el)],
    ["adding a phone", "POST /v1/me/phone", { phone: undefined }, async (el) => { await fill(el.querySelector('input[type="tel"]'), "+966500000000"); return find("Add a phone", el); }],
    ["changing the password", "PUT /v1/me/password", {}, async (el) => {
      for (const [i, v] of ["old-pass-1", "new-pass-22", "new-pass-22"].entries()) await fill(el.querySelectorAll('input[type="password"]')[i], v);
      return find("Change password", el);
    }],
    ["adding a passkey", "POST /v1/me/passkeys", {}, async (el) => find("Add a passkey", el)],
    ["renaming a passkey", "PUT /v1/me/passkeys/pk1", {}, async (el) => { const d = await open(el, "Rename"); return find("Save", d); }],
  ];
  for (const [what, req, over, press] of simple) {
    it(what, async () => {
      passkeys(async () => null);
      const tr = account(over);
      const el = await render(tr, page);
      await once(tr, req, () => press(el));
    });
  }

  it("ending a session, and signing out everywhere", async () => {
    for (const [req, label] of [["DELETE /v1/me/sessions/s1", "Sign out"], ["DELETE /v1/me/sessions", "Sign out everywhere"]]) {
      const tr = account();
      const el = await render(tr, <MyAccount tokens={false} activity={false} />);
      await once(tr, req, async () => find(label, el));
    }
  });

  it("the authenticator's code check", async () => {
    const tr = account({ authenticator: false });
    tr.auto["POST /v1/me/authenticator"] = { uri: "otpauth://totp/x?secret=ABC", secret: "ABC" };
    const el = await render(tr, page);
    await click(find("Set up", el));
    await fill(el.querySelector('input[autocomplete="one-time-code"]'), "123456");
    await once(tr, "POST /v1/me/authenticator/verify", async () => find("Continue", el));
  });

  it("the phone's code check", async () => {
    const tr = account({ phone: undefined });
    tr.auto["POST /v1/me/phone"] = { codeSentTo: "+966•••••5678" };
    const el = await render(tr, page);
    await fill(el.querySelector('input[type="tel"]'), "+966500000000");
    await click(find("Add a phone", el));
    await fill(el.querySelector('input[autocomplete="one-time-code"]'), "123456");
    await once(tr, "POST /v1/me/phone/verify", async () => find("Continue", el));
  });

  it("accepting and declining a handover", async () => {
    for (const [what, label] of [["accept", "Accept"], ["decline", "Decline"]]) {
      const tr = world({ "/v1/me/handovers": [{ id: "h1", orgName: "Acme", status: "offered", startedBy: "a@acme.test", canAccept: true }] });
      const el = await render(tr, <MyHandovers />);
      await once(tr, `POST /v1/me/handovers/h1/${what}`, async () => find(label, el));
    }
  });

  it("only the section that is changing waits: the others stay usable", async () => {
    const tr = account();
    const el = await render(tr, page);
    await click(find("Make new codes", el));
    expect(find("Make new codes", el).disabled).toBe(true);
    for (const b of all("Remove", el)) expect(b.disabled).toBe(false);
  });

  it("the keyboard focus comes back to the button when the change ends", async () => {
    const tr = account();
    const el = await render(tr, page);
    const b = find("Make new codes", el);
    b.focus();
    await click(b);
    expect(b.disabled).toBe(true);
    await loseFocus();
    await tr.fail();
    expect(document.activeElement).toBe(b);
  });

  it("a cancelled passkey prompt: Try again works, once", async () => {
    let asked = 0;
    let refuse;
    passkeys(() => { asked++; return new Promise((_, no) => { refuse = () => no(Object.assign(new Error("no"), { name: "NotAllowedError" })); }); });
    const tr = account();
    tr.auto["POST /v1/me/passkeys"] = { passkeyId: "new", options: { publicKey: { challenge: "AA", user: { id: "AA" } } } };
    const el = await render(tr, page);
    await twice(find("Add a passkey", el));
    expect([tr.count("POST /v1/me/passkeys"), asked]).toEqual([1, 1]);
    await act(async () => { refuse(); });
    await tick();
    const again = find("Continue: make the passkey", el);
    await twice(again);
    expect(asked).toBe(2);
    await act(async () => { refuse(); });
    await tick();
    await click(find("Continue: make the passkey", el));
    expect(asked).toBe(3);
  });
});

describe("the second step and the email check: sent once, and nobody is left with a dead button (EXA-2636)", () => {
  const needed = () => { throw new ScreenError(403, "STEP_NEEDED", "Confirm it's you.", { ways: ["code"] }); };
  const remove = "DELETE /v1/me/authenticator";
  const codeField = () => dialog().querySelector('input[autocomplete="one-time-code"]');
  const enter = () => act(async () => { const f = codeField().form; f.requestSubmit(); f.requestSubmit(); });

  it("Enter twice checks the code once, the change runs again once, and the buttons wait for it", async () => {
    const tr = account();
    tr.auto[remove] = needed;
    const el = await render(tr, page);
    await twice(all("Remove", el)[0]);
    expect(tr.count(remove)).toBe(1);
    expect(all("Remove", el)[0].disabled).toBe(true);
    delete tr.auto[remove];
    await fill(codeField(), "123456");
    await enter();
    await tick();
    expect(tr.count("POST /v1/me/step/verify")).toBe(1);
    await tr.answer({ confirmed: true });
    expect(tr.count(remove)).toBe(2);
    await click(all("Remove", el)[0]); // during the slow change after the step
    expect(tr.count(remove)).toBe(2);
    await tr.fail();
    await click(all("Remove", el)[0]);
    expect(tr.count(remove)).toBe(3);
  });

  /** Closes the step while its code is being checked, then opens it again and checks another code. */
  async function reopened() {
    const tr = account();
    tr.auto[remove] = needed;
    const el = await render(tr, page);
    await click(all("Remove", el)[0]);
    await esc();
    expect(all("Remove", el)[0].disabled).toBe(false);
    await click(all("Remove", el)[0]);
    await fill(codeField(), "123456");
    await enter();
    await esc(); // while the code is still being checked
    await click(all("Remove", el)[0]);
    expect(tr.count(remove)).toBe(3);
    await fill(codeField(), "654321");
    await enter();
    await tick();
    expect(tr.count("POST /v1/me/step/verify"), "the one left checking does not hold back the next").toBe(2);
    delete tr.auto[remove];
    return { tr, el };
  }

  it.each([
    ["is refused", "reject", new ScreenError(422, "STEP_CODE_WRONG", "That code is not right.")],
    ["passes", "resolve", { confirmed: true }],
  ])("a cancelled step releases the button; a check left behind that %s says and does nothing in the next", async (_, how, value) => {
    const { tr } = await reopened();
    await tr.settle("POST /v1/me/step/verify", how, value); // the first check answers, the second still waits
    expect(dialog(), "the new dialog stays").toBeTruthy();
    expect(dialog().querySelector('[role="alert"]')).toBeNull();
    expect(codeField().value).toBe("654321");
    expect(find("Continue", dialog()).disabled, "its own check is still running").toBe(true);
    await enter();
    await tick();
    expect(tr.count("POST /v1/me/step/verify")).toBe(2);
    expect(tr.count(remove)).toBe(3);
    await tr.settle("POST /v1/me/step/verify", "resolve", { confirmed: true });
    expect(tr.count(remove)).toBe(4);
  });

  it("asking for a code by text is sent once", async () => {
    const tr = account();
    tr.auto[remove] = () => { throw new ScreenError(403, "STEP_NEEDED", "Confirm.", { ways: ["sms"] }); };
    const el = await render(tr, page);
    await click(all("Remove", el)[0]);
    await twice(find("Send it by SMS", dialog()));
    expect(tr.count("POST /v1/me/step")).toBe(1);
    await tr.fail(new ScreenError(429, "STEP_SEND_LIMIT", "Wait."));
    await click(find("Send it by SMS", dialog()));
    expect(tr.count("POST /v1/me/step")).toBe(2);
  });

  it("the email check: one code is sent, Continue runs the change once, and closing it does not free the button", async () => {
    const tr = account({ authenticator: false });
    const start = "POST /v1/me/authenticator";
    tr.auto[start] = () => { throw new ScreenError(403, "EMAIL_CHECK_NEEDED", "Check your email.", { emailCheck: "s•••@acme.test" }); };
    const el = await render(tr, page);
    await click(find("Set up", el));
    await esc(); // cancelled: the button is back
    expect(find("Set up", el).disabled).toBe(false);
    await click(find("Set up", el));
    await twice(find("Email a code to s•••@acme.test", dialog()));
    expect(tr.count("POST /v1/me/confirm/email")).toBe(1);
    await tr.answer({ codeSentTo: "s•••@acme.test" });
    await fill(dialog().querySelector("input"), "123456");
    delete tr.auto[start];
    const before = tr.count(start);
    await twice(find("Continue", dialog()));
    expect(tr.count(start)).toBe(before + 1);
    await esc();
    expect(dialog(), "can be closed while the change runs").toBeFalsy();
    await click(find("Set up", el));
    expect(tr.count(start)).toBe(before + 1);
    await tr.fail();
    await esc();
    expect(find("Set up", el).disabled).toBe(false);
    await click(find("Set up", el));
    expect(tr.count(start)).toBe(before + 2);
  });
});

const org = "/v1/orgs/o1";
const sara = { id: "u3", login: "sara@shop.test", name: "Sara", role: "member", roles: [], managed: false };
const key = { id: "k1", name: "Sync", prefix: "qk_1", permissions: ["p1"], revocableHere: true, expiresAt: "2027-03-01T00:00:00Z" };
const options = { permissions: [{ id: "p1", key: "a:read", name: "Read", apiId: "app1", apiName: "App", canGive: true }], powers: [], apis: [], maxDays: 365, neverOk: false };

describe("other screens: changes that are not safe to repeat are sent once (EXA-2636)", () => {
  const tokens = () => world({ "/v1/me/tokens": [{ id: "t1", name: "CI", prefix: "qp_1", orgId: "o1", permissions: ["p1"], createdAt: "2026-12-01T00:00:00Z" }], "/v1/me/orgs": [{ id: "o1", name: "Acme" }], "/v1/me/token-choices?org=o1": [{ apiId: "a1", apiName: "App", permissions: [{ id: "p1", key: "a:read", name: "Read", group: "" }] }] });

  it("a personal token: create, revoke", async () => {
    const tr = tokens();
    const el = await render(tr, <MyTokens canCreate />);
    await once(tr, "DELETE /v1/me/tokens/t1", async () => find("Revoke", el));
    await once(tr, "POST /v1/me/tokens", async () => {
      const d = await open(el, "New token");
      if (!d.querySelector('[aria-label="Read"][data-state="checked"]')) await click(d.querySelector('[aria-label="Read"]'));
      await fill(d.querySelector("input:not([type=checkbox])"), "Deploy");
      return find("Create token", d);
    });
  });

  it("devices: sign out one, all TVs, the others; a pairing code; rename", async () => {
    const d = (over) => ({ id: "d1", name: "TV", type: "tv", kind: "tv", shared: false, appId: "a1", appName: "Play", place: "", lastActiveAt: "2026-12-01T00:00:00Z", current: false, ...over });
    for (const [req, press] of [
      ["DELETE /v1/me/devices/d1", async (el) => all("Sign out", el)[0]],
      ["DELETE /v1/me/devices?type=tv&includeCurrent=true", async (el) => find("Sign out all TVs", el)],
      ["DELETE /v1/me/devices", async (el) => find("Sign out all other devices", el)],
      ["POST /v1/me/pairing-codes", async (el) => find("Add a device", el)],
      ["PUT /v1/me/devices/d1", async (el) => find("Save", await open(el, "Rename"))],
    ]) {
      const tr = world({ "/v1/me/devices": { devices: [d(), d({ id: "d2", type: "phone", current: true })], apps: [{ id: "a1", name: "Play", pairing: true }] }, "/v1/me/devices?app=a1": { devices: [d(), d({ id: "d2", type: "phone", current: true })], apps: [{ id: "a1", name: "Play", pairing: true }] } });
      const el = await render(tr, <MyDevices />);
      await once(tr, req, () => press(el));
      await mounted.pop()();
    }
  });

  it("approving and denying a TV", async () => {
    for (const label of ["Approve", "Deny"]) {
      const tr = world({ "/v1/me/device-approvals/ABCD": { userCode: "ABCD", deviceName: "TV", deviceType: "tv", appName: "Play", place: "", askedAt: "2026-12-01T00:00:00Z", secondStep: false, otherNetwork: false, max: 0, typeMax: 0, inUse: 0, typeInUse: 0 } });
      const el = await render(tr, <DeviceApproval code="ABCD" />);
      await click(find("Continue", el));
      await once(tr, "POST /v1/me/device-approvals/ABCD", async () => find(label, el));
      await mounted.pop()();
    }
  });

  it("confirming an action: the first code, another channel, the check", async () => {
    const sent = { requestId: "r1", channel: "sms", sentTo: "+966•", expiresAt: "2030-01-01T00:00:00Z", channels: ["sms", "voice"] };
    const tr = world({});
    const el = await render(tr, <ConfirmAction template="t" onVerified={() => {}} />);
    await tr.fail();
    await once(tr, "POST /v1/verifications", async () => find("Send me a code", el));
    await click(find("Send me a code", el));
    await tr.answer(sent);
    await once(tr, "POST /v1/verifications/r1/resend", async () => find("Call me instead", el));
    await fill(el.querySelector("input"), "123456");
    await once(tr, "POST /v1/verifications/r1/check", async () => find("Confirm", el));
  });

  it("sending a one-time code again", async () => {
    const tr = world({});
    const el = await render(tr, <CodeStep purpose="Pay" resendAfter={0} onCode={async () => ({ valid: false })} />);
    await tr.answer({ id: "c1", via: "email", to: "s•@acme.test", expiresAt: "2030-01-01T00:00:00Z" });
    await once(tr, "POST /v1/codes", async () => find("Send again", el));
  });

  const members = (extra = {}) => world({ [`${org}/members`]: [sara], [`${org}/invitations`]: [{ id: "i1", email: "n@shop.test", role: "member", status: "pending" }], [`${org}/givable-roles`]: { roles: [] }, ...extra });
  it("an invitation: send, resend, withdraw", async () => {
    const tr = members();
    const el = await render(tr, <OrgMembers orgId="o1" />);
    await once(tr, `POST ${org}/invitations/i1/resend`, async () => find("Resend", el));
    await once(tr, `DELETE ${org}/invitations/i1`, async () => find("Withdraw", el));
    await once(tr, `POST ${org}/invitations`, async () => {
      const d = await open(el, "Invite someone");
      await fill(d.querySelector('input[type="email"]'), "new@shop.test");
      return find("Continue", d);
    });
  });

  const owners = { [`${org}/org-model`]: { newOrgModel: true, builtInRole: "owner" }, "/v1/me": { id: "u1" } };
  const lina = { id: "u1", login: "lina@shop.test", name: "Lina", role: "admin", roles: [], managed: false, builtInRole: "owner" };
  const omar = { id: "u2", login: "omar@shop.test", name: "Omar", role: "admin", roles: [], managed: false, builtInRole: "owner" };
  const confirmed = (label) => find(label, document.querySelector('[role="alertdialog"]'));

  it("removing a person", async () => {
    const tr = members();
    const el = await render(tr, <OrgMembers orgId="o1" />);
    await once(tr, `DELETE ${org}/members/u3`, async () => find("Remove", el));
  });

  it("under the new model: removing a member, and an Owner after the question", async () => {
    const tr = members({ ...owners, [`${org}/members`]: [lina, omar, { ...sara, builtInRole: "member" }] });
    const el = await render(tr, <OrgMembers orgId="o1" />);
    await once(tr, `DELETE ${org}/members/u3`, async () => all("Remove", el)[2]);
    await click(all("Remove", el)[1]); // Omar, an Owner: asked first
    await twice(confirmed("Remove owner") ?? [...document.querySelectorAll('[role="alertdialog"] button')].pop());
    expect(tr.count(`DELETE ${org}/members/u2`)).toBe(1);
  });

  it("ending a removed Owner's undo link", async () => {
    const tr = world({ ...owners, [`${org}/owner-undo`]: [{ userId: "u7", name: "Nadia", removedBy: "Lina", createdAt: "2026-12-02T10:00:00Z", expiresAt: "2027-12-09T10:00:00Z", youMayRevoke: true }] });
    const el = await render(tr, <OrgUndoLinks orgId="o1" />);
    await click(find("End the link", el));
    const yes = [...document.querySelectorAll('[role="alertdialog"] button')].pop();
    await twice(yes);
    expect(tr.count(`POST ${org}/members/u7/owner-undo/revoke`)).toBe(1);
  });

  it("in an app: giving access, and removing from the app", async () => {
    const app = { id: "app1", name: "Voice", apis: ["a1"], limited: true, canGiveAccess: true };
    const tr = world({ [`${org}/members?app=app1`]: [{ ...sara, canUse: false }, { ...sara, id: "u4", login: "o@shop.test", canUse: true }], [`${org}/invitations`]: [], [`${org}/givable-roles?app=app1`]: { roles: [], app }, [org]: { name: "Shop" } });
    const el = await render(tr, <OrgMembers orgId="o1" appId="app1" />);
    await click([...el.querySelectorAll("button, [role=radio], [role=tab]")].find((b) => b.textContent.includes("Others")));
    await once(tr, `PUT ${org}/apps/a1/access/people/u3`, async () => find("Give access", el));
    await click([...el.querySelectorAll("button, [role=radio], [role=tab]")].find((b) => /With access/i.test(b.textContent)));
    await click(find("Remove from Voice", el));
    await twice([...document.querySelectorAll('[role="alertdialog"] button')].pop());
    expect(tr.count(`PUT ${org}/apps/a1/access/people/u4`)).toBe(1);
  });

  it("changing a built-in role that lowers one's own: asked, then sent once", async () => {
    const tr = members({ ...owners, [`${org}/members`]: [lina, omar] });
    const el = await render(tr, <OrgMembers orgId="o1" />);
    const trigger = el.querySelector('[role="combobox"][aria-label*="Lina"]');
    await act(async () => { trigger.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })); trigger.click(); });
    await tick();
    await act(async () => { const o = [...document.querySelectorAll('[role="option"]')].find((x) => x.textContent === "Admin"); o.focus(); o.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await tick();
    await twice([...document.querySelectorAll('[role="alertdialog"] button')].pop());
    expect(tr.count(`PUT ${org}/members/u1/built-in-role`)).toBe(1);
    expect(el.querySelector('[role="combobox"][aria-label*="Lina"]').disabled, "the role waits").toBe(true);
    await tr.fail();
    expect(el.querySelector('[role="combobox"][aria-label*="Lina"]').disabled).toBe(false);
  });

  it("resetting a person's password", async () => {
    const tr = members();
    const el = await render(tr, <OrgMembers orgId="o1" />);
    await once(tr, `POST ${org}/members/u3/reset-password`, async () => {
      const d = await open(el, "Reset password");
      await fill(d.querySelector('input[type="password"]'), "Temp-pass-123");
      return find("Save", d);
    });
  });

  it("resetting a person's second steps", async () => {
    const tr = world({ "/p/second-steps": { authenticator: true, phone: false, passkeys: 0, recoveryCodes: 0 } });
    const el = await render(tr, <ResetSecondSteps path="/p/second-steps" name="Sara" />);
    await once(tr, "POST /p/second-steps/reset", async () => {
      const trigger = find("Reset second steps", el);
      if (!dialog() && !trigger.disabled) await click(trigger);
      return dialog() ? find("Reset second steps", dialog()) : trigger;
    });
  });

  it("resetting second steps from a person's row: the row's button works again after each answer", async () => {
    const tr = world({ [`${org}/members`]: [sara], [`${org}/invitations`]: [], [`${org}/givable-roles`]: { roles: [] }, [`${org}/members/u3/second-steps`]: { authenticator: true, phone: false, passkeys: 0, recoveryCodes: 0 } });
    const el = await render(tr, <OrgMembers orgId="o1" />);
    await once(tr, `POST ${org}/members/u3/second-steps/reset`, async () => {
      const trigger = find("Reset second steps", el);
      expect(trigger.disabled, "the row's button is free").toBe(false);
      await click(trigger);
      return find("Reset second steps", dialog());
    });
    await click(find("Reset second steps", el));
    await click(find("Reset second steps", dialog()));
    await tr.settle(`POST ${org}/members/u3/second-steps/reset`, "resolve", { removed: [] });
    expect(find("Reset second steps", el).disabled).toBe(false);
  });

  it("a level added: the button now naming the next level does not take the focus", async () => {
    const lv = (next) => ({ apps: [{ appId: "a1", appName: "Voice", levels: ["R"], childrenFollow: false, nextLevel: next, lowerLevelsApply: true }] });
    const tr = world({ [`${org}/org-model`]: { newOrgModel: true, builtInRole: "owner", canAddLevel: true }, [`${org}/levels`]: lv("Customer") });
    const el = await render(tr, <OrgLevels orgId="o1" />);
    const b = find("Add the level Customer", el);
    b.focus();
    await click(b);
    await act(async () => { b.disabled = false; b.blur(); b.disabled = true; });
    tr.routes[`${org}/levels`] = lv("Shop");
    await tr.answer({});
    await tick();
    expect(document.activeElement).not.toBe(find("Add the level Shop", el));
  });

  it("a step closed and reopened leaves nothing listening on the page", async () => {
    const tr = account();
    tr.auto["DELETE /v1/me/authenticator"] = () => { throw new ScreenError(403, "STEP_NEEDED", "Confirm.", { ways: ["sms"] }); };
    const el = await render(tr, page);
    const open = new Set();
    const add = document.addEventListener, remove = document.removeEventListener;
    document.addEventListener = function (type, fn, o) { if (type === "pointerdown" && String(fn).includes("Tab")) open.add(fn); return add.call(this, type, fn, o); };
    document.removeEventListener = function (type, fn, o) { if (type === "pointerdown") open.delete(fn); return remove.call(this, type, fn, o); };
    try {
      await click(all("Remove", el)[0]);
      await click(find("Send it by SMS", dialog()));
      await esc();
      await click(all("Remove", el)[0]);
      await click(find("Send it by SMS", dialog()));
      await tr.answer({ step: "st1", sentTo: "+966•" });
      await esc();
      await tick();
      expect(open.size).toBe(0);
    } finally {
      document.addEventListener = add;
      document.removeEventListener = remove;
    }
  });

  it("a handover: start, cancel", async () => {
    const tr = world({ [`${org}/handovers?status=open`]: [] });
    const el = await render(tr, <OrgHandover orgId="o1" />);
    await once(tr, `POST ${org}/handovers`, async () => {
      const d = await open(el, "Hand over admin role");
      await fill(d.querySelector('input[type="email"]'), "new@shop.test");
      return find("Hand over admin role", d);
    });
    const waiting = world({ [`${org}/handovers?status=open`]: [{ id: "h1", newEmail: "n@x.test", outgoingEmails: [], allAdmins: true, then: "member", status: "pending", expiresAt: "2030-01-01T00:00:00Z" }] });
    const el2 = await render(waiting, <OrgHandover orgId="o1" />);
    await once(waiting, `DELETE ${org}/handovers/h1`, async () => find("Cancel handover", el2));
  });

  it("a new child organization", async () => {
    const tr = world({ [`${org}/suborgs`]: [] });
    const el = await render(tr, <OrgSubOrgs orgId="o1" />);
    await once(tr, `POST ${org}/suborgs`, async () => {
      const d = await open(el, "New child organization");
      const [name, email] = inputs(d);
      await fill(name, "Shop 2"), await fill(email, "a@shop2.test");
      return find("Save", d);
    });
  });

  it("a new role", async () => {
    const tr = world({ [`${org}/apps/a1/roles`]: [], [`${org}/apps/a1/permissions`]: [{ id: "p1", key: "a:read", name: "Read" }], [`${org}/org-permissions`]: [], [`${org}/app-roles?app=a1`]: [] });
    const el = await render(tr, <OrgRoles orgId="o1" appId="a1" />);
    await once(tr, `POST ${org}/apps/a1/roles`, async () => {
      const d = await open(el, "New role");
      await fill(d.querySelector("input:not([type=checkbox])"), "Lead");
      if (!d.querySelector('[aria-label="Read"][data-state="checked"]')) await click(d.querySelector('[aria-label="Read"]'));
      return find("Save", d);
    });
  });

  const model = { [`${org}/org-model`]: { newOrgModel: true, builtInRole: "owner", canAddLevel: true } };
  it("cloning a role", async () => {
    const tr = world({ ...model, [org]: { name: "Shop" }, [`${org}/apps/a1/roles`]: [{ id: "r1", orgId: "o1", name: "Lead", permissions: ["p1"] }], [`${org}/apps/a1/permissions`]: [{ id: "p1", key: "a:read", name: "Read" }], [`${org}/org-permissions`]: [], [`${org}/app-roles?app=a1`]: [] });
    const el = await render(tr, <OrgRoles orgId="o1" appId="a1" />);
    await once(tr, `POST ${org}/roles/r1/clone`, async () => find("Create role", await open(el, "Clone")));
  });

  it("an API key: create, revoke, edit, switch off", async () => {
    const tr = world({ [`${org}/api-keys`]: [key], [`${org}/org-permissions`]: [], [`${org}/key-options?apps=app1`]: options });
    const el = await render(tr, <OrgApiKeys orgId="o1" appId="app1" />);
    await once(tr, `DELETE ${org}/api-keys/k1`, async () => { const d = await open(el, "Revoke"); return find("Revoke", d); });
    await esc();
    await once(tr, `POST ${org}/api-keys/k1/disable`, async () => find("Switch off", await open(el, "Switch off")));
    await esc();
    await once(tr, `PATCH ${org}/api-keys/k1`, async () => {
      const d = await open(el, "Edit");
      await fill(d.querySelector("input:not([type=checkbox])"), "Sync 2");
      return find("Save changes", d);
    });
    await esc();
    await once(tr, `POST ${org}/api-keys`, async () => {
      const d = await open(el, "New API key");
      await fill(d.querySelector("input:not([type=checkbox])"), "Server");
      if (!d.querySelector('[aria-label="Read"][data-state="checked"]')) await click(d.querySelector('[aria-label="Read"]'));
      return find("Create key", d);
    });
  });

  const waitingChange = { id: "pa_1", orgId: "o1", kind: "app_parent", target: "api1", payload: { parentName: "B", appName: "Voice" }, why: "approval", requestedBy: "outsider", runAt: "2030-01-01T00:00:00Z", status: "pending", you: { cancel: true, approve: true } };
  it("a waiting change: approve, reject", async () => {
    const tr = world({ ...model, [`${org}/members`]: [], [`${org}/pending-actions`]: [waitingChange] });
    const el = await render(tr, <OrgWaitingChanges orgId="o1" />);
    await once(tr, `POST ${org}/pending-actions/pa_1/approve`, async () => find("Approve", el));
    await once(tr, `POST ${org}/pending-actions/pa_1/cancel`, async () => find("Reject", el));
  });

  it("asking to be a parent, and withdrawing", async () => {
    const tr = world({ ...model, [`${org}/app-parent-requests`]: [{ id: "q1", orgId: "o2", orgName: "Two", appName: "Voice" }], [`${org}/app-parent-candidates?name=Two`]: { organizations: [{ orgId: "o2", name: "Two", apps: [{ id: "a1", name: "Voice" }] }] } });
    const el = await render(tr, <OrgAskToParent orgId="o1" />);
    await once(tr, `POST ${org}/app-parent-requests/q1/cancel`, async () => find("Withdraw", el));
    await fill(el.querySelector('input[autocomplete="off"]'), "Two");
    await click(find("Find", el));
    await once(tr, `POST ${org}/app-parent-requests`, async () => find("Ask", el));
  });

  it("adding a level", async () => {
    const tr = world({ ...model, [`${org}/levels`]: { apps: [{ appId: "a1", appName: "Voice", levels: ["R"], childrenFollow: false, nextLevel: "Customer", lowerLevelsApply: true }] } });
    const el = await render(tr, <OrgLevels orgId="o1" />);
    await once(tr, `POST ${org}/levels/a1/add`, async () => find("Add the level Customer", el));
  });
});

/** A browser takes the focus off a disabled button; jsdom keeps it, so it is blurred by hand (nothing else is focused). */
const loseFocus = async () => {
  const at = document.activeElement;
  if (at === document.body) return;
  const off = at.disabled;
  await act(async () => { at.disabled = false; at.blur(); at.disabled = off; });
  expect(document.activeElement).toBe(document.body);
};
const press = async (b) => { b.focus(); await click(b); };
const notAControl = (el) => {
  const at = document.activeElement;
  expect(at, "not lost").not.toBe(document.body);
  expect(el.contains(at), "inside the screen").toBe(true);
  expect(at.matches("button, a, input, select, textarea, label, [role=button], [role=switch]"), `on ${at.outerHTML.slice(0, 120)}`).toBe(false);
  expect(at.getAttribute("tabindex")).toBe("-1");
};

const sessions = [{ id: "s1", createdAt: "2026-11-15T10:00:00Z", lastUsed: "2026-11-15T11:00:00Z" }, { id: "s2", createdAt: "2026-11-15T10:00:00Z", lastUsed: "2026-11-15T11:00:00Z" }];
const tokenList = [1, 2].map((n) => ({ id: `t${n}`, name: `T${n}`, prefix: `qp_${n}`, orgId: "o1", permissions: ["p1"], createdAt: "2026-12-01T00:00:00Z" }));

describe("review: the focus after a change goes back to the same button or to nothing that acts (EXA-2636)", () => {
  it("a session signed out: the next row's button does not get the focus", async () => {
    const tr = account({}, { "/v1/me/sessions": sessions });
    const el = await render(tr, <MyAccount tokens={false} activity={false} />);
    await press(all("Sign out", el)[0]);
    await loseFocus();
    tr.routes["/v1/me/sessions"] = [sessions[1]];
    await tr.answer({});
    await tick();
    notAControl(el);
  });

  it("a token revoked (no edit buttons): the next token's Revoke does not get the focus", async () => {
    const tr = world({ "/v1/me/tokens": tokenList, "/v1/me/orgs": [] });
    const el = await render(tr, <MyTokens />);
    await press(all("Revoke", el)[0]);
    await loseFocus();
    tr.routes["/v1/me/tokens"] = [{ ...tokenList[0], revokedAt: "2026-12-02T00:00:00Z" }, tokenList[1]];
    await tr.answer({});
    await tick();
    notAControl(el);
  });

  it("a token gone from the list: the next token's Revoke does not get the focus", async () => {
    const tr = world({ "/v1/me/tokens": tokenList, "/v1/me/orgs": [] });
    const el = await render(tr, <MyTokens />);
    await press(all("Revoke", el)[0]);
    await loseFocus();
    tr.routes["/v1/me/tokens"] = [tokenList[1]];
    await tr.answer({});
    await tick();
    notAControl(el);
  });

  it("a refused change in a table row: the focus is back on that very button", async () => {
    const tr = world({ "/v1/me/tokens": tokenList, "/v1/me/orgs": [] });
    const el = await render(tr, <MyTokens />);
    const b = all("Revoke", el)[1];
    await press(b);
    await loseFocus();
    await tr.fail();
    expect(b.isConnected, "the row's button is not drawn anew").toBe(true);
    expect(document.activeElement).toBe(b);
  });

  it("removing a passkey after a second step: the dialog's focus return goes to no other button", async () => {
    const tr = account();
    tr.auto["DELETE /v1/me/passkeys/pk1"] = () => { throw new ScreenError(403, "STEP_NEEDED", "Confirm.", { ways: ["code"] }); };
    const el = await render(tr, page);
    await press(all("Remove", el)[2]);
    delete tr.auto["DELETE /v1/me/passkeys/pk1"];
    await fill(dialog().querySelector("input"), "123456");
    await act(async () => { dialog().querySelector("form").requestSubmit(); });
    await tick();
    await tr.answer({ confirmed: true });
    tr.routes["/v1/me/security"] = { ...security, passkeys: [security.passkeys[1]] };
    await tr.answer({ removed: true });
    await tick();
    notAControl(el);
  });

  for (const [what, make, ui, list, req, trigger] of [
    ["a key revoked", () => world({ [`${org}/api-keys`]: [key, { ...key, id: "k2", name: "Other" }], [`${org}/org-permissions`]: [], [`${org}/key-options?apps=app1`]: options }), <OrgApiKeys orgId="o1" appId="app1" />, `${org}/api-keys`, `DELETE ${org}/api-keys/k1`, "Revoke"],
    ["a record's role taken away", records, recordScreen, `${REC}/access`, `DELETE ${REC}/access?subjectType=user&subjectId=u9&role=Builder`, "Take away"],
  ]) {
    it(`${what} from its dialog: the focus goes to what held the row, not to the page or another button`, async () => {
      const tr = make();
      const el = await render(tr, ui);
      await press(all(trigger, el)[0]);
      await press(find(trigger, dialog()));
      tr.routes[list] = tr.routes[list].slice(1);
      await tr.settle(req, "resolve", {});
      await tick();
      expect(dialog()).toBeFalsy();
      notAControl(el);
    });
  }

  it("the authenticator removed: the focus does not land on the button drawn in its place", async () => {
    const tr = account();
    const el = await render(tr, page);
    const b = all("Remove", el)[0];
    await press(b);
    await loseFocus();
    tr.routes["/v1/me/security"] = { ...security, authenticator: false };
    await tr.answer({ removed: true });
    await tick();
    expect(document.activeElement).not.toBe(find("Set up", el));
  });

  it("the person who went elsewhere meanwhile is left there", async () => {
    const tr = account();
    const el = await render(tr, page);
    await press(find("Make new codes", el));
    await act(async () => { el.querySelector("h2").dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    await loseFocus();
    await tr.fail();
    await tick();
    expect(document.activeElement).toBe(document.body);
  });

  it("the page is not scrolled by the focus coming back", async () => {
    const tr = account();
    const el = await render(tr, page);
    const b = find("Make new codes", el);
    await press(b);
    await loseFocus();
    const asked = [];
    const real = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (o) { asked.push(o); return real.call(this, o); };
    try { await tr.fail(); await tick(); } finally { HTMLElement.prototype.focus = real; }
    expect(asked.length).toBeGreaterThan(0);
    for (const o of asked) expect(o).toEqual({ preventScroll: true });
  });
});

describe("review: the email check can be closed while its change runs (EXA-2636)", () => {
  const needs = () => { throw new ScreenError(403, "EMAIL_CHECK_NEEDED", "Check your email.", { emailCheck: "s•••@acme.test" }); };
  const start = "POST /v1/me/authenticator";
  async function running() {
    const tr = account({ authenticator: false });
    tr.auto[start] = needs;
    tr.auto["POST /v1/me/confirm/email"] = { waived: true };
    const el = await render(tr, page);
    await click(find("Set up", el));
    await click(find("Email a code to s•••@acme.test", dialog()));
    delete tr.auto[start];
    await click(find("Continue", dialog()));
    await esc();
    return { tr, el };
  }

  it("closes, the section stays held, and a late success still shows", async () => {
    const { tr, el } = await running();
    expect(dialog()).toBeFalsy();
    expect(find("Set up", el).disabled).toBe(true);
    await click(find("Set up", el));
    expect(tr.count(start)).toBe(2);
    await tr.answer({ uri: "otpauth://totp/x?secret=ABC", secret: "ABC" });
    expect(el.textContent).toContain("ABC");
  });

  it("closes, and a late failure is said, not taken for a cancellation", async () => {
    const { tr, el } = await running();
    await tr.fail(new ScreenError(500, "INTERNAL", "It did not work."));
    expect(dialog()).toBeFalsy();
    expect(el.textContent).toContain("It did not work.");
    expect(find("Set up", el).disabled).toBe(false);
  });

  it("an app's own useConfirm: the late answer writes nothing into a newer dialog", async () => {
    const tr = world({});
    const results = [];
    let go;
    function Host() {
      const { confirm, dialog: d } = useConfirm();
      const { api } = useScreens();
      go = (name) => void confirm(() => api.send("POST", `/x/${name}`)).then((v) => results.push([name, "resolved", v]), (e) => results.push([name, "rejected", e.message]));
      return d;
    }
    tr.auto["POST /x/a"] = needs;
    tr.auto["POST /x/b"] = needs;
    tr.auto["POST /v1/me/confirm/email"] = { waived: true };
    await render(tr, <Host />);
    await act(async () => go("a"));
    await click(find("Email a code to s•••@acme.test", dialog()));
    delete tr.auto["POST /x/a"];
    await click(find("Continue", dialog()));
    await esc();
    expect(dialog()).toBeFalsy();
    expect(results).toEqual([]);
    await act(async () => go("b"));
    await tick();
    await tr.settle("POST /x/a", "reject", new ScreenError(500, "INTERNAL", "A failed."));
    expect(results).toEqual([["a", "rejected", "A failed."]]);
    expect(dialog().textContent).not.toContain("A failed.");
    // the newer one is not held back by the older
    await click(find("Email a code to s•••@acme.test", dialog()));
    delete tr.auto["POST /x/b"];
    await click(find("Continue", dialog()));
    await tr.answer("done");
    expect(results.at(-1)).toEqual(["b", "resolved", "done"]);
  });
});

const threeMembers = [sara];
const orgPeople = (extra = {}) => world({ [`${org}/members`]: threeMembers, [`${org}/invitations`]: [{ id: "i1", email: "n@shop.test", role: "member", status: "pending" }], [`${org}/givable-roles`]: { roles: [] }, ...extra });
const orgRoles = () => world({ [`${org}/apps/a1/roles`]: [{ id: "r1", orgId: "o1", name: "Lead", permissions: [] }], [`${org}/apps/a1/permissions`]: [], [`${org}/org-permissions`]: [], [`${org}/app-roles?app=a1`]: [] });
const ownerModel = { [`${org}/org-model`]: { newOrgModel: true, builtInRole: "owner" }, "/v1/me": { id: "u1" }, [`${org}/members`]: [sara] };
const appAccess = () => world({ ...ownerModel, [`${org}/app-access`]: [{ appId: "a2", name: "Chat", limited: false, people: [] }] });
const REC = "/v1/orgs/o1/records/project/p_1";
const records = () => world({ [`${REC}/access`]: [{ subject: { type: "user", id: "u9", name: "Nour" }, role: "Builder", inherited: false, on: "project:p_1" }], [REC]: { type: "project", id: "p_1", org: "o1" }, [`${org}/members`]: new ScreenError(403, "FORBIDDEN", "no") });
const recordScreen = <RecordAccess orgId="o1" record="project:p_1" />;

describe("review: the row stays held until the list has been read again (EXA-2636)", () => {
  const cases = [
    ["a session", () => account({}, { "/v1/me/sessions": sessions }), <MyAccount tokens={false} activity={false} />, "/v1/me/sessions", "DELETE /v1/me/sessions/s1", async (el) => all("Sign out", el)[0]],
    ["every session", () => account({}, { "/v1/me/sessions": sessions }), <MyAccount tokens={false} activity={false} />, "/v1/me/sessions", "DELETE /v1/me/sessions", async (el) => find("Sign out everywhere", el)],
    ["a passkey", () => account(), page, "/v1/me/security", "DELETE /v1/me/passkeys/pk1", async (el) => all("Remove", el)[2]],
    ["a token", () => world({ "/v1/me/tokens": tokenList, "/v1/me/orgs": [] }), <MyTokens />, "/v1/me/tokens", "DELETE /v1/me/tokens/t1", async (el) => all("Revoke", el)[0]],
    ["a handover", () => world({ "/v1/me/handovers": [{ id: "h1", orgName: "Acme", status: "offered", startedBy: "a@x", canAccept: true }] }), <MyHandovers />, "/v1/me/handovers", "POST /v1/me/handovers/h1/accept", async (el) => find("Accept", el)],
    ["a member", orgPeople, <OrgMembers orgId="o1" />, `${org}/members`, `DELETE ${org}/members/u3`, async (el) => find("Remove", el)],
    ["an invitation", orgPeople, <OrgMembers orgId="o1" />, `${org}/invitations`, `DELETE ${org}/invitations/i1`, async (el) => find("Withdraw", el)],
    ["a role", orgRoles, <OrgRoles orgId="o1" appId="a1" />, `${org}/apps/a1/roles`, `DELETE ${org}/roles/r1`, async (el) => find("Remove", el)],
    ["an app's access switch", appAccess, <OrgAppAccess orgId="o1" />, `${org}/app-access`, `PUT ${org}/apps/a2/access`, async (el) => el.querySelector('[aria-label="Limit Chat to chosen people"]')],
    ["a record's role", records, recordScreen, `${REC}/access`, `DELETE ${REC}/access?subjectType=user&subjectId=u9&role=Builder`, async (el) => find("Take away", await open(el, "Take away"))],
    ["an API key", () => world({ [`${org}/api-keys`]: [key], [`${org}/org-permissions`]: [], [`${org}/key-options?apps=app1`]: options }), <OrgApiKeys orgId="o1" appId="app1" />, `${org}/api-keys`, `DELETE ${org}/api-keys/k1`, async (el) => find("Revoke", await open(el, "Revoke"))],
  ];
  for (const [what, make, ui, list, req, target] of cases) {
    it.each(["resolve", "reject"])(`${what}: held while the list is read, free once that ends (%s)`, async (how) => {
      const tr = make();
      const el = await render(tr, ui);
      const off = () => [...el.querySelectorAll("button")].filter((x) => x.disabled).map((x) => x.textContent);
      const b = await target(el);
      const before = off(); // off for their own reasons (an empty form)
      await click(b);
      tr.slow.add(list);
      await tr.settle(req, "resolve", {});
      const held = async () => (await target(el));
      let again = await held();
      expect(again.disabled, "still held").toBe(true);
      await click(again);
      expect(tr.count(req)).toBe(1);
      tr.slow.delete(list);
      await tr.settle(`GET ${list}`, how, how === "resolve" ? tr.routes[list] : new ScreenError(500, "INTERNAL", "No list."));
      // whatever the screen shows now, nothing in it is left disabled by the change
      for (const x of off()) expect(before, `left disabled: ${x}`).toContain(x);
    });
  }
});

describe("review: the other changes with the same fault are sent once (EXA-2636)", () => {
  it("editing a person's roles", async () => {
    const tr = orgPeople();
    const el = await render(tr, <OrgMembers orgId="o1" />);
    await once(tr, `PUT ${org}/members/u3/roles`, async () => find("Save", await open(el, "Edit roles")));
  });

  it("removing a role", async () => {
    const tr = orgRoles();
    const el = await render(tr, <OrgRoles orgId="o1" appId="a1" />);
    await once(tr, `DELETE ${org}/roles/r1`, async () => find("Remove", el));
  });

  it("company sign-in: save, remove", async () => {
    const tr = world({ [`${org}/sso`]: { connected: true, callbackUrl: "https://x/cb", connection: { displayName: "Acme", issuer: "https://i", clientId: "c", mode: "optional" } } });
    const el = await render(tr, <OrgCompanySignIn orgId="o1" />);
    await once(tr, `PUT ${org}/sso`, async () => find("Save", el));
    await once(tr, `DELETE ${org}/sso`, async () => find("Remove", el));
  });

  const branding = { accent: "", background: "", mode: "auto", language: "auto", hasLogo: false };
  it("branding: save, reset", async () => {
    const tr = world({ [`${org}/branding?app=a1`]: branding });
    const el = await render(tr, <OrgBranding orgId="o1" appId="a1" />);
    await once(tr, `PUT ${org}/branding?app=a1`, async () => find("Save", el));
    await once(tr, `DELETE ${org}/branding?app=a1`, async () => find("Reset override", el));
  });

  it("the sign-in domain: save, remove", async () => {
    const tr = world({ [`${org}/branding`]: branding, [`${org}/addresses`]: { custom: { host: "login.x.com", status: "ready" } } });
    const el = await render(tr, <OrgBranding orgId="o1" />);
    await once(tr, `PUT ${org}/domain`, async () => find("Save", el));
    await once(tr, `DELETE ${org}/domain`, async () => find("Remove", el));
  });

  it("the question before limiting oneself out: Limit it sends one", async () => {
    const tr = world({ ...ownerModel, [`${org}/org-model`]: { newOrgModel: true, builtInRole: "admin" }, "/v1/me": { id: "u2" }, [`${org}/members`]: [{ id: "u2", login: "o@x", role: "admin", builtInRole: "admin" }], [`${org}/app-access`]: [{ appId: "a2", name: "Chat", limited: false, people: [] }] });
    const el = await render(tr, <OrgAppAccess orgId="o1" />);
    await click(el.querySelector('[aria-label="Limit Chat to chosen people"]'));
    await twice(find("Limit it", document.querySelector('[role="alertdialog"]')));
    expect(tr.count(`PUT ${org}/apps/a2/access`)).toBe(1);
  });

  it("the access switches", async () => {
    const tr = appAccess();
    const el = await render(tr, <OrgAppAccess orgId="o1" />);
    await once(tr, `PUT ${org}/apps/a2/access`, async () => el.querySelector('[aria-label="Limit Chat to chosen people"]'));
    const people = world({ ...ownerModel, [`${org}/app-access`]: [{ appId: "a1", name: "Voice", limited: true, people: [] }] });
    const el2 = await render(people, <OrgAppAccess orgId="o1" />);
    await once(people, `PUT ${org}/apps/a1/access/people/u3`, async () => el2.querySelector('[role="switch"][aria-label*="Sara"]'));
  });

  it("a record's access: take away, change conditions, give", async () => {
    const tr = records();
    const el = await render(tr, recordScreen);
    await once(tr, `DELETE ${REC}/access?subjectType=user&subjectId=u9&role=Builder`, async () => find("Take away", await open(el, "Take away")));
    await esc();
    await once(tr, `PUT ${REC}/access`, async () => find("Save conditions", await open(el, "Edit conditions")));
    await esc();
    await once(tr, `PUT ${REC}/access`, async () => {
      const d = await open(el, "Give access");
      await fill(d.querySelector('input[dir="ltr"]'), "u7");
      await click(d.querySelector('[role="radio"][value="Builder"]'));
      return find("Give Builder", d);
    });
  });
});

describe("review: what a mutation could remove (EXA-2636)", () => {
  it("a code asked for by a step that was closed does not hold back the next opening's", async () => {
    const tr = account();
    tr.auto["DELETE /v1/me/authenticator"] = () => { throw new ScreenError(403, "STEP_NEEDED", "Confirm.", { ways: ["sms"] }); };
    const el = await render(tr, page);
    await click(all("Remove", el)[0]);
    await click(find("Send it by SMS", dialog()));
    await esc();
    await click(all("Remove", el)[0]);
    await click(find("Send it by SMS", dialog()));
    expect(tr.count("POST /v1/me/step")).toBe(2);
  });

  it("an emailed code asked for by a closed dialog says nothing in the next", async () => {
    const tr = account({ authenticator: false });
    tr.auto["POST /v1/me/authenticator"] = () => { throw new ScreenError(403, "EMAIL_CHECK_NEEDED", "Check.", { emailCheck: "s•••@acme.test" }); };
    const el = await render(tr, page);
    await click(find("Set up", el));
    await click(find("Email a code to s•••@acme.test", dialog()));
    await esc();
    await click(find("Set up", el));
    await tr.settle("POST /v1/me/confirm/email", "resolve", { codeSentTo: "s•••@acme.test" });
    expect(dialog().querySelector("input"), "no code box for a code this dialog did not ask for").toBeNull();
    expect(find("Email a code to s•••@acme.test", dialog()).disabled).toBe(false);
  });
});

describe("review: closing is never blocked, and a late answer leaves a reopened dialog alone (EXA-2636)", () => {
  it("action confirmation: Cancel works while the app's onVerified runs, and Confirm waits", async () => {
    const tr = world({});
    let cancelled = 0, verified = 0, done;
    const el = await render(tr, <ConfirmAction template="t" onCancel={() => cancelled++} onVerified={() => { verified++; return new Promise((r) => { done = r; }); }} />);
    await tr.answer({ requestId: "r1", channel: "sms", sentTo: "+966•", expiresAt: "2030-01-01T00:00:00Z", channels: ["sms", "voice"] });
    await fill(el.querySelector("input"), "123456");
    await click(find("Confirm", el));
    await tr.answer({ status: "verified" });
    expect(find("Cancel", el).disabled).toBe(false);
    await click(find("Cancel", el));
    expect(cancelled).toBe(1);
    expect(find("Confirm", el).disabled).toBe(true);
    await click(find("Confirm", el));
    expect([verified, tr.count("POST /v1/verifications/r1/check")]).toEqual([1, 1]);
    await act(async () => done());
    await tick();
    expect(find("Confirm", el).disabled).toBe(false);
  });

  it("an invitation sent late does not close a reopened dialog", async () => {
    const tr = orgPeople();
    const el = await render(tr, <OrgMembers orgId="o1" />);
    await click(find("Invite someone", el));
    await fill(dialog().querySelector('input[type="email"]'), "a@x.test");
    await click(find("Continue", dialog()));
    await esc();
    await click(find("Invite someone", el));
    await fill(dialog().querySelector('input[type="email"]'), "b@x.test");
    await tr.answer({});
    expect(dialog()).toBeTruthy();
    expect(dialog().querySelector('input[type="email"]').value).toBe("b@x.test");
  });

  for (const [what, opener, save, req] of [["editing", "Edit", "Save changes", `PATCH ${org}/api-keys/k1`], ["switching off", "Switch off", "Switch off", `POST ${org}/api-keys/k1/disable`]]) {
    it(`a key: closing and reopening while ${what} does not send it again, nor close the new dialog`, async () => {
      const tr = world({ [`${org}/api-keys`]: [key], [`${org}/org-permissions`]: [], [`${org}/key-options?apps=app1`]: options });
      const el = await render(tr, <OrgApiKeys orgId="o1" appId="app1" />);
      const go = async (name) => {
        await click(find(opener, el));
        if (opener === "Edit") await fill(dialog().querySelector("input"), name);
        await click(find(save, dialog()));
      };
      await go("A");
      await click(find("Cancel", dialog()));
      await go("B");
      expect(tr.count(req)).toBe(1);
      await tr.answer({});
      expect(dialog(), "the reopened dialog stays").toBeTruthy();
    });
  }
});

const B = "/v1/orgs/o2";
/** The same person, role and key ids in two organizations. */
function twoOrgs() {
  const routes = {};
  for (const [base, orgName] of [[org, "Alpha"], [B, "Beta"]]) {
    Object.assign(routes, {
      [base]: { name: orgName },
      [`${base}/members`]: [sara], [`${base}/invitations`]: [], [`${base}/givable-roles`]: { roles: [{ id: `${orgName}-role`, name: `${orgName} role`, space: "organization", spaceName: orgName, orgPermissions: [], permissions: [], canGive: true }] },
      [`${base}/members/u3/second-steps`]: { authenticator: true, phone: false, passkeys: 0, recoveryCodes: 0 },
      [`${base}/apps/a1/roles`]: [{ id: "r1", orgId: "o", name: "Lead", permissions: [] }], [`${base}/apps/a1/permissions`]: [{ id: "p1", key: "a:read", name: "Read" }], [`${base}/org-permissions`]: [], [`${base}/app-roles?app=a1`]: [],
      [`${base}/org-model`]: { newOrgModel: true, builtInRole: "owner" },
      [`${base}/api-keys`]: [key], [`${base}/key-options?apps=app1`]: options,
      [`${base}/suborgs`]: [], [`${base}/sso`]: { connected: false, callbackUrl: "x" },
      [`${base}/branding`]: { accent: "", background: "", mode: "auto", language: "auto", hasLogo: false }, [`${base}/addresses`]: {},
      [`${base}/handovers?status=open`]: [],
      [`${base}/records/project/p_1/access`]: [], [`${base}/records/project/p_1`]: { type: "project", id: "p_1", org: "o" },
    });
  }
  routes["/v1/me"] = { id: "u1" };
  return world(routes);
}
const toB = (tr) => tr.calls.filter((c) => c[0] !== "GET" && String(c[1]).startsWith(B));
const typed = () => [...document.querySelectorAll("input")].map((i) => i.value).join("|");

describe("review 2: another organization starts afresh: nothing typed for one is sent to the other (EXA-2636)", () => {
  const press1 = async (el, label) => click(find(label, el));
  const cases = [
    ["a password reset (a row's dialog)", (o) => <OrgMembers orgId={o} />, async (el) => { await press1(el, "Reset password"); await fill(dialog().querySelector('input[type="password"]'), "Secret-of-Alpha-1"); }],
    ["a person's roles (a row's dialog)", (o) => <OrgMembers orgId={o} />, async (el) => { await press1(el, "Edit roles"); await click(dialog().querySelector('[role="checkbox"]')); }],
    ["a clone of a role (the roles table)", (o) => <OrgRoles orgId={o} appId="a1" />, async (el) => { await press1(el, "Clone"); await fill(dialog().querySelector("input"), "Of Alpha"); }],
    ["an invitation", (o) => <OrgMembers orgId={o} />, async (el) => { await press1(el, "Invite someone"); await fill(dialog().querySelector('input[type="email"]'), "a@alpha.test"); }],
    ["a new role", (o) => <OrgRoles orgId={o} appId="a1" />, async (el) => { await press1(el, "New role"); await fill(dialog().querySelector("input"), "Alpha role"); }],
    ["a key being edited", (o) => <OrgApiKeys orgId={o} appId="app1" />, async (el) => { await press1(el, "Edit"); await fill(dialog().querySelector("input"), "Alpha name"); }],
    ["a new key", (o) => <OrgApiKeys orgId={o} appId="app1" />, async (el) => { await press1(el, "New API key"); await fill(dialog().querySelector("input"), "Alpha server"); }],
    ["a child organization", (o) => <OrgSubOrgs orgId={o} />, async (el) => { await press1(el, "New child organization"); await fill(dialog().querySelector("input"), "Alpha child"); }],
    ["a handover", (o) => <OrgHandover orgId={o} />, async (el) => { await press1(el, "Hand over admin role"); await fill(dialog().querySelector('input[type="email"]'), "a@alpha.test"); }],
    ["company sign-in", (o) => <OrgCompanySignIn orgId={o} />, async (el) => { await fill(el.querySelectorAll("input")[1], "Alpha directory"); }],
    ["branding", (o) => <OrgBranding orgId={o} />, async (el) => { await fill(el.querySelector('input[placeholder="#2450C7"]'), "#123456"); }],
    ["the sign-in domain", (o) => <OrgBranding orgId={o} />, async (el) => { await fill(el.querySelector('input[placeholder="login.partner.com"]'), "login.alpha.test"); }],
    ["a record's access", (o) => <RecordAccess orgId={o} record="project:p_1" />, async (el) => { await press1(el, "Give access"); }],
  ];
  for (const [what, ui, type] of cases) {
    it(what, async () => {
      const tr = twoOrgs();
      const el = await render(tr, ui("o1"));
      await type(el);
      await el.show(ui("o2"));
      expect(dialog(), "the dialog is gone").toBeFalsy();
      expect(typed()).not.toMatch(/Alpha|alpha|#123456/);
      expect(toB(tr)).toEqual([]);
    });
  }

  it("a change running for one holds nothing back in the other, and its late answer says nothing there", async () => {
    const tr = twoOrgs();
    tr.routes[`${org}/invitations`] = tr.routes[`${B}/invitations`] = [{ id: "i1", email: "n@shop.test", role: "member", status: "pending" }];
    const el = await render(tr, <OrgMembers orgId="o1" />);
    await click(find("Withdraw", el));
    await el.show(<OrgMembers orgId="o2" />);
    expect(find("Withdraw", el).disabled).toBe(false);
    await tr.fail(new ScreenError(500, "INTERNAL", "Alpha failed."));
    expect(el.textContent).not.toContain("Alpha failed.");
    await click(find("Withdraw", el));
    expect(tr.count(`DELETE ${B}/invitations/i1`)).toBe(1);
  });

  it("a change that succeeds after the organization was switched leaves nothing listening on the page", async () => {
    const tr = twoOrgs();
    tr.routes[`${org}/invitations`] = tr.routes[`${B}/invitations`] = [{ id: "i1", email: "n@shop.test", role: "member", status: "pending" }];
    const el = await render(tr, <OrgMembers orgId="o1" />);
    const listening = new Set();
    const add = document.addEventListener, remove = document.removeEventListener;
    document.addEventListener = function (type, fn, o) { if (type === "pointerdown" && String(fn).includes("Tab")) listening.add(fn); return add.call(this, type, fn, o); };
    document.removeEventListener = function (type, fn, o) { if (type === "pointerdown") listening.delete(fn); return remove.call(this, type, fn, o); };
    try {
      await click(find("Withdraw", el));
      await el.show(<OrgMembers orgId="o2" />);
      await tr.answer({});
      await tick();
      expect(listening.size).toBe(0);
      expect(find("Withdraw", el).disabled).toBe(false);
    } finally {
      document.addEventListener = add;
      document.removeEventListener = remove;
    }
  });

  it("the same apps in another order are the same screen: a key shown once stays", async () => {
    const tr = twoOrgs();
    for (const q of ["app1,app2", "app2,app1", "app2,app1,app2"]) tr.routes[`${org}/key-options?apps=${q.split(",").join(",")}`] = options;
    tr.routes[`${org}/key-options?apps=app2,app1`] = options;
    const el = await render(tr, <OrgApiKeys orgId="o1" appIds={["app1", "app2"]} />);
    await click(find("New API key", el));
    await fill(dialog().querySelector("input"), "Server");
    await click(dialog().querySelector('[aria-label="Read"]'));
    await click(find("Create key", dialog()));
    await tr.answer({ secret: "qk_shown_once" });
    await el.show(<OrgApiKeys orgId="o1" appIds={["app2", "app1", "app2"]} />);
    expect(dialog(), "the dialog stays").toBeTruthy();
    expect(dialog().querySelector("input").value).toBe("qk_shown_once");
  });

  it("useColumns: the cells are drawn anew when the scope changes, and kept when it does not", async () => {
    let made = 0;
    function Cell() {
      const [n] = useState(() => ++made);
      return <span data-n={n}>{n}</span>;
    }
    function Grid({ scope }) {
      const cols = useColumns([{ field: "id", header: "Id", render: () => <Cell /> }], scope);
      return <Table data={[{ id: "1" }]} columns={cols} getRowId={(r) => r.id} />;
    }
    const tr = world({});
    const el = await render(tr, <Grid scope="o1" />);
    await el.show(<Grid scope="o1" />);
    expect(made).toBe(1);
    await el.show(<Grid scope="o2" />);
    expect(made).toBe(2);
  });
});

describe("review 2: the focus and the headers (EXA-2636)", () => {
  it("a removed row: the focus goes to its section's heading, which stops being focusable when left", async () => {
    const tr = account({}, { "/v1/me/sessions": sessions });
    const el = await render(tr, <MyAccount tokens={false} activity={false} />);
    await press(all("Sign out", el)[0]);
    tr.routes["/v1/me/sessions"] = [sessions[1]];
    await tr.answer({});
    await tick();
    const heading = [...el.querySelectorAll("h3")].find((h) => h.textContent === "Where you're signed in");
    expect(heading, "the heading").toBeTruthy();
    expect(document.activeElement).toBe(heading);
    await act(async () => { heading.blur(); });
    expect(heading.hasAttribute("tabindex")).toBe(false);
  });

  it("a section that is gone: the focus is not put around the whole page", async () => {
    const tr = account({ authenticator: false, phone: undefined, passkeysHere: false, passkeys: [{ id: "pk1", name: "Mac" }] });
    const el = await render(tr, page);
    await press(find("Remove", el));
    await loseFocus();
    tr.routes["/v1/me/security"] = { ...security, authenticator: false, phone: undefined, passkeysHere: false, passkeys: [] };
    await tr.answer({});
    await tick();
    expect(document.activeElement).toBe(document.body);
    expect(el.querySelector("[tabindex='-1']")).toBeNull();
  });

  it("the focus is never put behind an open dialog", async () => {
    const tr = account();
    const el = await render(tr, page);
    const codes = find("Make new codes", el);
    await press(codes);
    await click(all("Rename", el)[0]); // a dialog of another section, opened meanwhile
    expect(dialog()).toBeTruthy();
    let asked = 0;
    codes.focus = () => asked++;
    await act(async () => { const at = document.activeElement; at.blur(); });
    await tr.fail();
    await tick();
    expect(asked).toBe(0);
  });

  it("the column headers follow the language", async () => {
    const tr = world({ "/v1/me/tokens": tokenList, "/v1/me/orgs": [] });
    const el = await render(tr, <MyTokens />);
    const heads = () => [...el.querySelectorAll("th")].map((h) => h.textContent).join("|");
    const english = heads();
    await el.show(<MyTokens />, "ar");
    expect(heads()).not.toBe(english);
  });

  it("the handover's success is shown: its dialog stays while the list is read again", async () => {
    const tr = world({ [`${org}/handovers?status=open`]: [] });
    const el = await render(tr, <OrgHandover orgId="o1" />);
    await click(find("Hand over admin role", el));
    await fill(dialog().querySelector('input[type="email"]'), "new@shop.test");
    await click(find("Hand over admin role", dialog()));
    tr.slow.add(`${org}/handovers?status=open`);
    await tr.answer({ invited: true });
    expect(dialog(), "stays while the list is read").toBeTruthy();
    tr.slow.clear();
    await tr.settle(`GET ${org}/handovers?status=open`, "resolve", [{ id: "h1", newEmail: "new@shop.test", outgoingEmails: [], allAdmins: true, then: "member", status: "pending", expiresAt: "2030-01-01T00:00:00Z" }]);
    expect(dialog().textContent).toContain("new@shop.test");
    await click(find("Done", dialog()));
    expect(dialog()).toBeFalsy();
  });
});
