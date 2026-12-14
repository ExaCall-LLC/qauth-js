/**
 * The pure rules of the Edit dialog for API keys and personal tokens (EXA-1083;
 * the model is the Console's keyRules.ts of EXA-1033). The server decides
 * everything; these only keep the screen from offering what it refuses and
 * say, before saving, whether the change gives more (it then asks the person
 * to confirm it's them) or takes away (it never does).
 */

export interface EditableKeyLike {
  name: string;
  permissions?: string[];
  expiresAt?: string;
  revokedAt?: string;
  disabledAt?: string;
  pausedAt?: string;
}

/** What the person chose for the end date: leave it, a new day, or none. */
export type EndChoice = { mode: "keep" } | { mode: "date"; date: string } | { mode: "none" };

export interface EditDraft {
  name: string;
  permissions: string[];
  end: EndChoice;
}

export type EndChange = "same" | "earlier" | "later" | "never" | "invalid";

/** A chosen day (YYYY-MM-DD) as the last second of that day, local time; null when it isn't a day. */
export function endOfDay(date: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const d = new Date(date + "T23:59:59");
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The day input's value (YYYY-MM-DD) for an end date, local time; "" when there is none. */
export function dayOf(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** How the chosen end differs from the key's end: a day in the past or no day is "invalid". */
export function endChange(was: string | undefined, end: EndChoice, now: Date = new Date()): EndChange {
  if (end.mode === "keep") return "same";
  if (end.mode === "none") return was ? "never" : "same";
  const d = endOfDay(end.date);
  if (!d || d <= now) return "invalid";
  if (!was) return "earlier"; // a key that never ended now ends: that takes away
  const w = new Date(was);
  if (Math.abs(d.getTime() - w.getTime()) < 1000) return "same";
  return d > w ? "later" : "earlier";
}

/** What was added and removed between two lists (order of the lists kept). */
export function listDiff(was: string[], now: string[]): { added: string[]; removed: string[] } {
  return { added: now.filter((x) => !was.includes(x)), removed: was.filter((x) => !now.includes(x)) };
}

/** The change gives more: a permission added, a later end or none. Only then does qAuth ask the person to confirm it's them. */
export function addsAccess(k: EditableKeyLike, d: EditDraft, now: Date = new Date()): boolean {
  if (listDiff(k.permissions ?? [], d.permissions).added.length) return true;
  const c = endChange(k.expiresAt, d.end, now);
  return c === "later" || c === "never";
}

/** The change takes something away (a permission, or an earlier end). */
export function removesAccess(k: EditableKeyLike, d: EditDraft, now: Date = new Date()): boolean {
  if (listDiff(k.permissions ?? [], d.permissions).removed.length) return true;
  return endChange(k.expiresAt, d.end, now) === "earlier";
}

/** The request body: only what changed (a field left out stays). null = nothing to save. */
export function editBody(k: EditableKeyLike, d: EditDraft, now: Date = new Date()): { name?: string; permissions?: string[]; expiresAt?: string; noExpiry?: boolean } | null {
  const body: { name?: string; permissions?: string[]; expiresAt?: string; noExpiry?: boolean } = {};
  const name = d.name.trim();
  if (name !== k.name) body.name = name;
  const diff = listDiff(k.permissions ?? [], d.permissions);
  if (diff.added.length || diff.removed.length) body.permissions = d.permissions;
  const c = endChange(k.expiresAt, d.end, now);
  if (c === "never") body.noExpiry = true;
  else if ((c === "later" || c === "earlier") && d.end.mode === "date") body.expiresAt = (endOfDay(d.end.date) as Date).toISOString();
  return Object.keys(body).length ? body : null;
}

/** The form can be sent: something changed, a name, a valid end, and the key keeps a permission when it had some. */
export function canSaveEdit(k: EditableKeyLike, d: EditDraft, busy: boolean, now: Date = new Date()): boolean {
  if (busy || d.name.trim() === "") return false;
  if (endChange(k.expiresAt, d.end, now) === "invalid") return false;
  if ((k.permissions ?? []).length > 0 && d.permissions.length === 0) return false;
  return editBody(k, d, now) !== null;
}

/** An ended or revoked key can't be extended; the end date is edited only on a key that is still running. */
export function canEditEnd(k: EditableKeyLike, now: Date = new Date()): boolean {
  if (k.revokedAt) return false;
  return !(k.expiresAt && new Date(k.expiresAt) <= now);
}

/** A revoked key can't be edited at all. */
export function canEdit(k: EditableKeyLike): boolean {
  return !k.revokedAt;
}

/** Switching off is offered on a key that works, switching on on one switched off by hand (never on a pause the system made). */
export function switchAction(k: EditableKeyLike, now: Date = new Date()): "disable" | "enable" | null {
  if (k.revokedAt) return null;
  if (k.disabledAt) return "enable";
  if (k.pausedAt) return null;
  if (k.expiresAt && new Date(k.expiresAt) <= now) return null;
  return "disable";
}
