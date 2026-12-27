import { useReturnFocus } from "./focus.js";
import { useState, type ReactNode } from "react";
import QRCode from "qrcode";
import { Alert, Badge, Button, Dialog, FormField, Table, type UiColumn } from "@isdlc.ai/ui";
import { TextInput } from "./fields.js";
import { useScreens } from "./context.js";
import { ScreenError } from "./transport.js";
import { scopeOf } from "./scope.js";
import { useColumns } from "./columns.js";
import type { MessageKey } from "./i18n.js";
import { Note, Section, useConfirm, useLoad, type Msg , useReadAgain } from "./shared.js";
import { createPasskey, passkeysAvailable } from "./webauthn.js";
import { MyTokens } from "./Tokens.js";
import { RecentActivity } from "./Activity.js";
import { MyHandovers } from "./MyHandovers.js";
import { useOnce } from "./once.js";
import { bySelf, type SignOutMark } from "./selfSignOut.js";
import { useNarrow } from "./narrow.js";

interface Security {
  email: string;
  hasPassword: boolean;
  companyManaged: boolean;
  authenticator: boolean;
  phone?: string;
  recoveryCodes: number;
  passkeys?: { id: string; name: string }[];
  passkeysHere?: boolean;
  /** A number an admin or an app set that is not confirmed yet (masked). */
  phonePending?: string;
  preferred?: string;
  ways?: { method: string; status: "ready" | "not_set_up" | "unconfirmed" | "backup"; preferred: boolean }[];
  offered: { authenticator: boolean; phone: boolean; phoneEdit?: boolean };
}
interface Session {
  id: string;
  createdAt: string;
  lastUsed: string;
  device?: string;
  ip?: string;
}

export interface MyAccountProps {
  /** The title above the page (default "My account"); null for none. */
  title?: string | null;
  /** "Where you're signed in" (the sign-in sessions, with Sign out everywhere). Default true. */
  sessions?: boolean;
  /** Recent activity. Default true. */
  activity?: boolean;
  /** Personal access tokens. Default true. */
  tokens?: boolean;
  /**
   * "New token" in the personal tokens section. Only qAuth's own My account
   * (the Console, the Portal) makes personal tokens; inside your app the
   * section lists and revokes them and says where they are made. Default false.
   */
  createTokens?: boolean;
  /**
   * Shows "Add a passkey" where qAuth can't make one on this page (your
   * app sends the person to its sign-in pages). Where it can
   * (`passkeysHere`, e.g. qAuth's own Console and Portal), "Add a
   * passkey" works on the page itself and this is not needed.
   */
  onAddPasskey?: () => void;
  /** Shown right under the title (e.g. the devices list, a profile card). */
  children?: ReactNode;
}

