// The authenticator's QR code needs no address: a page with `default-src 'self'` shows it (EXA-2621).
import { describe, it, expect, afterEach } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import QRCode from "qrcode";
import { QAuthScreens, MyAccount } from "../dist/index.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const render = async (node) => {
  const el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
  await act(async () => root.render(node));
  await wait();
};
const click = async (text) => { const b = [...document.body.querySelectorAll("button")].find((x) => x.textContent === text); expect(b).toBeTruthy(); await act(async () => b.click()); await wait(); };

const uri = "otpauth://totp/Sadeem:s@acme.test?secret=JBSWY3DPEHPK3PXP&issuer=Sadeem";
const transport = () => ({
  get: async (p) => (p === "/v1/me/security" ? { email: "s@acme.test", hasPassword: true, companyManaged: false, authenticator: false, recoveryCodes: 0, passkeys: [], offered: { authenticator: true } } : []),
  send: async () => ({ uri, secret: "JBSWY3DPEHPK3PXP" }),
});

describe("the authenticator's QR code", () => {
  for (const [lang, setUp, alt] of [["en", "Set up", "QR code for your authenticator app"], ["ar", "إعداد", "رمز QR لتطبيق المصادقة"]]) {
    it(`is drawn as SVG, black on white with its quiet zone, and named (${lang})`, async () => {
      await render(<QAuthScreens transport={transport()} locale={lang}><MyAccount sessions={false} tokens={false} activity={false} /></QAuthScreens>);
      await click(setUp);
      const svg = document.querySelector(`svg[role="img"][aria-label="${alt}"]`);
      expect(svg).not.toBeNull();
      const { size, data } = QRCode.create(uri, { errorCorrectionLevel: "M" }).modules;
      expect(svg.getAttribute("viewBox")).toBe(`0 0 ${size + 8} ${size + 8}`);
      expect([svg.querySelector("rect").getAttribute("fill"), svg.querySelector("path").getAttribute("fill")]).toEqual(["#fff", "#000"]);
      const drawn = new Set([...svg.querySelector("path").getAttribute("d").matchAll(/M(\d+) (\d+)/g)].map((m) => `${m[1] - 4},${m[2] - 4}`));
      const dark = new Set([...data].flatMap((v, i) => (v ? [`${i % size},${Math.floor(i / size)}`] : [])));
      expect(drawn).toEqual(dark);
      expect(document.body.innerHTML).not.toMatch(/data:|blob:|<img/);
      expect(document.body.textContent).toContain("JBSWY3DPEHPK3PXP");
    });
  }

  it("the package makes nothing a policy of default-src 'self' would block", () => {
    const src = resolve(__dirname, "../src");
    for (const f of readdirSync(src, { recursive: true }).filter((f) => /\.(tsx?|css)$/.test(f))) {
      const code = readFileSync(resolve(src, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""); // what runs, not what is said about it
      expect(code, f).not.toMatch(/toDataURL|createObjectURL|data:image|<img\b|<style\b|@font-face|url\(/);
    }
  });
});
