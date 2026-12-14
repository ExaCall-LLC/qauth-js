/**
 * The pure rules behind the new organization model's screens for an
 * organization's own Owners (EXA-858). No React here: unit-tested
 * (test/modelRules.test.js). Where a rule is the Console's, it is the same
 * rule as web/apps/src/console/model/modelRules.ts (EXA-763); qAuth decides
 * again on every call, so these only say why a control is greyed out, and
 * never allow more than the API does.
 */

/** An organization's built-in role under the new model. */
export type BuiltIn = "owner" | "admin" | "member";
export const BUILT_INS: BuiltIn[] = ["owner", "admin", "member"];

/** GET /v1/orgs/{id}/org-model */
export interface OrgModelRead {
  newOrgModel: boolean;
  /** The signed-in person's built-in role here (empty for a key, or a person who is not a member). */
  builtInRole?: string;
  /** The person holds `org.levels.add` here (the built-in Owner and Admin do). */
  canAddLevel?: boolean;
}

/** The caller's built-in role as a known value (anything else is "no role": nothing is allowed). */
export function roleOf(r: string | undefined): BuiltIn | "" {
  return r === "owner" || r === "admin" || r === "member" ? r : "";
}

/** A member of the organization, as far as the rules need. */
export interface PersonRole {
  id: string;
  builtInRole?: string;
}

const isOwner = (m: PersonRole) => m.builtInRole === "owner";

/** How many Owners the organization has. */
export const ownerCount = (people: PersonRole[]) => people.filter(isOwner).length;

/** The person is the organization's only Owner. */
export const isLastOwner = (people: PersonRole[], userId: string) => ownerCount(people) === 1 && people.some((m) => m.id === userId && isOwner(m));

/** Only an Owner gives a built-in role (the API: "Only the organization's Owners appoint Owners and Admins"). */
export const maySetBuiltIn = (callerRole: string | undefined) => callerRole === "owner";

/**
 * Why a built-in role change is not offered for this person, or "": the
 * caller is not an Owner, or the person is the last Owner and the change
 * would take it from them.
 */
export function roleChangeBlock(people: PersonRole[], callerRole: string | undefined, userId: string): "" | "notOwner" | "lastOwner" {
  if (!maySetBuiltIn(callerRole)) return "notOwner";
  return isLastOwner(people, userId) ? "lastOwner" : "";
}

/**
 * Why removing this person is not offered, or "": the last Owner can't leave;
 * taking out an Owner is an Owner's. (Removing anyone else is the people
 * right's, which the API decides.)
 */
export function removeBlock(people: PersonRole[], callerRole: string | undefined, userId: string): "" | "lastOwner" | "ownerOnly" {
  const target = people.find((m) => m.id === userId);
  if (!target || !isOwner(target)) return "";
  if (isLastOwner(people, userId)) return "lastOwner";
  return callerRole === "owner" ? "" : "ownerOnly";
}

/**
 * Whether an answer to a change says it is waiting, not done: the built-in
 * role call answers 202 with `pending` and the new role; removing an Owner
 * answers 202 with `{removed:false, pending}`. The transport hides the
 * HTTP status, so the body decides.
 */
export function isWaiting(answer: unknown): boolean {
  if (!answer || typeof answer !== "object") return false;
  const a = answer as { pending?: unknown; removed?: unknown };
  return !!a.pending || a.removed === false;
}

// ---- per-person app access ----------------------------------------------------------

/** One app's access rule in an organization (GET orgs/{id}/app-access). */
export interface AppAccess {
  appId: string;
  name: string;
  /** Limited: only the Owners and the people listed sign in. */
  limited: boolean;
  people: string[];
}

/** Whether a person can sign in to an app through this organization. */
export function canSignIn(a: AppAccess, userId: string, role: string | undefined): boolean {
  return !a.limited || role === "owner" || a.people.includes(userId);
}

/** Why: "owner" (always), "listed", "everyone" (not limited) or "" (cannot). */
export function signInWhy(a: AppAccess, userId: string, role: string | undefined): "owner" | "listed" | "everyone" | "" {
  if (!a.limited) return "everyone";
  if (role === "owner") return "owner";
  return a.people.includes(userId) ? "listed" : "";
}

