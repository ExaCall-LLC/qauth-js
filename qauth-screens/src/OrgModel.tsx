/**
 * The new organization model's screens for an organization's own Owners and
 * Admins (EXA-858): who has which built-in role (in OrgMembers), the changes
 * that wait, who signs in to each app, an app's levels, removed Owners' undo
 * links, and cloning a role. They call the organization API through your
 * backend's proxy, with the signed-in person's own session, so every rule
 * is qAuth's: a person acts only on their own organization. The screens
 * only say why a control is off; they never allow more than the API does.
 * Every screen is hidden while the tenant's model is off.
 */
import { useReturnFocus } from "./focus.js";
import { useOnce } from "./once.js";
import { Copyable } from "./Copy.js";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Badge, Button, Checkbox, ConfirmDialog, Dialog, EmptyState, FormField, Select, Switch } from "@isdlc.ai/ui";
import { TextInput } from "./fields.js";
import { useScreens } from "./context.js";
import { scopeOf } from "./scope.js";
import { useReload } from "./reload.js";
import { ScreenError } from "./transport.js";
import { Note, Section, type Msg } from "./shared.js";
import {
  isWaiting, selfLockout, askedBy, canSignIn, cloneBody, formatHeld, heldChanges, heldNotListed, addLevelOffByApp, mayAddLevel, parentOutcomeKey, PARENT_KIND, mayChildrenFollow, mayGiveAccess, mayManageAccess, ownerWaiting, removeBlock, roleOf, signInWhy, timeLeft, waitingActions, waitingText,
  type AppAccess, type BuiltIn, type OrgAppLevels, type OrgModelRead, type Waiting,
} from "./modelRules.js";

type Say = (key: string, params?: Record<string, string | number>) => string;

/** The screens' own words for a refusal: qAuth's sentence, or a plain one when there is none. */
export function useSay() {
  const { t } = useScreens();
  const tt = t as unknown as Say;
  const words = (e: unknown): string => {
    if (e instanceof ScreenError && (e.code === "BAD_RESPONSE" || /^HTTP \d+$/.test(e.message))) return tt("om.err.generic");
    return (e as Error)?.message || tt("om.err.generic");
  };
  return { tt, words };
}

/** Loads a value from the proxy and keeps the HTTP status of a refusal (403 is an answer, not a fault). */
export function useGet<T>(path: string | null) {
  const { api } = useScreens();
  const [state, setState] = useState<{ data?: T; error?: unknown; loading: boolean }>({ loading: !!path });
  const { n, reload, settled } = useReload(path);
  useEffect(() => {
    if (!path) return settled(); // nothing to read: no reload waits for it
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    api.get<T>(path).then(
      (data) => live && (setState({ data, loading: false }), settled()),
      (error) => live && (setState({ error, loading: false }), settled()),
    );
    return () => {
      live = false;
    };
  }, [api, path, n]);
  const status = state.error instanceof ScreenError ? state.error.status : state.error ? 0 : null;
  return { data: state.data, error: state.error, status, loading: state.loading, reload };
}

const base = (orgId: string) => `/v1/orgs/${encodeURIComponent(orgId)}`;

/**
 * Whether the tenant runs the new organization model, and the signed-in
 * person's built-in role here (GET /v1/orgs/{id}/org-model). Until it is
 * known, or when it can't be read, `on` is false: nothing of the new model
 * is shown on a guess.
 */
export function useOrgModel(orgId: string): { on: boolean; role: BuiltIn | ""; loading: boolean; failed: boolean; /** qAuth's own words when it refused (a suspended organization), else empty. */ refusal: string; reload: () => Promise<void> } {
  const r = useGet<OrgModelRead>(`${base(orgId)}/org-model`);
  const refusal = r.error instanceof ScreenError && r.error.code === "ORG_SUSPENDED" ? r.error.message : "";
  return { on: r.data?.newOrgModel === true, role: r.data?.newOrgModel ? roleOf(r.data.builtInRole) : "", loading: r.loading, failed: !!r.error, refusal, reload: r.reload };
}

/** The signed-in person's id (to tell "you" from someone else), once asked for. */
export function useMyId(enabled: boolean): string {
  const me = useGet<{ id?: string }>(enabled ? "/v1/me" : null);
  return me.data?.id ?? "";
}

/** Shows its screen only while the model is on; a failed read says so; off shows nothing. */
function Gate({ orgId, children }: { orgId: string; children: (role: BuiltIn | "") => ReactNode }) {
  const m = useOrgModel(orgId);
  const { tt } = useSay();
  if (m.loading) return null;
  if (m.failed) return <Alert tone={m.refusal ? "warning" : "danger"}>{m.refusal || tt("om.modelFailed")}</Alert>;
  if (!m.on) return null;
  return <>{children(m.role)}</>;
}

interface Person {
  id: string;
  login: string;
  name?: string;
  builtInRole?: string;
}
const display = (p: Person) => p.name || p.login;

