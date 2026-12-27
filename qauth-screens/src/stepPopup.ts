/**
 * The passkey step in qAuth's pop-up (the passkey's own host), for a page that
 * can't use the passkey itself. The step's id goes to the pop-up by message,
 * to that host's origin only; only "done" or "not done" comes back. The page's
 * link to the window (opener) is all it needs: nothing is put in an address,
 * nothing is framed, and nothing from another address is loaded into the page.
 */
export type PopupOutcome = "done" | "not_done" | "closed" | "unready" | "cut" | "timeout";

/** Opens the window. Call it in the press itself, or a blocker stops it (null). */
export const openStepPopup = (): Window | null => {
  // a name of its own each time: another page can't have a window of that name waiting
  const name = `qauth-step-${[...crypto.getRandomValues(new Uint32Array(3))].map((n) => n.toString(36)).join("")}`;
  return window.open("about:blank", name, "popup,width=480,height=640");
};

/** How long the window has to ask for its step, and the step's own life. */
const READY_MS = 30_000;
// closed this soon without a word: the browser cut the link (the host page\'s Cross-Origin-Opener-Policy), so
// trying again can\'t work. A person rarely closes a window that is still loading.
const CUT_MS = 5_000;
const TOTAL_MS = 5 * 60_000;

/**
 * The window is sent only to qAuth's pop-up: https (http on this machine), no
 * user name or password, the pop-up's own path, on the passkey's host (rpId) or
 * a host under it. Both values come from qAuth's answers, so the host check
 * limits mistakes, not a server that was taken over. A `javascript:` address from a
 * server would otherwise run in this page's origin (`new URL` accepts it).
 */
function popupAddress(raw: unknown, rpId: unknown): string | null {
  try {
    const u = new URL(String(raw));
    const secure = u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
    // whole labels: evil-id.example is not under id.example
    const ours = typeof rpId === "string" && rpId !== "" && (u.hostname === rpId || u.hostname.endsWith(`.${rpId}`));
    return secure && ours && !u.username && !u.password && u.pathname === "/ui/passkeys/confirm" ? u.origin + u.pathname : null;
  } catch {
    return null;
  }
}

/**
 * Sends the window to the pop-up and waits. "unready": it closed, or never
 * asked for its step (also a host page whose Cross-Origin-Opener-Policy cut
 * the link: the window then reads as closed at once).
 */
export function waitForStepPopup(w: Window, popupUrl: string, rpId: string, step: string, lang: string): { done: Promise<PopupOutcome>; stop: () => void } {
  const address = popupAddress(popupUrl, rpId);
  if (!address) {
    w.close();
    return { done: Promise.resolve<PopupOutcome>("unready"), stop: () => undefined };
  }
  const home = new URL(address).origin;
  let stop = () => {};
  const began = Date.now();
  const done = new Promise<PopupOutcome>((resolve) => {
    let ready = false;
    const finish = (out: PopupOutcome) => {
      window.removeEventListener("message", heard);
      clearInterval(watch);
      clearTimeout(early);
      clearTimeout(late);
      w.close();
      resolve(out);
    };
    const heard = (e: MessageEvent) => {
      if (e.origin !== home || e.source !== w) return;
      const d = e.data as { type?: string; result?: string } | undefined;
      if (d?.type === "qauth.step.ready") {
        ready = true;
        clearTimeout(early);
        w.postMessage({ type: "qauth.step.ceremony", ceremony: step }, home);
      } else if (d?.type === "qauth.step") finish(d.result === "done" ? "done" : "not_done");
    };
    window.addEventListener("message", heard);
    const watch = setInterval(() => w.closed && finish(ready ? "closed" : Date.now() - began < CUT_MS ? "cut" : "unready"), 500);
    const early = setTimeout(() => finish("unready"), READY_MS);
    const late = setTimeout(() => finish("timeout"), TOTAL_MS);
    stop = () => finish("closed");
    w.location.href = `${address}?lang=${encodeURIComponent(lang)}`;
  });
  return { done, stop: () => stop() };
}

/** Whether this page can ask a passkey of rpId itself: it is under it, or the browser does related origins. */
export async function canAskHere(rpId: string): Promise<boolean> {
  const host = window.location.hostname;
  if (host === rpId || host.endsWith(`.${rpId}`)) return true;
  const p = window.PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> } | undefined;
  try {
    return !!(await p?.getClientCapabilities?.())?.relatedOrigins;
  } catch {
    return false;
  }
}
