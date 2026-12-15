import { Fragment, useState, type ReactNode } from "react";
import { Alert, Badge, Button, Checkbox, Dialog, EmptyState, FormField, Select, Table, TextInput, type UiColumn } from "@isdlc.ai/ui";
import { useScreens } from "./context.js";
import { Section, useConfirm, useLoad } from "./shared.js";
import { adoptBodyKey, canCreate, canRevokeHere, daysToPause, defaultEnd, endBody, expiryChoices, itemsOf, keyState, pickSections, powerNames, tickEnabled, type KeyEnd, type KeyOptionsLike, type PickSection } from "./orgKeysRules.js";
import { EditKeyDialog, SwitchKeyDialog, useWords } from "./KeyEdit.js";
import { canEdit, switchAction } from "./keyEditRules.js";
import type { MessageKey } from "./i18n.js";

// Organization keys for an organization's own Owners and Admins (EXA-857):
// orphaned keys (adopt, revoke) and the keys the organization made (list,
// create from the app's API permissions, revoke).

/** A confirm dialog that runs an action and shows its error in the dialog. */
function Ask({ trigger, title, body, confirmLabel, onConfirm, variant = "ghost" }: { trigger: ReactNode; title: string; body: string; confirmLabel: string; onConfirm: () => Promise<unknown>; variant?: "primary" | "ghost" }) {
  const words = useWords();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      await onConfirm();
      setOpen(false);
    } catch (e) {
      setErr(words(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => (setOpen(o), setErr(null))}
      trigger={<Button size="sm" variant={variant}>{trigger}</Button>}
      title={title}
      description={body}
      footer={<Button variant="primary" onClick={() => void go()} disabled={busy}>{confirmLabel}</Button>}
    >
      {err ? <Alert tone="danger">{err}</Alert> : null}
    </Dialog>
  );
}

interface Orphan {
  id: string;
  kind: "api" | "setup";
  name: string;
  prefix: string;
  powers: string[];
  maker: string;
  makerName?: string;
  orphanedAt: string;
  ownerCapable: boolean;
  pausesAt?: string;
  paused: boolean;
}
interface PowerName {
  key: string;
  name: string;
}

/** A counted message ("1 API permission", "3 API permissions"): English one/other, Arabic's six forms. */
function counted(t: (k: MessageKey, p?: Record<string, string | number>) => string, locale: string, base: string, n: number): string {
  return t(`${base}.${new Intl.PluralRules(locale === "ar" ? "ar" : "en").select(n)}` as MessageKey, { n });
}

/**
 * Orphaned keys of an organization: those whose maker left or lost the right
 * that made them possible. Only the organization's Owners see them (the
 * server answers 403 to anyone else); an Owner adopts one (a key that
 * appoints Owners needs a recent sign-in, asked here as "sign in again") or
 * revokes it. Needs the new organization model.
 */