// ---- waiting changes ------------------------------------------------------------------

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function HeldList({ lines, unlisted }: { lines: ReturnType<typeof heldChanges>; unlisted: number }) {
  const { tt } = useSay();
  const { locale } = useScreens();
  if (!lines.length) return null;
  const pl = (key: string, n: number) => tt(`${key}.${new Intl.PluralRules(locale === "ar" ? "ar" : "en").select(n)}`, { count: n });
  return (
    <div style={{ display: "grid", gap: 4 }}>
      <span style={{ fontSize: 12, fontWeight: 600, opacity: 0.8 }}>{pl("om.wait.heldTitle", lines.length)}</span>
      <ul style={{ margin: 0, paddingInlineStart: 18, display: "grid", gap: 2 }}>
        {lines.map((l, i) => (
          <li key={i} style={{ overflowWrap: "anywhere", ...(l.highlight ? { fontWeight: 600 } : {}) }}>
            {l.highlight ? <Badge tone="warning">{tt("om.wait.heldRisky")}</Badge> : null} <span dir="auto">{formatHeld(l, (k, p) => tt(k, p))}</span>
          </li>
        ))}
      </ul>
      {unlisted > 0 ? <span style={{ fontSize: 13, opacity: 0.75 }}>{pl("om.wait.notListed", unlisted)}</span> : null}
    </div>
  );
}

/** One waiting change in words, with what can be done about it (what qAuth's own rules say the person may). */
function WaitingItem({ w, names, keys, onChange }: { w: Waiting; names: Map<string, string>; keys: Map<string, string>; onChange: (msg: Msg) => unknown }) {
  const { api } = useScreens();
  const { tt, words } = useSay();
  const now = useNow();
  const { busy, once } = useOnce();
  const [err, setErr] = useState<string | null>(null);
  const text = waitingText(w, (id) => names.get(id) ?? tt("om.wait.outsider"));
  const acts = waitingActions(w);
  const held = heldChanges(w);
  const unlisted = heldNotListed(w);
  const left = timeLeft(w.runAt, now);
  const who = askedBy(w, (id) => names.get(id), (id) => keys.get(id));
  const maker = who.maker || tt("om.wait.outsider");
  const by =
    w.kind === "setup_apply" ? tt("om.wait.setupBy", { maker })
    : who.kind === "key" ? tt("om.wait.byKeyNamed", { key: who.name, maker })
    : who.kind === "keyUnknown" ? tt("om.wait.byKey", { maker })
    : who.kind === "setupKey" ? tt("om.wait.bySetupKey")
    : who.kind === "person" ? tt("om.wait.byPerson", { name: who.name })
    : tt("om.wait.byOutsider");
  const hm = { hours: String(left.hours), minutes: String(left.minutes) };
  const when =
    w.kind === "setup_apply" ? tt("om.wait.setupWhen", hm)
    : w.kind === "name_owner" ? tt("om.wait.platformOnly")
    : w.why === "approval" ? tt("om.wait.needsSecond")
    : tt("om.wait.appliesIn", hm);
  const run = async (what: "cancel" | "approve") => {
    setErr(null);
    try {
      const out = await api.send<{ status?: string; result?: string }>("POST", `${base(w.orgId ?? "")}/pending-actions/${encodeURIComponent(w.id)}/${what}`, {});
      if (w.kind === PARENT_KIND) {
        // what came of it: applied, or why not (never just gone)
        const key = what === "cancel" ? "om.par.out.cancelled" : parentOutcomeKey(out?.status, out?.result);
        await onChange({ tone: key === "om.par.out.done" || what === "cancel" ? "success" : "danger", text: tt(key, text.params) });
      } else {
        await onChange({ tone: "success", text: tt(what === "cancel" ? "om.wait.cancelDone" : "om.wait.approveDone") });
      }
    } catch (e) {
      setErr(words(e));
    }
  };
  return (
    <div style={{ display: "grid", gap: 6 }}>
      <span style={{ fontWeight: 600 }}>{tt(text.key, text.params)}</span>
      <span style={{ fontSize: 13, opacity: 0.8 }}>{by} {when}</span>
      {w.kind === PARENT_KIND && w.payload?.fromName ? <span style={{ fontSize: 13 }}>{tt("om.wait.appParentLoses", { from: w.payload.fromName, app: w.payload.appName ?? "" })}</span> : null}
      <HeldList lines={held} unlisted={unlisted} />
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {acts.approve && unlisted > 0 ? <span style={{ fontSize: 13, opacity: 0.8 }}>{tt("om.wait.tooMany")}</span> : null}
      <span style={{ display: "inline-flex", gap: 8, flexWrap: "wrap" }}>
        {acts.approve ? <Button variant="primary" onClick={() => void once(() => run("approve"))} disabled={busy || unlisted > 0} style={{ whiteSpace: "nowrap" }}>{tt("om.wait.approve")}</Button> : null}
        {acts.cancel ? <Button onClick={() => void once(() => run("cancel"))} disabled={busy} style={{ whiteSpace: "nowrap" }}>{tt(w.kind === PARENT_KIND ? "om.wait.reject" : "om.wait.cancel")}</Button> : null}
      </span>
    </div>
  );
}