/** The signed-in person may give access to an app only while they hold it themselves (Owners always). */
export const mayGiveAccess = (a: AppAccess, callerId: string, callerRole: string | undefined) => canSignIn(a, callerId, callerRole);

/**
 * Limiting an open app locks out an Admin who has no seat of their own in it
 * (they sign in only because it is open; an Owner always can): worth a warning.
 */
export const selfLockout = (a: AppAccess, callerId: string, callerRole: string | undefined) => !a.limited && callerRole !== "owner" && !a.people.includes(callerId);

/** Giving up your own Owner role is a change to confirm. */
export const isSelfDemotion = (callerId: string, userId: string, before: string | undefined, after: string) => !!callerId && callerId === userId && before === "owner" && after !== "owner";

/** Owners and Admins see and change who signs in to an app. */
export const mayManageAccess = (callerRole: string | undefined) => callerRole === "owner" || callerRole === "admin";

// ---- levels -------------------------------------------------------------------------

/** One app's levels for this organization (GET orgs/{id}/levels, `apps`). */
export interface OrgAppLevels {
  appId: string;
  appName: string;
  levels: string[];
  parentOrgId?: string;
  parentName?: string;
  childrenFollow: boolean;
  /** What "add a level" would give it: the level directly below its lowest (empty: it holds the lowest). */
  nextLevel?: string;
  /** The app lets an organization hold the levels below its own (the API's setting); `false`: "add a level" is refused. */
  lowerLevelsApply?: boolean;
}

/**
 * "Add a level" needs the organization permission `org.levels.add` (`canAddLevel` of the org-model read;
 * the built-in Owner and Admin hold it) and an app whose setting lets an organization hold the levels
 * below its own (`lowerLevelsApply`; unknown counts as on: the server decides). Only Owners turn
 * "children follow" on or off.
 */
export const mayAddLevel = (holdsPermission: boolean | undefined, lowerLevelsApply: boolean | undefined) => holdsPermission === true && lowerLevelsApply !== false;

/** Whether a missing "add a level" is the app's setting (not the person's rights). */
export const addLevelOffByApp = (holdsPermission: boolean | undefined, lowerLevelsApply: boolean | undefined) => holdsPermission === true && lowerLevelsApply === false;

/** A level of an app, top first by depth. */
export interface RowLevel {
  id: string;
  name: string;
  depth: number;
}

/** One organization of an app, as far as the level rows need. */
export interface RowOrg {
  orgId: string;
  name: string;
  parentOrgId?: string;
  levels: string[];
}

export type LevelRowState =
  /** This organization holds it (`children`: its children holding it too, when it sits directly below another level it holds: a chain). */
  | { kind: "mine"; children?: string[]; childMore?: number }
  | { kind: "others"; holders: string[]; more: number }
  /** Not held, directly below a level this organization holds: its children sit here (the ones holding it, named). */
  | { kind: "below"; children: string[]; childMore: number }
  | { kind: "none" };

const NAMES_SHOWN = 2;

/** An app's levels top to bottom for one organization: which it holds (chains included), which others hold, where children sit. */
export function levelRows(levels: RowLevel[], orgId: string, orgs: RowOrg[]): { level: RowLevel; state: LevelRowState }[] {
  const ordered = [...levels].sort((a, b) => a.depth - b.depth);
  const mine = orgs.find((o) => o.orgId === orgId);
  const held = ordered.map((l, i) => (mine?.levels.includes(l.name) ? i : -1)).filter((i) => i >= 0);
  const lowest = held.length ? Math.max(...held) : -1;
  const kids = orgs.filter((o) => o.parentOrgId === orgId);
  return ordered.map((level, i) => {
    const here = kids.filter((o) => o.levels.includes(level.name)).map((o) => o.name);
    const cut = { children: here.slice(0, NAMES_SHOWN), childMore: Math.max(0, here.length - NAMES_SHOWN) };
    if (mine?.levels.includes(level.name)) return { level, state: held.includes(i - 1) && here.length ? { kind: "mine", ...cut } : { kind: "mine" } };
    const holders = orgs.filter((o) => o.orgId !== orgId && o.levels.includes(level.name)).map((o) => o.name);
    if (holders.length) return { level, state: { kind: "others", holders: holders.slice(0, NAMES_SHOWN), more: Math.max(0, holders.length - NAMES_SHOWN) } };
    if (lowest >= 0 && i === lowest + 1) {
      const all = kids.map((o) => o.name);
      return { level, state: { kind: "below", children: all.slice(0, NAMES_SHOWN), childMore: Math.max(0, all.length - NAMES_SHOWN) } };
    }
    if (held.includes(i - 1)) return { level, state: { kind: "below", ...cut } };
    return { level, state: { kind: "none" } };
  });
}
export const mayChildrenFollow = (callerRole: string | undefined) => callerRole === "owner";

