// CodeDialog (screens 0.29.0, qAuth EXA-1384): the normal one-time-code pop-up around CodeStep.
import { describe, it, expect, afterEach } from "vitest";
import { createRoot } from "react-dom/client";
import { act, useState } from "react";
import { QAuthScreens, CodeDialog } from "../dist/index.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SENT = { id: "cod_8f2", via: "email", to: "a•••@example.com", purpose: "Transfer 500 SAR", expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() };
function transport() {
  const calls = [];
  return { calls, get: async () => ({}), send: async (m, p, b) => (calls.push([m, p, b]), { ...SENT, id: "cod_" + calls.length }) };
}

const mounted = [];
async function render(ui) {
  const el = document.createElement("div");
  el.id = "page";
  document.body.appendChild(el);
  const root = createRoot(el);
  mounted.push(root);
  await act(async () => { root.render(ui); });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  return el;
}
afterEach(async () => {
  for (const r of mounted.splice(0)) await act(async () => r.unmount());
  document.body.innerHTML = "";
});
// the isolates around an address or a purpose are checked on their own below; the words are compared without them
const plain = (e) => e.textContent.replace(/[\u2068\u2069]/g, "");
const settle = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const dialog = () => document.querySelector('[role="dialog"]');
const button = (text) => [...document.querySelectorAll("button")].find((b) => b.textContent.includes(text));
function type(input, value) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  set.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
const esc = () => act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });

// the app's side: it opens the pop-up for one action, and hears how it ended
function Harness({ tr, locale = "en", onCode, log, startOpen = true }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <QAuthScreens transport={tr} locale={locale}>
      <p>The page behind</p>
      <button id="go" onClick={() => setOpen(true)}>Open</button>
      <CodeDialog
        open={open}
        purpose="Transfer 500 SAR"
        summary="500 SAR to Hesham"
        onCode={onCode ?? (async () => ({ valid: true }))}
        onConfirmed={() => log.push("confirmed")}
        onClose={(why) => { log.push("close:" + why); setOpen(false); }}
      />
    </QAuthScreens>
  );
}