/** Names for the people (and keys) an organization's changes talk about; nothing for anyone else. */
function useNames(orgId: string, enabled: boolean) {
  const people = useGet<Person[]>(enabled ? `${base(orgId)}/members` : null);
  const keyList = useGet<{ id: string; name: string }[]>(enabled ? `${base(orgId)}/api-keys` : null); // best effort: an answer of 403 just means no names
  const names = useMemo(() => new Map((people.data ?? []).map((p) => [p.id, display(p)])), [people.data]);
  const keys = useMemo(() => new Map((keyList.data ?? []).map((k) => [k.id, k.name])), [keyList.data]);
  return { names, keys };
}

/**
 * The organization's id with a Copy button: what another organization's Owner types to ask to be its
 * parent when several organizations share a name (nothing says which customer is whose).
 */
export function OrgIdLine({ orgId }: { orgId: string }) {
  const { tt } = useSay();
  return (
    <span style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
      <span style={{ opacity: 0.8 }}>{tt("om.id.label")}</span>
      <Copyable value={orgId} />
    </span>
  );
}

/** The organization's waiting changes (Owners): the list, with Approve and Cancel where qAuth says the person may. */
function useWaitingList(orgId: string, enabled = true) {
  const r = useGet<Waiting[]>(enabled ? `${base(orgId)}/pending-actions` : null);
  const { reload } = r;
  useEffect(() => {
    const id = setInterval(reload, 60_000);
    return () => clearInterval(id);
  }, [reload]);
  const items = (r.data ?? []).filter((w) => w.status === "pending");
  return { items, loading: r.loading, status: r.status, error: r.error, reload };
}

/**
 * Changes that wait: an Owner change a key asked for waits 24 hours, and a bulk action
 * waits for a second Owner. Owners cancel or approve (never their own request when it
 * needs a second person). A waiting change is shown as waiting, never as done.
 */
export function OrgWaitingChanges(props: Parameters<typeof OrgWaitingChangesScreen>[0]) {
  return <OrgWaitingChangesScreen key={scopeOf(props.orgId)} {...props} />;
}

function OrgWaitingChangesScreen({ orgId }: { orgId: string }) {
  return <Gate orgId={orgId}>{(role) => <WaitingBody orgId={orgId} role={role} />}</Gate>;
}

function WaitingBody({ orgId, role }: { orgId: string; role: BuiltIn | "" }) {
  const { tt, words } = useSay();
  const list = useWaitingList(orgId, role === "owner"); // the list is for Owners: nobody else is asked
  const { names, keys } = useNames(orgId, role === "owner");
  const [msg, setMsg] = useState<Msg>(null);
  if (role !== "owner" || list.status === 403) return <Alert tone="info">{tt("om.wait.ownersOnly")}</Alert>;
  return (
    <Section title={tt("om.wait.title")} hint={tt("om.wait.hint")}>
      <OrgIdLine orgId={orgId} />
      <Note msg={msg} />
      {list.error && list.status !== 403 ? <Alert tone="danger">{words(list.error)}</Alert> : null}
      {!list.loading && !list.error && !list.items.length ? <EmptyState title={tt("om.wait.none")} /> : null}
      <div style={{ display: "grid", gap: 16 }}>
        {list.items.map((w) => <WaitingItem key={w.id} w={w} names={names} keys={keys} onChange={(m) => { setMsg(m); return list.reload(); }} />)}
      </div>
    </Section>
  );
}

/** The waiting Owner changes of an organization, for its People screen: one warning per change (Owners only). */
export function OwnerWaitingBanner({ orgId, version, onChange }: { orgId: string; version: number; onChange: () => unknown }) {
  const list = useWaitingList(orgId);
  const { reload } = list;
  const { names, keys } = useNames(orgId, list.items.length > 0);
  useEffect(() => {
    if (version > 0) reload();
  }, [version, reload]);
  const mine = ownerWaiting(list.items);
  if (!mine.length) return null;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {mine.map((w) => (
        <Alert key={w.id} tone="warning">
          <WaitingItem w={w} names={names} keys={keys} onChange={async () => { await Promise.all([reload(), onChange()]); }} />
        </Alert>
      ))}
    </div>
  );
}

// ---- ask to be the parent of another organization (EXA-852) ----------------------------

interface AskedParent {
  id: string;
  orgId: string;
  orgName?: string;
  appName: string;
  status: string;
  mine: boolean;
}
interface Found {
  organizations?: { orgId: string; name: string; homeParent?: string; apps: { id: string; name: string }[] }[];
  /** Several organizations have this name: type the organization's id instead. */
  needsId?: boolean;
}

/**
 * For an Owner or Admin of an organization: ask to be the PARENT of another organization in one
 * app. The other organization is found by its exact name (nothing is listed or completed), and
 * only in the apps where the request could be made; its Owners then approve or reject it (they
 * see it under Waiting changes). The requests asked for this organization are listed with
 * Withdraw. Hidden for anyone who may not ask, and while the model is off.
 */
