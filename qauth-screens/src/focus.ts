import { useEffect, useRef } from "react";

/*
 * A dialog opened without a trigger of its own (opened by code) leaves the
 * keyboard focus nowhere when it closes. useReturnFocus puts it back on what
 * was pressed, or, when that is gone (a removed row), on the nearest control
 * that is still there.
 */

/** The last thing the person pressed or focused, with what holds it (outlives its removal). */
let last: HTMLElement[] = [];

function chainOf(el: Element | null): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let e = el; e && e !== e.ownerDocument.body && e !== e.ownerDocument.documentElement; e = e.parentElement) out.push(e as HTMLElement);
  return out;
}

const CONTROLS = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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

/** Puts the focus on chain[0], or the nearest place left; follows it while the page settles, until the person acts. */
function giveBack(chain: HTMLElement[]) {
  const doc = chain[0]?.ownerDocument;
  if (!doc) return;
  const place = () => {
    const at = doc.activeElement as HTMLElement | null;
    // somewhere already (not on the page's body, nor in a dialog on its way out)
    if (at && at !== doc.body && at.isConnected && !at.closest('[role="dialog"][data-state="closed"]')) return;
    const i = chain.findIndex((e) => e.isConnected);
    const el = chain[i];
    if (!el) return;
    if (i === 0) return el.focus(); // disabled for now: tried again when it is enabled
    const near = el.querySelector<HTMLElement>(CONTROLS);
    if (near) return near.focus();
    el.setAttribute("tabindex", "-1");
    el.focus();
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
