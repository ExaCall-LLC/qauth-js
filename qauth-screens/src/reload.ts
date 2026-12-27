import { useCallback, useEffect, useRef, useState } from "react";

/**
 * A reload that says when it is over. `n` goes into the fetch effect's
 * dependencies and the effect calls `settled` once an answer (or a failure)
 * of the latest fetch is in; `reload()` resolves then. It never rejects, so a
 * lock held for it is released either way.
 */
export function useReload(path: string | null): { n: number; reload: () => Promise<void>; settled: () => void } {
  const [n, setN] = useState(0);
  const waiting = useRef<(() => void)[]>([]);
  const settled = useCallback(() => {
    for (const done of waiting.current.splice(0)) done();
  }, []);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false; // (StrictMode mounts twice)
    return () => {
      gone.current = true; // nothing will be read: nobody waits
      settled();
    };
  }, [settled]);
  const reload = useCallback(
    () =>
      new Promise<void>((done) => {
        if (!path || gone.current) return done();
        waiting.current.push(done);
        setN((x) => x + 1);
      }),
    [path],
  );
  return { n, reload, settled };
}
