// CodeStep (screens 0.29.0, qAuth EXA-1384): "confirm with a code" around an action the app chose.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QAuthScreens, CodeStep, ScreenError, createTransport } from "../dist/index.js";
import { codeDigits, outcomeOf, MIN_CODE_DIGITS } from "../dist/codeStepRules.js";
import { codeStepAr, codeStepEn } from "../dist/i18nCode.js";
import { qauthProxy } from "@isdlc.ai/qauth";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// a clock that stands still until a test moves it: the countdown and the minutes never depend on how fast the machine is
const NOW = Date.parse("2026-01-01T10:00:00Z");
const SENT = { id: "cod_8f2", via: "email", to: "a•••@example.com", purpose: "Transfer 500 SAR", expiresAt: new Date(NOW + 5 * 60_000).toISOString() };

function transport(send) {
  const calls = [];
  return {
    calls,
    get: async () => ({}),
    send: async (m, p, b) => {
      calls.push([m, p, b]);
      return send ? send(m, p, b, calls.length) : { ...SENT, id: "cod_" + calls.length };
    },
  };
}

const mounted = [];
async function render(ui, wait = 20) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  mounted.push(root);
  await act(async () => { root.render(ui); });
  await act(async () => { await new Promise((r) => setTimeout(r, wait)); });
  return el;
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(NOW);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const r of mounted.splice(0)) await act(async () => r.unmount());
  document.body.innerHTML = "";
});

function type(input, value) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  set.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
const button = (el, text) => [...el.querySelectorAll("button")].find((b) => b.textContent.includes(text));
// the isolates around an address or a purpose are checked on their own below; the words are compared without them
const plain = (e) => e.textContent.replace(/[\u2068\u2069]/g, "");
const settle = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const answers = (...list) => { let i = 0; return async () => list[Math.min(i++, list.length - 1)]; };

function app(tr, props = {}, locale = "en") {
  const seen = { attempts: [], confirmed: 0 };
  const onCode = props.onCode ?? (async (a) => (seen.attempts.push(a), { valid: true }));
  const ui = (
    <QAuthScreens transport={tr} locale={locale}>
      <CodeStep purpose="Transfer 500 SAR" onConfirmed={() => seen.confirmed++} {...props} onCode={onCode} />
    </QAuthScreens>
  );
  return { ui, seen };
}