export function OrgOrphanedKeys({ orgId }: { orgId: string }) {
  const { t, api, locale } = useScreens();
  const base = `/v1/orgs/${encodeURIComponent(orgId)}/orphaned-keys`;
  const list = useLoad<Orphan[]>(base);
  const known = useLoad<PowerName[]>(`/v1/orgs/${encodeURIComponent(orgId)}/org-permissions`);
  const { confirm, dialog } = useConfirm();
  const [done, setDone] = useState("");
  const rows = list.data ?? [];
  const notOwner = list.status === 403; // the server answers 403 to anyone who is not an Owner of the organization
  const run = async (path: string, ok: string) => {
    setDone("");
    const r = await confirm(() => api.send("POST", `${base}/${path}`, {}));
    if (r !== undefined) {
      setDone(ok);
      list.reload();
    }
  };
  const cols: UiColumn<Orphan>[] = [
    {
      field: "name",
      header: t("common.name"),
      render: (r) => (
        <span style={{ display: "grid", gap: 2 }}>
          <span style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <strong>{r.name}</strong>
            <Badge tone="neutral">{t(r.kind === "setup" ? "okeys.orphan.kind.setup" : "okeys.orphan.kind.api")}</Badge>
            {r.ownerCapable ? <Badge tone="warning">{t("okeys.orphan.ownerKey")}</Badge> : null}
            {r.paused ? <Badge tone="danger">{t("okeys.orphan.paused")}</Badge> : null}
          </span>
          <code dir="ltr" style={{ fontSize: 11, opacity: 0.7 }}>{r.prefix}…</code>
        </span>
      ),
    },
    {
      field: "maker",
      header: t("okeys.orphan.why"),
      render: (r) => {
        const d = daysToPause(r.pausesAt);
        return (
          <span style={{ display: "grid", gap: 2, fontSize: 13 }}>
            <span>{r.makerName || r.maker ? t("okeys.orphan.maker", { who: r.makerName || r.maker }) : t("okeys.orphan.makerGone")}</span>
            <span style={{ opacity: 0.7 }}>{new Date(r.orphanedAt).toLocaleDateString(locale)}</span>
            {!r.paused && d !== null ? <span style={{ opacity: 0.7 }}>{d === 0 ? t("okeys.orphan.pausesToday") : counted(t, locale, "okeys.orphan.pausesIn", d)}</span> : null}
          </span>
        );
      },
    },
    {
      field: "powers",
      header: t("okeys.col.allows"),
      render: (r) => {
        const p = powerNames(r.powers, known.data ?? []);
        return p.names.length || p.unknown ? <span style={{ fontSize: 13 }}>{[...p.names, ...(p.unknown ? [counted(t, locale, "okeys.allows.other", p.unknown)] : [])].join(" · ")}</span> : "—";
      },
    },
    {
      field: "id",
      header: "",
      render: (r) => (
        <span style={{ display: "inline-flex", gap: 2 }}>
          <Ask
            variant="primary"
            trigger={t("okeys.orphan.adopt")}
            title={t("okeys.orphan.adoptTitle", { name: r.name })}
            body={t(adoptBodyKey(r))}
            confirmLabel={t("okeys.orphan.adopt")}
            onConfirm={() => run(`${encodeURIComponent(r.id)}/adopt`, t("okeys.orphan.adopted", { name: r.name }))}
          />
          <Ask
            trigger={t("okeys.orphan.revoke")}
            title={t("okeys.orphan.revokeTitle", { name: r.name })}
            body={t("okeys.orphan.revokeBody")}
            confirmLabel={t("okeys.orphan.revoke")}
            onConfirm={() => run(`${encodeURIComponent(r.id)}/revoke`, t("okeys.orphan.revoked", { name: r.name }))}
          />
        </span>
      ),
    },
  ];
  return (
    <Section title={t("okeys.orphan.title")} hint={t("okeys.orphan.hint")}>
      {notOwner ? <Alert tone="info">{t("okeys.ownerOnly")}</Alert> : list.error ? <Alert tone="danger">{list.error}</Alert> : null}
      {done ? <Alert tone="success">{done}</Alert> : null}
      {!list.loading && !list.error && !rows.length ? <EmptyState title={t("okeys.orphan.none")} /> : null}
      {rows.length ? <Table<Orphan> data={rows} columns={cols} getRowId={(r) => r.id} loading={list.loading} /> : null}
      {dialog}
    </Section>
  );
}

interface OrgKey {
  id: string;
  name: string;
  prefix: string;
  permissions?: string[];
  effectivePowers?: string[];
  expiresAt?: string;
  revokedAt?: string;
  /** Switched off by hand (EXA-1083): refused until switched on. */
  disabledAt?: string;
  pausedAt?: string;
  orphanedAt?: string;
  /** The server says the calling app made this key, so it may revoke it. */
  revocableHere?: boolean;
}
interface MintedKey {
  secret: string;
}

