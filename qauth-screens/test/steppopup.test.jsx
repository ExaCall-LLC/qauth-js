import { describe, it, expect, afterEach, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QAuthScreens, MyAccount, ScreenError } from "../dist/index.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const wait = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
let mounted = [];
async function render(ui) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(ui); });
  await wait();
  mounted.push(() => act(async () => { root.unmount(); el.remove(); }));
  return { el };
}
const realOpen = window.open;
afterEach(async () => { vi.useRealTimers(); for (const u of mounted) await u(); mounted = []; document.body.innerHTML = ""; window.open = realOpen; delete window.PublicKeyCredential; });
const buttons = () => [...document.body.querySelectorAll("button")];
const button = (text) => buttons().find((b) => b.textContent === text);
const click = async (b) => { expect(b).toBeTruthy(); await act(async () => { b.click(); }); await wait(); };
const said = () => document.body.textContent;
const dialogs = () => document.querySelectorAll('[role="dialog"]').length;

const HOME = "https://id.acme.test";
const base = { email: "s@acme.test", hasPassword: true, companyManaged: false, authenticator: false, recoveryCodes: 0, passkeys: [{ id: "pk1", name: "Mac" }], offered: {} };

// data: what qAuth answers STEP_NEEDED with
function world(data = { ways: [], passkeyPopup: { rpId: "id.acme.test" } }) {
  const calls = [];
  let passed = false;
  return {
    calls,
    pass: () => { passed = true; },
    get: async (p) => (p === "/v1/me/security" ? base : []),
    send: async (m, p, b) => {
      calls.push([m, p, b]);
      if (p === "/v1/me/step") return b.popup ? { way: "passkey", step: "cer-1", popupUrl: HOME + "/ui/passkeys/confirm" } : { way: "passkey", step: "s", options: { publicKey: { challenge: "AAAA" } } };
      if (p === "/v1/me/step/verify") { passed = true; return {}; }
      if (!passed) throw new ScreenError(403, "STEP_NEEDED", "x", data);
      return {};
    },
  };
}
// a pop-up as the screens see it
function popup() {
  const w = { closed: false, sent: [], location: { href: "about:blank" }, postMessage(d, origin) { this.sent.push([d, origin]); }, close() { this.closed = true; }, focus() {} };
  const opened = [];
  window.open = (...a) => (opened.push(a), w);
  return { w, opened };
}
const from = async (w, data, origin = HOME) => {
  await act(async () => { window.dispatchEvent(new MessageEvent("message", { data, origin, source: null })); });
  await wait();
};
// jsdom can't give a MessageEvent a fake window as its source
const say = async (w, data, origin = HOME, source = w) => {
  const e = new MessageEvent("message", { data, origin });
  Object.defineProperty(e, "source", { value: source });
  await act(async () => { window.dispatchEvent(e); });
  await wait();
};
const screen = (tr, props = {}) => <QAuthScreens transport={tr} {...props}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>;
const remove = async (el) => click([...el.querySelectorAll("button")].find((b) => b.textContent === "Remove" || b.textContent === "إزالة"));
const deletes = (tr) => tr.calls.filter((c) => c[0] === "DELETE").length;
const toReady = async (tr, p) => {
  const { el } = await render(screen(tr));
  await remove(el);
  await click(button("Use my passkey"));
  return el;
};

