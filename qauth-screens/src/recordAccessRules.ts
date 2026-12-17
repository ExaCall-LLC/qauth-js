/**
 * The pure rules of the RecordAccess screen (qAuth EXA-1047): who holds which
 * role on one record, where each role comes from, the conditions of a grant
 * as a form and as the API's body, and the words for a refusal. The server
 * decides who may give or take what; these only arrange what it answers.
 */

export type SubjectType = "user" | "key";
export interface RecordWindow {
  days: string[];
  from: string;
  to: string;
}
export interface RecordSchedule {
  timeZone: string;
  windows: RecordWindow[];
}
export interface RecordConditions {
  validFrom?: string;
  validUntil?: string;
  schedule?: RecordSchedule;
  ipRanges?: string[];
  rule?: string;
}
/** One role one subject holds on the record (GET …/records/{type}/{rid}/access). */
export interface AccessRow {
  /** `name` is empty unless the caller may see the organization's people. */
  subject: { type: string; id: string; name?: string };
  role: string;
  /** The record the role was given on: this one, one above it, or "organization". */
  on: string;
  inherited: boolean;
  conditions?: RecordConditions;
  expired?: boolean;
}
export type Origin = "here" | "parent" | "org";

export const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

/** "project:p_1" → { type, id } (null when it isn't a record's shape). */
export function parseRef(ref: string): { type: string; id: string } | null {
  const i = ref.indexOf(":");
  return i > 0 && i < ref.length - 1 ? { type: ref.slice(0, i), id: ref.slice(i + 1) } : null;
}

/** Where a row's role comes from: given on this record, on one above it, or org-wide. */
export function originOf(r: AccessRow): Origin {
  if (!r.inherited) return "here";
  return r.on === "organization" ? "org" : "parent";
}

/** The path of the record, or of a call on it (`/access`), with `?app=` when the app is named. */
export function recordPath(orgId: string, record: string, app?: string, sub = "", query: Record<string, string> = {}): string {
  const ref = parseRef(record);
  const base = `/v1/orgs/${encodeURIComponent(orgId)}/records/${encodeURIComponent(ref?.type ?? record)}/${encodeURIComponent(ref?.id ?? "")}${sub}`;
  return base + qs({ ...query, ...(app ? { app } : {}) });
}
function qs(q: Record<string, string>): string {
  const e = Object.entries(q);
  return e.length ? "?" + e.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&") : "";
}

/** More org-wide rows than this are folded; a folded list shows ORG_SHOWN of them. */
export const ORG_FOLD_OVER = 3;
export const ORG_SHOWN = 1;

/**
 * The rows in the order the screen shows them: given here, from a parent
 * record (the server's order, nearest first), org-wide last; the org-wide
 * rows folded when there are many (hidden says how many are left out).
 */
export function arrange(rows: AccessRow[], expanded: boolean): { shown: AccessRow[]; hidden: number; orgCount: number } {
  const by = (o: Origin) => rows.filter((r) => originOf(r) === o);
  const org = by("org");
  const fold = !expanded && org.length > ORG_FOLD_OVER;
  const orgShown = fold ? org.slice(0, ORG_SHOWN) : org;
  return { shown: [...by("here"), ...by("parent"), ...orgShown], hidden: org.length - orgShown.length, orgCount: org.length };
}

/** Nobody was given access on this record or above it (org-wide roles don't count). */
export function noOneGiven(rows: AccessRow[]): boolean {
  return !rows.some((r) => originOf(r) !== "org");
}

/** The roles the subject holds from elsewhere, other than this very row (what stays after a take-away). */
export function staysAfter(rows: AccessRow[], row: AccessRow): string[] {
  const same = (r: AccessRow) => r.subject.type === row.subject.type && r.subject.id === row.subject.id;
  return [...new Set(rows.filter((r) => same(r) && !(r.role === row.role && r.on === row.on)).map((r) => r.role))];
}

/** A key of the label map for a record ref, else the id part. */
export function refLabel(ref: string, labels?: Record<string, string>): string {
  return labels?.[ref] || parseRef(ref)?.id || ref;
}

