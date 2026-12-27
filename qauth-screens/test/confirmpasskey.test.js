// qAuth's pop-up for the passkey step (internal/login/static/confirmpasskey.js), run with a fake window: CI has no browser, and
// what it must refuse is all in this script (EXA-2621).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const script = readFileSync(resolve(__dirname, "../../../internal/login/static/confirmpasskey.js"), "utf8");
const APP = "https://app.acme.test";
const tick = () => new Promise((r) => setTimeout(r, 0));
const buf = new Uint8Array([1, 2]).buffer;

// options: what qAuth answers /options (null = it refuses); finish: what it answers /finish
function popup({ options = { options: { publicKey: { challenge: "AAAA" } }, appName: "Sadeem", account: "a•••@acme.test", host: "app.acme.test" }, finish = true, opener = true } = {}) {
  const el = () => ({ hidden: true, disabled: true, textContent: "", heard: {}, addEventListener(n, f) { this.heard[n] = f; }, getAttribute() { return "again"; } });
  const els = {};
  const document = { getElementById: (id) => (els[id] ??= el()) };
  const posted = [], calls = [], heard = {};
  const parent = opener ? { postMessage: (data, origin) => posted.push([data, origin]) } : null;
  const window = { opener: parent, PublicKeyCredential: function () {}, fetch: true, addEventListener: (n, f) => { heard[n] = f; }, close() {} };
  const fetch = async (url, o) => {
    const path = url.split("/").pop();
    calls.push([path, JSON.parse(o.body)]);
    const ok = path === "options" ? !!options : finish;
    return { ok, json: async () => ({ data: path === "options" ? options : { result: ok ? "done" : "not_done" } }) };
  };
  const navigator = { credentials: { get: async () => ({ id: "c", rawId: buf, type: "public-key", response: { clientDataJSON: buf, authenticatorData: buf, signature: buf }, getClientExtensionResults: () => ({}) }) } };
  new Function("window", "document", "navigator", "location", "fetch", "setTimeout", "atob", "btoa", script)(
    window, document, navigator, { pathname: "/ui/passkeys/confirm" }, fetch, () => 0, atob, btoa);
  const message = async (data, origin = APP, source = parent) => { heard.message?.({ data, origin, source }); await tick(); await tick(); };
  const press = async () => { els["pk-go"].heard.click(); for (let i = 0; i < 6; i++) await tick(); };
  return { els, posted, calls, heard, message, press, parent };
}
const step = { type: "qauth.step.ceremony", ceremony: "cer-1" };

describe("the passkey step's pop-up", () => {
  it("cut off from the page that opened it: says it can be closed, and shows no blank account", () => {
    const p = popup({ opener: false });
    expect(p.els["pk-nolink"].hidden).toBe(false);
    expect(p.els["pk-ask"].hidden).toBe(true);
    expect(p.els["pk-error"]?.hidden ?? true).toBe(true);
    const page = readFileSync(resolve(__dirname, "../../../internal/login/templates/confirmpasskey.html"), "utf8");
    expect(page).toMatch(/id="pk-nolink" hidden>\{\{\.T "This window can't reach the page that opened it\. You can close it\."\}\}/);
    expect(page).toContain('<div id="pk-ask">');
  });

  it("asks its opener for the step, saying nothing else", () => {
    expect(popup().posted).toEqual([[{ type: "qauth.step.ready" }, "*"]]);
  });

  it("takes nothing from a second window", async () => {
    const p = popup();
    await p.message(step, APP, { postMessage() {} });
    await p.message(step, APP, null);
    expect(p.calls).toEqual([]);
    expect(p.els["pk-go"].disabled).toBe(true);
  });

  it("tells qAuth the origin the browser names, never one the message claims", async () => {
    const p = popup();
    await p.message({ ...step, opener: "https://forged.test", origin: "https://forged.test" });
    expect(p.calls).toEqual([["options", { ceremony: "cer-1", opener: APP }]]);
  });

  it("an evil opener qAuth refuses gets nothing back, and the button stays off", async () => {
    const p = popup({ options: null });
    await p.message(step, "https://evil.test");
    expect(p.calls).toEqual([["options", { ceremony: "cer-1", opener: "https://evil.test" }]]);
    expect(p.els["pk-go"].disabled).toBe(true);
    expect(p.els["pk-error"].hidden).toBe(false);
    p.heard.pagehide();
    expect(p.posted.slice(1)).toEqual([]);
  });

  it("takes one step only", async () => {
    const p = popup();
    await p.message(step);
    await p.message({ ...step, ceremony: "cer-2" });
    expect(p.calls.length).toBe(1);
  });

  it("answers the confirmed origin only: done", async () => {
    const p = popup();
    await p.message(step);
    await p.press();
    expect(p.calls[1][1].opener).toBe(APP);
    expect(p.calls[1][1].ceremony).toBe("cer-1");
    expect(p.posted.slice(1)).toEqual([[{ type: "qauth.step", result: "done" }, APP]]);
  });

  it("answers the confirmed origin only: not done, also when it closes", async () => {
    for (const end of ["finish", "pagehide", "cancel"]) {
      const p = popup({ finish: false });
      await p.message(step);
      if (end === "finish") await p.press();
      else if (end === "pagehide") p.heard.pagehide();
      else p.els["pk-cancel"].heard.click();
      expect(p.posted.slice(1)).toEqual([[{ type: "qauth.step", result: "not_done" }, APP]]);
    }
  });

  it("shows who asks, as qAuth checked it", async () => {
    const p = popup();
    await p.message({ ...step, appName: "Evil Bank", host: "evil.test" });
    expect(p.els["pk-for"].textContent).toBe("Sadeem");
    expect(p.els["pk-host"].textContent).toBe("app.acme.test");
    expect(p.els["pk-who"].hidden).toBe(false);
    expect(p.els["pk-account"].textContent).toBe("a•••@acme.test");
  });

  it("keeps the button off when the account can't be shown, and says so", async () => {
    const p = popup({ options: { options: { publicKey: { challenge: "AAAA" } }, appName: "Sadeem", account: "", host: "app.acme.test" } });
    await p.message(step);
    expect(p.els["pk-go"].disabled).toBe(true);
    expect(p.els["pk-noaccount"].hidden).toBe(false);
  });

  it("opened from a link (no opener): says so, and nothing happens", () => {
    const p = popup({ opener: false });
    expect(p.els["pk-nolink"].hidden).toBe(false);
    expect(p.calls).toEqual([]);
  });
});

describe("the passkey step's pop-up: where the result goes", () => {
  it("never where a message says, only to the origin the browser named", async () => {
    for (const finish of [true, false]) {
      const p = popup({ finish });
      await p.message({ ...step, opener: "https://forged.test" });
      await p.press();
      expect(p.calls[1][1].opener).toBe(APP);
      expect(p.posted.slice(1).map((m) => m[1])).toEqual([APP]);
    }
  });
});
