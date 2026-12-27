import { useCallback, useEffect, useRef, useState } from "react";
import { keepFocus } from "./focus.js";

/**
 * One change is sent once. `once(change)` runs it unless one is still running:
 * a double press, Enter twice or a press during a slow answer does nothing.
 * The lock is a ref, so it holds before the page has drawn again, and it is
 * released however the change ends (answered, refused, failed or cancelled).
 * `busy` is for the buttons. Buttons whose changes conflict share one hook.
 *
 * `of` ties the lock to one thing (a dialog's opening): a change left running
 * for an earlier one does not hold back the next.
 */
export function useOnce() {
  const running = useRef<unknown>(null);
  const [busy, setBusy] = useState(false);
  // gone from the page (another organization, say) with a change still running: stop listening now, it may never end
  const listening = useRef(new Set<(give: boolean) => void>());
  useEffect(() => () => listening.current.forEach((stop) => stop(false)), []);
  const once = useCallback(async (change: () => unknown, of: unknown = true): Promise<void> => {
    if (running.current === of) return;
    running.current = of;
    // a disabled button loses the keyboard focus: it goes back when the change ends
    const giveFocusBack = keepFocus();
    listening.current.add(giveFocusBack);
    setBusy(true);
    try {
      await change();
    } finally {
      const mine = running.current === of; // a newer one holds the lock now: the focus is its business
      listening.current.delete(giveFocusBack);
      giveFocusBack(mine);
      if (mine) {
        running.current = null;
        setBusy(false);
      }
    }
  }, []);
  const isRunning = useCallback((of: unknown = true) => running.current === of, []);
  return { busy, once, isRunning };
}
