import { useSyncExternalStore } from "react";

const PHONE = "(max-width: 480px)";
const query = () => (typeof window === "undefined" ? undefined : window.matchMedia?.(PHONE));
const subscribe = (f: () => void) => {
  const q = query();
  q?.addEventListener("change", f);
  return () => q?.removeEventListener("change", f);
};

/** A phone's width. */
export const useNarrow = (): boolean => useSyncExternalStore(subscribe, () => !!query()?.matches, () => false);