/** Whether a schedule is outside its hours at `now` (false when it can't be told: a bad zone, no windows). */
export function notNow(s: RecordSchedule | undefined, now: Date = new Date()): boolean {
  if (!s || !s.windows?.length) return false;
  let day = "";
  let minutes = -1;
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: s.timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    day = get("weekday").slice(0, 3).toLowerCase();
    minutes = Number(get("hour")) * 60 + Number(get("minute"));
  } catch {
    return false;
  }
  if (!DAYS.includes(day as (typeof DAYS)[number]) || Number.isNaN(minutes)) return false;
  const at = (hhmm: string) => {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + (m || 0);
  };
  // `from` inclusive, `to` exclusive; a window never crosses midnight
  return !s.windows.some((w) => w.days.includes(day) && at(w.from) <= minutes && minutes < at(w.to));
}

/** Days in week order as runs: three or more in a row are one range (sun…thu), the rest stand alone. */
export function dayRuns(days: string[]): { days: string[]; range: boolean }[] {
  const one = (i: number): { days: string[]; range: boolean } => ({ days: [DAYS[i]], range: false });
  const idx = DAYS.map((d, i) => (days.includes(d) ? i : -1)).filter((i) => i >= 0);
  const runs: number[][] = [];
  for (const i of idx) {
    const last = runs[runs.length - 1];
    if (last && last[last.length - 1] === i - 1) last.push(i);
    else runs.push([i]);
  }
  return runs.flatMap((r) => (r.length >= 3 ? [{ days: [DAYS[r[0]], DAYS[r[r.length - 1]]], range: true }] : r.map(one)));
}

// ---- the give / edit form ----------------------------------------------

export interface WindowDraft {
  days: string[];
  from: string;
  to: string;
}
export interface Draft {
  /** datetime-local values ("YYYY-MM-DDTHH:mm", the person's own clock) */
  from: string;
  until: string;
  timeZone: string;
  windows: WindowDraft[];
  /** one per line or separated by commas */
  ips: string;
  rule: string;
}

export function emptyDraft(timeZone: string): Draft {
  return { from: "", until: "", timeZone, windows: [], ips: "", rule: "" };
}

