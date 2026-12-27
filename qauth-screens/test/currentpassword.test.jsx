import { describe, it, expect } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QAuthScreens, MyAccount, RecentActivity, ScreenError } from "../dist/index.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const security = (hasPassword) => ({ email: "a@b.test", hasPassword, companyManaged: false, authenticator: false, recoveryCodes: 0, passkeys: [], offered: { authenticator: false, phone: false } });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

async function render(tr, locale, ui = <MyAccount sessions={false} tokens={false} activity={false} />) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(<QAuthScreens transport={tr} locale={locale}>{ui}</QAuthScreens>); });
  await settle();
  return el;
}

async function change(el) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  await act(async () => {
    for (const i of el.querySelectorAll('input[type="password"]')) { set.call(i, "Pw-123456789!"); i.dispatchEvent(new Event("input", { bubbles: true })); }
  });
  await act(async () => [...el.querySelectorAll("button")].find((b) => ["Change password", "تغيير كلمة المرور"].includes(b.textContent)).click());
  await settle();
}

describe("changing the password and the current one (EXA-2669)", () => {
  for (const [code, en, ar] of [
    ["CURRENT_PASSWORD_REQUIRED", "Enter your current password.", "أدخل كلمة المرور الحالية."],
    ["CURRENT_PASSWORD_WRONG", "The current password is not right.", "كلمة المرور الحالية غير صحيحة."],
    ["CURRENT_PASSWORD_TRIES", "Too many wrong tries.", "محاولات خاطئة كثيرة."],
  ]) {
    for (const [locale, said] of [["en", en], ["ar", ar]]) {
      it(`${code} is said at the field (${locale})`, async () => {
        const tr = { get: async () => security(true), send: async () => { throw new ScreenError(422, code, "server words"); } };
        const el = await render(tr, locale);
        await change(el);
        const field = el.querySelector('input[autocomplete="current-password"]');
        expect(field.getAttribute("aria-invalid")).toBe("true");
        expect(el.textContent).toContain(said);
        expect(el.textContent).not.toContain("server words");
      });
    }
  }

  it("a fault on qAuth's side is said in the screen's words, not at the field (ar)", async () => {
    const tr = { get: async () => security(true), send: async () => { throw new ScreenError(503, "CHECK_UNAVAILABLE", "server words"); } };
    const el = await render(tr, "ar");
    await change(el);
    expect(el.textContent).toContain("لم يتغير شيء");
    expect(el.querySelector('input[autocomplete="current-password"]').getAttribute("aria-invalid")).not.toBe("true");
  });

  it("someone with no password is asked for none; once set, the current one is asked", async () => {
    let has = false;
    const sent = [];
    const tr = { get: async () => security(has), send: async (m, p, b) => { sent.push(b); has = true; return {}; } };
    const el = await render(tr, "en");
    expect(el.querySelector('input[autocomplete="current-password"]')).toBeNull();
    await change(el);
    expect(sent).toEqual([{ new: "Pw-123456789!" }]);
    expect(el.querySelector('input[autocomplete="current-password"]')).not.toBeNull();
    expect(el.textContent).toContain("Your password was changed.");
  });

  it("Recent activity names a refused change as not done", async () => {
    const tr = { get: async () => [{ id: 1, type: "me.password.updated", result: "refused", reason: "CURRENT_PASSWORD_WRONG", at: "2026-12-27T10:00:00Z" }], send: async () => ({}) };
    const el = await render(tr, "en", <RecentActivity />);
    expect(el.textContent).toContain("Not done: current password");
  });
});
