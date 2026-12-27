import { useState, type ReactNode } from "react";
import { Badge, Button, Checkbox, Dialog } from "@isdlc.ai/ui";
import { useScreens } from "./context.js";
import { scopeOf } from "./scope.js";
import { Note, Section, useLoad, type Msg } from "./shared.js";
import { useOnce } from "./once.js";

/** A person's second steps, as an admin sees them (never the secrets). */
export interface SecondStepsStatus {
  authenticator: boolean;
  phone: boolean;
  passkeys: number;
  recoveryCodes: number;
}

/** What a reset answers. */
export interface SecondStepsResetResult {
  removed: string[];
  sessionsEnded: boolean;
  notified: boolean;
  /** The person's next second-step set-up first asks for a code sent to their verified email. */
  emailCheck?: boolean;
}

export interface ResetSecondStepsProps {
  /**
   * The person's second steps: GET reads them, POST `<path>/reset` resets
   * them (e.g. `/v1/orgs/{org}/members/{user}/second-steps`).
   */
  path: string;
  /** The person's name, as the dialog shows it. */
  name: string;
  /** The person is the one signed in: no reset here (My account is where). */
  self?: boolean;
  /** A small button for a table row, instead of the panel. */
  compact?: boolean;
  /** After a reset, with a sentence saying what happened. */
  onDone?: (message: string) => void;
}

/**
 * "Lost their phone or authenticator?": an admin resets a person's second
 * steps (the authenticator app, the phone, the recovery codes; passkeys
 * only when ticked) and signs them out everywhere. qAuth emails the person
 * and records it; the admin confirms it's them when their sign-in isn't
 * recent. The panel shows what the person has; `compact` is a row button.
 */
export function ResetSecondSteps(props: Parameters<typeof ResetSecondStepsScreen>[0]) {
  return <ResetSecondStepsScreen key={scopeOf(props.path)} {...props} />;
}

function ResetSecondStepsScreen({ path, name, self, compact, onDone }: ResetSecondStepsProps) {
  const { t, api } = useScreens();
  const [open, setOpen] = useState(false);
  const [passkeys, setPasskeys] = useState(false);
  const { busy, once } = useOnce();
  const [msg, setMsg] = useState<Msg>(null);
  const status = useLoad<SecondStepsStatus>(compact && !open ? null : path);
  const s = status.data;
  const reset = async () => {
    setOpen(false), setMsg(null);
    try {
      const out = await api.send<SecondStepsResetResult>("POST", `${path}/reset`, { passkeys });
      if (out) {
        const text = t(out.notified ? "steps.done" : "steps.doneNoEmail", { name });
        if (onDone) await onDone(text);
        else setMsg({ tone: "success", text });
        await status.reload();
      }
    } catch (e) {
      setMsg({ tone: "danger", text: (e as Error).message });
      await status.reload();
    } finally {
      setPasskeys(false);
    }
  };
  const danger = { color: "var(--exa-color-danger, #b42318)", borderColor: "var(--exa-color-danger, #b42318)", whiteSpace: "nowrap" as const };
  const trigger = compact ? (
    <Button size="sm" variant="ghost" disabled={busy}>{t("steps.reset")}</Button>
  ) : (
    <Button variant="default" style={danger} disabled={busy}>{t("steps.reset")}</Button>
  );
  const resetDialog = self ? null : (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (v) setPasskeys(false);
      }}
      trigger={trigger}
      title={t("steps.resetTitle", { name })}
      footer={
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <Button variant="ghost" onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
          <Button variant="danger" onClick={() => void once(reset)} disabled={busy}>{t("steps.reset")}</Button>
        </div>
      }
    >
      <div style={{ display: "grid", gap: 12 }}>
        <div>
          <p style={{ margin: 0 }}>{t("steps.removes")}</p>
          <ul style={{ margin: "6px 0 0", paddingInlineStart: 20 }}>
            <li>{t("steps.itemApp")}</li>
            <li>{t("steps.itemPhone")}</li>
            <li>{t("steps.itemCodes")}</li>
            <li>{t("steps.itemSignOut")}</li>
          </ul>
        </div>
        {s && s.passkeys > 0 ? (
          <div style={{ display: "grid", gap: 4 }}>
            <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
              <Checkbox checked={passkeys} onCheckedChange={(v) => setPasskeys(v === true)} />
              <span>{t("steps.alsoPasskeys", { n: s.passkeys })}</span>
            </label>
            <p style={{ margin: 0, fontSize: 13, opacity: 0.75 }}>{t("steps.alsoPasskeysHint")}</p>
          </div>
        ) : null}
        <p style={{ margin: 0, fontSize: 13, opacity: 0.75 }}>{t("steps.emailNote", { name })}</p>
      </div>
    </Dialog>
  );
  if (compact) {
    return (
      <>
        {resetDialog}
      </>
    );
  }
  const yes = (on: boolean, label: string) => <Badge tone={on ? "success" : "neutral"}>{label}</Badge>;
  return (
    <Section title={t("steps.title")}>
      <Note msg={msg} />
      {status.error ? <Note msg={{ tone: "danger", text: status.error }} /> : null}
      {s ? (
        <div style={{ display: "grid", gap: 8, fontSize: 14 }}>
          <Row label={t("steps.authenticator")}>{yes(s.authenticator, t(s.authenticator ? "steps.setUp" : "steps.notSetUp"))}</Row>
          {s.phone ? <Row label={t("steps.phone")}>{yes(true, t("steps.setUp"))}</Row> : null}
          <Row label={t("steps.passkeys")}>{yes(s.passkeys > 0, String(s.passkeys))}</Row>
          <Row label={t("steps.recoveryCodes")}>{yes(s.recoveryCodes > 0, s.recoveryCodes > 0 ? t("steps.made", { n: s.recoveryCodes }) : t("steps.notMade"))}</Row>
        </div>
      ) : null}
      {self ? (
        <p style={{ margin: 0, fontSize: 13, opacity: 0.75 }}>{t("steps.self")}</p>
      ) : (
        <>
          <p style={{ margin: 0, fontSize: 13, opacity: 0.75 }}>{t("steps.lost")}</p>
          <div>{resetDialog}</div>
        </>
      )}
    </Section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center" }}>
      <span>{label}</span>
      {children}
    </div>
  );
}
