import { useRef, useState, type ReactNode } from "react";
import { Alert, Badge, Button, Collapsible, Combobox, Dialog, EmptyState, FormField, RadioGroup, SegmentedControl, Table, type UiColumn } from "@isdlc.ai/ui";
import { Textarea, TextInput } from "./fields.js";
import { useScreens } from "./context.js";
import { scopeOf } from "./scope.js";
import { useReturnFocus } from "./focus.js";
import { useOnce } from "./once.js";
import { useColumns } from "./columns.js";
import { Section, useLoad } from "./shared.js";
import { ScreenError } from "./transport.js";
import type { MessageKey } from "./i18n.js";
import {
  DAYS, ORG_FOLD_OVER, arrange, canGive, dayRuns, draftFrom, draftProblem, draftToConditions, draftWithin, emptyDraft, isForbidden, isLocked, limitProblems, mayGiveOf, noOneGiven, notNow, originOf, parseRef, readGiving, recErrorKey, recordPath, refLabel, roleChoices, staysAfter, toLocalInput, workingKeys,
  type AccessRow, type Draft, type Giving, type RecordConditions, type SubjectType,
} from "./recordAccessRules.js";

// Who has access to one record (qAuth EXA-1047): one table of every role on the
// record, given here or coming from a parent record or the organization, and
// the dialogs to give a role, change its conditions, renew it, or take it away.

export interface RecordAccessProps {
  orgId: string;
  /** The record, "type:id", e.g. "project:p_1". */
  record: string;
  /** The app (its API) the record belongs to; usually left out (qAuth picks the one that has the type). */
  app?: string;
  /** Display names of records by ref ({"workspace:ws_1": "Marketing"}); without one the id is shown. */
  labels?: Record<string, string>;
  /** Overrides the role names Give access shows (qAuth says which roles the type takes, and which the person may give); left out, qAuth's answer is used. */
  roles?: string[];
  /** Forces read-only: no Give access, no Take away. qAuth also says when the person may give nothing here, and the screen then goes read-only by itself. */
  readOnly?: boolean;
}

interface RecordView {
  parent?: string;
}
interface Member {
  id: string;
  login: string;
  name?: string;
}
interface OrgKey {
  id: string;
  name: string;
  prefix: string;
  revokedAt?: string;
  expiresAt?: string;
  pausedAt?: string;
}
interface AppRole {
  id: string;
  name: string;
  description?: string;
}

type T = (k: MessageKey, p?: Record<string, string | number>) => string;

/** A counted message: English one/other, Arabic's six forms. */
function counted(t: T, locale: string, base: string, n: number): string {
  return t(`${base}.${new Intl.PluralRules(locale === "ar" ? "ar" : "en").select(n)}` as MessageKey, { n });
}

const stack = { display: "grid", gap: 12 } as const;
const wrap = { display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" } as const;

function dateText(iso: string, locale: string): string {
  return new Date(iso).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });
}

function dayName(d: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2024, 0, 7 + DAYS.indexOf(d as (typeof DAYS)[number]))));
}
function daysText(days: string[], locale: string): string {
  return dayRuns(days).map((r) => (r.range ? `${dayName(r.days[0], locale)}–${dayName(r.days[1], locale)}` : dayName(r.days[0], locale))).join(", ");
}

interface Label {
  text: string;
  tone: "info" | "neutral" | "warning";
  ltr?: boolean;
}
/** A grant's conditions as the labels shown under its role (dates, schedule, addresses, rule; Expired; Not now). */
export function conditionLabels(c: RecordConditions | undefined, expired: boolean, t: T, locale: string, now: Date = new Date()): Label[] {
  const out: Label[] = [];
  if (!c) return out;
  if (c.validFrom && c.validUntil) out.push({ text: t("rec.cond.dates", { from: dateText(c.validFrom, locale), until: dateText(c.validUntil, locale) }), tone: expired ? "neutral" : "info" });
  else if (c.validFrom) out.push({ text: t("rec.cond.from", { date: dateText(c.validFrom, locale) }), tone: "info" });
  else if (c.validUntil && !expired) out.push({ text: t("rec.cond.until", { date: dateText(c.validUntil, locale) }), tone: "info" });
  if (c.schedule?.windows?.length) {
    const windows = c.schedule.windows.map((w) => t("rec.cond.window", { days: daysText(w.days, locale), from: w.from, to: w.to })).join(" · ");
    out.push({ text: t("rec.cond.zone", { windows, zone: c.schedule.timeZone }), tone: "info" });
    if (!expired && notNow(c.schedule, now)) out.push({ text: t("rec.notNow"), tone: "warning" });
  }
  if (c.ipRanges?.length) out.push({ text: t("rec.cond.ip", { ranges: c.ipRanges.join(", ") }), tone: "info", ltr: true });
  if (c.rule) out.push({ text: t("rec.cond.rule", { rule: c.rule }), tone: "info", ltr: true });
  return out;
}