/** The signed-in person's account: password, second steps, recovery codes, sessions. */
export function MyAccount({ title, sessions = true, activity = true, tokens = true, createTokens = false, onAddPasskey, children }: MyAccountProps = {}) {
  const { t, onSignInAgain } = useScreens();
  const sec = useLoad<Security>("/v1/me/security");
  if (sec.loading && !sec.data) return <p>{t("common.loading")}</p>;
  if (sec.error || !sec.data) {
    return (
      <div style={{ display: "grid", gap: 8, justifyItems: "start" }}>
        <Alert tone="danger">{sec.error}</Alert>
        {/* signed out: the way on stays on the page after the window is closed */}
        {sec.status === 401 && sec.error === t("ended.body") && onSignInAgain ? <Button variant="primary" onClick={onSignInAgain}>{t("ended.signIn")}</Button> : null}
      </div>
    );
  }
  const s = sec.data;
  const heading = title === undefined ? t("account.title") : title;
  return (
    <div style={{ display: "grid", gap: 16 }}>
      {heading ? <h2 style={{ margin: 0 }}>{heading}</h2> : null}
      <p style={{ margin: 0, opacity: 0.75 }}>{s.email}</p>
      {children}
      <MyHandovers />
      {s.companyManaged ? <Alert tone="info">{t("account.company")}</Alert> : <PasswordSection has={s.hasPassword} reload={sec.reload} />}
      {s.offered.authenticator || s.authenticator ? <AuthenticatorSection on={s.authenticator} reload={sec.reload} /> : null}
      {s.offered.phone || s.phone || s.phonePending ? <PhoneSection phone={s.phone} pending={s.phonePending} canEdit={s.offered.phoneEdit !== false} reload={sec.reload} /> : null}
      {s.ways && s.ways.some((w) => w.status === "ready") ? <WaysSection ways={s.ways} reload={sec.reload} /> : null}
      {(s.passkeys && s.passkeys.length) || s.passkeysHere || (onAddPasskey && !s.companyManaged) ? (
        <PasskeysSection keys={s.passkeys ?? []} reload={sec.reload} here={!!s.passkeysHere} hasSecond={s.authenticator || (s.passkeys?.length ?? 0) > 0}
          onAdd={s.companyManaged ? undefined : onAddPasskey} />
      ) : null}
      {s.authenticator || s.phone ? <RecoverySection left={s.recoveryCodes} reload={sec.reload} /> : null}
      {sessions ? <SessionsSection /> : null}
      {activity ? <RecentActivity /> : null}
      {tokens ? <MyTokens canCreate={createTokens} /> : null}
    </div>
  );
}

/** qAuth's refusals of the current password (EXA-2669), said at its field. */
const CURRENT_REFUSALS: Record<string, MessageKey> = {
  CURRENT_PASSWORD_REQUIRED: "account.currentRequired", CURRENT_PASSWORD_WRONG: "account.currentWrong", CURRENT_PASSWORD_TRIES: "account.currentTries",
};

