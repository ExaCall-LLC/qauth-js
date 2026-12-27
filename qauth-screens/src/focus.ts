import { useEffect, useRef } from "react";

/*
 * A dialog opened without a trigger of its own (opened by code), and a button
 * disabled while its change runs, leave the keyboard focus nowhere. It goes
 * back to what was pressed. When that is gone (a removed row) it goes to the
 * heading of the section it was in, never to another control: the next Enter
 * must not do anything.
 */

/** The last thing the person pressed or focused, with what holds it (outlives its removal). */
let last: HTMLElement[] = [];

function chainOf(el: Element | null): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let e = el; e && e !== e.ownerDocument.body && e !== e.ownerDocument.documentElement; e = e.parentElement) out.push(e as HTMLElement);
  return out;
}

const DIALOGS = '[role="dialog"], [role="alertdialog"]';

function noted(e: Event) {
  // a click on an icon counts for its button (some browsers don't focus a pressed button)
  const el = (e.target as Element | null)?.closest?.('button, a[href], input, select, textarea, [tabindex]');
  if (el) last = chainOf(el);
}

if (typeof document !== "undefined") {
  document.addEventListener("focusin", noted, true);
  document.addEventListener("click", noted, true);
}

/** How long a control that goes away after the dialog closed (a list reloading) is still followed. */
const FOLLOW_MS = 10_000;

/** The heading of the nearest section still on the page (none: the focus is left alone, never put around the page). */
function headingOf(chain: HTMLElement[]): HTMLElement | null {
  const section = chain.find((e) => e.isConnected && e.matches("[data-qauth-section]"));
  return section?.querySelector<HTMLElement>(":scope > div > h3") ?? null;
}

/** Focusable only while it has the focus. */
function focusable(el: HTMLElement) {
  el.setAttribute("tabindex", "-1");
  const left = () => {
    if (el.ownerDocument.activeElement === el) return; // the window was left, not the heading
    el.removeAttribute("tabindex");
    el.removeEventListener("blur", left);
  };
  el.addEventListener("blur", left);
}

/** Puts the focus back on chain[0], or on its section's heading; follows it while the page settles, until the person acts. */
function giveBack(chain: HTMLElement[]) {
  const [pressed] = chain;
  const doc = pressed?.ownerDocument;
  if (!pressed || !doc) return;
  const place = () => {
    const at = doc.activeElement as HTMLElement | null;
    // somewhere already (not on the page's body, nor in a dialog on its way out)
    if (at && at !== doc.body && at.isConnected && !at.closest('[role="dialog"][data-state="closed"]')) return;
    // the same element (while it is disabled this does nothing: tried again when it is enabled), else the heading
    const el = pressed.isConnected ? pressed : headingOf(chain);
    if (!el) return;
    // an open dialog keeps the focus: nothing behind it takes it
    const modal = doc.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]');
    if (modal && !modal.contains(el)) return;
    if (el !== pressed) focusable(el);
    el.focus({ preventScroll: true }); // the page stays where the person scrolled it
  };
  const watch = new MutationObserver(place);
  const stop = () => {
    watch.disconnect();
    clearTimeout(timer);
    doc.removeEventListener("keydown", stop, true);
    doc.removeEventListener("pointerdown", stop, true);
  };
  const timer = setTimeout(stop, FOLLOW_MS);
  // after the dialog's own handling of the close
  setTimeout(() => {
    place();
    watch.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
    doc.addEventListener("keydown", stop, true);
    doc.addEventListener("pointerdown", stop, true);
  }, 0);
}

/**
 * Remembers what has the focus now; the answer puts it back there, only if the
 * focus was lost meanwhile and the person did not go elsewhere (a press or a
 * Tab outside it and outside dialogs).
 */
export function keepFocus(): (give: boolean) => void {
  if (typeof document === "undefined") return () => {};
  const doc = document;
  const chain = chainOf(doc.activeElement);
  let left = false;
  const watch = (e: Event) => {
    const at = e.target as Element | null;
    if (e.type === "keydown" && (e as KeyboardEvent).key !== "Tab") return;
    if (!at || chain[0]?.contains(at) || at.closest?.(DIALOGS)) return;
    // a dialog closing gives the focus to what held the pressed button: that is not the person
    if (e.type === "focusin" && chain.includes(at as HTMLElement)) return;
    left = true;
  };
  const events = ["pointerdown", "keydown", "focusin"];
  for (const type of events) doc.addEventListener(type, watch, true);
  return (give) => {
    for (const type of events) doc.removeEventListener(type, watch, true);
    if (give && !left) giveBack(chain);
  };
}

/** For a dialog that has no trigger: pass whether it is open. It may also be mounted only while open. */
export function useReturnFocus(open: boolean): void {
  const from = useRef<HTMLElement[]>([]);
  const was = useRef(false);
  // taken as it opens, before the dialog takes the focus
  if (open && !was.current) from.current = last;
  was.current = open;
  useEffect(() => {
    if (!open) return;
    const chain = from.current;
    return () => giveBack(chain);
  }, [open]);
}
