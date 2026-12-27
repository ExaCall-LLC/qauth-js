import { describe, it, expect, afterEach } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { QAuthScreens, MyAccount, RecentActivity, IdleWarning, ScreenError, translator } from "../dist/index.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const wait = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
let mounted = [];
async function render(ui) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(ui); });
  await wait();
  const m = { el, unmount: () => act(async () => { root.unmount(); el.remove(); }) };
  mounted.push(m);
  return m;
}
afterEach(async () => { for (const m of mounted) await m.unmount(); mounted = []; document.body.innerHTML = ""; });

const buttons = () => [...document.body.querySelectorAll("button")];
const button = (text) => buttons().find((b) => b.textContent === text);
const click = async (b) => { expect(b).toBeTruthy(); await act(async () => { b.click(); }); await wait(); };
const dialogs = () => [...document.body.querySelectorAll('[role="dialog"],[role="alertdialog"]')];
const said = () => document.body.textContent;

const base = { email: "s@acme.test", hasPassword: true, companyManaged: false, authenticator: false, recoveryCodes: 0, passkeys: [{ id: "pk1", name: "Mac" }], offered: { authenticator: true, phone: true, phoneEdit: true } };
const refuse = (status, code, message = code, data) => new ScreenError(status, code, message, data);

// a change that needs the step; `begin` answers POST /v1/me/step
function stepping(ways, begin) {
  const calls = [];
  return {
    calls,
    get: async (p) => (p === "/v1/me/security" ? base : []),
    send: async (m, p, b) => {
      calls.push([m, p, b]);
      if (p === "/v1/me/step") return begin(b);
      if (p === "/v1/me/step/verify") return { confirmed: true };
      if (!calls.some((c) => c[1] === "/v1/me/step/verify")) throw refuse(403, "STEP_NEEDED", "x", { ways });
      return { removed: true };
    },
  };
}
const account = (tr, props = {}) => <QAuthScreens transport={tr} {...props}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>;
const remove = async (el) => click([...el.querySelectorAll("button")].find((b) => b.textContent === "Remove"));

function passkeys(get) {
  window.PublicKeyCredential = window.PublicKeyCredential ?? function () {};
  Object.defineProperty(navigator, "credentials", { configurable: true, value: { get, create: get } });
}
const assertion = () => {
  const buf = new Uint8Array([1]).buffer;
  return { id: "c", rawId: buf, type: "public-key", response: { clientDataJSON: buf, authenticatorData: buf, signature: buf }, getClientExtensionResults: () => ({}) };
};
const options = { publicKey: { challenge: "AAAA" } };