/** `has`: the person has a password, so the current one is asked. */
function PasswordSection({ has, reload }: { has: boolean; reload: () => Promise<unknown> }) {
  const { t, api } = useScreens();
  const [refused, setRefused] = useState<MessageKey | null>(null);
  // qAuth asked for it after all (a password set since this page was read)
  const ask = has || refused !== null;
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [rep, setRep] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  const { busy, once } = useOnce();
  const save = async () => {
    if (next !== rep) return setMsg({ tone: "danger", text: t("account.mismatch") });
    setMsg(null), setRefused(null);
    try {
      await api.send("PUT", "/v1/me/password", ask ? { current: cur, new: next } : { new: next });
      setMsg({ tone: "success", text: t("account.changed") });
      setCur(""), setNext(""), setRep("");
      if (!has) await reload(); // they have one now
    } catch (e) {
      const code = e instanceof ScreenError ? CURRENT_REFUSALS[e.code] : undefined;
      if (e instanceof ScreenError && e.code === "CHECK_UNAVAILABLE") setMsg({ tone: "danger", text: t("account.unchecked") });
      else if (code) setRefused(code);
      else setMsg({ tone: "danger", text: (e as Error).message });
    }
  };
  return (
    <Section title={t("account.password")}>
      <Note msg={msg} />
      {ask ? <FormField label={t("account.current")} error={refused ? t(refused) : undefined}><TextInput type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" /></FormField> : null}
      <FormField label={t("account.new")}><TextInput type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" /></FormField>
      <FormField label={t("account.repeat")}><TextInput type="password" value={rep} onChange={(e) => setRep(e.target.value)} autoComplete="new-password" /></FormField>
      <div><Button variant="primary" onClick={() => void once(save)} disabled={busy || (ask && !cur) || !next}>{t("account.change")}</Button></div>
    </Section>
  );
}

/**
 * A QR code as SVG elements, no image address, so a Content-Security-Policy of `default-src 'self'` shows it.
 * Black on white with its four-module quiet zone, in any theme and direction.
 */
function Qr({ text, label }: { text: string; label: string }) {
  const { size, data } = QRCode.create(text, { errorCorrectionLevel: "M" }).modules;
  let d = "";
  data.forEach((dark, i) => {
    if (dark) d += `M${(i % size) + 4} ${Math.floor(i / size) + 4}h1v1h-1z`;
  });
  return (
    <svg role="img" aria-label={label} width={192} height={192} viewBox={`0 0 ${size + 8} ${size + 8}`} shapeRendering="crispEdges">
      <rect width={size + 8} height={size + 8} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

function AuthenticatorSection({ on, reload }: { on: boolean; reload: () => Promise<unknown> }) {
  const { t, api } = useScreens();
  const { confirm, dialog } = useConfirm();
  const [setup, setSetup] = useState<{ uri: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  const { busy, once } = useOnce();
  const start = async () => {
    setMsg(null);
    try {
      const got = await confirm((p) => api.send<{ uri: string; secret: string }>("POST", "/v1/me/authenticator", { ...(p ?? {}) }));
      if (got) setSetup(got);
    } catch (e) {
      setMsg({ tone: "danger", text: (e as Error).message });
    }
  };
  const verify = async () => {
    try {
      if ((await confirm(() => api.send("POST", "/v1/me/authenticator/verify", { code }))) === undefined) return;
      setSetup(null), setCode(""), setMsg({ tone: "success", text: t("account.authDone") });
      await reload();
    } catch (e) {
      setMsg({ tone: "danger", text: (e as Error).message });
    }
  };
  return (
    <Section title={t("account.authenticator")}>
      {dialog}
      <Note msg={msg} />
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <Badge tone={on ? "success" : "neutral"}>{on ? t("account.authOn") : t("account.authOff")}</Badge>
        {on ? (
          <Button key="remove" size="sm" variant="ghost" disabled={busy} onClick={() => void once(() => run(msgSetter(setMsg), () => confirm(() => api.send("DELETE", "/v1/me/authenticator", {})), reload))}>{t("common.remove")}</Button>
        ) : !setup ? (
          <Button key="setup" size="sm" onClick={() => void once(start)} disabled={busy}>{t("account.authSetUp")}</Button>
        ) : null}
      </div>
      {setup ? (
        <div style={{ display: "grid", gap: 8 }}>
          <p style={{ margin: 0, fontSize: 14 }}>{t("account.authScan")}</p>
          <Qr text={setup.uri} label={t("account.authQr")} />
          <code style={{ fontSize: 13, wordBreak: "break-all" }}>{t("account.authKey")}: {setup.secret}</code>
          <FormField label={t("account.authCode")}><TextInput value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" /></FormField>
          <div><Button variant="primary" onClick={() => void once(verify)} disabled={busy || code.length < 6}>{t("common.continue")}</Button></div>
        </div>
      ) : null}
    </Section>
  );
}

/** Every second-step way with the person's state; one of the ready ones is the preferred way sign-in opens on. */
function WaysSection({ ways, reload }: { ways: NonNullable<Security["ways"]>; reload: () => Promise<unknown> }) {
  const { t, api } = useScreens();
  const [msg, setMsg] = useState<Msg>(null);
  const { busy, once } = useOnce();
  const prefer = async (method: string) => {
    try {
      await api.send("PUT", "/v1/me/second-step/preferred", { method });
      setMsg({ tone: "success", text: t("account.wayPreferredSet", { way: t(`account.way.${method}` as MessageKey) }) });
      await reload();
    } catch (e) {
      setMsg({ tone: "danger", text: (e as Error).message });
    }
  };
  return (
    <Section title={t("account.ways")} hint={t("account.waysHint")}>
      <Note msg={msg} />
      <div style={{ display: "grid", gap: 8 }}>
        {ways.map((w) => (
          <div key={w.method} style={{ display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
            <span style={{ fontWeight: 500 }}>{t(`account.way.${w.method}` as MessageKey)}</span>
            <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
              <Badge tone={w.status === "ready" ? "success" : "neutral"}>{t(`account.wayState.${w.status}` as MessageKey)}</Badge>
              {w.preferred ? <Badge tone="info">{t("account.wayPreferred")}</Badge> : w.status === "ready" && w.method !== "recovery" ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => void once(() => prefer(w.method))}>{t("account.wayMake")}</Button> : null}
            </span>
          </div>
        ))}
      </div>
    </Section>
  );
}

function PhoneSection({ phone, pending, canEdit, reload }: { phone?: string; pending?: string; canEdit: boolean; reload: () => Promise<unknown> }) {
  const { t, api } = useScreens();
  const { confirm, dialog } = useConfirm();
  const [number, setNumber] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  const { busy, once } = useOnce();
  const add = async () => {
    try {
      const r = await confirm((p) => api.send<{ codeSentTo: string }>("POST", "/v1/me/phone", { phone: number, ...(p ?? {}) }));
      if (!r) return;
      setSentTo(r.codeSentTo), setMsg({ tone: "success", text: t("account.phoneSent", { phone: r.codeSentTo }) });
    } catch (e) {
      setMsg({ tone: "danger", text: (e as Error).message });
    }
  };
  const verify = async () => {
    try {
      if ((await confirm(() => api.send("POST", "/v1/me/phone/verify", { code }))) === undefined) return;
      setSentTo(""), setCode(""), setNumber(""), setMsg({ tone: "success", text: t("account.phoneDone") });
      await reload();
    } catch (e) {
      setMsg({ tone: "danger", text: (e as Error).message });
    }
  };
  return (
    <Section title={t("account.phone")}>
      {dialog}
      <Note msg={msg} />
      {phone ? (
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span dir="ltr">{phone}</span>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void once(() => run(msgSetter(setMsg), () => confirm(() => api.send("DELETE", "/v1/me/phone", {})), reload))}>{t("common.remove")}</Button>
        </div>
      ) : pending && !sentTo ? (
        <>
          <Alert tone="info">{t("account.phonePending", { phone: pending })}</Alert>
          <span style={{ fontSize: 13, opacity: 0.75 }}>{t("account.phoneSetBy")}</span>
        </>
      ) : !canEdit ? (
        <span style={{ fontSize: 13, opacity: 0.75 }}>{t("account.phoneLocked")}</span>
      ) : !sentTo ? (
        <>
          <FormField label={t("account.phoneNumber")}><TextInput type="tel" value={number} onChange={(e) => setNumber(e.target.value)} placeholder="+966 5x xxx xxxx" dir="ltr" /></FormField>
          <div><Button onClick={() => void once(add)} disabled={busy || !number}>{t("account.phoneAdd")}</Button></div>
        </>
      ) : (
        <>
          <FormField label={t("account.phoneCode")}><TextInput value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" /></FormField>
          <div><Button variant="primary" onClick={() => void once(verify)} disabled={busy || !code}>{t("common.continue")}</Button></div>
        </>
      )}
    </Section>
  );
}

function PasskeysSection({ keys, reload, onAdd, here, hasSecond }: { keys: { id: string; name: string }[]; reload: () => Promise<unknown>; onAdd?: () => void; here: boolean; hasSecond: boolean }) {
  const { t, api } = useScreens();
  const { confirm, dialog } = useConfirm();
  const [made, setMade] = useState<{ passkeyId: string; options: unknown } | null>(null);
  const { busy, once } = useOnce();
  // the browser makes the passkey (face, fingerprint or device PIN); if it
  // can't right away (no user gesture left, cancelled), "Try again" does
  const create = async (start: { passkeyId: string; options: unknown }) => {
    try {
      const credential = await createPasskey(start.options);
      if ((await confirm(() => api.send("POST", `/v1/me/passkeys/${encodeURIComponent(start.passkeyId)}/verify`, { credential }))) === undefined) return;
      setMade(null);
      setMsg({ tone: "success", text: t(hasSecond ? "passkey.added" : "passkey.addedFirst") });
      await reload();
    } catch (e) {
      setMade(start);
      setMsg({ tone: "danger", text: (e as Error).name === "NotAllowedError" || !(e as Error).message ? t("passkey.failed") : (e as Error).message });
    }
  };
  const add = async () => {
    setMsg(null);
    try {
      const start = await confirm((p) => api.send<{ passkeyId: string; options: unknown }>("POST", "/v1/me/passkeys", { ...(p ?? {}) }));
      if (start) await create(start);
    } catch (e) {
      setMsg({ tone: "danger", text: (e as Error).message });
    }
  };
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  useReturnFocus(!!renaming);
  const [name, setName] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  const rename = async () => {
    const k = renaming;
    setRenaming(null);
    if (!k) return;
    try {
      await api.send("PUT", `/v1/me/passkeys/${encodeURIComponent(k.id)}`, { name });
      setMsg({ tone: "success", text: t("account.passkeyRenamed") });
      await reload();
    } catch (e) {
      setMsg({ tone: "danger", text: (e as Error).message });
    }
  };
  return (
    <Section title={t("account.passkeys")} hint={t(here ? "passkey.hereHint" : onAdd ? "account.passkeysAddHint" : "account.passkeysHint")}>
      {dialog}
      <Note msg={msg} />
      {keys.length === 0 ? <p style={{ margin: 0, fontSize: 14, opacity: 0.75 }}>{t("account.passkeysNone")}</p> : null}
      {here && passkeysAvailable() ? (
        <div style={{ display: "flex", gap: 8 }}>
          {made ? (
            <Button size="sm" variant="primary" onClick={() => void once(() => create(made))} disabled={busy}>{t("passkey.tryAgain")}</Button>
          ) : (
            <Button size="sm" onClick={() => void once(add)} disabled={busy}>{t("account.passkeyAdd")}</Button>
          )}
        </div>
      ) : onAdd ? <div><Button size="sm" onClick={onAdd}>{t("account.passkeyAdd")}</Button></div> : null}
      {keys.map((k) => (
        <div key={k.id} style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
          <span>{k.name || t("account.passkeys")}</span>
          <span style={{ display: "inline-flex", gap: 4 }}>
            <Button size="sm" variant="ghost" onClick={() => (setRenaming(k), setName(k.name))}>{t("account.passkeyRename")}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void once(() => run(msgSetter(setMsg), () => confirm(() => api.send("DELETE", `/v1/me/passkeys/${encodeURIComponent(k.id)}`, {})), reload))}>{t("common.remove")}</Button>
          </span>
        </div>
      ))}
      <Dialog open={!!renaming} onOpenChange={(o) => !o && setRenaming(null)} title={t("account.passkeyRename")}
        footer={<Button variant="primary" onClick={() => void once(rename)} disabled={busy || !name.trim()}>{t("common.save")}</Button>}>
        <FormField label={t("account.passkeyName")}>
          <TextInput value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </FormField>
      </Dialog>
    </Section>
  );
}

function RecoverySection({ left, reload }: { left: number; reload: () => Promise<unknown> }) {
  const { t, api } = useScreens();
  const { confirm, dialog } = useConfirm();
  const [codes, setCodes] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const { busy, once } = useOnce();
  const make = async () => {
    setMsg(null);
    try {
      const r = await confirm((p) => api.send<{ codes: string[] }>("POST", "/v1/me/recovery-codes", { ...(p ?? {}) }));
      if (r) setCodes(r.codes), await reload();
    } catch (e) {
      setMsg({ tone: "danger", text: (e as Error).message });
    }
  };
  return (
    <Section title={t("account.recovery")} hint={t("account.recoveryLeft", { n: left })}>
      {dialog}
      <Note msg={msg} />
      {codes ? (
        <>
          <Alert tone="warning">{t("account.recoveryHint")}</Alert>
          <pre dir="ltr" style={{ margin: 0, fontSize: 14, lineHeight: 1.6 }}>{codes.join("\n")}</pre>
          <div><Button onClick={() => setCodes(null)}>{t("common.done")}</Button></div>
        </>
      ) : (
        <div><Button size="sm" onClick={() => void once(make)} disabled={busy}>{t("account.recoveryNew")}</Button></div>
      )}
    </Section>
  );
}

function SessionsSection() {
  const { t, api, locale, onSignInAgain, scope } = useScreens();
  const list = useLoad<Session[]>("/v1/me/sessions");
  const gone = useReadAgain(list);
  const [msg, setMsg] = useState<Msg>(null);
  // from your app qAuth lists only this app's own sessions, and counts the person's others (EXA-1095)
  const others = Number(list.meta?.otherSessions ?? 0);
  const { busy, once } = useOnce();
  const end = async (path: string, mark: SignOutMark) => {
    try {
      await bySelf(mark, () => api.send("DELETE", path), scope);
      await list.reload();
    } catch (e) {
      setMsg({ tone: "danger", text: (e as Error).message });
    }
  };
  const endAll = () => run(msgSetter(setMsg), () => bySelf("all", () => api.send("DELETE", "/v1/me/sessions", {}), scope), list.reload);
  const when = (iso: string) => new Date(iso).toLocaleString(locale === "ar" ? "ar" : undefined);
  const out = (r: Session) => <Button size="sm" variant="ghost" disabled={busy} onClick={() => void once(() => end(`/v1/me/sessions/${encodeURIComponent(r.id)}`, { session: r.id }))}>{t("account.end")}</Button>;
  // on a phone three columns push the button past the card: one column, the button under the device
  const narrow = useNarrow();
  const cols = useColumns<Session>(narrow ? [
    { field: "device", header: t("account.device"), render: (r) => (
      <div style={{ display: "grid", gap: 4, justifyItems: "start", overflowWrap: "anywhere" }}>
        <span>{r.device || "—"}</span>
        <span style={{ fontSize: 13, opacity: 0.75 }}>{t("account.lastUsed")}: {when(r.lastUsed)}</span>
        {out(r)}
      </div>
    ) },
  ] : [
    { field: "device", header: t("account.device"), render: (r) => r.device || "—" },
    { field: "lastUsed", header: t("account.lastUsed"), render: (r) => when(r.lastUsed) },
    { field: "id", header: "", render: out },
  ], scopeOf("me"));
  return (
    <Section title={t("account.sessions")} hint={t("account.endAllHint")}>
      <Note msg={msg} />
      {list.status === 401 && list.error ? <Note msg={{ tone: "danger", text: list.error }} /> : null}
      {list.status === 401 && list.error === t("ended.body") && onSignInAgain ? <div><Button variant="primary" onClick={onSignInAgain}>{t("ended.signIn")}</Button></div> : null}
      <Table<Session> data={gone ? [] : (list.data ?? [])} columns={cols} getRowId={(r) => r.id} loading={list.loading} />
      {others > 0 ? <Alert tone="info">{t("account.otherSessions", { n: others })}</Alert> : null}
      <div><Button variant="ghost" onClick={() => void once(endAll)} disabled={busy}>{t("account.endAll")}</Button></div>
    </Section>
  );
}

const msgSetter = (set: (m: Msg) => void) => set;

/** Runs a change that may ask to confirm; reloads after it (not after a cancel). */
async function run(setMsg: (m: Msg) => void, change: () => Promise<unknown>, reload: () => Promise<unknown>) {
  setMsg(null);
  try {
    if ((await change()) !== undefined) await reload();
  } catch (e) {
    setMsg({ tone: "danger", text: (e as Error).message });
  }
}
