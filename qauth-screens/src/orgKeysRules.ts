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

/** What `GET /v1/orgs/{id}/key-options` answers (EXA-1176): everything the server says a key made here may carry. */
export interface KeyOptionsLike {
  permissions: { id: string; key: string; name: string; group?: string; apiId: string; apiName: string; canGive: boolean }[];
  powers: { key: string; name: string; group?: string; canGive: boolean }[];
  apis: { apiId: string; apiName: string; maxDays: number }[];
  maxDays: number;
  neverOk: boolean;
}

/** The end a new key may be given: a number of days, or "never". */
export type KeyEnd = number | "never";

const DAY_STEPS = [30, 90, 180, 365] as const;

/**
 * The end choices a new key is offered: the usual steps within what the server
 * says is the longest (the limit is read from the server, never fixed here), the
 * longest itself, and "never" only when the server says a key may never end.
 */
export function expiryChoices(maxDays: number, neverOk: boolean): KeyEnd[] {
  const days = new Set<number>(DAY_STEPS.filter((d) => d <= maxDays));
  if (maxDays >= 1) days.add(Math.floor(maxDays));
  const out: KeyEnd[] = [...days].sort((a, b) => a - b);
  if (neverOk) out.push("never");
  return out;
}

/** The end a new key starts on: 90 days when allowed, else the longest allowed below it (or the shortest). */
export function defaultEnd(choices: KeyEnd[]): KeyEnd {
  const days = choices.filter((c): c is number => c !== "never");
  return days.filter((d) => d <= 90).pop() ?? days[0] ?? "never";
}

/** The ISO time for a number of days from now. */
export function expiryFromDays(days: number, now: Date = new Date()): string {
  return new Date(now.getTime() + days * 86_400_000).toISOString();
}

/** What the create call sends for the chosen end: an end date, or noExpiry. */
export function endBody(end: KeyEnd, now: Date = new Date()): { expiresAt: string } | { noExpiry: true } {
  return end === "never" ? { noExpiry: true } : { expiresAt: expiryFromDays(end, now) };
}

export interface NewKeyDraft {
  name: string;
  /** API permission ids picked. */
  permissions: string[];
  /** The organization's own qAuth permissions picked. */
  powers: string[];
  end: KeyEnd | null;
  busy: boolean;
}
/** The form can be sent: a name, at least one permission or power, and an end (an end date or "never"). */
export function canCreate(d: NewKeyDraft): boolean {
  return !d.busy && d.name.trim() !== "" && d.permissions.length + d.powers.length > 0 && d.end !== null && (d.end === "never" || d.end > 0);
}

/** One tick in the permission picker. */
export interface PickItem {
  kind: "permission" | "power";
  /** The permission's id, or the power's key: what the create call sends. */
  value: string;
  label: string;
  canGive: boolean;
}
export interface PickGroup {
  /** The permission group's own name ("" = not grouped). */
  name: string;
  items: PickItem[];
}
export interface PickSection {
  /** An API's id, or "org" for the organization's own qAuth permissions. */
  id: string;
  /** An API's name ("" for the organization's section: the screen says it in its own words). */
  title: string;
  groups: PickGroup[];
}

function addTo(groups: PickGroup[], name: string, item: PickItem) {
  let g = groups.find((x) => x.name === name);
  if (!g) groups.push((g = { name, items: [] }));
  g.items.push(item);
}

/**
 * The picker's sections: one per API (by its name), each with its permission
 * groups in the order the server listed them, then the organization's own qAuth
 * permissions, grouped the same way. `apiIds` (the APIs the host passes)
 * narrows what is shown; an API with nothing to give has no section.
 */
export function pickSections(o: Pick<KeyOptionsLike, "permissions" | "powers">, apiIds?: string[]): PickSection[] {
  const byApi = new Map<string, PickSection>();
  for (const p of o.permissions) {
    if (apiIds?.length && !apiIds.includes(p.apiId)) continue;
    let sec = byApi.get(p.apiId);
    if (!sec) byApi.set(p.apiId, (sec = { id: p.apiId, title: p.apiName, groups: [] }));
    addTo(sec.groups, p.group ?? "", { kind: "permission", value: p.id, label: p.name || p.key, canGive: p.canGive });
  }
  const out = [...byApi.values()].sort((a, b) => a.title.localeCompare(b.title));
  if (o.powers.length) {
    const org: PickSection = { id: "org", title: "", groups: [] };
    for (const p of o.powers) addTo(org.groups, p.group ?? "", { kind: "power", value: p.key, label: p.name || p.key, canGive: p.canGive });
    out.push(org);
  }
  return out;
}

/** Every item of the sections of one kind. */
export function itemsOf(sections: PickSection[], kind: PickItem["kind"]): PickItem[] {
  return sections.flatMap((s) => s.groups.flatMap((g) => g.items)).filter((i) => i.kind === kind);
}

/** A tick is offered when the person may give it, or the key already holds it (so it can be taken away). */
export function tickEnabled(item: PickItem, picked: string[]): boolean {
  return item.canGive || picked.includes(item.value);
}

/** Only a key the server marks `revocableHere` (the calling app made it) is revoked from an app; the others are revoked in the Console. */
export function canRevokeHere(k: { revocableHere?: boolean; revokedAt?: string }): boolean {
  return !k.revokedAt && k.revocableHere === true;
}

/** The words for a failed call, as a message key, from its HTTP status and code ("" = show the server's own sentence). */
export function errorWordsKey(status: number | undefined, code: string | undefined): "" | "ended.body" | "needsClient.body" | "okeys.err.signedOut" | "okeys.err.forbidden" | "okeys.err.gone" | "okeys.err.conflict" | "okeys.err.refused" | "okeys.err.other" | "kedit.err.expired" {
  if (code === "SESSION_ENDED") return "ended.body";
  if (code === "TOKEN_NEEDS_CLIENT") return "needsClient.body";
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