describe("CodeStep", () => {
  it("sends the code on its own, says where it went, takes the code and reports once the app's backend said valid", async () => {
    const tr = transport();
    const seen = { attempts: [], confirmed: 0 };
    const results = [{ valid: false, reason: "wrong", triesLeft: 2 }, { valid: true }];
    const el = await render(
      <QAuthScreens transport={tr}>
        <CodeStep purpose="Transfer 500 SAR" summary="500 SAR to Hesham" onCode={async (a) => (seen.attempts.push(a), results.shift())} onConfirmed={() => seen.confirmed++} />
      </QAuthScreens>,
    );
    expect(tr.calls).toEqual([["POST", "/v1/codes", { purpose: "Transfer 500 SAR", via: "email", lang: "en" }]]);
    for (const s of ["Confirm with a code", "500 SAR to Hesham", "We sent a code to a•••@example.com", "It works once, for 5 minutes.", "Send again in 30 s"]) expect(plain(el)).toContain(s);
    expect(button(el, "Confirm").disabled).toBe(true);
    const input = el.querySelector("input");
    expect(input.getAttribute("autocomplete")).toBe("one-time-code");
    expect(input.getAttribute("inputmode")).toBe("numeric");
    expect(input.getAttribute("dir")).toBe("ltr");
    expect(el.querySelector("label").textContent).toContain("Code"); // the box has its label
    await act(async () => type(input, "9999"));
    expect(button(el, "Confirm").disabled).toBe(false);
    await act(async () => button(el, "Confirm").click());
    await settle();
    expect(seen.attempts).toEqual([{ id: "cod_1", code: "9999", purpose: "Transfer 500 SAR" }]);
    expect(plain(el)).toContain("That code is not right. 2 tries left.");
    expect(el.querySelector("input").value).toBe("");
    expect(seen.confirmed).toBe(0);
    await act(async () => type(el.querySelector("input"), "123456")); // the whole code: it goes at once
    await settle();
    expect(seen.attempts[1]).toEqual({ id: "cod_1", code: "123456", purpose: "Transfer 500 SAR" });
    expect(seen.confirmed).toBe(1);
    expect(plain(el)).toContain("Confirmed.");
    // the window only sends codes: the check is the app's backend's
    expect(tr.calls.every(([m, p]) => m === "POST" && p === "/v1/codes")).toBe(true);
  });

  it("English isolates them too, harmlessly: the words read the same", async () => {
    const el = await render(app(transport()).ui);
    expect(el.textContent).toContain("We sent a code to \u2068a•••@example.com\u2069.");
    expect(el.textContent).toContain("For: \u2068Transfer 500 SAR\u2069");
    expect(plain(el)).toContain("We sent a code to a•••@example.com.");
  });

  it("takes a pasted code with spaces and dashes, and Arabic digits from an Arabic keyboard", async () => {
    for (const pasted of ["12 34-56", "١٢٣٤٥٦", "۱۲۳۴۵۶", " 123456 "]) {
      const { ui, seen } = app(transport());
      const el = await render(ui);
      await act(async () => type(el.querySelector("input"), pasted));
      await settle();
      expect(seen.attempts, pasted).toEqual([{ id: "cod_1", code: "123456", purpose: "Transfer 500 SAR" }]);
    }
  });

  it("Enter submits, a code shorter than four digits does not, and a code by phone takes the length it is given", async () => {
    const { ui, seen } = app(transport((m, p, b) => ({ ...SENT, via: "phone", to: "+966•••••0001" })), { via: "phone", length: 4 });
    const el = await render(ui);
    expect(plain(el)).toContain("We sent a code to +966•••••0001");
    await act(async () => type(el.querySelector("input"), "12"));
    await act(async () => { el.querySelector("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await settle();
    expect(seen.attempts).toEqual([]);
    await act(async () => type(el.querySelector("input"), "48219999")); // no more than the length
    await settle();
    expect(seen.attempts).toEqual([{ id: "cod_8f2", code: "4821", purpose: "Transfer 500 SAR" }]);
  });

  it("says how many tries are left (one, many), and a spent code asks for a new one", async () => {
    const tr = transport();
    const { ui, seen } = app(tr, { resendAfter: 0, onCode: answers({ valid: false, reason: "wrong", triesLeft: 1 }, { valid: false, reason: "wrong", triesLeft: 4 }, { valid: false, reason: "too_many_tries", triesLeft: 0 }, { valid: true }) });
    const el = await render(ui);
    const go = async (v) => { await act(async () => type(el.querySelector("input"), v)); await settle(); };
    await go("111111");
    expect(plain(el)).toContain("That code is not right. 1 try left.");
    await go("222222");
    expect(plain(el)).toContain("4 tries left.");
    await go("333333");
    expect(plain(el)).toContain("Too many wrong tries. Ask for a new code.");
    expect(el.querySelector("input")).toBe(null); // nothing to type into: only a new code
    await act(async () => button(el, "Send a new code").click());
    await settle();
    expect(tr.calls.length).toBe(2);
    expect(tr.calls[1]).toEqual(["POST", "/v1/codes", { purpose: "Transfer 500 SAR", via: "email", lang: "en" }]);
    await act(async () => type(el.querySelector("input"), "444444"));
    await settle();
    expect(seen.confirmed).toBe(1);
  });

  it("expired, used and unknown codes each say so and ask for a new one; no count is ever made up", async () => {
    for (const [reason, words] of [["expired", "This code has expired. Ask for a new one."], ["used", "This code no longer works. Ask for a new one."], ["not_found", "This code no longer works. Ask for a new one."], ["something_new", "This code no longer works. Ask for a new one."]]) {
      const { ui } = app(transport(), { onCode: async () => ({ valid: false, reason }) });
      const el = await render(ui);
      await act(async () => type(el.querySelector("input"), "123456"));
      await settle();
      expect(plain(el), reason).toContain(words);
      expect(button(el, "Send"), reason).toBeTruthy();
    }
    const { ui } = app(transport(), { onCode: async () => ({ valid: false, reason: "wrong" }) });
    const el = await render(ui);
    await act(async () => type(el.querySelector("input"), "123456"));
    await settle();
    expect(plain(el)).not.toMatch(/tries? left/);
    expect(plain(el)).toContain("We could not check the code. Try again.");
    expect(el.querySelector("input")).not.toBe(null); // and it may try again
  });

  it("never shows a second more than the wait, though the clock moves between two readings", async () => {
    let at = NOW;
    vi.spyOn(Date, "now").mockImplementation(() => at++); // every reading is a millisecond later than the one before
    const el = await render(app(transport()).ui);
    expect(button(el, "Send again in").textContent).toBe("Send again in 30 s");
  });

  it("a resend that is too soon shows the wait asked for, not one counted from the last tick", async () => {
    const tr = transport((m, p, b, n) => { if (n > 1) throw new ScreenError(429, "RATE_LIMITED", "wait", null, 12); return SENT; });
    const el = await render(app(tr).ui);
    await act(async () => { vi.advanceTimersByTime(30_000); });
    vi.setSystemTime(NOW + 30_900); // most of a second since the screen last read the clock
    await act(async () => button(el, "Send again").click());
    await settle();
    expect(button(el, "Send again in").textContent).toBe("Send again in 12 s");
    expect(plain(el)).toContain("Wait 12 s, then try again.");
    await act(async () => { vi.advanceTimersByTime(13_000); });
    expect(button(el, "Send again").disabled).toBe(false);
    expect(plain(el)).not.toContain("Wait 12 s");
  });

  it("leaves no timer behind when it goes away: with a code out, or only a wait", async () => {
    const refused = transport(() => { throw new ScreenError(429, "RATE_LIMITED", "wait", null, 12); });
    for (const tr of [transport(), refused]) {
      await render(app(tr).ui);
      expect(vi.getTimerCount()).toBe(1);
      const root = mounted.pop();
      await act(async () => root.unmount());
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("counts the resend wait down and sends again when it is over; a code past its time is not typed into", async () => {
    const tr = transport((m, p, b, n) => ({ ...SENT, id: "cod_" + n, expiresAt: new Date(Date.now() + 2 * 60_000).toISOString() }));
    const { ui } = app(tr);
    const el = await render(ui);
    expect(button(el, "Send again in 30 s").disabled).toBe(true);
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(button(el, "Send again in 20 s").disabled).toBe(true);
    await act(async () => { vi.advanceTimersByTime(20_000); });
    expect(button(el, "Send again").disabled).toBe(false);
    await act(async () => button(el, "Send again").click());
    await settle();
    expect(tr.calls.length).toBe(2);
    expect(button(el, "Send again in 30 s")).toBeTruthy();
    // two minutes after the second send the code has run out: say so, offer a new one
    await act(async () => { vi.advanceTimersByTime(121_000); });
    expect(plain(el)).toContain("This code has expired. Ask for a new one.");
    expect(el.querySelector("input")).toBe(null);
    expect(button(el, "Send a new code").disabled).toBe(false);
  });

  it("a send that is too soon says how long to wait, counts it down, and a person with no way is told plainly", async () => {
    const tr = transport(() => { throw new ScreenError(429, "RATE_LIMITED", "A code was just sent to this person; wait a moment before asking for another.", null, 12); });
    const { ui } = app(tr);
    const el = await render(ui);
    expect(plain(el)).toContain("Wait 12 s, then try again.");
    expect(plain(el)).not.toContain("A code was just sent"); // qAuth's English is not shown
    expect(button(el, "Send again in 12 s").disabled).toBe(true);
    // no code is out, and the wait is still counted down and ends
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(button(el, "Send again in 7 s").disabled).toBe(true);
    expect(plain(el)).toContain("Wait 12 s, then try again.");
    await act(async () => { vi.advanceTimersByTime(7_000); });
    expect(button(el, "Send a new code").disabled).toBe(false);
    expect(plain(el)).not.toContain("Wait 12 s"); // nothing left to wait for
    for (const [via, words] of [["email", "We have no verified email address to send a code to."], ["phone", "We have no confirmed phone number to send a code to."]]) {
      const el2 = await render(app(transport(() => { throw new ScreenError(422, "VALIDATION_ERROR", "This person has no verified email that can receive a code now.", { reason: "no_way" }); }), { via }).ui);
      expect(plain(el2), via).toContain(words);
      expect(plain(el2)).not.toContain("This person has");
    }
    const el3 = await render(app(transport(() => { throw new Error("boom"); })).ui);
    expect(plain(el3)).toContain("The code could not be sent. Try again in a few minutes.");
    expect(plain(el3)).not.toContain("boom");
  });

  it("the app's call failing (too soon, or down) is shown in plain words and keeps the code", async () => {
    const fails = [new ScreenError(429, "RATE_LIMITED", "wait", null, 1), new Error("network")];
    const { ui, seen } = app(transport(), { onCode: async (a) => { const e = fails.shift(); if (e) throw e; return { valid: true }; } });
    const el = await render(ui);
    await act(async () => type(el.querySelector("input"), "123456"));
    await settle();
    expect(plain(el)).toContain("Wait 1 s, then try again.");
    expect(el.querySelector("input").value).toBe("123456"); // the code is kept: Confirm tries it again
    expect(button(el, "Send again in")).toBeTruthy(); // a check too soon does not change the resend wait
    await act(async () => button(el, "Confirm").click());
    await settle();
    expect(plain(el)).toContain("We could not check the code. Try again.");
    await act(async () => button(el, "Confirm").click());
    await settle();
    expect(seen.confirmed).toBe(1);
  });

  it("an answer that comes after the window went away still reaches the app: the action was done", async () => {
    const seen = { confirmed: 0 };
    let answer;
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => root.render(<QAuthScreens transport={transport()}><CodeStep purpose="Pay" onCode={() => new Promise((r) => { answer = r; })} onConfirmed={() => seen.confirmed++} /></QAuthScreens>));
    await settle(20);
    await act(async () => type(el.querySelector("input"), "123456"));
    await act(async () => root.unmount());
    await act(async () => answer({ valid: true }));
    expect(seen.confirmed).toBe(1);
  });

  it("Cancel is the app's; the window never decides anything itself", async () => {
    let cancelled = 0;
    const { ui } = app(transport(), { onCancel: () => cancelled++ });
    const el = await render(ui);
    await act(async () => button(el, "Cancel").click());
    expect(cancelled).toBe(1);
    // not rendered, nothing sent: the app chooses which actions get a code
    const tr = transport();
    await render(<QAuthScreens transport={tr}>{false && <CodeStep purpose="x" onCode={async () => ({ valid: true })} onConfirmed={() => {}} />}</QAuthScreens>);
    expect(tr.calls).toEqual([]);
  });
});

describe("CodeStep in Arabic", () => {
  it("is right to left, in Arabic words with the digits box left to right, asks Arabic and takes Arabic digits", async () => {
    const tr = transport();
    const seen = { attempts: [], confirmed: 0 };
    const results = [{ valid: false, reason: "wrong", triesLeft: 2 }, { valid: true }];
    const el = await render(
      <QAuthScreens transport={tr} locale="ar">
        <CodeStep purpose="تحويل ٥٠٠ ريال" onCode={async (a) => (seen.attempts.push(a), results.shift())} onConfirmed={() => seen.confirmed++} onCancel={() => {}} />
      </QAuthScreens>,
    );
    expect(el.firstElementChild.getAttribute("dir")).toBe("rtl");
    expect(tr.calls[0][2]).toEqual({ purpose: "تحويل ٥٠٠ ريال", via: "email", lang: "ar" });
    for (const s of ["أكّد برمز", "الغرض: تحويل ٥٠٠ ريال", "أرسلنا رمزًا إلى a•••@example.com", "يعمل مرة واحدة لمدة 5 دقيقة.", "أعد الإرسال بعد 30 ث", "إلغاء"]) expect(plain(el)).toContain(s);
    expect(plain(el)).not.toMatch(/Confirm with a code|We sent|Send again|Cancel/);
    // the address and the purpose are isolated, so the full stop and the colon stay where the Arabic sentence puts them
    expect(el.textContent).toContain("أرسلنا رمزًا إلى \u2068a•••@example.com\u2069.");
    expect(el.textContent).toContain("الغرض: \u2068تحويل ٥٠٠ ريال\u2069");
    expect(el.querySelector("label").textContent).toContain("الرمز");
    expect(el.querySelector("input").getAttribute("dir")).toBe("ltr");
    expect(button(el, "تأكيد")).toBeTruthy();
    await act(async () => type(el.querySelector("input"), "١٢٣٤٥٦"));
    await settle();
    expect(seen.attempts[0].code).toBe("123456");
    expect(plain(el)).toContain("الرمز غير صحيح. بقيت محاولتان.");
    await act(async () => type(el.querySelector("input"), "١٢٣٤٥٦"));
    await settle();
    expect(seen.confirmed).toBe(1);
    expect(plain(el)).toContain("تم التأكيد.");
  });

  it("every problem is said in Arabic, and qAuth's English never shows", async () => {
    const asks = [
      [new ScreenError(429, "RATE_LIMITED", "Too many codes.", null, 7), "انتظر 7 ث ثم حاول مرة أخرى."],
      [new ScreenError(422, "VALIDATION_ERROR", "no way", { reason: "no_way" }), "ليس لدينا بريد إلكتروني موثّق لإرسال رمز إليه."],
      [new Error("down"), "تعذّر إرسال الرمز. حاول مرة أخرى بعد دقائق."],
    ];
    for (const [e, words] of asks) {
      const el = await render(<QAuthScreens transport={transport(() => { throw e; })} locale="ar"><CodeStep purpose="x" onCode={async () => ({ valid: true })} onConfirmed={() => {}} /></QAuthScreens>);
      expect(plain(el)).toContain(words);
      expect(plain(el)).not.toMatch(/Too many|no way|down/);
    }
    for (const [r, words] of [[{ valid: false, reason: "too_many_tries", triesLeft: 0 }, "أخطأت مرات كثيرة. اطلب رمزًا جديدًا."], [{ valid: false, reason: "expired" }, "انتهت صلاحية هذا الرمز. اطلب رمزًا جديدًا."], [{ valid: false, reason: "used" }, "لم يعد هذا الرمز صالحًا. اطلب رمزًا جديدًا."]]) {
      const el = await render(<QAuthScreens transport={transport()} locale="ar"><CodeStep purpose="x" onCode={async () => r} onConfirmed={() => {}} /></QAuthScreens>);
      await act(async () => type(el.querySelector("input"), "123456"));
      await settle();
      expect(plain(el)).toContain(words);
    }
  });

  it("English and Arabic words are paired, with the same placeholders", () => {
    expect(Object.keys(codeStepEn).sort()).toEqual(Object.keys(codeStepAr).sort());
    for (const k of Object.keys(codeStepEn)) {
      expect(codeStepAr[k], k).toBeTruthy();
      const holes = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      // the singular and dual forms spell the count out: no placeholder needed there
      if (!/tries\.(one|two|zero)$/.test(k)) expect(holes(codeStepAr[k]), k).toEqual(holes(codeStepEn[k]));
    }
  });
});

describe("the parts that are rules", () => {
  it("keeps the digits of what was typed, pasted or typed on an Arabic keyboard", () => {
    expect(codeDigits("12 34-56", 6)).toBe("123456");
    expect(codeDigits("١٢٣٤٥٦٧٨", 6)).toBe("123456");
    expect(codeDigits("۱۲۳۴۵۶", 6)).toBe("123456");
    expect(codeDigits("code: 4821.", 6)).toBe("4821");
    expect(codeDigits("", 6)).toBe("");
    expect(codeDigits("123456789", 4)).toBe("1234");
    expect(MIN_CODE_DIGITS).toBe(4);
  });

  it("reads an answer: confirmed, try again, or this code is over", () => {
    expect(outcomeOf({ valid: true })).toEqual({ kind: "confirmed" });
    expect(outcomeOf({ valid: false, reason: "wrong", triesLeft: 3 })).toEqual({ kind: "retry", tries: 3 });
    expect(outcomeOf({ valid: false, reason: "wrong", triesLeft: 0 })).toEqual({ kind: "newCode", message: "tooMany" });
    expect(outcomeOf({ valid: false, reason: "wrong" })).toEqual({ kind: "retry", tries: undefined });
    expect(outcomeOf({ valid: false, reason: "too_many_tries" })).toEqual({ kind: "newCode", message: "tooMany" });
    expect(outcomeOf({ valid: false, reason: "expired" })).toEqual({ kind: "newCode", message: "expired" });
    for (const reason of ["used", "not_found", "brand_new"]) expect(outcomeOf({ valid: false, reason })).toEqual({ kind: "newCode", message: "gone" });
  });
});

describe("the wait a 429 names reaches the window", () => {
  it("the proxy passes Retry-After on and the transport reads it", async () => {
    const proxy = qauthProxy({
      baseUrl: "https://qauth.test",
      mount: "/qauth",
      accessToken: () => "tok",
      fetch: async () => new Response(JSON.stringify({ success: false, status: 429, message: "x", data: null, error: { code: "RATE_LIMITED", message: "x" } }), { status: 429, headers: { "content-type": "application/json", "retry-after": "27", "set-cookie": "a=b" } }),
    });
    const api = createTransport("/qauth", (url, init) => proxy(new Request("https://product.example" + url, init)));
    const e = await api.send("POST", "/v1/codes", { purpose: "Pay" }).catch((x) => x);
    expect(e).toBeInstanceOf(ScreenError);
    expect([e.status, e.code, e.retryAfter]).toEqual([429, "RATE_LIMITED", 27]);
    const plain = createTransport("/qauth", async () => new Response(JSON.stringify({ success: false, error: { code: "RATE_LIMITED", message: "x" } }), { status: 429, headers: { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" } }));
    expect((await plain.send("POST", "/v1/codes", {}).catch((x) => x)).retryAfter).toBeUndefined(); // only seconds are read
  });
});