describe("a passkey this page can't use (EXA-2621)", () => {
  const NOT_HERE = "Your passkey can't be used on this page. Sign in again with your passkey, then make the change again.";

  for (const [what, begin] of [
    ["the server refuses the page's address", () => { throw refuse(403, "ORIGIN_NOT_ALLOWED", "Passkeys can't be used on https://x.test. Confirm with a code instead."); }],
    ["the passkeys are of another address", () => { throw refuse(422, "STEP_WAY_UNAVAILABLE"); }],
    ["the browser refuses the address", () => ({ way: "passkey", step: "s", options })],
  ]) {
    it(`${what}: says what to do, with Sign in again, and signs in only when pressed`, async () => {
      passkeys(async () => { throw new DOMException("bad rp", "SecurityError"); });
      let signIns = 0;
      const tr = stepping(["passkey"], begin);
      const { el } = await render(account(tr, { onSignInAgain: () => signIns++ }));
      await remove(el);
      await click(button("Use my passkey"));
      expect(said()).toContain(NOT_HERE);
      expect(said()).not.toContain("https://x.test");
      expect(button("Use my passkey")).toBeUndefined();
      expect(signIns).toBe(0);
      await click(button("Sign in again"));
      expect(signIns).toBe(1);
      expect(dialogs().length).toBe(0);
      expect(tr.calls.filter((c) => c[0] === "DELETE").length).toBe(1);
    });
  }

  it("without onSignInAgain: the words, no button", async () => {
    const tr = stepping(["passkey"], () => { throw refuse(403, "ORIGIN_NOT_ALLOWED"); });
    const { el } = await render(account(tr));
    await remove(el);
    await click(button("Use my passkey"));
    expect(said()).toContain("Your passkey can't be used on this page. Ask your administrator.");
    expect(said()).not.toContain("Sign in again");
    expect(button("Sign in again")).toBeUndefined();
  });

  it("with another way: the passkey goes, the other stays", async () => {
    const tr = stepping(["passkey", "code"], () => { throw refuse(403, "ORIGIN_NOT_ALLOWED"); });
    const { el } = await render(account(tr));
    await remove(el);
    await click(button("Use my passkey"));
    expect(said()).toContain("Your passkey can't be used on this page. Choose another way.");
    expect(button("Use my passkey")).toBeUndefined();
    expect(document.querySelector('[role="dialog"] input')).toBeTruthy();
  });

  it("no way at all from the server: what to do, with Sign in again", async () => {
    let signIns = 0;
    const tr = stepping([], () => ({}));
    const { el } = await render(account(tr, { onSignInAgain: () => signIns++ }));
    await remove(el);
    expect(said()).toContain("Your second step can't be used on this page.");
    await click(button("Sign in again"));
    expect(signIns).toBe(1);
  });

  for (const [what, error] of [["cancelled", "NotAllowedError"], ["aborted", "AbortError"]]) {
    it(`the passkey prompt ${what}: says so and pressing again works`, async () => {
      let tries = 0;
      passkeys(async () => { if (!tries++) throw new DOMException("no", error); return assertion(); });
      const tr = stepping(["passkey"], () => ({ way: "passkey", step: "s", options }));
      const { el } = await render(account(tr));
      await remove(el);
      await click(button("Use my passkey"));
      expect(said()).toContain("That passkey wasn't confirmed. Press the button to try again.");
      expect(said()).not.toContain("on this page");
      expect(said()).not.toContain("private window");
      await click(button("Use my passkey"));
      expect(tr.calls.filter((c) => c[0] === "DELETE").length).toBe(2);
    });
  }
});