/** A failed call in the person's language (qAuth's own sentence is English; CONDITION_INVALID's own message is shown inside ours). */
function useWords(type: string): (e: unknown, role?: string) => string {
  const { t } = useScreens();
  return (e, role) => {
    const err = e instanceof ScreenError ? e : null;
    const key = recErrorKey(err?.status, err?.code);
    if (key) return t(key, { role: role ?? "", type, message: err?.message ?? "" });
    return err ? err.message : t("rec.err.other");
  };
}

/** A confirm dialog that runs an action and shows its error inside the dialog. */
function Ask({ trigger, title, body, confirmLabel, onConfirm, words, onForbidden }: { trigger: ReactNode; title: string; body: string; confirmLabel: string; onConfirm: () => Promise<unknown>; words: (e: unknown) => string; onForbidden: () => void }) {
  const [open, setOpen] = useState(false);
  useReturnFocus(open); // a row taken away with its dialog: the focus goes to what held it
  const { busy, once } = useOnce();
  const [err, setErr] = useState<string | null>(null);
  const forbidden = useRef(false);
  const go = async () => {
    setErr(null);
    try {
      await onConfirm();
      setOpen(false);
    } catch (e) {
      forbidden.current = e instanceof ScreenError && isForbidden(e.status, e.code);
      setErr(words(e));
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setErr(null);
        if (!o && forbidden.current) onForbidden();
      }}
      trigger={<Button size="sm" variant="ghost">{trigger}</Button>}
      title={title}
      description={body}
      footer={<Button variant="primary" onClick={() => void once(go)} disabled={busy}>{confirmLabel}</Button>}
    >
      {err ? <Alert tone="danger">{err}</Alert> : null}
    </Dialog>
  );
}

