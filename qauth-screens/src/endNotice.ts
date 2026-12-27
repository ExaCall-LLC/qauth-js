import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * One "you were signed out" window on a page, however many wrappers and
 * watchers it has: whoever wants to say it claims the place, the highest rank
 * first (IdleWarning knows why the session ended), else the latest to claim.
 */
interface Claim { rank: number; dismiss?: () => void }
let claims: Claim[] = [];
const subscribers = new Set<() => void>();
const changed = () => subscribers.forEach((f) => f());
const subscribe = (f: () => void) => {
  subscribers.add(f);
  return () => void subscribers.delete(f);
};
const owner = () => claims.reduce<Claim | null>((a, c) => (!a || c.rank >= a.rank ? c : a), null);

/** The person closed the window: everyone who had it to say is done, so it takes one close. */
export function dismissEndNotice(): void {
  claims.forEach((c) => c.dismiss?.());
}

/** mine: this caller shows the window. any: somebody does. */
export function useEndNotice(want: boolean, rank: number, dismiss?: () => void): { mine: boolean; any: boolean } {
  const [me] = useState<Claim>(() => ({ rank, dismiss }));
  useEffect(() => {
    if (!want) return;
    claims = [...claims, me];
    changed();
    return () => {
      claims = claims.filter((c) => c !== me);
      changed();
    };
  }, [want, me]);
  const top = useSyncExternalStore(subscribe, owner, () => null);
  return { mine: want && top === me, any: top !== null };
}