describe("an ended sign-in: 401 (EXA-2621)", () => {
  const session = { id: "x1", createdAt: "2026-12-01T10:00:00Z", lastUsed: "2026-12-01T10:00:00Z", device: "Test Mac" };
  function ending(error) {
    let over = false;
    return {
      end: () => { over = true; },
      get: async (p) => {
        if (over) throw error();
        if (p === "/v1/me/security") return base;
        if (p === "/v1/me/sessions") return [session];
        if (p.endsWith("/state")) return { sessionId: "s1", idleMinutes: 30, maxMinutes: 0, idleSecondsLeft: 1800, maxSecondsLeft: -1 };
        return [];
      },
      send: async () => { if (over) throw error(); over = true; return {}; },
    };
  }
  const mine = (tr, props = {}, extra = null) => <QAuthScreens transport={tr} {...props}><MyAccount tokens={false} activity={false} />{extra}</QAuthScreens>;
  const invalid = () => refuse(401, "UNAUTHORIZED", "The token is invalid or expired.");

  it("Sign out everywhere: says so once, and the rows go", async () => {
    let signIns = 0;
    const { el } = await render(mine(ending(invalid), { onSignInAgain: () => signIns++ }));
    expect(el.textContent).toContain("Test Mac");
    await click(button("Sign out everywhere"));
    expect(dialogs().length).toBe(1);
    expect(said()).toContain("You were signed out");
    expect(el.textContent).not.toContain("Test Mac");
    expect(said()).not.toContain("invalid or expired");
    expect(signIns).toBe(0);
    await click(button("Sign in again"));
    expect(signIns).toBe(1);
  });

  it("on a fresh page: the sign-in is offered, also after the dialog is closed", async () => {
    const tr = ending(invalid);
    tr.end();
    let signIns = 0;
    await render(mine(tr, { onSignInAgain: () => signIns++ }));
    expect(dialogs().length).toBe(1);
    await act(async () => { document.querySelector('[role="dialog"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await wait();
    expect(dialogs().length).toBe(0);
    await click(button("Sign in again"));
    expect(signIns).toBe(1);
  });

  for (const [status, code] of [[401, "ACCOUNT_SUSPENDED"], [401, "BAD_RESPONSE"], [403, "FORBIDDEN"]]) {
    it(`${status} ${code} is not an ended sign-in`, async () => {
      const tr = ending(() => refuse(status, code, "Something else."));
      tr.end();
      await render(mine(tr, { onSignInAgain: () => {} }));
      expect(dialogs().length).toBe(0);
      expect(said()).toContain("Something else.");
    });
  }

  const idle = (onSignIn) => <IdleWarning sessionId="s1" onEnded={() => {}} onSignOut={() => {}} onSignIn={onSignIn} returnAfterSeconds={0} />;

  it("with IdleWarning, a screen's 401 first then the watcher's: one window", async () => {
    const tr = ending(invalid);
    await render(mine(tr, { onSignInAgain: () => {} }, idle(() => {})));
    await click(button("Sign out everywhere"));
    expect(dialogs().length).toBe(1);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await wait(50);
    expect(dialogs().length).toBe(1);
  });

  it("with IdleWarning, the watcher first: one window, also in a second wrapper", async () => {
    const tr = ending(invalid);
    tr.end();
    await render(<><QAuthScreens transport={tr}>{idle(() => {})}</QAuthScreens>{mine(tr, { onSignInAgain: () => {} })}</>);
    await wait(50);
    expect(dialogs().length).toBe(1);
  });

  it("IdleWarning without onSignIn shows no notice of its own calls", async () => {
    const tr = ending(invalid);
    tr.end();
    await render(<QAuthScreens transport={tr} onSignInAgain={() => {}}>{idle(undefined)}</QAuthScreens>);
    await wait(50);
    expect(dialogs().length).toBe(0);
  });

  it("endedNotice={false}: a host with its own notice gets no second window", async () => {
    const tr = ending(invalid);
    tr.end();
    await render(mine(tr, { endedNotice: false }));
    expect(dialogs().length).toBe(0);
  });
});

describe("recent activity in plain words (EXA-2621)", () => {
  const events = ["me.step.verify", "me.step.created", "me.authenticator.created", "me.authenticator.verify", "orgs.members.something_new", "apps.updated", "brand.new.event"]
    .map((type, i) => ({ id: i + 1, type, at: "2026-12-01T10:00:00Z" }));
  for (const [locale, names] of [
    ["en", ["Confirmed it's you", "Second step asked", "Authenticator app setup started", "Organization change", "Administration change", "Other activity"]],
    ["ar", ["تأكيد الهوية", "طلب الخطوة الثانية", "بدء إعداد تطبيق المصادقة", "تغيير في المؤسسة", "تغيير إداري", "نشاط آخر"]],
  ]) {
    it(`no codes (${locale})`, async () => {
      const { el } = await render(<QAuthScreens locale={locale} transport={{ get: async () => events, send: async () => ({}) }}><RecentActivity /></QAuthScreens>);
      for (const n of names) expect(el.textContent).toContain(n);
      expect(el.querySelectorAll("tbody code").length).toBe(0);
      expect(el.textContent).not.toMatch(/me\.|apps\.|brand\.new/);
    });
  }
});

describe("the package's words (EXA-2621)", () => {
  it("never name the product, in either language or script", () => {
    const dir = resolve(__dirname, "../src");
    const bad = [];
    for (const f of readdirSync(dir)) {
      const src = readFileSync(resolve(dir, f), "utf8");
      // message values and literal text, not comments or identifiers
      const code = src.replace(/<QAuthScreens>/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      for (const m of code.matchAll(/"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'|>([^<>{}\n]+)</g)) {
        const s = m[1] ?? m[2] ?? m[3];
        if (/q[- ]?auth[^-_.:\w/]|q[- ]?auth$|كيو ?[أا]وث|كيو ?اوث|قيو ?[أا]وث|[كق]اوث/i.test(s) && !/^[@.\w/-]+$/.test(s)) bad.push(`${f}: ${s}`);
      }
    }
    expect(bad).toEqual([]);
    for (const l of ["en", "ar"]) expect(translator(l)("tokens.ownOnly")).not.toMatch(/qauth/i);
  });
});

describe("iOS does not zoom into the package's fields (EXA-2621)", () => {
  const touch = (on) => { window.matchMedia = (q) => ({ matches: on && q === "(pointer: coarse)", addEventListener() {}, removeEventListener() {} }); };
  for (const on of [true, false]) {
    it(on ? "16px on touch devices, the step's code box too" : "the desktop look is unchanged", async () => {
      touch(on);
      const tr = stepping(["code"], () => ({}));
      const { el } = await render(account(tr));
      await remove(el);
      const inputs = [...document.querySelectorAll("input:not([type=file]):not([type=checkbox])")];
      expect(inputs.length).toBeGreaterThan(3);
      for (const i of inputs) expect(i.style.fontSize).toBe(on ? "16px" : "");
      delete window.matchMedia;
    });
  }
  it("every text field goes through the package's own", () => {
    const dir = resolve(__dirname, "../src");
    const direct = readdirSync(dir).filter((f) => f !== "fields.tsx" && /import \{[^}]*\b(TextInput|Textarea)\b[^}]*\} from "@isdlc\.ai\/ui"/.test(readFileSync(resolve(dir, f), "utf8")));
    expect(direct).toEqual([]);
  });
});

describe("a 401 while a dialog is open, and the way on afterwards (EXA-2621)", () => {
  for (const at of ["/v1/me/step", "/v1/me/step/verify"]) {
    it(`401 UNAUTHORIZED on ${at}: one window`, async () => {
      passkeys(async () => assertion());
      const tr = stepping(["passkey"], () => ({ way: "passkey", step: "s", options }));
      const send = tr.send;
      tr.send = async (m, p, b) => { if (p === at) throw refuse(401, "UNAUTHORIZED", "The token is invalid or expired."); return send(m, p, b); };
      const { el } = await render(account(tr, { onSignInAgain: () => {} }));
      await remove(el);
      await click(button("Use my passkey"));
      expect(dialogs().length).toBe(1);
      expect(said()).toContain("You were signed out");
      expect(said()).not.toContain("wasn't confirmed");
    });
  }

  it("after Sign out everywhere and the window closed, the page still offers to sign in", async () => {
    let over = false, signIns = 0;
    const tr = {
      get: async (p) => { if (over) throw refuse(401, "UNAUTHORIZED"); return p === "/v1/me/security" ? base : []; },
      send: async () => { over = true; return {}; },
    };
    await render(<QAuthScreens transport={tr} onSignInAgain={() => signIns++}><MyAccount tokens={false} activity={false} /></QAuthScreens>);
    await click(button("Sign out everywhere"));
    await act(async () => { document.querySelector('[role="dialog"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await wait();
    expect(dialogs().length).toBe(0);
    await click(button("Sign in again"));
    expect(signIns).toBe(1);
  });
});

describe("recent activity says what happened (EXA-2621)", () => {
  const cases = [
    ["orgs.members.removed", "Removed from an organization"],
    ["accounts.second_steps.reenrol_code_sent", "Code sent"],
    ["accounts.second_steps.reenrolled", "Second step set up after a reset"],
    ["accounts.second_steps.reenrol_unchecked", "Email check skipped after a reset"],
    ["accounts.second_steps.reenrol_channel_changed", "Administration change"],
    ["signin.second_step_way", "Another second step chosen"],
    ["signin.account_removed", "Account removed from a device's list"],
    ["signin.email_code", "Email code accepted"],
    ["codes.sent", "Code sent"], ["codes.wrong", "Wrong code"], ["codes.checked_ok", "Code accepted"],
    ["verification.verified", "Code accepted"], ["verification.locked", "Too many wrong codes"],
    ["token.refresh_refused", "Sign-in not renewed"],
    ["agent.tool.make_org_key", "AI agent activity"], ["agent.grant.created", "AI agent activity"],
  ];
  it.each(cases)("%s", async (type, name) => {
    const { el } = await render(<QAuthScreens transport={{ get: async () => [{ id: 1, type, at: "2026-12-01T10:00:00Z" }], send: async () => ({}) }}><RecentActivity /></QAuthScreens>);
    expect(el.querySelector("tbody").textContent).toContain(name);
  });
});

// the list holds what the reader did and what was done to them (actor is kept only for the reader's own)
const activity = async (event, locale = "en") => {
  const { el } = await render(<QAuthScreens locale={locale} transport={{ get: async () => [{ id: 1, at: "2026-12-01T10:00:00Z", ...event }], send: async () => ({}) }}><RecentActivity /></QAuthScreens>);
  return el.querySelector("tbody tr td:nth-child(2)").textContent;
};

describe("recent activity: done by the reader to someone else, or about the reader (EXA-2621 M1)", () => {
  const cases = [
    ["orgs.members.removed", "Removed from an organization", "You removed someone from an organization", "أزلت شخصًا من مؤسسة"],
    ["accounts.removed", "Account removed", "You removed someone's account", "أزلت حساب شخص"],
    ["account.deleted", "Account removed", "You removed someone's account", "أزلت حساب شخص"],
    ["accounts.second-steps.reset", "Second steps reset", "You reset someone's second steps", "أعدت ضبط الخطوات الثانية لشخص"],
    ["orgs.members.second-steps.reset", "Second steps reset", "You reset someone's second steps", "أعدت ضبط الخطوات الثانية لشخص"],
    ["tenants.admins.second-steps.reset", "Second steps reset", "You reset someone's second steps", "أعدت ضبط الخطوات الثانية لشخص"],
    ["orgs.members.reset-password.created", "Sign-in details reset", "You reset someone's sign-in details", "أعدت ضبط بيانات دخول شخص"],
    ["tenants.admins.password-reset", "Sign-in details reset", "You reset someone's sign-in details", "أعدت ضبط بيانات دخول شخص"],
    ["tenants.admins.one-time-password", "Sign-in details reset", "You reset someone's sign-in details", "أعدت ضبط بيانات دخول شخص"],
    ["accounts.sessions.removed", "Signed out by an administrator", "You signed someone out", "سجّلت خروج شخص"],
    ["accounts.phone.removed", "Phone removed", "You removed someone's phone", "أزلت هاتف شخص"],
    ["orgs.members.phone.removed", "Phone removed", "You removed someone's phone", "أزلت هاتف شخص"],
    ["accounts.phone.updated", "Phone number changed", "You changed someone's phone number", "غيّرت رقم هاتف شخص"],
    ["orgs.members.phone.updated", "Phone number changed", "You changed someone's phone number", "غيّرت رقم هاتف شخص"],
    ["orgs.members.devices.removed", "Device signed out", "You signed out someone's device", "سجّلت خروج جهاز شخص"],
    ["accounts.status.updated", "Account status changed", "You changed someone's account status", "غيّرت حالة حساب شخص"],
    ["tenants.admins.status.updated", "Account status changed", "You changed someone's account status", "غيّرت حالة حساب شخص"],
    ["team.status.updated", "Account status changed", "You changed someone's account status", "غيّرت حالة حساب شخص"],
    ["accounts.unlock", "Account unlocked", "You unlocked someone's account", "فككت قفل حساب شخص"],
    ["accounts.name.updated", "Account details changed", "You changed someone's account details", "عدّلت بيانات حساب شخص"],
    ["orgs.members.password_reset", "Password set by an administrator", "You set someone's password", "عيّنت كلمة مرور شخص"],
    ["accounts.credentials.reset_pair", "Password and second steps both reset", "You reset someone's password and second steps", "أعدت ضبط كلمة مرور شخص وخطواته الثانية"],
    ["accounts.second_steps.reset_unnotified", "Second steps reset without telling the person first", "You reset someone's second steps without telling them first", "أعدت ضبط الخطوات الثانية لشخص دون إبلاغه أولًا"],
    ["users.created", "Account created", "You created an account", "أنشأت حسابًا"],
    ["tenants.admins.removed", "Removed as an administrator", "You removed an administrator", "أزلت مسؤولًا"],
    ["team.removed", "Removed as an administrator", "You removed an administrator", "أزلت مسؤولًا"],
  ];
  it.each(cases)("%s", async (type, about, did, ar) => {
    expect(await activity({ type, target: "me" })).toBe(about); // done to the reader by someone else
    expect(await activity({ type, actor: "me", target: "me" })).toBe(about); // by the reader to themself
    expect(await activity({ type, actor: "me", target: "bob", targetType: "person" })).toBe(did);
    expect(await activity({ type, actor: "me", target: "bob" }, "ar")).toBe(ar);
  });

  it("a device signed out by its own id says neither whose", async () => {
    expect(await activity({ type: "accounts.devices.removed", actor: "me", target: "dev-1", targetType: "device" })).toBe("You signed out a device");
  });

  it("the reader's own events keep their names whatever their target is", async () => {
    expect(await activity({ type: "me.passkeys.removed", actor: "me", target: "pk1" })).toBe("Passkey removed");
    expect(await activity({ type: "me.devices.removed", actor: "me", target: "dev-1" })).toBe("Device signed out");
  });

  it("the alerts about resets say what they are", async () => {
    expect(await activity({ type: "accounts.second_steps.reset_burst", target: "me" })).toBe("Many second-step resets by one person");
    expect(await activity({ type: "accounts.second_steps.reset_unnotified", target: "me" })).toBe("Second steps reset without telling the person first");
    expect(await activity({ type: "accounts.credentials.reset_pair", target: "me" })).toBe("Password and second steps both reset");
  });
});

describe("the review's small points (EXA-2621)", () => {
  const over = () => refuse(401, "UNAUTHORIZED", "The token is invalid or expired.");
  const dead = { get: async () => { throw over(); }, send: async () => { throw over(); } };
  const escape = async () => {
    await act(async () => { document.querySelector('[role="dialog"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await wait();
  };

  it("L1: the window does not say to try again", async () => {
    for (const [l, not] of [["en", "try again"], ["ar", "أعد المحاولة"]]) {
      expect(translator(l)("ended.body")).not.toContain(not);
    }
  });

  it("L2: with endedNotice={false} the app is told", async () => {
    let told = 0;
    await render(<QAuthScreens transport={dead} endedNotice={false} onEnded={() => told++}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>);
    expect(told).toBeGreaterThan(0);
    expect(dialogs().length).toBe(0);
  });

  it("L3: two wrappers, one window, one close", async () => {
    await render(<><QAuthScreens transport={dead}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens><QAuthScreens transport={dead}><RecentActivity /></QAuthScreens></>);
    expect(dialogs().length).toBe(1);
    await escape();
    expect(dialogs().length).toBe(0);
  });

  it("L5, L7, 8b: the words", () => {
    const en = translator("en"), ar = translator("ar");
    expect(en("step.passkeyNotHere")).toContain("or ask your administrator");
    expect(ar("step.passkeyNotHere")).toContain("اطلب من المسؤول");
    expect(en("sso.publicClientHint")).toContain("For some providers this is chosen automatically when you leave the secret empty.");
    expect(ar("sso.publicClientHint")).toContain("ولدى بعض المزوّدين يُختار هذا تلقائيًا عندما تترك السر فارغًا.");
    expect(en("passkey.addedFirst")).toBe("Passkey added. You can use it to sign in.");
    expect(ar("passkey.addedFirst")).toBe("أُضيف مفتاح المرور. يمكنك استخدامه لتسجيل الدخول.");
  });

  // L8: every dialog that waits on the server gives way to the "signed out" window
  const only = async () => {
    expect(dialogs().length).toBe(1);
    expect(said()).toContain("You were signed out");
    expect(said()).not.toContain("Confirm it's you");
  };
  it("L8: the step dialog, typed code", async () => {
    const tr = stepping(["code"], () => ({}));
    const send = tr.send;
    tr.send = async (m, p, b) => { if (p === "/v1/me/step/verify") throw over(); return send(m, p, b); };
    const { el } = await render(account(tr));
    await remove(el);
    const input = document.querySelector('[role="dialog"] input');
    await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(input, "123456"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { input.form.requestSubmit(); });
    await wait();
    await only();
  });
  it("L8: the step dialog, sending a code", async () => {
    const tr = stepping(["sms"], () => { throw over(); });
    const { el } = await render(account(tr));
    await remove(el);
    await click(button("Send it by SMS"));
    await only();
  });

  let asked = 0;
  const emailCheck = (at) => ({
    get: async (p) => (p === "/v1/me/security" ? { ...base, passkeys: [], authenticator: false } : []),
    send: async (m, p, b) => {
      if (p === at && (at !== "/v1/me/authenticator" || asked++)) throw over();
      if (p === "/v1/me/confirm/email") return { waived: true };
      throw refuse(403, "EMAIL_CHECK_NEEDED", "x", { emailCheck: "s•••@acme.test" });
    },
  });
  for (const [what, at, presses] of [["sending the email", "/v1/me/confirm/email", 1], ["repeating the change", "/v1/me/authenticator", 2]]) {
    it(`L8: the email check dialog, ${what}`, async () => {
      asked = 0;
      const { el } = await render(account(emailCheck(at)));
      await click([...el.querySelectorAll("button")].find((b) => /set up/i.test(b.textContent)));
      await click(buttons().find((b) => /^Email a code/.test(b.textContent)));
      if (presses === 2) await click(button("Continue"));
      await only();
    });
  }
});

it("L4: a server error at the passkey step keeps the passkey and says to try again (EXA-2621)", async () => {
  const tr = stepping(["passkey"], () => { throw refuse(500, "INTERNAL_ERROR", "The action failed."); });
  const { el } = await render(account(tr, { onSignInAgain: () => {} }));
  await remove(el);
  await click(button("Use my passkey"));
  expect(said()).toContain("Press the button to try again.");
  expect(said()).not.toContain("on this page");
  expect(button("Use my passkey")).toBeTruthy();
});

describe("an app that finds the sign-in is still there (EXA-2621)", () => {
  const passing = () => refuse(401, "UNAUTHORIZED", "The caller could not be resolved.");
  for (const [what, answer] of [["false", () => false], ["a promise of false", async () => false]]) {
    for (const endedNotice of [true, false]) {
      it(`onEnded answers ${what} (endedNotice ${endedNotice}): the call's own words, no window, the step stays open`, async () => {
        const tr = stepping(["code"], () => ({}));
        const send = tr.send;
        tr.send = async (m, p, b) => { if (p === "/v1/me/step/verify") throw passing(); return send(m, p, b); };
        const { el } = await render(account(tr, { onSignInAgain: () => {}, endedNotice, onEnded: answer }));
        await remove(el);
        const input = document.querySelector('[role="dialog"] input');
        await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(input, "123456"); input.dispatchEvent(new Event("input", { bubbles: true })); });
        await act(async () => { input.form.requestSubmit(); });
        await wait();
        expect(dialogs().length).toBe(1);
        expect(said()).toContain("Confirm it's you");
        expect(said()).toContain("The caller could not be resolved.");
        expect(said()).not.toContain("You were signed out");
      });
    }
  }
});