/**
 * The organization's API keys for the Owners and Admins of the organization:
 * the keys it has (each as what it allows, listed once), a new key, and revoke.
 * What a new key may carry and how long it may live come from the server
 * (`GET /v1/orgs/{id}/key-options`): the permissions of this app's APIs, one
 * section per API and per permission group; the organization's own qAuth
 * permissions as their own section, limited to what the person holds; and the
 * longest end (or "never"). A key made here is limited like every key made from
 * an app: its own APIs only, one proof (a recent sign-in or "confirm it's you").
 * appIds: the APIs' app ids this screen is for (appId, the one-app form, still works).
 */
export function OrgApiKeys({ orgId, appId, appIds }: { orgId: string; appId?: string; appIds?: string[] }) {
  const { t, api, locale } = useScreens();
  const base = `/v1/orgs/${encodeURIComponent(orgId)}`;
  const ids = [...new Set([...(appIds ?? []), ...(appId ? [appId] : [])])];
  const keys = useLoad<OrgKey[]>(`${base}/api-keys`);
  const known = useLoad<PowerName[]>(`${base}/org-permissions`);
  const { confirm, dialog } = useConfirm();
  const options = useLoad<KeyOptionsLike>(`${base}/key-options${ids.length ? `?apps=${ids.map(encodeURIComponent).join(",")}` : ""}`);
  const opts = options.data;
  const apiSections = pickSections({ permissions: opts?.permissions ?? [], powers: [] }, ids);
  const [editing, setEditing] = useState<OrgKey | null>(null);
  const [switching, setSwitching] = useState<OrgKey | null>(null);
  const rows = keys.data ?? [];
  const cols: UiColumn<OrgKey>[] = [
    {
      field: "name",
      header: t("common.name"),
      render: (r) => (
        <span style={{ display: "grid", gap: 2 }}>
          <strong>{r.name}</strong>
          <code dir="ltr" style={{ fontSize: 11, opacity: 0.7 }}>{r.prefix}…</code>
        </span>
      ),
    },
    {
      field: "effectivePowers",
      header: t("okeys.col.allows"),
      render: (r) => {
        const p = powerNames(r.effectivePowers ?? [], known.data ?? []);
        const n = r.permissions?.length ?? 0;
        const perms = n ? counted(t, locale, "okeys.allows.perms", n) : "";
        const shown = [...p.names, ...(p.unknown ? [counted(t, locale, "okeys.allows.other", p.unknown)] : [])];
        return <span style={{ display: "grid", gap: 2, fontSize: 13 }}>{shown.length ? <span>{shown.join(" · ")}</span> : null}{perms ? <span style={{ opacity: 0.75 }}>{perms}</span> : null}{!shown.length && !perms ? "—" : null}</span>;
      },
    },
    { field: "expiresAt", header: t("okeys.col.expires"), render: (r) => (r.expiresAt ? new Date(r.expiresAt).toLocaleDateString(locale) : "—") },
    {
      field: "revokedAt",
      header: t("okeys.col.status"),
      render: (r) => {
        const st = keyState(r);
        return <Badge tone={st === "active" ? "success" : st === "paused" || st === "orphaned" || st === "disabled" ? "warning" : "neutral"}>{t(`okeys.state.${st}` as MessageKey)}</Badge>;
      },
    },
    {
      field: "id",
      header: "",
      render: (r) =>
        r.revokedAt ? null : canRevokeHere(r) ? (
          <span style={{ display: "inline-flex", gap: 2, flexWrap: "wrap" }}>
            {canEdit(r) ? <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>{t("kedit.edit")}</Button> : null}
            {switchAction(r) ? <Button size="sm" variant="ghost" onClick={() => setSwitching(r)}>{t(switchAction(r) === "disable" ? "kedit.off" : "kedit.on")}</Button> : null}
            <Ask
              trigger={t("okeys.revoke")}
              title={t("okeys.revokeTitle", { name: r.name })}
              body={t("okeys.revokeBody")}
              confirmLabel={t("okeys.revoke")}
              onConfirm={async () => {
                const out = await confirm(() => api.send("DELETE", `${base}/api-keys/${encodeURIComponent(r.id)}`));
                if (out !== undefined) keys.reload();
              }}
            />
          </span>
        ) : (
          <span style={{ fontSize: 12, opacity: 0.7 }}>{t("okeys.madeElsewhere")}</span>
        ),
    },
  ];
  return (
    <Section title={t("okeys.title")} hint={t("okeys.hint")}>
      {keys.error ? <Alert tone="danger">{keys.error}</Alert> : null}
      <div><NewKey base={base} ids={ids} options={opts} loadError={options.error} onDone={() => keys.reload()} /></div>
      {!keys.loading && !keys.error && !rows.length ? <EmptyState title={t("okeys.none")} /> : <Table<OrgKey> data={rows} columns={cols} getRowId={(r) => r.id} loading={keys.loading} />}
      {editing ? (
        <EditKeyDialog
          k={editing}
          url={`${base}/api-keys/${encodeURIComponent(editing.id)}`}
          allowNone={opts?.neverOk === true}
          label={(id) => itemsOf(apiSections, "permission").find((p) => p.value === id)?.label ?? ""}
          picker={(value, onChange) => <PermissionList sections={apiSections} value={value} onChange={onChange} />}
          onClose={() => setEditing(null)}
          onDone={() => keys.reload()}
        />
      ) : null}
      {switching ? (
        <SwitchKeyDialog
          k={switching}
          disable={switchAction(switching) === "disable"}
          act={() => confirm((p) => api.send("POST", `${base}/api-keys/${encodeURIComponent(switching.id)}/${switchAction(switching) === "disable" ? "disable" : "enable"}`, p ?? {}))}
          onClose={() => setSwitching(null)}
          onDone={() => keys.reload()}
        />
      ) : null}
      {dialog}
    </Section>
  );
}

