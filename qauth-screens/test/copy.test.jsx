// EXA-1312: a value people must copy has a Copy button, and "Copied" is also said to screen readers.
import { describe, it, expect } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QAuthScreens, OrgIdLine } from "../dist/index.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe("copy", () => {
  it("OrgIdLine copies the id, says Copied on the button and in a live region", async () => {
    let written = "";
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (v) => { written = v; } }, configurable: true });
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => root.render(<QAuthScreens transport={{ get: async () => ({}), send: async () => ({}) }}><OrgIdLine orgId="org_123" /></QAuthScreens>));
    const btn = [...el.querySelectorAll("button")].find((b) => b.textContent === "Copy");
    expect(btn).toBeTruthy();
    expect(el.querySelector('[role="status"]').textContent).toBe("");
    await act(async () => btn.click());
    expect(written).toBe("org_123");
    expect(btn.textContent).toBe("Copied");
    expect(el.querySelector('[role="status"][aria-live="polite"]').textContent).toBe("Copied");
    await act(async () => root.unmount());
  });
});