/** The optional conditions of a grant: dates, days and hours (more than one window), addresses, a rule. */
function ConditionsForm({ draft, set, within }: { draft: Draft; set: (d: Draft) => void; within?: RecordConditions }) {
  const { t, locale } = useScreens();
  const ws = within?.schedule?.windows ?? [];
  const problems = limitProblems(draft, within);
  const win = (i: number, w: Partial<Draft["windows"][number]>) => set({ ...draft, windows: draft.windows.map((x, j) => (j === i ? { ...x, ...w } : x)) });
  const problem = draftProblem(draft);
  return (
    <div style={stack}>
      <p style={{ margin: 0, fontSize: 13, opacity: 0.75 }}>{t("rec.cond.hint")}</p>
      <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
        <FormField label={t("rec.cond.fromLabel")} hint={within?.validFrom ? t("rec.within.from") : undefined}><TextInput type="datetime-local" value={draft.from} min={toLocalInput(within?.validFrom) || undefined} onChange={(e) => set({ ...draft, from: e.target.value })} dir="ltr" /></FormField>
        <FormField label={t("rec.cond.untilLabel")} hint={within?.validUntil ? t("rec.within.until") : undefined}><TextInput type="datetime-local" value={draft.until} max={toLocalInput(within?.validUntil) || undefined} onChange={(e) => set({ ...draft, until: e.target.value })} dir="ltr" /></FormField>
      </div>
      <div style={{ display: "grid", gap: 8 }}>
        <strong style={{ fontSize: 13 }}>{t("rec.sched")}</strong>
        {draft.windows.map((w, i) => (
          <div key={i} style={{ display: "grid", gap: 6, border: "1px solid rgba(128,128,128,.3)", borderRadius: 8, padding: 8 }}>
            <span style={wrap}>
              {DAYS.map((d) => {
                const on = w.days.includes(d);
                return <Button key={d} size="sm" variant={on ? "primary" : "ghost"} aria-pressed={on} disabled={ws.length > 0 && !ws.some((o) => o.days.includes(d))} onClick={() => win(i, { days: on ? w.days.filter((x) => x !== d) : [...w.days, d] })}>{dayName(d, locale)}</Button>;
              })}
            </span>
            <span style={wrap}>
              <TextInput type="time" aria-label={t("rec.sched.from")} value={w.from} onChange={(e) => win(i, { from: e.target.value })} dir="ltr" />
              <span aria-hidden>→</span>
              <TextInput type="time" aria-label={t("rec.sched.to")} value={w.to} onChange={(e) => win(i, { to: e.target.value })} dir="ltr" />
              <Button size="sm" variant="ghost" disabled={ws.length > 0 && draft.windows.length === 1} onClick={() => set({ ...draft, windows: draft.windows.filter((_, j) => j !== i) })}>{t("rec.sched.remove")}</Button>
            </span>
          </div>
        ))}
        <div><Button size="sm" onClick={() => set({ ...draft, windows: [...draft.windows, ws[0] ? { days: [...ws[0].days], from: ws[0].from, to: ws[0].to } : { days: ["sun", "mon", "tue", "wed", "thu"], from: "08:00", to: "18:00" }] })}>{t("rec.sched.add")}</Button></div>
        {draft.windows.length ? (
          <FormField label={t("rec.sched.zone")} hint={t("rec.sched.zoneHint")}><TextInput value={draft.timeZone} readOnly={ws.length > 0} onChange={(e) => set({ ...draft, timeZone: e.target.value })} dir="ltr" /></FormField>
        ) : null}
        {problem ? <Alert tone="warning">{t(problem === "window" ? "rec.problem.window" : "rec.problem.zone")}</Alert> : null}
      </div>
      {within?.rule ? <p style={{ margin: 0, fontSize: 13, opacity: 0.75 }}>{t("rec.within.ownRule", { rule: within.rule })}</p> : null}
      {problems.length ? <Alert tone="warning">{problems.map((p) => t(`rec.limit.${p}` as MessageKey)).join(" ")}</Alert> : null}
      <FormField label={t("rec.ip.label")} hint={t("rec.ip.hint")}><Textarea rows={2} value={draft.ips} onChange={(e) => set({ ...draft, ips: e.target.value })} dir="ltr" /></FormField>
      <FormField label={t("rec.rule.label")} hint={t("rec.rule.hint")}><Textarea rows={2} value={draft.rule} onChange={(e) => set({ ...draft, rule: e.target.value })} dir="ltr" /></FormField>
    </div>
  );
}

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** "You hold Builder here only until …: you can give it within these limits or narrower." */
function WithinNotice({ role, within }: { role: string; within: RecordConditions }) {
  const { t, locale } = useScreens();
  const limits = conditionLabels({ ...within, rule: undefined }, false, t, locale).map((l) => l.text).join("; ");
  return <Alert tone="warning">{t("rec.within.notice", { role, limits })}</Alert>;
}

/** Edit conditions and Renew: the same role again, with new conditions (one grant per subject, role and record). */
function ChangeConditions({ row, who, renew, within, give, words, onForbidden }: { row: AccessRow; who: string; renew: boolean; within?: RecordConditions; give: (s: { type: string; id: string }, role: string, c?: RecordConditions | null) => Promise<unknown>; words: (e: unknown, role?: string) => string; onForbidden: () => void }) {
  const { t } = useScreens();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => draftFrom(row.conditions, zone(), renew));
  const { busy, once } = useOnce();
  const [err, setErr] = useState<string | null>(null);
  const forbidden = useRef(false);
  const go = async () => {
    setErr(null);
    try {
      // unchanged: conditions left out (qAuth keeps them; nothing is re-stamped); every condition removed: null takes them away
      const next = draftToConditions(draft);
      const same = JSON.stringify(next) === JSON.stringify(draftToConditions(draftFrom(row.conditions, zone(), false)));
      await give({ type: row.subject.type, id: row.subject.id }, row.role, same ? undefined : (next ?? null));
      setOpen(false);
    } catch (e) {
      forbidden.current = e instanceof ScreenError && isForbidden(e.status, e.code);
      setErr(words(e, row.role));
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setErr(null);
        if (o) setDraft(draftFrom(row.conditions, zone(), renew));
        if (!o && forbidden.current) onForbidden();
      }}
      trigger={<Button size="sm" variant="ghost">{t(renew ? "rec.renew" : "rec.edit")}</Button>}
      title={t(renew ? "rec.renew.title" : "rec.edit.title", { role: row.role, who })}
      description={t(renew ? "rec.renew.hint" : "rec.edit.hint")}
      footer={<Button variant="primary" onClick={() => void once(go)} disabled={busy || draftProblem(draft) !== "" || limitProblems(draft, within).length > 0}>{t(renew ? "rec.renew.go" : "rec.edit.go")}</Button>}
    >
      <div style={stack}>
        {err ? <Alert tone="danger">{err}</Alert> : null}
        {within ? <WithinNotice role={row.role} within={within} /> : null}
        <ConditionsForm draft={draft} set={setDraft} within={within} />
      </div>
    </Dialog>
  );
}