export function OrgAskToParent(props: Parameters<typeof OrgAskToParentScreen>[0]) {
  return <OrgAskToParentScreen key={scopeOf(props.orgId)} {...props} />;
}

function OrgAskToParentScreen({ orgId }: { orgId: string }) {
  return <Gate orgId={orgId}>{(role) => (role === "owner" || role === "admin" ? <AskBody orgId={orgId} /> : null)}</Gate>;
}

function AskBody({ orgId }: { orgId: string }) {
  const { api } = useScreens();
  const { tt, words } = useSay();
  const asked = useGet<AskedParent[]>(`${base(orgId)}/app-parent-requests`);
  const [typed, setTyped] = useState("");
  const [name, setName] = useState("");
  const found = useGet<Found>(name.length >= 2 ? `${base(orgId)}/app-parent-candidates?name=${encodeURIComponent(name)}` : null);
  const [appId, setAppId] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  const { busy, once } = useOnce();
  if (asked.status === 403) return null; // not someone who may ask
  const matches = name.length >= 2 ? found.data?.organizations ?? [] : [];
  const hit = matches[0]; // (only the tenant is shown several: it uses the Console)
  const app = hit?.apps.some((a) => a.id === appId) ? appId : hit?.apps[0]?.id ?? "";
  const send = async (method: "POST", path: string, body: unknown, ok: string) => {
    setMsg(null);
    try {
      await api.send(method, `${base(orgId)}${path}`, body);
      setMsg({ tone: "success", text: ok });
      await asked.reload();
      return true;
    } catch (e) {
      setMsg({ tone: "danger", text: words(e) });
      return false;
    }
  };
  return (
    <Section title={tt("om.ask.title")} hint={tt("om.ask.hint")}>
      <OrgIdLine orgId={orgId} />
      <Note msg={msg} />
      <div style={{ display: "flex", gap: 12, alignItems: "end", flexWrap: "wrap" }}>
        <FormField label={tt("om.ask.name")}>
          <TextInput value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </FormField>
        <Button onClick={() => setName(typed.trim())} disabled={typed.trim().length < 2} style={{ whiteSpace: "nowrap" }}>{tt("om.ask.find")}</Button>
      </div>
      {name.length >= 2 && !found.loading && found.data?.needsId ? <span style={{ fontSize: 13 }}>{tt("om.ask.needsId")}</span> : null}
      {name.length >= 2 && !found.loading && !hit && !found.data?.needsId ? <span style={{ fontSize: 13, opacity: 0.8 }}>{tt("om.ask.notFound")}</span> : null}
      {hit ? (
        <div style={{ display: "flex", gap: 12, alignItems: "end", flexWrap: "wrap" }}>
          <FormField label={tt("om.ask.in", { org: hit.name })}>
            <Select value={app} onValueChange={setAppId} options={hit.apps.map((a) => ({ value: a.id, label: a.name }))} />
          </FormField>
          <Button variant="primary" disabled={busy || !app} style={{ whiteSpace: "nowrap" }}
            onClick={() => void once(async () => { if (await send("POST", "/app-parent-requests", { orgId: hit.orgId, apiId: app }, tt("om.ask.asked"))) { setTyped(""); setName(""); } })}>
            {tt("om.ask.button")}
          </Button>
        </div>
      ) : null}
      {(asked.data ?? []).length ? (
        <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "grid", gap: 6 }}>
          {(asked.data ?? []).map((a) => (
            <li key={a.id} style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
              <span style={{ overflowWrap: "anywhere" }}>{tt("om.ask.waiting", { org: a.orgName || a.orgId, app: a.appName })}</span>
              <Button disabled={busy} onClick={() => void once(() => send("POST", `/app-parent-requests/${encodeURIComponent(a.id)}/cancel`, {}, tt("om.ask.withdrawn")))} style={{ whiteSpace: "nowrap" }}>{tt("om.ask.withdraw")}</Button>
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

// ---- removed Owners' undo links -------------------------------------------------------

interface UndoLink {
  userId: string;
  name: string;
  removedBy: string;
  createdAt: string;
  expiresAt: string;
  /** Whether the caller may end it, and why not (the server's own rule). */
  youMayRevoke?: boolean;
  reasonCode?: string;
}

/** Removed Owners whose undo link still works: an Owner may end one (Owners only). */
export function OrgUndoLinks(props: Parameters<typeof OrgUndoLinksScreen>[0]) {
  return <OrgUndoLinksScreen key={scopeOf(props.orgId)} {...props} />;
}

function OrgUndoLinksScreen({ orgId, version = 0 }: { orgId: string; version?: number }) {
  return <Gate orgId={orgId}>{(role) => <UndoBody orgId={orgId} role={role} version={version} />}</Gate>;
}

function UndoBody({ orgId, role, version }: { orgId: string; role: BuiltIn | ""; version: number }) {
  const { api, locale } = useScreens();
  const { tt, words } = useSay();
  const links = useGet<UndoLink[]>(role === "owner" ? `${base(orgId)}/owner-undo` : null);
  const { reload } = links;
  useEffect(() => {
    if (version > 0) reload();
  }, [version, reload]);
  const [msg, setMsg] = useState<Msg>(null);
  const [ask, setAsk] = useState<UndoLink | null>(null);
  useReturnFocus(!!ask);
  const { busy, once } = useOnce();
  if (role !== "owner") return null;
  if (links.status === 403) return <Alert tone="info">{tt("om.undo.ownersOnly")}</Alert>;
  const rows = links.data ?? [];
  if (!rows.length && !msg) return null;
  const fmt = (iso: string) => new Date(iso).toLocaleString(locale === "ar" ? "ar" : "en");
  const revoke = async () => {
    if (!ask) return;
    try {
      await api.send("POST", `${base(orgId)}/members/${encodeURIComponent(ask.userId)}/owner-undo/revoke`, {});
      setMsg({ tone: "success", text: tt("om.undo.done", { name: ask.name }) });
      setAsk(null);
      await reload();
    } catch (e) {
      setMsg({ tone: "danger", text: words(e) });
      setAsk(null);
    }
  };
  return (
    <Section title={tt("om.undo.title")} hint={tt("om.undo.hint")}>
      <Note msg={msg} />
      {rows.map((l) => (
        <div key={`${l.userId}|${l.createdAt}`} style={{ display: "flex", gap: 12, justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ display: "grid" }}>
            <strong>{l.name}</strong>
            <span style={{ fontSize: 13, opacity: 0.8 }}>{tt("om.undo.line", { by: l.removedBy, until: fmt(l.expiresAt) })}</span>
          </span>
          {l.youMayRevoke === false ? (
            <span style={{ display: "grid", gap: 4, justifyItems: "end" }}>
              <Button disabled>{tt("om.undo.revoke")}</Button>
              <span style={{ fontSize: 13, opacity: 0.8, maxWidth: "40ch" }}>{tt(l.reasonCode === "newer" ? "om.undo.reasonNewer" : "om.undo.reasonRemover")}</span>
            </span>
          ) : (
            <Button onClick={() => setAsk(l)}>{tt("om.undo.revoke")}</Button>
          )}
        </div>
      ))}
      <ConfirmDialog open={!!ask} onOpenChange={(o) => !o && setAsk(null)} title={tt("om.undo.confirmTitle", { name: ask?.name ?? "" })} description={tt("om.undo.confirmBody")}
        confirmLabel={tt("om.undo.revoke")} cancelLabel={tt("common.cancel")} loading={busy} onConfirm={() => void once(revoke)} />
    </Section>
  );
}

// ---- Owner changes: the rules, shown where they apply -----------------------------------

/** What Owners should know before they change an Owner: shown on the People screen for Owners. */
export function OwnerRules() {
  const { tt } = useSay();
  return (
    <Section title={tt("om.rules.title")}>
      <ul style={{ margin: 0, paddingInlineStart: 18, display: "grid", gap: 4, fontSize: 14 }}>
        {["last", "told", "key", "undo"].map((k) => <li key={k}>{tt(`om.rules.${k}`)}</li>)}
      </ul>
    </Section>
  );
}

// ---- who signs in to each app -----------------------------------------------------------

/**
 * Who signs in to each app, in this organization: open to everyone in it, or limited to its
 * Owners and the people an Owner or Admin chooses. A person gives access only while they hold it themselves.
 */
export function OrgAppAccess(props: Parameters<typeof OrgAppAccessScreen>[0]) {
  return <OrgAppAccessScreen key={scopeOf(props.orgId)} {...props} />;
}

function OrgAppAccessScreen({ orgId }: { orgId: string }) {
  return <Gate orgId={orgId}>{(role) => <AccessBody orgId={orgId} role={role} />}</Gate>;
}

function AccessBody({ orgId, role }: { orgId: string; role: BuiltIn | "" }) {
  const { api } = useScreens();
  const { tt, words } = useSay();
  const allowed = mayManageAccess(role);
  const access = useGet<AppAccess[]>(allowed ? `${base(orgId)}/app-access` : null);
  const people = useGet<Person[]>(allowed ? `${base(orgId)}/members` : null);
  const callerId = useMyId(allowed);
  const [msg, setMsg] = useState<Msg>(null);
  const { busy, once } = useOnce();
  const [lockout, setLockoutState] = useState<AppAccess | null>(null);
  const lockRef = useRef<AppAccess | null>(null); // the dialog closes itself before it confirms: the choice is kept here
  const setLockout = (a: AppAccess | null) => { setLockoutState(a); if (a) lockRef.current = a; };
  useReturnFocus(!!lockout);
  if (!allowed || access.status === 403) return <Alert tone="info">{tt("om.access.refused")}</Alert>;
  const rows = access.data ?? [];
  const change = async (path: string, body: unknown, ok: string) => {
    setMsg(null);
    try {
      await api.send("PUT", `${base(orgId)}${path}`, body);
      setMsg({ tone: "success", text: ok });
      await access.reload();
    } catch (e) {
      setMsg({ tone: "danger", text: words(e) });
    }
  };
  return (
    <Section title={tt("om.access.title")} hint={tt("om.access.hint")}>
      <Note msg={msg} />
      {access.error ? <Alert tone="danger">{words(access.error)}</Alert> : null}
      {!access.loading && !access.error && !rows.length ? <EmptyState title={tt("om.access.noApps")} /> : null}
      <div style={{ display: "grid", gap: 16 }}>
        {rows.map((a) => {
          const holds = mayGiveAccess(a, callerId, role);
          return (
            <div key={a.appId} style={{ display: "grid", gap: 8 }}>
              <label style={{ display: "flex", gap: 10, alignItems: "center", minHeight: 44, flexWrap: "wrap" }}>
                <span style={{ flexShrink: 0, display: "inline-flex" }}>
                  <Switch checked={a.limited} disabled={busy || (a.limited && !holds)} aria-label={tt("om.access.limitApp", { app: a.name })}
                    onCheckedChange={(v) => (v && selfLockout(a, callerId, role) ? setLockout(a) : void once(() => change(`/apps/${encodeURIComponent(a.appId)}/access`, { limited: v }, tt(v ? "om.access.limitedDone" : "om.access.openDone", { app: a.name }))))} />
                </span>
                <span style={{ display: "grid" }}>
                  <strong>{a.name}</strong>
                  <span style={{ fontSize: 13, opacity: 0.8 }}>{a.limited ? <LimitedText n={a.people.length} /> : tt("om.access.openText")}</span>
                  {a.limited && !holds ? <span style={{ fontSize: 13, opacity: 0.8 }}>{tt("om.access.youLack")}</span> : null}
                </span>
              </label>
              {a.limited ? (
                <div style={{ display: "grid", gap: 4, paddingInlineStart: 8 }}>
                  {(people.data ?? []).map((p) => {
                    const why = signInWhy(a, p.id, p.builtInRole);
                    const can = canSignIn(a, p.id, p.builtInRole);
                    const editable = why !== "owner" && (why === "listed" || holds);
                    return (
                      <label key={p.id} style={{ display: "flex", gap: 10, alignItems: "center", minHeight: 36 }}>
                        <span style={{ flexShrink: 0, display: "inline-flex" }}>
                          <Switch checked={can} disabled={busy || !editable} aria-label={tt("om.access.personSwitch", { name: display(p), app: a.name })}
                            onCheckedChange={(v) => void once(() => change(`/apps/${encodeURIComponent(a.appId)}/access/people/${encodeURIComponent(p.id)}`, { allowed: v }, tt(v ? "om.access.given" : "om.access.taken", { name: display(p), app: a.name })))} />
                        </span>
                        <span style={{ display: "grid" }}>
                          <span>{display(p)}</span>
                          <span style={{ fontSize: 12, opacity: 0.75 }}>{tt(`om.access.why.${why || "no"}`)}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <ConfirmDialog open={!!lockout} onOpenChange={(o) => !o && setLockout(null)} title={tt("om.access.lockoutTitle", { app: lockout?.name ?? "" })} description={tt("om.access.lockoutBody", { app: lockout?.name ?? "" })}
        confirmLabel={tt("om.access.lockoutConfirm")} cancelLabel={tt("common.cancel")} tone="danger"
        onConfirm={() => { const a = lockRef.current; lockRef.current = null; setLockout(null); if (a) void once(() => change(`/apps/${encodeURIComponent(a.appId)}/access`, { limited: true }, tt("om.access.limitedDone", { app: a.name }))); }} />
    </Section>
  );
}

function LimitedText({ n }: { n: number }) {
  const { tt } = useSay();
  const { locale } = useScreens();
  return <>{tt(`om.access.limitedText.${new Intl.PluralRules(locale === "ar" ? "ar" : "en").select(n)}`, { count: n })}</>;
}

// ---- levels --------------------------------------------------------------------------------

/**
 * An app's levels for this organization: the levels it holds, its parent in the app, "children
 * follow" (Owners), and "add the next level down" (Owners and Admins).
 */
export function OrgLevels(props: Parameters<typeof OrgLevelsScreen>[0]) {
  return <OrgLevelsScreen key={scopeOf(props.orgId)} {...props} />;
}

function OrgLevelsScreen({ orgId }: { orgId: string }) {
  return <Gate orgId={orgId}>{(role) => <LevelsBody orgId={orgId} role={role} />}</Gate>;
}

function LevelsBody({ orgId, role }: { orgId: string; role: BuiltIn | "" }) {
  const { api } = useScreens();
  const { tt, words } = useSay();
  const lv = useGet<{ apps?: OrgAppLevels[] }>(`${base(orgId)}/levels`);
  const om = useGet<OrgModelRead>(`${base(orgId)}/org-model`);
  const [msg, setMsg] = useState<Msg>(null);
  const { busy, once } = useOnce();
  const apps = lv.data?.apps ?? [];
  const run = async (method: "POST" | "PUT", path: string, body: unknown, ok: string) => {
    setMsg(null);
    try {
      await api.send(method, `${base(orgId)}${path}`, body);
      setMsg({ tone: "success", text: ok });
      await lv.reload();
    } catch (e) {
      setMsg({ tone: "danger", text: words(e) });
    }
  };
  if (lv.status === 403) return <Alert tone="info">{tt("om.lv.ownersAdminsOnly")}</Alert>;
  return (
    <Section title={tt("om.lv.title")} hint={tt("om.lv.hint")}>
      <Note msg={msg} />
      {lv.error ? <Alert tone="danger">{words(lv.error)}</Alert> : null}
      {!lv.loading && !lv.error && !apps.length ? <EmptyState title={tt("om.lv.none")} description={tt("om.lv.noneHint")} /> : null}
      <div style={{ display: "grid", gap: 20 }}>
        {apps.map((a) => {
          const next = a.nextLevel ?? "";
          const canAdd = mayAddLevel(om.data?.canAddLevel, a.lowerLevelsApply);
          const offByApp = addLevelOffByApp(om.data?.canAddLevel, a.lowerLevelsApply);
          const canFollow = mayChildrenFollow(role);
          return (
            <div key={a.appId} style={{ display: "grid", gap: 10 }}>
              <div style={{ display: "grid" }}>
                <strong>{a.appName}</strong>
                <span style={{ fontSize: 13, opacity: 0.8 }}>{a.parentName ? `${tt("om.lv.parent")} ${a.parentName}` : tt("om.lv.noParent")}</span>
                <span style={{ fontSize: 13, opacity: 0.8 }}>{tt("om.lv.held", { levels: a.levels.join(", ") || "—" })}</span>
              </div>
              <label style={{ display: "flex", gap: 10, alignItems: "center", minHeight: 44 }}>
                <span style={{ flexShrink: 0, display: "inline-flex" }}>
                  <Switch checked={a.childrenFollow} disabled={busy || !canFollow} aria-label={tt("om.lv.follow")}
                    onCheckedChange={(v) => void once(() => run("PUT", `/apps/${encodeURIComponent(a.appId)}/children-follow`, { on: v }, tt(v ? "om.lv.followOnDone" : "om.lv.followOffDone", { app: a.appName })))} />
                </span>
                <span style={{ display: "grid" }}>
                  <strong>{tt("om.lv.follow")}</strong>
                  <span style={{ fontSize: 13, opacity: 0.8 }}>{tt(a.childrenFollow ? "om.lv.followOn" : "om.lv.followOff", { app: a.appName })}</span>
                  {!canFollow ? <span style={{ fontSize: 13, opacity: 0.8 }}>{tt("om.lv.needOwner")}</span> : null}
                </span>
              </label>
              <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                {next ? (
                  <Button key={next} onClick={() => void once(() => run("POST", `/levels/${encodeURIComponent(a.appId)}/add`, {}, tt("om.lv.added", { level: next, app: a.appName })))} disabled={busy || !canAdd} style={{ whiteSpace: "nowrap" }}>
                    {tt("om.lv.addNamed", { level: next })}
                  </Button>
                ) : (
                  <span style={{ fontSize: 13, opacity: 0.8 }}>{tt(a.levels.length ? "om.lv.lowest" : "om.lv.noneYet")}</span>
                )}
                {next && !canAdd ? <span style={{ fontSize: 13, opacity: 0.8 }}>{tt(offByApp ? "om.lv.addOffByApp" : "om.lv.needOwnerAdmin")}</span> : null}
              </div>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

// ---- built-in role of a person -------------------------------------------------------------

/** The built-in role of one person: a choice for an Owner (the API's rule), read-only words otherwise. */
export function BuiltInRoleCell({ person, blocked, canSet, busy, onSet }: { person: Person; blocked: "" | "notOwner" | "lastOwner"; canSet: boolean; busy: boolean; onSet: (role: BuiltIn) => void }) {
  const { tt } = useSay();
  const role = roleOf(person.builtInRole) || "member";
  if (!canSet || blocked) {
    const why = blocked === "lastOwner" ? tt("om.lastOwner") : tt("om.onlyOwnersRoles");
    return <Badge tone={role === "owner" ? "info" : "neutral"} title={why}>{tt(`om.role.${role}`)}</Badge>;
  }
  return (
    <Select aria-label={tt("om.people.roleOf", { name: display(person) })} value={role} disabled={busy}
      onValueChange={(v) => v !== role && onSet(v as BuiltIn)} options={(["owner", "admin", "member"] as BuiltIn[]).map((b) => ({ value: b, label: tt(`om.role.${b}`) }))} />
  );
}

// ---- removing a person (an Owner's removal is confirmed, and may wait) -----------------------------

/** Remove a person. The last Owner can't be removed and only an Owner removes an Owner; removing an Owner is confirmed, and past the bulk limit it waits for a second Owner. */
export function RemoveMemberButton({ orgId, person, people, callerRole, label, onDone }: { orgId: string; person: Person; people: Person[]; callerRole: BuiltIn | ""; label?: string; onDone: (r: { msg?: Msg; waiting?: string }) => unknown }) {
  const { api, t } = useScreens();
  const { tt, words } = useSay();
  const [ask, setAsk] = useState(false);
  useReturnFocus(ask);
  const { busy, once } = useOnce();
  const block = removeBlock(people, callerRole, person.id);
  const isOwner = person.builtInRole === "owner";
  const run = async () => {
    try {
      const out = await api.send("DELETE", `${base(orgId)}/members/${encodeURIComponent(person.id)}`);
      setAsk(false);
      await onDone(isWaiting(out) ? { waiting: tt("om.removeWaits", { name: display(person) }) } : { msg: { tone: "success", text: tt("om.removed", { name: display(person) }) } });
    } catch (e) {
      setAsk(false);
      onDone({ msg: { tone: "danger", text: words(e) } });
    }
  };
  const why = block === "lastOwner" ? tt("om.lastOwner") : block === "ownerOnly" ? tt("om.onlyOwnersRemoveOwner") : undefined;
  return (
    <>
      <Button size="sm" variant="ghost" disabled={!!block || busy} title={why} onClick={() => (isOwner ? setAsk(true) : void once(run))}>{label ?? t("members.remove")}</Button>
      <ConfirmDialog open={ask} onOpenChange={setAsk} title={tt("om.removeOwnerTitle", { name: display(person) })} description={tt("om.removeOwnerBody", { name: display(person) })}
        confirmLabel={tt("om.removeConfirm")} cancelLabel={tt("common.cancel")} tone="danger" loading={busy} onConfirm={() => void once(run)} />
    </>
  );
}

// ---- clone a role --------------------------------------------------------------------------

/** A role as the organization's roles list has it. */
export interface CloneableRole {
  id: string;
  name: string;
  permissions: string[];
}
interface PermLine {
  id: string;
  key: string;
  name: string;
}

/**
 * Clone a role into one of this organization's own: untick what the people shouldn't have, and give
 * them the clone. A built-in role never changes for one person. The clone never holds more than the original.
 */
export function CloneRoleButton({ orgId, role, perms, onDone }: { orgId: string; role: CloneableRole; perms: PermLine[]; onDone: (msg: Msg) => void }) {
  const { api } = useScreens();
  const { tt, words } = useSay();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [err, setErr] = useState("");
  const { busy, once } = useOnce();
  const org = useGet<{ name?: string }>(open ? base(orgId) : null);
  const byId = new Map(perms.map((p) => [p.id, p]));
  const shown = role.permissions.map((id) => byId.get(id)).filter((p): p is PermLine => !!p);
  const create = async () => {
    setErr("");
    try {
      const out = await api.send<{ name?: string }>("POST", `${base(orgId)}/roles/${encodeURIComponent(role.id)}/clone`, cloneBody(name, role.permissions, picked));
      setOpen(false);
      onDone({ tone: "success", text: tt("om.clone.done", { name: out?.name ?? name.trim() }) });
    } catch (e) {
      setErr(words(e));
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (v) setName(tt("om.clone.defaultName", { name: role.name })), setPicked([...role.permissions]), setErr("");
      }}
      trigger={<Button size="sm" variant="ghost" style={{ whiteSpace: "nowrap" }}>{tt("om.clone.button")}</Button>}
      title={tt("om.clone.title", { name: role.name })}
      description={tt("om.clone.hint")}
      footer={<span style={{ display: "inline-flex", gap: 8 }}>
        <Button onClick={() => setOpen(false)}>{tt("om.clone.cancel")}</Button>
        <Button variant="primary" onClick={() => void once(create)} disabled={busy || !name.trim()} style={{ whiteSpace: "nowrap" }}>{tt("om.clone.create")}</Button>
      </span>}
    >
      <div style={{ display: "grid", gap: 14 }}>
        {err ? <Alert tone="danger">{err}</Alert> : null}
        <FormField label={tt("om.clone.name")} required><TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></FormField>
        <p style={{ margin: 0, fontSize: 13, opacity: 0.8 }}>{tt("om.clone.belongs", { org: org.data?.name ?? "" })}</p>
        <FormField label={tt("om.clone.permissions")}>
          <div style={{ display: "grid", gap: 4, maxHeight: 260, overflow: "auto" }}>
            {shown.map((p) => (
              <label key={p.id} style={{ display: "flex", gap: 8, alignItems: "center", padding: "2px 0" }}>
                <Checkbox checked={picked.includes(p.id)} onCheckedChange={(v) => setPicked(v ? [...picked, p.id] : picked.filter((x) => x !== p.id))} aria-label={p.key} />
                <span>{p.name}</span>
                <code style={{ fontSize: 12, opacity: 0.6 }} dir="ltr">{p.key}</code>
              </label>
            ))}
            {!shown.length ? <span style={{ opacity: 0.7 }}>—</span> : null}
          </div>
        </FormField>
        <p style={{ margin: 0, fontSize: 13, opacity: 0.8 }}>{tt("om.clone.snapshotShort")}</p>
        <p style={{ margin: 0, fontSize: 13, opacity: 0.8 }}>{tt("om.clone.ownersNote")}</p>
      </div>
    </Dialog>
  );
}