/**
 * The permissions a key may be given, as ticks: a section per API (its name),
 * then per permission group; the organization's own qAuth permissions are the
 * last section. What the person doesn't hold is shown but can't be ticked (no
 * escalation); one the key already has can always be unticked. `kind` limits
 * which ticks `value` is about (the edit dialog changes API permissions only).
 */
function PermissionList({ sections, value, onChange, kind = "permission" }: { sections: PickSection[]; value: string[]; onChange: (v: string[]) => void; kind?: "permission" | "power" }) {
  const { t } = useScreens();
  const shown = sections.filter((s) => s.groups.some((g) => g.items.some((i) => i.kind === kind)));
  return (
    <div style={{ display: "grid", gap: 12 }}>
      {shown.map((sec) => (
        <fieldset key={sec.id} style={{ border: 0, margin: 0, padding: 0, display: "grid", gap: 6 }}>
          {shown.length > 1 || sec.id === "org" ? <legend style={{ padding: 0, fontWeight: 600, fontSize: 14, marginBottom: 4 }}>{sec.id === "org" ? t("okeys.group.org") : sec.title}</legend> : null}
          {sec.groups.map((g) => (
            <Fragment key={g.name}>
              {g.name ? <div style={{ fontSize: 12, opacity: 0.7, marginTop: 4 }}>{g.name}</div> : null}
              {g.items.filter((i) => i.kind === kind).map((p) => {
                const on = tickEnabled(p, value);
                return (
                  <label key={p.value} style={{ display: "flex", gap: 8, alignItems: "flex-start", opacity: on ? 1 : 0.6 }} title={on ? undefined : t("okeys.notHeld")}>
                    <span style={{ flexShrink: 0, display: "inline-flex" }}>
                      <Checkbox checked={value.includes(p.value)} disabled={!on} onCheckedChange={(v) => onChange(v === true ? [...value, p.value] : value.filter((x) => x !== p.value))} aria-label={p.label} />
                    </span>
                    <span>{p.label}{on ? null : <span style={{ fontSize: 12, opacity: 0.8 }}> · {t("okeys.notHeld")}</span>}</span>
                  </label>
                );
              })}
            </Fragment>
          ))}
        </fieldset>
      ))}
    </div>
  );
}