describe("the passkey step in qAuth's pop-up (EXA-2621)", () => {
  it("opens in the same press, hands the step over by message, and the change goes on once", async () => {
    const tr = world(), p = popup();
    const { el } = await render(screen(tr));
    await remove(el);
    let sync = false;
    await act(async () => { button("Use my passkey").click(); sync = p.opened.length === 1; });
    await wait();
    expect(sync).toBe(true);
    expect(tr.calls.find((c) => c[1] === "/v1/me/step")[2]).toEqual({ way: "passkey", popup: true, origin: window.location.origin });
    expect(p.w.location.href).toBe(HOME + "/ui/passkeys/confirm?lang=en");
    expect(p.w.location.href).not.toContain("cer-1");
    expect(said()).toContain("Finish in the window that opened.");
    // only the pop-up, from its own address, is heard
    await say(p.w, { type: "qauth.step.ready" }, "https://evil.test");
    await say(p.w, { type: "qauth.step.ready" }, HOME, {});
    expect(p.w.sent).toEqual([]);
    await say(p.w, { type: "qauth.step.ready" });
    expect(p.w.sent).toEqual([[{ type: "qauth.step.ceremony", ceremony: "cer-1" }, HOME]]);
    await say(p.w, { type: "qauth.step", result: "done" }, "https://evil.test");
    expect(deletes(tr)).toBe(1);
    tr.pass();
    await say(p.w, { type: "qauth.step", result: "done" });
    await say(p.w, { type: "qauth.step", result: "done" });
    expect(deletes(tr)).toBe(2);
    expect(dialogs()).toBe(0);
    expect(p.w.closed).toBe(true);
  });

  it("blocked: says so, asks nothing, and a second press works", async () => {
    const tr = world();
    window.open = () => null;
    const el = await toReady(tr);
    expect(said()).toContain("Your browser blocked the window.");
    expect(tr.calls.some((c) => c[1] === "/v1/me/step")).toBe(false);
    popup();
    await click(button("Use my passkey"));
    expect(said()).toContain("Finish in the window that opened.");
  });

  // closed within seconds of opening: most often a Cross-Origin-Opener-Policy that cut the window off, but it may be the person
  for (const [lang, press, text] of [["en", "Use my passkey", "This page can't use the passkey window. Ask your administrator or try again."], ["ar", "استخدم مفتاح المرور", "لا يمكن لهذه الصفحة استخدام نافذة مفتاح المرور. اطلب من المسؤول أو حاول مرة أخرى."]]) {
    it(`cut off at once (${lang}): says this page can't use the window, ask or try again`, async () => {
      const tr = world(), p = popup();
      const { el } = await render(screen(tr, { locale: lang }));
      await remove(el);
      await click(button(press));
      p.w.closed = true;
      await wait(700);
      expect(said()).toContain(text);
    });
  }

  it("closed later, before it was ready: the retry stays", async () => {
    const tr = world(), p = popup();
    const { el } = await render(screen(tr));
    await remove(el);
    vi.useFakeTimers();
    await act(async () => { button("Use my passkey").click(); await vi.advanceTimersByTimeAsync(6000); });
    p.w.closed = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    expect(said()).toContain("could not answer this page. Press the button to try again.");
    expect(button("Use my passkey").disabled).toBe(false);
  });

  it("closed by the person after it was ready: says so, and the button has the focus", async () => {
    const tr = world(), p = popup();
    await toReady(tr);
    await say(p.w, { type: "qauth.step.ready" });
    p.w.closed = true;
    await wait(700);
    expect(said()).toContain("The window closed before you confirmed.");
    expect(document.activeElement).toBe(button("Use my passkey"));
  });

  for (const [what, ready, ms, text] of [["never ready", false, 31_000, "could not answer this page"], ["left too long", true, 5 * 60_000 + 1000, "waited too long"]]) {
    it(`${what}: gives up and says so`, async () => {
      const tr = world(), p = popup();
      const { el } = await render(screen(tr));
      await remove(el);
      vi.useFakeTimers();
      await act(async () => { button("Use my passkey").click(); await vi.advanceTimersByTimeAsync(10); });
      if (ready) await act(async () => { const e = new MessageEvent("message", { data: { type: "qauth.step.ready" }, origin: HOME }); Object.defineProperty(e, "source", { value: p.w }); window.dispatchEvent(e); });
      await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      expect(said()).toContain(text);
      expect(p.w.closed).toBe(true);
    });
  }

  it("not done in the pop-up: says so, and nothing is repeated", async () => {
    const tr = world(), p = popup();
    await toReady(tr);
    await say(p.w, { type: "qauth.step.ready" });
    await say(p.w, { type: "qauth.step", result: "not_done" });
    expect(said()).toContain("That passkey wasn't confirmed.");
    expect(deletes(tr)).toBe(1);
  });

  it("closing the dialog closes the pop-up and nothing runs later", async () => {
    const tr = world(), p = popup();
    await toReady(tr);
    await say(p.w, { type: "qauth.step.ready" });
    await act(async () => { document.querySelector('[role="dialog"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await wait();
    expect(p.w.closed).toBe(true);
    await say(p.w, { type: "qauth.step", result: "done" });
    expect(deletes(tr)).toBe(1);
  });

  it("in Arabic, the pop-up is asked in Arabic", async () => {
    const tr = world(), p = popup();
    const { el } = await render(screen(tr, { locale: "ar" }));
    await remove(el);
    await click(button("استخدم مفتاح المرور"));
    expect(p.w.location.href).toContain("?lang=ar");
    expect(said()).toContain("أكمل في النافذة التي فُتحت.");
  });

  it("a browser with related origins, on a listed page, asks the passkey on the page itself", async () => {
    window.PublicKeyCredential = function () {};
    window.PublicKeyCredential.getClientCapabilities = async () => ({ relatedOrigins: true });
    const buf = new Uint8Array([1]).buffer;
    Object.defineProperty(navigator, "credentials", { configurable: true, value: { get: async () => ({ id: "c", rawId: buf, type: "public-key", response: { clientDataJSON: buf, authenticatorData: buf, signature: buf }, getClientExtensionResults: () => ({}) }) } });
    const tr = world({ ways: ["passkey"], passkeyPopup: { rpId: "id.acme.test" } }), p = popup();
    await toReady(tr);
    expect(p.opened.length).toBe(0);
    expect(deletes(tr)).toBe(2);
  });

  it("the page is refused after all: the next press opens the pop-up", async () => {
    window.PublicKeyCredential = function () {};
    window.PublicKeyCredential.getClientCapabilities = async () => ({ relatedOrigins: true });
    Object.defineProperty(navigator, "credentials", { configurable: true, value: { get: async () => { throw new DOMException("no", "SecurityError"); } } });
    const tr = world({ ways: ["passkey"], passkeyPopup: { rpId: "id.acme.test" } }), p = popup();
    await toReady(tr);
    expect(said()).toContain("Press the button again: a window will open for your passkey.");
    await click(button("Use my passkey"));
    expect(p.opened.length).toBe(1);
  });
});

describe("closed while something is on its way (EXA-2621)", () => {
  it("while the step is being begun: the window is closed and never pointed anywhere", async () => {
    let answer;
    const tr = world(), p = popup();
    const send = tr.send;
    tr.send = async (m, path, b) => (path === "/v1/me/step" ? new Promise((r) => { answer = () => r(send(m, path, b)); }) : send(m, path, b));
    const { el } = await render(screen(tr));
    await remove(el);
    await click(button("Use my passkey"));
    await act(async () => { document.querySelector('[role="dialog"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await act(async () => { answer(); });
    await wait();
    expect(p.w.closed).toBe(true);
    expect(p.w.location.href).toBe("about:blank");
  });

  it("while the browser asks for the passkey on the page: the answer is not sent", async () => {
    let give;
    window.PublicKeyCredential = function () {};
    window.PublicKeyCredential.getClientCapabilities = async () => ({ relatedOrigins: true });
    Object.defineProperty(navigator, "credentials", { configurable: true, value: { get: () => new Promise((r) => { give = r; }) } });
    const tr = world({ ways: ["passkey"] });
    await toReady(tr);
    await act(async () => { document.querySelector('[role="dialog"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    const buf = new Uint8Array([1]).buffer;
    await act(async () => { give({ id: "c", rawId: buf, type: "public-key", response: { clientDataJSON: buf, authenticatorData: buf, signature: buf }, getClientExtensionResults: () => ({}) }); });
    await wait();
    expect(tr.calls.some((c) => c[1] === "/v1/me/step/verify")).toBe(false);
    expect(deletes(tr)).toBe(1);
  });

  it("each press opens a window of its own name", async () => {
    const tr = world(), p = popup();
    const el = await toReady(tr);
    await say(p.w, { type: "qauth.step.ready" });
    await say(p.w, { type: "qauth.step", result: "not_done" });
    await click(button("Use my passkey"));
    expect(p.opened.length).toBe(2);
    const names = p.opened.map((a) => a[1]);
    expect(names[0]).toMatch(/^qauth-step-/);
    expect(names[1]).not.toBe(names[0]);
  });
});

// An address from the server is only ever opened when it is the pop-up's: a
// javascript: one would run in the app's own origin (new URL() takes it).
describe("the pop-up's address is checked before the window is sent there (EXA-2621)", () => {
  const P = "/ui/passkeys/confirm";
  const world2 = (popupUrl, rpId = "id.acme.test") => {
    const tr = world({ ways: [], passkeyPopup: { rpId } }), send = tr.send;
    tr.send = async (m, path, b) => (path === "/v1/me/step" ? { way: "passkey", step: "cer-1", popupUrl } : send(m, path, b));
    return tr;
  };
  it.each([
    "javascript:alert(document.cookie)//" + P, "javascript://id.acme.test/%0Aalert(1)", `data:text/html,x${P}`, `blob:https://id.acme.test${P}`,
    `http://id.acme.test${P}`, `https://user:pw@id.acme.test${P}`, `https://user@id.acme.test${P}`, "https://id.acme.test/ui/passkeys/new",
    "https://id.acme.test/", `https://id.acme.test${P}/../evil`, P,
    // another host than the passkey's: compared by whole labels
    `https://evil.test${P}`, `https://evilid.acme.test${P}`, `https://id.acme.test.evil.test${P}`, `https://acme.test${P}`, `http://localhost:8080${P}`, `//id.acme.test${P}`, "", undefined,
  ])("%s: the window is closed and never sent", async (bad) => {
    const tr = world2(bad), p = popup();
    await toReady(tr);
    expect(p.w.location.href).toBe("about:blank");
    expect(p.w.closed).toBe(true);
    expect(said()).toContain("The passkey window could not answer this page.");
    expect(button("Use my passkey").disabled).toBe(false);
  });
  it.each([[`https://id.acme.test${P}`], [`https://eu.id.acme.test${P}`], [`http://localhost:8080${P}`, "localhost"], [`http://127.0.0.1:3000${P}`, "127.0.0.1"]])("%s is opened", async (good, rpId) => {
    const tr = world2(good, rpId), p = popup();
    await toReady(tr);
    expect(p.w.location.href).toBe(`${good}?lang=en`);
  });
});