describe("CodeDialog", () => {
  it("is nothing and sends nothing until the app opens it; opening sends the code, and each opening sends a new one", async () => {
    const tr = transport();
    const log = [];
    await render(<Harness tr={tr} log={log} startOpen={false} />);
    expect(dialog()).toBe(null);
    expect(tr.calls).toEqual([]);
    await act(async () => document.getElementById("go").click());
    await settle();
    expect(dialog()).not.toBe(null);
    expect(tr.calls).toEqual([["POST", "/v1/codes", { purpose: "Transfer 500 SAR", via: "email", lang: "en" }]]);
    await act(async () => button("Cancel").click());
    expect(dialog()).toBe(null);
    await act(async () => document.getElementById("go").click());
    await settle();
    expect(tr.calls.length).toBe(2);
  });

  it("opens over the page as a modal: a titled dialog, the page behind hidden from screen readers, the focus inside", async () => {
    await render(<Harness tr={transport()} log={[]} />);
    const d = dialog();
    for (const s of ["Confirm with a code", "500 SAR to Hesham", "We sent a code to a•••@example.com", "Confirm", "Cancel"]) expect(plain(d)).toContain(s);
    expect(d.getAttribute("aria-labelledby")).toBeTruthy();
    expect(document.getElementById(d.getAttribute("aria-labelledby")).textContent).toBe("Confirm with a code");
    expect(d.contains(document.activeElement)).toBe(true);
    expect(document.activeElement.tagName).toBe("INPUT"); // straight into the code box
    expect(document.getElementById("page").getAttribute("aria-hidden")).toBe("true"); // the page behind is out of reach
    expect(d.querySelector('button[aria-label="Close"]')).toBeTruthy();
    expect(d.querySelector("form")).toBeTruthy();
  });

  it("closes on success: the app hears of it first, then the pop-up closes", async () => {
    const log = [];
    await render(<Harness tr={transport()} log={log} />);
    await act(async () => type(dialog().querySelector("input"), "123456"));
    await settle();
    expect(log).toEqual(["confirmed", "close:confirmed"]);
    expect(dialog()).toBe(null);
  });

  it("a wrong code keeps it open, says the tries left, and puts the focus back in the box", async () => {
    const log = [];
    await render(<Harness tr={transport()} log={log} onCode={async () => ({ valid: false, reason: "wrong", triesLeft: 2 })} />);
    await act(async () => type(dialog().querySelector("input"), "123456"));
    await settle();
    expect(dialog().textContent).toContain("That code is not right. 2 tries left.");
    expect(log).toEqual([]);
    expect(document.activeElement).toBe(dialog().querySelector("input"));
  });

  it("closes on Cancel, on Esc and on the close button, each as cancelled", async () => {
    for (const how of ["cancel", "esc", "x"]) {
      const log = [];
      await render(<Harness tr={transport()} log={log} />);
      if (how === "cancel") await act(async () => button("Cancel").click());
      if (how === "esc") await esc();
      if (how === "x") await act(async () => dialog().querySelector('button[aria-label="Close"]').click());
      await settle();
      expect(log, how).toEqual(["close:cancelled"]);
      expect(dialog(), how).toBe(null);
      for (const r of mounted.splice(0)) await act(async () => r.unmount());
      document.body.innerHTML = "";
    }
  });

  it("while the backend is checking it stays: Esc cannot hide an action that may be happening, and the app still hears the answer", async () => {
    const log = [];
    let answer;
    await render(<Harness tr={transport()} log={log} onCode={() => new Promise((r) => { answer = r; })} />);
    await act(async () => type(dialog().querySelector("input"), "123456"));
    await esc();
    expect(dialog()).not.toBe(null);
    expect(log).toEqual([]);
    await act(async () => answer({ valid: true }));
    await settle();
    expect(log).toEqual(["confirmed", "close:confirmed"]);
    expect(dialog()).toBe(null);
  });
});

describe("CodeDialog in Arabic", () => {
  it("is right to left from its frame to its box, in Arabic words, with a Close button that says so in Arabic", async () => {
    const log = [];
    const seen = [];
    await render(<Harness tr={transport()} locale="ar" log={log} onCode={async (a) => (seen.push(a), { valid: true })} />);
    const d = dialog();
    expect(d.getAttribute("dir")).toBe("rtl");
    expect(d.getAttribute("lang")).toBe("ar");
    for (const s of ["أكّد برمز", "500 SAR to Hesham", "أرسلنا رمزًا إلى a•••@example.com", "تأكيد", "إلغاء"]) expect(plain(d)).toContain(s);
    expect(d.querySelector('button[aria-label="إغلاق"]')).toBeTruthy();
    expect(d.textContent).toContain("أرسلنا رمزًا إلى \u2068a•••@example.com\u2069."); // isolated: the full stop stays at the end of the sentence
    expect(plain(d)).not.toMatch(/Confirm with a code|We sent|Cancel/);
    expect(d.querySelector("input").getAttribute("dir")).toBe("ltr"); // the digits stay left to right
    await act(async () => type(d.querySelector("input"), "١٢٣٤٥٦"));
    await settle();
    expect(seen[0].code).toBe("123456");
    expect(log).toEqual(["confirmed", "close:confirmed"]);
    // English is left to right
    for (const r of mounted.splice(0)) await act(async () => r.unmount());
    document.body.innerHTML = "";
    await render(<Harness tr={transport()} log={[]} />);
    expect(dialog().getAttribute("dir")).toBe("ltr");
  });

  it("Esc and Cancel close it in Arabic too", async () => {
    const log = [];
    await render(<Harness tr={transport()} locale="ar" log={log} />);
    await esc();
    await settle();
    expect(log).toEqual(["close:cancelled"]);
  });
});