function NewKey({ base, ids, options, loadError, onDone }: { base: string; ids: string[]; options: KeyOptionsLike | undefined; loadError: string | null; onDone: () => void }) {
  const { t, api } = useScreens();
  const words = useWords();
  const { confirm, dialog } = useConfirm();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [perms, setPerms] = useState<string[]>([]);
  const [powers, setPowers] = useState<string[]>([]);
  const [endChoice, setEnd] = useState<KeyEnd | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reset = () => (setName(""), setPerms([]), setPowers([]), setEnd(null), setSecret(null), setErr(null));
  const sections = pickSections(options ?? { permissions: [], powers: [] }, ids);
  const choices = options ? expiryChoices(options.maxDays, options.neverOk) : [];
  const end = endChoice ?? (choices.length ? defaultEnd(choices) : null);
  const create = async () => {
    if (end === null) return;
    setErr(null);
    setBusy(true);
    try {
      const out = await confirm((p) => api.send<MintedKey>("POST", `${base}/api-keys`, { name: name.trim(), permissions: perms, ...(powers.length ? { powers } : {}), ...endBody(end), ...(p ?? {}) }), t("okeys.new"));
      if (out) {
        setSecret(out.secret);
        onDone();
      }
    } catch (e) {
      setErr(words(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(o) => (setOpen(o), !o && reset())}
        trigger={<Button variant="primary">{t("okeys.new")}</Button>}
        title={t("okeys.new")}
        description={t("okeys.newHint")}
        footer={secret ? <Button variant="primary" onClick={() => (setOpen(false), reset())}>{t("common.done")}</Button> : <Button variant="primary" onClick={() => void create()} disabled={!canCreate({ name, permissions: perms, powers, end, busy })}>{t("okeys.create")}</Button>}
      >
        {secret ? (
          <div style={{ display: "grid", gap: 10 }}>
            <Alert tone="warning">{t("okeys.created")}</Alert>
            <TextInput value={secret} readOnly dir="ltr" onFocus={(e) => e.currentTarget.select()} />
            <p style={{ margin: 0, fontSize: 13, opacity: 0.75 }}>{t("okeys.copyHint")}</p>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            {err ? <Alert tone="danger">{err}</Alert> : null}
            <FormField label={t("common.name")} required><TextInput value={name} onChange={(e) => setName(e.target.value)} /></FormField>
            <FormField label={t("okeys.perms")}>
              {loadError ? <Alert tone="danger">{loadError}</Alert> : !sections.length && options ? <span style={{ fontSize: 13, opacity: 0.75 }}>{t("okeys.permsNone")}</span> : (
                <div style={{ display: "grid", gap: 12 }}>
                  <PermissionList sections={sections} value={perms} onChange={setPerms} kind="permission" />
                  <PermissionList sections={sections} value={powers} onChange={setPowers} kind="power" />
                </div>
              )}
            </FormField>
            {choices.length && end !== null ? (
              <FormField label={t("okeys.expires")} hint={options?.neverOk ? t("okeys.expiresHintNever", { n: options.maxDays }) : t("okeys.expiresHint", { n: options?.maxDays ?? 0 })}>
                <Select value={String(end)} onValueChange={(v) => setEnd(v === "never" ? "never" : Number(v))} options={choices.map((d) => ({ value: String(d), label: d === "never" ? t("okeys.never") : t("okeys.days", { n: d }) }))} aria-label={t("okeys.expires")} />
              </FormField>
            ) : null}
          </div>
        )}
      </Dialog>
      {dialog}
    </>
  );
}
