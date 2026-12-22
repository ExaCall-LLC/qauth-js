import { describe, it, expect } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QAuthScreens, OrgHandover, MyHandovers, ScreenError, createTransport } from "../dist/index.js";
import { handoverAr, handoverEn } from "../dist/i18nHandover.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function fakeTransport(routes, onSend) {
  const calls = [];
  return {
    calls,
    get: async (p) => {
      calls.push(["GET", p]);
      const r = routes[p];
      if (r instanceof Error) throw r;
      if (!(p in routes)) throw new Error("no route " + p);
      return r;
    },
    send: async (m, p, b) => {
      calls.push([m, p, b]);
      return onSend ? onSend(m, p, b) : {};
    },
  };
}
async function render(ui) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(ui); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return el;
}
const buttons = (root) => [...root.querySelectorAll("button")];
const button = (root, text) => buttons(root).find((b) => b.textContent.trim() === text);

const waiting = { id: "h1", newEmail: "new@shop.test", outgoingEmails: ["old@shop.test"], allAdmins: false, then: "remove", status: "pending", expiresAt: "2099-01-01T00:00:00Z" };

describe("the words", () => {
  it("English and Arabic are paired", () => {
    expect(Object.keys(handoverEn).sort()).toEqual(Object.keys(handoverAr).sort());
    for (const k of Object.keys(handoverEn)) expect(handoverAr[k], k).toBeTruthy();
  });
});

describe("OrgHandover", () => {
  it("lists a waiting handover and cancels it", async () => {
    const api = fakeTransport({ "/v1/orgs/o1/handovers?status=open": [waiting] });
    const el = await render(<QAuthScreens transport={api}><OrgHandover orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("new@shop.test");
    expect(el.textContent).toContain("old@shop.test");
    expect(button(el, "Hand over admin role")).toBeUndefined(); // one at a time
    await act(async () => { button(el, "Cancel handover").click(); });
    expect(api.calls.some((c) => c[0] === "DELETE" && c[1] === "/v1/orgs/o1/handovers/h1")).toBe(true);
  });
  it("offers to start one when none waits, and shows nothing to a person who may not", async () => {
    const api = fakeTransport({ "/v1/orgs/o1/handovers?status=open": [] });
    const el = await render(<QAuthScreens transport={api}><OrgHandover orgId="o1" admins={[{ id: "u1", login: "old@shop.test" }]} /></QAuthScreens>);
    expect(button(el, "Hand over admin role")).toBeTruthy();
    const refused = fakeTransport({ "/v1/orgs/o2/handovers?status=open": new ScreenError(403, "FORBIDDEN", "no") });
    const el2 = await render(<QAuthScreens transport={refused}><OrgHandover orgId="o2" /></QAuthScreens>);
    expect(el2.textContent).toBe("");
  });
});

describe("MyHandovers (My account's pending item)", () => {
  const offered = { id: "h9", orgName: "Shop One", status: "offered", startedBy: "boss@shop.test", canAccept: true };
  it("shows nothing when no handover names the person", async () => {
    const api = fakeTransport({ "/v1/me/handovers": [] });
    const el = await render(<QAuthScreens transport={api}><MyHandovers /></QAuthScreens>);
    expect(el.textContent).toBe("");
  });
  it("accepts an offer, and declines another", async () => {
    const api = fakeTransport({ "/v1/me/handovers": [offered] });
    const el = await render(<QAuthScreens transport={api}><MyHandovers /></QAuthScreens>);
    expect(el.textContent).toContain("Shop One");
    expect(el.textContent).toContain("boss@shop.test");
    await act(async () => { button(el, "Accept").click(); });
    expect(api.calls.some((c) => c[0] === "POST" && c[1] === "/v1/me/handovers/h9/accept")).toBe(true);
    await act(async () => { button(el, "Decline").click(); });
    expect(api.calls.some((c) => c[0] === "POST" && c[1] === "/v1/me/handovers/h9/decline")).toBe(true);
  });
  it("shows an approval wait as information only", async () => {
    const api = fakeTransport({ "/v1/me/handovers": [{ ...offered, status: "awaiting_approval", canAccept: false }] });
    const el = await render(<QAuthScreens transport={api}><MyHandovers /></QAuthScreens>);
    expect(el.textContent).toContain("second Owner");
    expect(button(el, "Accept")).toBeUndefined();
  });
});

// EXA-2033: the real transport over real Responses, no fake transport.
describe("answers with no body", () => {
  const json = (data) => new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { "content-type": "application/json" } });

  it("declines a handover that qAuth answers with 204, and reloads the list", async () => {
    const calls = [];
    let declined = false;
    const api = createTransport("/qauth", async (url, init) => {
      calls.push(`${init.method} ${url}`);
      if (init.method === "POST") {
        declined = true;
        return new Response(null, { status: 204 });
      }
      return json(declined ? [] : [{ id: "h9", orgName: "Shop", status: "pending", startedBy: "owner@shop.test", canAccept: true }]);
    });
    const el = await render(<QAuthScreens transport={api}><MyHandovers /></QAuthScreens>);
    await act(async () => { button(el, "Decline").click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(el.textContent).toContain(handoverEn["ho.declined"]);
    expect(el.textContent).not.toContain("HTTP 204");
    expect(button(el, "Decline")).toBeUndefined();
    expect(calls).toEqual(["GET /qauth/v1/me/handovers", "POST /qauth/v1/me/handovers/h9/decline", "GET /qauth/v1/me/handovers"]);
  });

  it("takes 204 and 205 as success with no data", async () => {
    for (const status of [204, 205]) {
      const api = createTransport("/qauth", async () => new Response(null, { status }));
      await expect(api.send("POST", "/x", {})).resolves.toBeUndefined();
    }
  });

  it("still refuses an empty body on any other status, and a broken body", async () => {
    for (const [status, body] of [[200, null], [200, ""], [201, ""], [202, null], [401, ""], [500, null], [200, "{\"success\":tr"], [502, "<html>"]]) {
      const api = createTransport("/qauth", async () => new Response(body, { status }));
      await expect(api.send("POST", "/x", {}), `${status} ${body}`).rejects.toMatchObject({ code: "BAD_RESPONSE", status });
    }
  });
});

describe("OrgHandover states", () => {
  it("says a handover waits for approval or for the person to accept", async () => {
    const api = fakeTransport({ "/v1/orgs/o1/handovers?status=open": [{ ...waiting, status: "awaiting_approval" }] });
    const el = await render(<QAuthScreens transport={api}><OrgHandover orgId="o1" /></QAuthScreens>);
    expect(el.textContent).toContain("second Owner");
    const api2 = fakeTransport({ "/v1/orgs/o1/handovers?status=open": [{ ...waiting, status: "offered" }] });
    const el2 = await render(<QAuthScreens transport={api2}><OrgHandover orgId="o1" /></QAuthScreens>);
    expect(el2.textContent).toContain("accept");
  });
});