const pad = (n: number) => String(n).padStart(2, "0");
/** An ISO time as a datetime-local value on the person's clock. */
export function toLocalInput(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function fromLocalInput(v: string): string | undefined {
  if (!v) return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/** The form for a grant's stored conditions (Renew: `renew` clears the end date, which has passed). */
export function draftFrom(c: RecordConditions | undefined, timeZone: string, renew = false): Draft {
  return {
    from: toLocalInput(c?.validFrom),
    until: renew ? "" : toLocalInput(c?.validUntil),
    timeZone: c?.schedule?.timeZone || timeZone,
    windows: (c?.schedule?.windows ?? []).map((w) => ({ days: [...w.days], from: w.from, to: w.to })),
    ips: (c?.ipRanges ?? []).join("\n"),
    rule: c?.rule ?? "",
  };
}

export function splitRanges(s: string): string[] {
  return s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
}

/** The API's `conditions` for a form: only what is set; undefined when nothing is. */
export function draftToConditions(d: Draft): RecordConditions | undefined {
  const c: RecordConditions = {};
  const from = fromLocalInput(d.from);
  const until = fromLocalInput(d.until);
  if (from) c.validFrom = from;
  if (until) c.validUntil = until;
  if (d.windows.length) c.schedule = { timeZone: d.timeZone.trim(), windows: d.windows.map((w) => ({ days: DAYS.filter((x) => w.days.includes(x)), from: w.from, to: w.to })) };
  const ips = splitRanges(d.ips);
  if (ips.length) c.ipRanges = ips;
  if (d.rule.trim()) c.rule = d.rule.trim();
  return Object.keys(c).length ? c : undefined;
}

/** What is missing in the form before it can be sent ("" = nothing): a window needs days and both times, the schedule a zone. */
export function draftProblem(d: Draft): "" | "window" | "zone" {
  if (d.windows.some((w) => !w.days.length || !w.from || !w.to)) return "window";
  if (d.windows.length && !d.timeZone.trim()) return "zone";
  return "";
}

/** The form can be sent: a subject and a role chosen, nothing missing, inside the giver's own limits, not already sending. */
export function canGive(f: { subjectId: string; role: string; draft: Draft; busy: boolean; within?: RecordConditions }): boolean {
  return !f.busy && f.subjectId.trim() !== "" && f.role.trim() !== "" && draftProblem(f.draft) === "" && limitProblems(f.draft, f.within).length === 0;
}

/** Keys the organization can give a role to: working ones (not revoked, expired or paused). */
export function workingKeys<K extends { revokedAt?: string; expiresAt?: string; pausedAt?: string }>(keys: K[], now: Date = new Date()): K[] {
  return keys.filter((k) => !k.revokedAt && !k.pausedAt && !(k.expiresAt && new Date(k.expiresAt) <= now));
}

export type RecErrKey =
  | "rec.err.ESCALATION" | "rec.err.SUBJECT_NOT_MEMBER" | "rec.err.ROLE_NOT_ALLOWED_ON_TYPE" | "rec.err.RECORD_NOT_FOUND" | "rec.err.CONDITION_INVALID"
  | "rec.err.RECORD_TYPE_UNKNOWN" | "rec.err.RECORD_LIMIT" | "rec.err.CONDITIONS_DISABLED" | "rec.err.forbidden" | "rec.err.signedOut" | "rec.err.other";

/** The words for a refused call as a message key, from its status and code ("" = show the server's own sentence). */
export function recErrorKey(status: number | undefined, code: string | undefined): RecErrKey | "ended.body" | "needsClient.body" | "" {
  if (code === "SESSION_ENDED") return "ended.body";
  if (code === "TOKEN_NEEDS_CLIENT") return "needsClient.body";
  switch (code) {
    case "ESCALATION": case "SUBJECT_NOT_MEMBER": case "ROLE_NOT_ALLOWED_ON_TYPE": case "RECORD_NOT_FOUND": case "CONDITION_INVALID": case "RECORD_TYPE_UNKNOWN": case "RECORD_LIMIT": case "CONDITIONS_DISABLED":
      return `rec.err.${code}`;
  }
  if (status === 401) return "rec.err.signedOut";
  if (status === 403) return "rec.err.forbidden";
  return status === undefined ? "" : "rec.err.other";
}

/** A refusal that means "you may not change this here" (not ESCALATION, which is about one role): the screen then turns read-only. */
export function isForbidden(status: number | undefined, code: string | undefined): boolean {
  return status === 403 && code !== "ESCALATION" && code !== "TOKEN_NEEDS_CLIENT";
}

// ---- what the caller may give (meta.giving of the access list) -----------

/** `meta.giving`: the type's roles, the ones the caller may give (`within`: only inside these conditions) and whether they may give any. */
export interface Giving {
  roles: string[];
  mayGive: { role: string; within?: RecordConditions }[];
  canGive: boolean;
}

/** `meta.giving` as the server sent it, or undefined (an older server, or malformed). */
export function readGiving(meta: Record<string, unknown> | undefined): Giving | undefined {
  const g = meta?.giving as Partial<Giving> | undefined;
  if (!g || !Array.isArray(g.roles) || !Array.isArray(g.mayGive) || typeof g.canGive !== "boolean") return undefined;
  return { roles: g.roles, mayGive: g.mayGive, canGive: g.canGive };
}

export interface RoleChoice {
  role: string;
  /** false: the caller may not give it (shown greyed, with the reason) */
  allowed: boolean;
  within?: RecordConditions;
}

/**
 * The roles Give access offers. `override` (the app's `roles` prop) replaces the server's list for display; `fallback`
 * is used without either. With `giving`, a role the caller may not give is not allowed; without it, every role is.
 */
export function roleChoices(giving: Giving | undefined, override: string[] | undefined, fallback: string[]): RoleChoice[] {
  const names = [...new Set(override?.length ? override : giving?.roles.length ? giving.roles : fallback)];
  return names.map((role) => {
    if (!giving) return { role, allowed: true };
    const m = mayGiveOf(giving, role);
    return m ? { role, allowed: true, within: m.within } : { role, allowed: false };
  });
}

/**
 * How the caller may give a role: qAuth lists one entry per grant that allows it; one without `within` means freely
 * (it wins), else the first set of limits. undefined: they may not give it.
 */
export function mayGiveOf(giving: Giving | undefined, role: string): { role: string; within?: RecordConditions } | undefined {
  const all = giving?.mayGive.filter((x) => x.role === role) ?? [];
  return all.find((x) => !x.within) ?? all[0];
}

/** The screen is read-only: the app says so, qAuth said FORBIDDEN, or qAuth says the caller may give nothing. */
export function isLocked(readOnly: boolean, denied: boolean, giving: Giving | undefined): boolean {
  return readOnly || denied || (giving !== undefined && !giving.canGive);
}

const mins = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + (m || 0);
};

function parseIP(s: string): { bits: bigint; len: number; prefix: number } | null {
  const [addr, pre] = s.trim().split("/");
  let bits = 0n;
  let len = 0;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(addr)) {
    const o = addr.split(".").map(Number);
    if (o.some((x) => x > 255)) return null;
    bits = o.reduce((a, x) => (a << 8n) | BigInt(x), 0n);
    len = 32;
  } else if (addr.includes(":")) {
    const [head, tail, extra] = addr.split("::");
    if (extra !== undefined) return null;
    const h = head ? head.split(":") : [];
    const t = tail ? tail.split(":") : [];
    if (tail === undefined && h.length !== 8) return null;
    const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill("0"), ...t];
    if (groups.length !== 8 || groups.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null;
    bits = groups.reduce((a, g) => (a << 16n) | BigInt(parseInt(g, 16)), 0n);
    len = 128;
  } else return null;
  const prefix = pre === undefined ? len : Number(pre);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > len) return null;
  return { bits, len, prefix };
}
/** `inner` (a range or one address) lies inside `outer`; a range that can't be read is never inside. */
export function ipInside(inner: string, outer: string): boolean {
  const a = parseIP(inner);
  const b = parseIP(outer);
  if (!a || !b || a.len !== b.len || a.prefix < b.prefix) return false;
  const shift = BigInt(a.len - b.prefix);
  return a.bits >> shift === b.bits >> shift;
}