/** Give a role: a person or an API key of the organization, a role, optional conditions. */
function GiveAccess({ orgId, app, type, name, roles: given, giving, rows, give, words, onForbidden }: { orgId: string; app?: string; type: string; name: string; roles?: string[]; giving?: Giving; rows: AccessRow[]; give: (s: { type: string; id: string }, role: string, c?: RecordConditions | null) => Promise<unknown>; words: (e: unknown, role?: string) => string; onForbidden: () => void }) {
  const { t } = useScreens();
  const base = `/v1/orgs/${encodeURIComponent(orgId)}`;
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<SubjectType>("user");
  const [subjectId, setSubjectId] = useState("");
  const [role, setRole] = useState("");
  const [draft, setDraft] = useState<Draft>(() => emptyDraft(zone()));
  const { busy, once } = useOnce();
  const [err, setErr] = useState<string | null>(null);
  const forbidden = useRef(false);
  // people, keys and the app's roles are read only once the dialog is open, and never to name the rows of the list
  const members = useLoad<Member[]>(open && kind === "user" ? `${base}/members` : null);
  const keys = useLoad<OrgKey[]>(open && kind === "key" ? `${base}/api-keys` : null);
  // without qAuth's own answer (an older server) the type's roles are the app's roles, or the ones already on the record
  const appRoles = useLoad<AppRole[]>(open && !given?.length && !giving?.roles.length && app ? `${base}/apps/${encodeURIComponent(app)}/roles` : null);
  const list = kind === "user" ? members : keys;
  const options =
    kind === "user"
      ? (members.data ?? []).map((m) => ({ value: m.id, label: m.name ? `${m.name} · ${m.login}` : m.login, keywords: [m.login, m.name ?? ""] }))
      : workingKeys(keys.data ?? []).map((k) => ({ value: k.id, label: `${k.name} · ${k.prefix}…`, keywords: [k.prefix] }));
  // the type's roles: the app says (roles), else qAuth says (giving), else the app's own roles, else the ones already on this record
  const fromApp = (appRoles.data ?? []).map((r) => r.name);
  const choices = roleChoices(giving, given, fromApp.length ? fromApp : rows.map((r) => r.role));
  const within = choices.find((c) => c.role === role)?.within;
  const pickRole = (r: string) => {
    setRole(r);
    setDraft(draftWithin(choices.find((c) => c.role === r)?.within, zone())); // the giver's own limits, to be narrowed
  };
  const reset = () => (setKind("user"), setSubjectId(""), setRole(""), setDraft(emptyDraft(zone())), setErr(null), (forbidden.current = false));
  const opening = useRef(0); // a late answer leaves a dialog opened since alone
  const go = async () => {
    const mine = opening.current;
    setErr(null);
    try {
      await give({ type: kind, id: subjectId.trim() }, role.trim(), draftToConditions(draft));
      if (opening.current === mine) setOpen(false), reset();
    } catch (e) {
      if (opening.current !== mine) return;
      forbidden.current = e instanceof ScreenError && isForbidden(e.status, e.code);
      setErr(words(e, role));
    }
  };
  const idFallback = !!list.error; // the people or keys can't be listed: the id is typed
  const listFailed = !!list.error && list.status !== 401 && list.status !== 403; // not a refusal: say it failed
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        const denied = !o && forbidden.current;
        setOpen(o);
        if (o) opening.current++;
        else reset();
        if (denied) onForbidden();
      }}
      trigger={<Button variant="primary">{t("rec.give")}</Button>}
      title={t("rec.give.title", { name })}
      description={t("rec.give.hint", { type })}
      footer={<Button variant="primary" onClick={() => void once(go)} disabled={!canGive({ subjectId, role, draft, busy, within })}>{role ? t("rec.give.go", { role }) : t("rec.give.goNone")}</Button>}
    >
      <div style={stack}>
        {err ? <Alert tone="danger">{err}</Alert> : null}
        <SegmentedControl value={kind} onValueChange={(v) => (setKind(v as SubjectType), setSubjectId(""))} options={[{ value: "user", label: t("rec.give.person") }, { value: "key", label: t("rec.give.apikey") }]} aria-label={t("rec.give")} />
        {listFailed ? <Alert tone="warning">{t("rec.give.listFailed")}</Alert> : null}
        {idFallback ? (
          <FormField label={t(kind === "user" ? "rec.give.idPerson" : "rec.give.idKey")} hint={t(listFailed ? "rec.give.idHintFailed" : "rec.give.idHint")}>
            <TextInput value={subjectId} onChange={(e) => setSubjectId(e.target.value)} dir="ltr" />
          </FormField>
        ) : (
          <FormField label={t(kind === "user" ? "rec.give.whoPerson" : "rec.give.whoKey")}>
            <Combobox contentClassName="qauth-touch" value={subjectId} onValueChange={setSubjectId} options={options} placeholder={t("rec.give.pick")} searchText={t("rec.give.search")} emptyText={t(list.loading ? "rec.give.loading" : "rec.give.noMatch")} />
          </FormField>
        )}
        {choices.length ? (
          <FormField label={t("rec.role")} hint={t("rec.role.hint", { type })}>
            <RadioGroup value={role} onValueChange={pickRole} options={choices.map((c) => ({ value: c.role, label: c.role, disabled: !c.allowed, description: c.allowed ? undefined : t("rec.role.noGive", { role: c.role }) }))} aria-label={t("rec.role")} />
          </FormField>
        ) : (
          <FormField label={t("rec.role.name")} hint={t("rec.role.hint", { type })}>
            <TextInput value={role} onChange={(e) => setRole(e.target.value)} />
          </FormField>
        )}
        {within ? <WithinNotice role={role} within={within} /> : null}
        <Collapsible key={within ? "within" : "free"} title={t("rec.cond.add")} defaultOpen={!!within}>
          <ConditionsForm draft={draft} set={setDraft} within={within} />
        </Collapsible>
      </div>
    </Dialog>
  );
}

