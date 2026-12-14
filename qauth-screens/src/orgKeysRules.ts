/**
 * The pure rules of the organization keys screens (OrgOrphanedKeys,
 * OrgApiKeys; EXA-857). The server decides who may do what; these only
 * arrange what it answers and keep the screen from offering what it refuses.
 */

export interface KeyLike {
  revokedAt?: string;
  disabledAt?: string;
  expiresAt?: string;
  pausedAt?: string;
  orphanedAt?: string;
}
export type KeyState = "revoked" | "expired" | "disabled" | "orphaned" | "paused" | "active";

/** The state a key row shows, strongest first. */
export function keyState(k: KeyLike, now: Date = new Date()): KeyState {
  if (k.revokedAt) return "revoked";
  if (k.expiresAt && new Date(k.expiresAt) <= now) return "expired";
  if (k.disabledAt) return "disabled"; // switched off by hand (EXA-1083): apart from a pause
  if (k.orphanedAt) return "orphaned";
  if (k.pausedAt) return "paused";
  return "active";
}

/** A key's powers as names; ones the list doesn't know are counted, never shown as codes. */
export function powerNames(keys: string[], known: { key: string; name: string }[]): { names: string[]; unknown: number } {
  const byKey = new Map(known.map((e) => [e.key, e.name]));
  const names: string[] = [];
  let unknown = 0;
  for (const k of keys) {
    const n = byKey.get(k);
    if (n) names.push(n);
    else unknown++;
  }
  return { names, unknown };
}

/** Whole days until a key pauses (0 = today or past); null when it won't. */
export function daysToPause(pausesAt: string | undefined, now: Date = new Date()): number | null {
  if (!pausesAt) return null;
  return Math.max(0, Math.ceil((new Date(pausesAt).getTime() - now.getTime()) / 86_400_000));
}

/** Adopting a key that appoints Owners asks for a recent sign-in (a setup key never does). */
export function adoptNeedsFresh(k: { ownerCapable?: boolean; kind?: string }): boolean {
  return k.kind !== "setup" && !!k.ownerCapable;
}

/** Which "adopt" words a key gets. */
export function adoptBodyKey(k: { ownerCapable?: boolean; kind?: string }): "okeys.orphan.adoptSetupBody" | "okeys.orphan.adoptOwnersBody" | "okeys.orphan.adoptBody" {
  if (k.kind === "setup") return "okeys.orphan.adoptSetupBody";
  return adoptNeedsFresh(k) ? "okeys.orphan.adoptOwnersBody" : "okeys.orphan.adoptBody";
}

/** The expiry choices (days) of a key made here, and the ISO time for one. */
export const KEY_DAYS = [30, 90, 180] as const;
export function expiryFromDays(days: number, now: Date = new Date()): string {
  return new Date(now.getTime() + days * 86_400_000).toISOString();
}

export interface NewKeyDraft {
  name: string;
  permissions: string[];
  days: number;
  busy: boolean;
}
/** The form can be sent: a name, at least one API permission and an end date (a key made from an app always has one). */
export function canCreate(d: NewKeyDraft): boolean {
  return !d.busy && d.name.trim() !== "" && d.permissions.length > 0 && d.days > 0;
}

/** Only a key the server marks `revocableHere` (the calling app made it) is revoked from an app; the others are revoked in the Console. */
export function canRevokeHere(k: { revocableHere?: boolean; revokedAt?: string }): boolean {
  return !k.revokedAt && k.revocableHere === true;
}

/** The words for a failed call, as a message key, from its HTTP status and code ("" = show the server's own sentence). */
export function errorWordsKey(status: number | undefined, code: string | undefined): "" | "fresh.body" | "okeys.err.signedOut" | "okeys.err.forbidden" | "okeys.err.gone" | "okeys.err.conflict" | "okeys.err.refused" | "okeys.err.other" | "kedit.err.expired" {
  if (code === "FRESH_SIGN_IN_REQUIRED") return "fresh.body";
  if (code === "KEY_EXPIRED") return "kedit.err.expired";
  switch (status) {
    case 401:
      return "okeys.err.signedOut";
    case 403:
      return "okeys.err.forbidden";
    case 404:
      return "okeys.err.gone";
    case 409:
      return "okeys.err.conflict";
    case 400:
    case 422:
      return "okeys.err.refused";
    default:
      return status === undefined ? "" : "okeys.err.other";
  }
}