export type LimitProblem = "from" | "until" | "schedule" | "zone" | "ips";

/** Where a form goes outside what the giver holds (`within`): only narrowing is allowed. Empty: it is inside. */
export function limitProblems(d: Draft, within: RecordConditions | undefined): LimitProblem[] {
  if (!within) return [];
  const out: LimitProblem[] = [];
  const from = fromLocalInput(d.from);
  const until = fromLocalInput(d.until);
  if (within.validFrom && !(from && Date.parse(from) >= Date.parse(within.validFrom))) out.push("from");
  if (within.validUntil && !(until && Date.parse(until) <= Date.parse(within.validUntil))) out.push("until");
  const s = within.schedule;
  if (s?.windows?.length) {
    if (d.timeZone.trim() !== s.timeZone) out.push("zone");
    const inside = (w: WindowDraft) => w.from && w.to && s.windows.some((o) => w.days.every((x) => o.days.includes(x)) && mins(w.from) >= mins(o.from) && mins(w.to) <= mins(o.to));
    if (!d.windows.length || !d.windows.every(inside)) out.push("schedule");
  }
  if (within.ipRanges?.length) {
    const mine = splitRanges(d.ips);
    if (!mine.length || !mine.every((r) => within.ipRanges!.some((o) => ipInside(r, o)))) out.push("ips");
  }
  return out;
}

/** The form a role with `within` starts as: their own limits, to be narrowed (their rule is added by qAuth, never copied here). */
export function draftWithin(within: RecordConditions | undefined, timeZone: string): Draft {
  if (!within) return emptyDraft(timeZone);
  return { ...draftFrom({ ...within, rule: undefined }, timeZone) };
}