/**
 * Who has access to one record of your app: one table with a row per person or
 * API key and role: the roles given here (change their conditions, renew an
 * expired one, take them away), those that come from a record above (the
 * workspace of a project) and those from the organization (read-only, saying
 * where they come from). Give access to a person or API key of the organization.
 * Names and emails come only when qAuth sends them (the caller may see the
 * organization's people); otherwise ids and roles. qAuth decides who may give or
 * take what: a refusal is shown in plain words. Right-to-left in Arabic.
 */
export function RecordAccess(props: Parameters<typeof RecordAccessScreen>[0]) {
  return <RecordAccessScreen key={scopeOf(props.orgId, props.record, props.app)} {...props} />;
}

function RecordAccessScreen({ orgId, record, app, labels, roles, readOnly = false }: RecordAccessProps) {
  const { t, api, locale } = useScreens();
  const ref = parseRef(record);
  const type = ref?.type ?? record;
  const words = useWords(type);
  const access = recordPath(orgId, record, app, "/access");
  const list = useLoad<AccessRow[]>(access);
  const view = useLoad<RecordView>(recordPath(orgId, record, app));
  const [expanded, setExpanded] = useState(false);
  const [denied, setDenied] = useState(false); // qAuth said FORBIDDEN to a change: the screen turns read-only
  const rows = list.data ?? [];
  const giving = readGiving(list.meta); // what the caller may give here; missing on an older server
  const locked = isLocked(readOnly, denied, giving);
  const name = refLabel(record, labels);
  const parent = view.data?.parent && view.data.parent !== "organization" ? view.data.parent : "";
  const what = (r: string) => `${parseRef(r)?.type ?? ""} ${refLabel(r, labels)}`.trim();
  const { shown, hidden, orgCount } = arrange(rows, expanded);

  // conditions: an object sets them, null removes them (Edit conditions with none left), left out: a new role without any
  const give = async (subject: { type: string; id: string }, role: string, conditions?: RecordConditions | null) => {
    await api.send("PUT", access, { subject, role, ...(conditions !== undefined ? { conditions } : {}) });
    await list.reload(); // what was stored may differ from what was sent
  };
  const take = async (r: AccessRow) => {
    await api.send("DELETE", recordPath(orgId, record, app, "/access", { subjectType: r.subject.type, subjectId: r.subject.id, role: r.role }));
    await list.reload();
  };
  const who = (r: AccessRow) => r.subject.name || r.subject.id;

  const cols = useColumns<AccessRow>([
    {
      field: "subject",
      header: t("rec.col.who"),
      render: (r) => (
        <span style={{ display: "grid", gap: 2, opacity: r.expired ? 0.55 : 1 }}>
          <strong>{who(r)}</strong>
          {r.subject.name || r.subject.type === "key" ? (
            <span style={{ fontSize: 11, opacity: 0.7 }}>
              {r.subject.type === "key" ? `${t("rec.key")}${r.subject.name ? " · " : ""}` : ""}
              {r.subject.name ? <code dir="ltr">{r.subject.id}</code> : null}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      field: "role",
      header: t("rec.col.role"),
      render: (r) => {
        const labelsOf = conditionLabels(r.conditions, !!r.expired, t, locale);
        return (
          <span style={{ display: "grid", gap: 4, opacity: r.expired ? 0.55 : 1 }}>
            <strong>{r.role}</strong>
            {r.expired && r.conditions?.validUntil ? <span style={wrap}><Badge tone="neutral">{t("rec.expiredOn", { date: dateText(r.conditions.validUntil, locale) })}</Badge></span> : null}
            {labelsOf.length ? <span style={wrap}>{labelsOf.map((l) => <Badge key={l.text} tone={l.tone}>{l.ltr ? <span dir="ltr">{l.text}</span> : l.text}</Badge>)}</span> : null}
          </span>
        );
      },
    },
    {
      field: "on",
      header: t("rec.col.from"),
      render: (r) => {
        const o = originOf(r);
        if (o === "here") return r.expired ? <Badge tone="neutral">{t("rec.expired")}</Badge> : <Badge tone="success">{t("rec.here")}</Badge>;
        return <Badge tone="neutral">{o === "org" ? t("rec.fromOrg") : t("rec.fromParent", { what: what(r.on) })}</Badge>;
      },
    },
    {
      field: "inherited",
      header: "",
      render: (r) => {
        const o = originOf(r);
        if (o !== "here") return <span style={{ fontSize: 12, opacity: 0.7 }}>{o === "org" ? t("rec.orgRole") : t("rec.changeOn", { what: what(r.on) })}</span>;
        if (locked) return null;
        const keeps = staysAfter(rows, r);
        return (
          <span style={{ display: "inline-flex", gap: 2, flexWrap: "wrap" }}>
            {/* Edit and Renew give the role again: only for a role the viewer may give (without qAuth's answer, every role) */}
            {!giving || mayGiveOf(giving, r.role) ? <ChangeConditions row={r} who={who(r)} renew={!!r.expired} within={mayGiveOf(giving, r.role)?.within} give={give} words={words} onForbidden={() => setDenied(true)} /> : null}
            <Ask
              trigger={t("rec.take")}
              title={t("rec.take.title", { role: r.role, who: who(r) })}
              body={keeps.length ? t("rec.take.keeps", { who: who(r), roles: keeps.join(", ") }) : t("rec.take.alone", { who: who(r), type })}
              confirmLabel={t("rec.take")}
              onConfirm={() => take(r)}
              words={(e) => words(e, r.role)}
              onForbidden={() => setDenied(true)}
            />
          </span>
        );
      },
    },
  ], scopeOf(orgId, record, app));

  return (
    <Section title={t("rec.title", { type, name })} hint={parent ? t("rec.inParent", { what: what(parent) }) : undefined}>
      {list.error ? <Alert tone="danger">{t("rec.loadFailed")} {list.error}</Alert> : null}
      {locked ? <Alert tone="info">{t("rec.readOnly")}</Alert> : <div><GiveAccess orgId={orgId} app={app} type={type} name={name} roles={roles} giving={giving} rows={rows} give={give} words={words} onForbidden={() => setDenied(true)} /></div>}
      {!list.loading && !list.error && noOneGiven(rows) ? <EmptyState size="sm" title={t("rec.empty", { type })} description={t("rec.emptyHint")} /> : null}
      {rows.length ? <Table<AccessRow> data={shown} columns={cols} getRowId={(r) => `${r.subject.type}:${r.subject.id}:${r.role}:${r.on}`} loading={list.loading} /> : null}
      {orgCount > ORG_FOLD_OVER ? (
        <div>
          <Button size="sm" variant="ghost" onClick={() => setExpanded(!expanded)}>
            {expanded ? t("rec.hide") : `${counted(t, locale, "rec.more", hidden)} · ${t("rec.show")}`}
          </Button>
        </div>
      ) : null}
    </Section>
  );
}