// ---- waiting changes ----------------------------------------------------------------

export interface Waiting {
  id: string;
  orgId?: string;
  kind: string;
  target: string;
  payload?: {
    role?: string;
    from?: string;
    name?: string;
    keyName?: string;
    api?: string;
    /** app_parent: the organization that would be the parent, and the app. */
    parentOrgId?: string;
    parentName?: string;
    fromName?: string;
    appName?: string;
    count?: number;
    changes?: { op?: string; kind?: string; key?: string; detail?: string; weakens?: boolean }[];
  };
  why: "delay" | "approval" | string;
  requestedBy: string;
  keyMaker?: string;
  runAt: string;
  status: string;
  /** What the caller may do with it, worked out by the server's own rules. */
  you?: { cancel?: boolean; approve?: boolean };
}

/** Hours and minutes left until `runAt` (never negative). */
export function timeLeft(runAt: string, now: number): { hours: number; minutes: number } {
  const ms = Math.max(0, new Date(runAt).getTime() - now);
  const total = Math.floor(ms / 60_000);
  return { hours: Math.floor(total / 60), minutes: total % 60 };
}

const askedByKey = (w: Waiting) => w.requestedBy.startsWith("key:");
const askedBySetupKey = (w: Waiting) => w.requestedBy.startsWith("setupkey:");

/** The message key (and its parameters) for a waiting change: never a raw kind. */
export function waitingText(w: Waiting, who: (userId: string) => string): { key: string; params: Record<string, string> } {
  if (w.kind === "owner_change") {
    const becomes = w.payload?.role === "owner";
    return { key: becomes ? "om.wait.becomesOwner" : "om.wait.leavesOwner", params: { name: who(w.target), role: w.payload?.role ?? "" } };
  }
  if (w.kind === "owner_remove") return { key: "om.wait.removeOwner", params: { name: who(w.target) } };
  if (w.kind === "name_owner") return { key: "om.wait.nameOwner", params: { name: who(w.target) } };
  if (w.kind === PARENT_KIND) return { key: "om.wait.appParent", params: { parent: w.payload?.parentName || w.payload?.parentOrgId || "", app: w.payload?.appName || w.target } };
  if (w.kind === "setup_apply") return { key: "om.wait.setupApply", params: { key: w.payload?.keyName || "", app: w.payload?.name || w.target } };
  return { key: "om.wait.other", params: {} };
}

/**
 * Who asked, in words: a person of this organization by name, "a person
 * outside this organization" for anyone else (never a raw id), a key by its
 * name (when this organization's keys show it), a setup key as such.
 */
export function askedBy(
  w: Waiting,
  person: (id: string) => string | undefined,
  keyName: (id: string) => string | undefined,
): { kind: "person" | "outsider" | "key" | "keyUnknown" | "setupKey"; name: string; maker: string } {
  const maker = w.keyMaker ? person(w.keyMaker) ?? "" : "";
  if (askedBySetupKey(w)) return { kind: "setupKey", name: "", maker };
  if (askedByKey(w)) {
    const name = keyName(w.requestedBy.slice("key:".length));
    return name ? { kind: "key", name, maker } : { kind: "keyUnknown", name: "", maker };
  }
  const id = w.requestedBy.startsWith("user:") ? w.requestedBy.slice("user:".length) : w.requestedBy;
  const name = person(id);
  return name ? { kind: "person", name, maker } : { kind: "outsider", name: "", maker };
}

/**
 * What the caller may do with a waiting change: exactly what the server says
 * (`you`, from the same rules as cancelling and approving). The platform's
 * request to name an Owner is read-only here whatever is said.
 */
