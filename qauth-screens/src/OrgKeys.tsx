import { Fragment, useState, type ReactNode } from "react";
import { Alert, Badge, Button, Checkbox, Dialog, EmptyState, FormField, Select, Table, type UiColumn } from "@isdlc.ai/ui";
import { TextInput } from "./fields.js";
import { useScreens } from "./context.js";
import { scopeOf } from "./scope.js";
import { useReturnFocus } from "./focus.js";
import { useColumns } from "./columns.js";
import { Section, useLoad } from "./shared.js";
import { canCreate, canRevokeHere, defaultEnd, endBody, expiryChoices, itemsOf, keyState, pickSections, powerNames, tickEnabled, type KeyEnd, type KeyOptionsLike, type PickSection } from "./orgKeysRules.js";
import { EditKeyDialog, SwitchKeyDialog, useWords } from "./KeyEdit.js";
import { canEdit, switchAction } from "./keyEditRules.js";
import type { MessageKey } from "./i18n.js";
import { useOnce } from "./once.js";

// Organization keys for an organization's own Owners and Admins (EXA-857):
// the keys the organization made (list, create from the app's API permissions,
// revoke). A key belongs to its organization, not to its maker (EXA-1602).

/** A confirm dialog that runs an action and shows its error in the dialog. */
function Ask({ trigger, title, body, confirmLabel, onConfirm, variant = "ghost" }: { trigger: ReactNode; title: string; body: string; confirmLabel: string; onConfirm: () => Promise<unknown>; variant?: "primary" | "ghost" }) {
  const words = useWords();
  const [open, setOpen] = useState(false);
  useReturnFocus(open); // a row taken away with its dialog: the focus goes to what held it
  const [err, setErr] = useState<string | null>(null);
  const { busy, once } = useOnce();
  const go = async () => {
    setErr(null);
    try {
      await onConfirm();
      setOpen(false);
    } catch (e) {
      setErr(words(e));
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => (setOpen(o), setErr(null))}
      trigger={<Button size="sm" variant={variant}>{trigger}</Button>}
      title={title}
      description={body}
      footer={<Button variant="primary" onClick={() => void once(go)} disabled={busy}>{confirmLabel}</Button>}
    >
      {err ? <Alert tone="danger">{err}</Alert> : null}
    </Dialog>
  );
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
 * @deprecated Orphaned keys no longer exist (EXA-1602): an API key belongs to its
 * organization, not to the person who made it. Kept for one release so apps that
 * import it still build; it shows a short note and calls nothing. Remove it from your screens.
 */
export function OrgOrphanedKeys(_props: { orgId: string }) {
  const { t } = useScreens();
  return <Alert tone="info">{t("okeys.orphan.retired")}</Alert>;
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
  /** The server says the calling app made this key, so it may revoke it. */
  revocableHere?: boolean;
}
interface MintedKey {
  secret: string;
}

/** The same apps in another order are the same screen (a key just made, shown once, stays). */
const keysScope = (orgId: string, appId?: string, appIds: string[] = []) => scopeOf(orgId, ...[...new Set([...appIds, ...(appId ? [appId] : [])])].sort());

/**
 * The organization's API keys for the Owners and Admins of the organization:
 * the keys it has (each as what it allows, listed once), a new key, and revoke.
 * What a new key may carry and how long it may live come from the server
 * (`GET /v1/orgs/{id}/key-options`): the permissions of this app's APIs, one
 * section per API and per permission group; the organization's own qAuth
 * permissions as their own section, limited to what the person holds; and the
 * longest end (or "never"). A key made here is limited like every key made from
 * an app: its own APIs only (qAuth asks no proof; your app decides when to ask a code).
 * appIds: the APIs' app ids this screen is for (appId, the one-app form, still works).
 */
export function OrgApiKeys(props: Parameters<typeof OrgApiKeysScreen>[0]) {
  return <OrgApiKeysScreen key={keysScope(props.orgId, props.appId, props.appIds)} {...props} />;
}

function OrgApiKeysScreen({ orgId, appId, appIds }: { orgId: string; appId?: string; appIds?: string[] }) {
  const { t, api, locale } = useScreens();
  const base = `/v1/orgs/${encodeURIComponent(orgId)}`;
  const ids = [...new Set([...(appIds ?? []), ...(appId ? [appId] : [])])];
  const keys = useLoad<OrgKey[]>(`${base}/api-keys`);
  const known = useLoad<PowerName[]>(`${base}/org-permissions`);
  const options = useLoad<KeyOptionsLike>(`${base}/key-options${ids.length ? `?apps=${ids.map(encodeURIComponent).join(",")}` : ""}`);
  const opts = options.data;
  const apiSections = pickSections({ permissions: opts?.permissions ?? [], powers: [] }, ids);
  const [editing, setEditing] = useState<OrgKey | null>(null);
  const [switching, setSwitching] = useState<OrgKey | null>(null);
  const rows = keys.data ?? [];
  const change = useOnce(); // a key's edit and switch off or on, past the dialog that started it
  const cols = useColumns<OrgKey>([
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
        return <Badge tone={st === "active" ? "success" : st === "paused" || st === "disabled" ? "warning" : "neutral"}>{t(`okeys.state.${st}` as MessageKey)}</Badge>;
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
                const out = await api.send("DELETE", `${base}/api-keys/${encodeURIComponent(r.id)}`);
                if (out !== undefined) await keys.reload();
              }}
            />
          </span>
        ) : (
          <span style={{ fontSize: 12, opacity: 0.7 }}>{t("okeys.madeElsewhere")}</span>
        ),
    },
  ], keysScope(orgId, appId, appIds));
  return (
    <Section title={t("okeys.title")} hint={t("okeys.hint")}>
      {keys.error ? <Alert tone="danger">{keys.error}</Alert> : null}
      <div><NewKey base={base} ids={ids} options={opts} loadError={options.error} onDone={keys.reload} /></div>
      {!keys.loading && !keys.error && !rows.length ? <EmptyState title={t("okeys.none")} /> : <Table<OrgKey> data={rows} columns={cols} getRowId={(r) => r.id} loading={keys.loading} />}
      {editing ? (
        <EditKeyDialog
          k={editing}
          lock={change}
          url={`${base}/api-keys/${encodeURIComponent(editing.id)}`}
          allowNone={opts?.neverOk === true}
          label={(id) => itemsOf(apiSections, "permission").find((p) => p.value === id)?.label ?? ""}
          picker={(value, onChange) => <PermissionList sections={apiSections} value={value} onChange={onChange} />}
          onClose={() => setEditing(null)}
          onDone={keys.reload}
        />
      ) : null}
      {switching ? (
        <SwitchKeyDialog
          k={switching}
          lock={change}
          disable={switchAction(switching) === "disable"}
          act={() => api.send("POST", `${base}/api-keys/${encodeURIComponent(switching.id)}/${switchAction(switching) === "disable" ? "disable" : "enable"}`, {})}
          onClose={() => setSwitching(null)}
          onDone={keys.reload}
        />
      ) : null}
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
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [perms, setPerms] = useState<string[]>([]);
  const [powers, setPowers] = useState<string[]>([]);
  const [endChoice, setEnd] = useState<KeyEnd | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { busy, once } = useOnce();
  const reset = () => (setName(""), setPerms([]), setPowers([]), setEnd(null), setSecret(null), setErr(null));
  const sections = pickSections(options ?? { permissions: [], powers: [] }, ids);
  const choices = options ? expiryChoices(options.maxDays, options.neverOk) : [];
  const end = endChoice ?? (choices.length ? defaultEnd(choices) : null);
  const create = async () => {
    if (end === null) return;
    setErr(null);
    try {
      const out = await api.send<MintedKey>("POST", `${base}/api-keys`, { name: name.trim(), permissions: perms, ...(powers.length ? { powers } : {}), ...endBody(end) });
      if (out) {
        setSecret(out.secret);
        onDone();
      }
    } catch (e) {
      setErr(words(e));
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
        footer={secret ? <Button variant="primary" onClick={() => (setOpen(false), reset())}>{t("common.done")}</Button> : <Button variant="primary" onClick={() => void once(create)} disabled={!canCreate({ name, permissions: perms, powers, end, busy })}>{t("okeys.create")}</Button>}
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
    </>
  );
}
