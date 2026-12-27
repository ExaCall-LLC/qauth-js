import { describe, it, expect } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QAuthScreens, MyAccount, ScreenError, createTransport } from "../dist/index.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

async function render(ui) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(ui); });
  await tick();
  return { el, unmount: () => act(async () => { root.unmount(); el.remove(); }) };
}

const button = (text) => [...document.body.querySelectorAll("button")].find((b) => b.textContent === text);
const click = async (b) => { expect(b).toBeTruthy(); await act(async () => { b.click(); }); await tick(); };
const type = async (value) => {
  const input = [...document.body.querySelectorAll('[role="dialog"] input')].pop();
  expect(input).toBeTruthy();
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  await act(async () => { set.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
  return input;
};
const submit = async (input) => { await act(async () => { input.form.requestSubmit(); }); await tick(); };

// qAuth refuses the named calls until a step passes; code "123456" (or the recovery code) passes it
function refusing(security, ways, refused) {
  const calls = [];
  let shown = false;
  return {
    calls,
    get: async (p) => (p === "/v1/me/security" ? security : []),
    send: async (m, p, b) => {
      calls.push([m, p, b]);
      if (p === "/v1/me/step") return ["sms", "call", "whatsapp"].includes(b.way) ? { way: b.way, step: "st1", sentTo: "+966•••••5678" } : { way: b.way };
      if (p === "/v1/me/step/verify") {
        if (b.code !== "123456" && b.code !== "REC-OVER") throw new ScreenError(422, "VALIDATION_ERROR", "That code is not right.");
        shown = true;
        return { confirmed: true };
      }
      if (!shown && refused.includes(`${m} ${p}`)) throw new ScreenError(403, "STEP_NEEDED", "To change this, confirm it's you with your second step.", { ways });
      if (p === "/v1/me/recovery-codes") return { codes: ["AAAA-BBBB"] };
      if (p === "/v1/me/authenticator" && m === "POST") return { uri: "otpauth://totp/x?secret=ABC", secret: "ABC" };
      return { removed: true };
    },
  };
}

const base = { email: "s@acme.test", hasPassword: true, companyManaged: false, authenticator: true, recoveryCodes: 3, phone: "+966•••••5678", passkeys: [{ id: "pk1", name: "Mac" }], offered: { authenticator: true, phone: true, phoneEdit: true } };

describe("STEP_NEEDED: the screens ask for the second step, then do what was pressed", () => {
  it("making recovery codes, with the authenticator app: wrong code, then right, and the codes show without pressing again", async () => {
    const tr = refusing(base, ["code", "sms", "recovery"], ["POST /v1/me/recovery-codes"]);
    const { el, unmount } = await render(<QAuthScreens transport={tr}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>);
    await click([...el.querySelectorAll("button")].find((b) => /new codes/i.test(b.textContent)));
    expect(document.body.textContent).toContain("confirm it's you with your second step");
    await submit(await type("000000"));
    expect(document.body.textContent).toContain("That code is not right.");
    await submit(await type("123456"));
    expect(el.textContent).toContain("AAAA-BBBB");
    expect(tr.calls.filter((c) => c[1] === "/v1/me/recovery-codes").length).toBe(2);
    await unmount();
  });

  for (const [what, path, index] of [["the authenticator", "/v1/me/authenticator", 0], ["the phone", "/v1/me/phone", 1], ["a passkey", "/v1/me/passkeys/pk1", 2]]) {
    it(`removing ${what}, with a text`, async () => {
      const tr = refusing(base, ["sms", "call"], [`DELETE ${path}`]);
      const { el, unmount } = await render(<QAuthScreens transport={tr}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>);
      await click([...el.querySelectorAll("button")].filter((b) => b.textContent === "Remove")[index]);
      await click(button("Send it by SMS"));
      expect(document.body.textContent).toContain("+966•••••5678");
      await submit(await type("123456"));
      expect(tr.calls.filter((c) => c[0] === "DELETE" && c[1] === path).length).toBe(2);
      expect(tr.calls.find((c) => c[1] === "/v1/me/step/verify")[2]).toEqual({ way: "sms", step: "st1", code: "123456" });
      await unmount();
    });
  }

  it("setting up an authenticator, with a recovery code chosen as another way", async () => {
    const tr = refusing({ ...base, authenticator: false }, ["call", "recovery"], ["POST /v1/me/authenticator"]);
    const { el, unmount } = await render(<QAuthScreens transport={tr}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>);
    await click([...el.querySelectorAll("button")].find((b) => /set up/i.test(b.textContent)));
    await click(button("Use a recovery code"));
    await submit(await type("REC-OVER"));
    expect(el.textContent).toContain("ABC");
    await unmount();
  });

  it("closing the dialog changes nothing", async () => {
    const tr = refusing(base, ["code"], ["DELETE /v1/me/authenticator"]);
    const { el, unmount } = await render(<QAuthScreens transport={tr}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>);
    await click([...el.querySelectorAll("button")].find((b) => b.textContent === "Remove"));
    await act(async () => { document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await tick();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(tr.calls.filter((c) => c[0] === "DELETE").length).toBe(1);
    await unmount();
  });

  const stubPasskey = (get) => {
    Object.defineProperty(window.navigator, "credentials", { configurable: true, value: { get, create: get } });
    window.PublicKeyCredential = window.PublicKeyCredential || function () {};
  };
  const answer = async () => ({
    id: "k", type: "public-key", rawId: new Uint8Array([1]).buffer,
    response: { clientDataJSON: new Uint8Array([1]).buffer, authenticatorData: new Uint8Array([1]).buffer, signature: new Uint8Array([1]).buffer },
  });
  const passkeyWorld = (ways) => {
    const tr = refusing(base, ways, ["POST /v1/me/recovery-codes"]);
    const send = tr.send;
    let shown = false;
    tr.send = async (m, p, b) => {
      if (p === "/v1/me/step" && b.way === "passkey") { tr.calls.push([m, p, b]); return { way: "passkey", step: "pk-step", options: { publicKey: { challenge: "AA" } } }; }
      if (p === "/v1/me/step/verify" && b.way === "passkey") { tr.calls.push([m, p, b]); shown = true; return { confirmed: true }; }
      if (shown && p === "/v1/me/recovery-codes") { tr.calls.push([m, p, b]); return { codes: ["AAAA-BBBB"] }; }
      return send(m, p, b);
    };
    return tr;
  };
  const newCodes = (el) => [...el.querySelectorAll("button")].find((b) => /new codes/i.test(b.textContent));

  it("with a passkey: the browser is asked, and the change runs again by itself", async () => {
    stubPasskey(answer);
    const tr = passkeyWorld(["passkey"]);
    const { el, unmount } = await render(<QAuthScreens transport={tr}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>);
    await click(newCodes(el));
    await click(button("Use my passkey"));
    expect(el.textContent).toContain("AAAA-BBBB");
    expect(tr.calls.find((c) => c[1] === "/v1/me/step")[2]).toEqual({ way: "passkey", origin: window.location.origin });
    expect(tr.calls.find((c) => c[1] === "/v1/me/step/verify")[2].step).toBe("pk-step");
    await unmount();
  });

  it("a passkey this browser can't use, with nothing else: says what to do instead", async () => {
    stubPasskey(async () => { throw new DOMException("no", "SecurityError"); });
    const { el, unmount } = await render(<QAuthScreens transport={passkeyWorld(["passkey"])}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>);
    await click(newCodes(el));
    await click(button("Use my passkey"));
    expect(document.body.textContent).toContain("Your passkey can't be used on this page. Ask your administrator.");
    expect(document.body.textContent).not.toContain("Sign in again");
    await unmount();
  });

  it("no way at all: says what to do instead", async () => {
    const { el, unmount } = await render(<QAuthScreens transport={refusing(base, [], ["POST /v1/me/recovery-codes"])}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>);
    await click(newCodes(el));
    expect(document.body.textContent).toContain("Ask your administrator.");
    expect(document.body.textContent).not.toContain("Sign in again");
    await unmount();
  });

  it.each([
    ["en", ["email"], "Confirm your email first: we can send you a code.", "second step"],
    ["ar", ["email", "recovery"], "أكّد بريدك الإلكتروني أولاً: يمكننا إرسال رمز إليك.", "خطوتك الثانية"],
  ])("someone with no second step yet is asked to confirm the email (%s)", async (locale, ways, says, never) => {
    const { el, unmount } = await render(<QAuthScreens locale={locale} transport={refusing(base, ways, ["DELETE /v1/me/authenticator"])}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>);
    await click([...el.querySelectorAll("button")].find((b) => b.textContent === (locale === "ar" ? "إزالة" : "Remove")));
    const text = document.body.querySelector('[role="dialog"]').textContent;
    expect(text).toContain(says);
    expect(text).not.toContain(never);
    await unmount();
  });

  it("in Arabic, with the field focused for the keyboard", async () => {
    const { el, unmount } = await render(<QAuthScreens locale="ar" transport={refusing(base, ["code", "recovery"], ["DELETE /v1/me/authenticator"])}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>);
    await click([...el.querySelectorAll("button")].find((b) => b.textContent === "إزالة"));
    const text = document.body.querySelector('[role="dialog"]').textContent;
    expect(text).toContain("بخطوتك الثانية");
    expect(document.body.querySelector('[role="dialog"]').getAttribute("dir")).toBe("rtl");
    expect(text).toContain("استخدم رمز استرداد");
    expect(document.activeElement.tagName).toBe("INPUT");
    await unmount();
  });

  // closing while qAuth checks the code: nothing runs afterwards
  for (const [how, leave] of [
    ["Escape", async () => { await act(async () => { document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); }); }],
    ["the close button", async () => { await click(document.body.querySelector('[role="dialog"] button[aria-label]')); }],
    ["leaving the page", async (unmount) => { await unmount(); }],
  ]) {
    it(`closed by ${how} while the code is checked: the change does not run`, async () => {
      const tr = refusing(base, ["code"], ["POST /v1/me/recovery-codes"]);
      const send = tr.send;
      let release;
      const held = new Promise((r) => { release = r; });
      tr.send = async (m, p, b) => { if (p === "/v1/me/step/verify") await held; return send(m, p, b); };
      const { el, unmount } = await render(<QAuthScreens transport={tr}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>);
      await click(newCodes(el));
      const input = await type("123456");
      input.focus();
      await submit(input);
      let gone = false;
      const once = async () => { gone = true; await unmount(); };
      await leave(once);
      await act(async () => { release(); });
      await tick();
      expect(tr.calls.filter((c) => c[1] === "/v1/me/recovery-codes").length).toBe(1);
      if (!gone) await unmount();
    });
  }
});

describe("the step window: the keyboard focus, and qAuth's refusals in the screen's language", () => {
  const esc = () => act(async () => { document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  const named = (el, re) => [...el.querySelectorAll("button")].find((b) => re.test(b.textContent));

  it("closing it puts the focus back on the button that was pressed", async () => {
    const tr = refusing(base, ["code"], ["POST /v1/me/recovery-codes"]);
    const { el, unmount } = await render(<QAuthScreens transport={tr}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>);
    const pressed = named(el, /new codes/i);
    await click(pressed);
    expect(document.activeElement).not.toBe(pressed);
    await esc();
    await tick();
    expect(document.activeElement).toBe(pressed);
    await unmount();
  });

  it("when the pressed button is gone after the change, the focus goes to the nearest control left", async () => {
    const tr = refusing(base, ["code"], ["DELETE /v1/me/passkeys/pk1"]);
    let removed = false;
    const send = tr.send;
    tr.send = async (m, p, b) => {
      const out = await send(m, p, b);
      if (m === "DELETE" && p === "/v1/me/passkeys/pk1") removed = true;
      return out;
    };
    const two = [...base.passkeys, { id: "pk2", name: "Phone key" }];
    tr.get = async (p) => (p === "/v1/me/security" ? { ...base, passkeys: removed ? [two[1]] : two } : []);
    const { el, unmount } = await render(<QAuthScreens transport={tr}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>);
    // the Remove button of the row named "Mac"
    let row = [...el.querySelectorAll("*")].find((e) => e.childElementCount === 0 && e.textContent === "Mac");
    while (row && !named(row, /^Remove$/)) row = row.parentElement;
    const pressed = named(row, /^Remove$/);
    await click(pressed);
    if (!document.body.querySelector('[role="dialog"] input')) await click(button("Remove"));
    await submit(await type("123456"));
    await tick();
    expect(removed).toBe(true);
    expect(pressed.isConnected).toBe(false);
    expect(document.activeElement).not.toBe(document.body);
    expect(el.contains(document.activeElement)).toBe(true);
    await unmount();
  });

  it.each([
    ["STEP_CODE_WRONG", "That code is not right.", "هذا الرمز غير صحيح."],
    ["STEP_TRIES", "Too many wrong codes. Ask for a new one.", "رموز خاطئة كثيرة. اطلب رمزًا جديدًا."],
    ["STEP_LOCKED", "Too many tries. Wait a while, then try again.", "محاولات كثيرة."],
    ["STEP_CODE_EXPIRED", "That code is no longer valid.", "لم يعد هذا الرمز صالحًا."],
    ["SOMETHING_NEW", "qAuth's own words", "qAuth's own words"],
  ])("a refusal %s is said in the screen's language", async (code, en, ar) => {
    for (const [locale, says, remove] of [["en", en, "Remove"], ["ar", ar, "إزالة"]]) {
      const tr = refusing(base, ["code"], ["DELETE /v1/me/authenticator"]);
      const send = tr.send;
      tr.send = async (m, p, b) => {
        if (p === "/v1/me/step/verify") throw new ScreenError(422, code, "qAuth's own words");
        return send(m, p, b);
      };
      const { el, unmount } = await render(<QAuthScreens locale={locale} transport={tr}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>);
      await click(named(el, new RegExp(`^${remove}$`)));
      await submit(await type("000000"));
      expect(document.body.querySelector('[role="dialog"]').textContent).toContain(says);
      await unmount();
    }
  });
});

describe("the default transport", () => {
  it("asks qAuth for its texts in the screen's language", async () => {
    const seen = [];
    const t = createTransport("/qauth", async (url, init) => { seen.push(init.headers); return new Response(JSON.stringify({ success: true, data: {} })); }, "ar");
    await t.get("/v1/me/security");
    expect(seen[0]["accept-language"]).toBe("ar");
  });
});