export function waitingActions(w: Waiting): { cancel: boolean; approve: boolean } {
  if (w.kind === "name_owner" || w.status !== "pending") return { cancel: false, approve: false };
  return { cancel: w.you?.cancel === true, approve: w.you?.approve === true };
}

/** One held line of a setup key's change, and whether it needs a second look. */
export interface HeldLine {
  op: string;
  kind: string;
  key: string;
  detail: string;
  highlight: boolean;
}

/** The held lines of a setup_apply change (none for any other kind): risky or removing ones stand out. */
export function heldChanges(w: Waiting): HeldLine[] {
  if (w.kind !== "setup_apply") return [];
  return (w.payload?.changes ?? []).map((c) => {
    const op = c.op ?? "";
    const detail = c.detail ?? "";
    const old = c.weakens === undefined;
    return { op, kind: c.kind ?? "", key: c.key ?? "", detail, highlight: c.weakens === true || op === "-" || (old && /weaken/i.test(detail)) };
  });
}

const OP_WORDS = new Map<string, string>([["+", "add"], ["~", "change"], ["-", "remove"], ["=", "adopt"]]);
const KIND_WORDS = new Set(["api", "level", "permission", "role", "setting", "app", "redirect", "client", "resource"]);

/** A held line in words, through the screens' own messages (so it reads in the person's language). */
export function formatHeld(l: HeldLine, t: (key: string, params?: Record<string, string>) => string): string {
  const kind = KIND_WORDS.has(l.kind) ? t(`om.wait.kind.${l.kind}`) : l.kind;
  const op = OP_WORDS.get(l.op);
  const head = op ? t(`om.wait.held.${op}`, { kind, key: l.key }) : t("om.wait.held.other", { kind, key: l.key });
  return l.detail ? t("om.wait.held.withDetail", { head, detail: l.detail }) : head;
}

/**
 * How many held lines the row can't show: the server keeps at most 200 lines
 * and says how many there are in all (`payload.count`). An Owner is not asked
 * to approve what the page doesn't list.
 */
export function heldNotListed(w: Waiting): number {
  if (w.kind !== "setup_apply") return 0;
  return Math.max(0, (w.payload?.count ?? 0) - (w.payload?.changes?.length ?? 0));
}

/** The kinds of waiting change that are about the organization's own Owners (shown on the People screen). */
export const OWNER_KINDS = ["owner_change", "owner_remove", "name_owner"];

/** A request for a different parent in one app (EXA-852): this organization's Owners approve or reject it. */
export const PARENT_KIND = "app_parent";

/** The message key for how a request ended: applied, or why it did not. */
export function parentOutcomeKey(status: string | undefined, result: string | undefined): string {
  if (status === "done" || result === "nothing_to_do") return "om.par.out.done";
  if (status === "failed") return "om.par.out.failed";
  if (status === "pending" || status === "running") return "om.par.out.waits";
  if (result === "expired") return "om.par.out.expired";
  if (result === "org_suspended") return "om.par.out.suspended";
  if (result === "org_deleted") return "om.par.out.deletedOrg";
  if (result && ["requester_no_right", "not_valid_now", "parent_gone", "org_gone", "app_gone", "approver_no_right", "model_off"].includes(result)) return "om.par.out.invalid";
  return "om.par.out.cancelled";
}

/** An Owner-removal that is waiting names the person; this is the list's own filter for a banner. */
export const ownerWaiting = (items: Waiting[]) => items.filter((w) => w.status === "pending" && (OWNER_KINDS.includes(w.kind) || w.kind === PARENT_KIND));

// ---- cloning a role -----------------------------------------------------------------

/**
 * The body for cloning a role: the name, and the permission ids only when the
 * person unticked some (the same as the Console: nothing is sent when all
 * are kept, so the clone follows the original's full set). The API sets the
 * organization from the URL and never gives more than the original holds.
 */
export function cloneBody(name: string, original: string[], picked: string[]): { name: string; permissions?: string[] } {
  const body: { name: string; permissions?: string[] } = { name: name.trim() };
  const same = picked.length === original.length && original.every((p) => picked.includes(p));
  if (!same) body.permissions = original.filter((p) => picked.includes(p));
  return body;
}
