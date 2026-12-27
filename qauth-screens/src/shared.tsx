import { useReturnFocus } from "./focus.js";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Card, Dialog, FormField } from "@isdlc.ai/ui";
import { TextInput } from "./fields.js";
import { useScreens } from "./context.js";
import { useReload } from "./reload.js";
import { ScreenError } from "./transport.js";
import { ended, useStep } from "./StepCheck.js";
import { useOnce } from "./once.js";

export type Msg = { tone: "success" | "danger"; text: string } | null;

/** Loads a value from the proxy; reload() fetches it again. */
export function useLoad<T>(path: string | null): { data: T | undefined; meta: Record<string, unknown> | undefined; error: string | null; status: number | null; loading: boolean; reload: () => Promise<void> } {
  const { api } = useScreens();
  const [data, setData] = useState<T>();
  const [meta, setMeta] = useState<Record<string, unknown>>();
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<number | null>(null); // the refusal's HTTP status, when there is one
  const [loading, setLoading] = useState(true);
  const { n, reload, settled } = useReload(path);
  useEffect(() => {
    if (!path) return settled(); // nothing to read: no reload waits for it
    let live = true;
    setLoading(true);
    (api.getWithMeta ? api.getWithMeta<T>(path) : api.get<T>(path).then((d) => ({ data: d, meta: undefined }))).then(
      (r) => live && (setData(r.data), setMeta(r.meta), setError(null), setStatus(null), setLoading(false), settled()),
      (e: Error) => live && (setError(e.message), setStatus(e instanceof ScreenError ? e.status : null), setLoading(false), settled()),
    );
    return () => {
      live = false;
    };
  }, [api, path, n]);
  return { data, meta, error, status, loading, reload };
}

/**
 * A list answered 401 while the sign-in is still there (the app's `onEnded`
 * said so) is read once more. Answers whether the sign-in is over.
 */
export function useReadAgain(list: { status: number | null; error: string | null; reload: () => Promise<void> }): boolean {
  const { t } = useScreens();
  const over = list.status === 401 && list.error === t("ended.body");
  const tried = useRef(false);
  useEffect(() => {
    if (!list.error) tried.current = false;
    else if (list.status === 401 && !over && !tried.current) {
      tried.current = true;
      void list.reload();
    }
  }, [list.status, list.error, over, list.reload]);
  return over;
}

export function Section({ title, hint, children }: { title: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      {/* marked: a removed row's focus goes to its section's heading (focus.ts) */}
      <div data-qauth-section="" style={{ display: "grid", gap: 12 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 16 }}>{title}</h3>
          {hint ? <p style={{ margin: "4px 0 0", fontSize: 13, opacity: 0.75 }}>{hint}</p> : null}
        </div>
        {children}
      </div>
    </Card>
  );
}

export function Note({ msg }: { msg: Msg }) {
  return msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null;
}

/**
 * What qAuth asks before the first new second step after an admin reset
 * (403 EMAIL_CHECK_NEEDED): a code emailed to this (masked) verified email.
 * qAuth asks for nothing else before an action: your app decides, with
 * `codes.send` / `codes.check` (see <CodeDialog>).
 */
export interface ConfirmNeeds {
  /** The masked verified email the code goes to. */
  emailCheck?: string;
  /** @deprecated qAuth no longer asks for a password, code or passkey; ignored. */
  email?: string;
  /** @deprecated ignored. */
  password?: boolean;
  /** @deprecated ignored. */
  code?: boolean;
  /** @deprecated ignored. */
  passkey?: boolean;
  /** @deprecated ignored. */
  phone?: string;
}
/** What a repeated call carries: only the emailed code (qAuth reads no other proof). */
export type Proof = { emailCode?: string };

/**
 * What qAuth may ask for around a change to how the person signs in: a second
 * step (STEP_NEEDED, useStep) and the email check after an admin reset of
 * second steps (EMAIL_CHECK_NEEDED). Either way the change then runs again.
 */
export function useConfirm(): { confirm: <T>(run: (p?: Proof) => Promise<T>, title?: string) => Promise<T | undefined>; dialog: ReactNode } {
  const email = useEmailCheck();
  const step = useStep();
  const confirm = useCallback(<T,>(run: (p?: Proof) => Promise<T>, title?: string): Promise<T | undefined> =>
    step.through(() => email.confirm(run, title)), [step.through, email.confirm]);
  return { confirm, dialog: <>{step.dialog}{email.dialog}</> };
}

/**
 * The email check: runs a change; only when qAuth answers
 * EMAIL_CHECK_NEEDED (the first new second step after an admin reset of
 * second steps) it asks for the code emailed to the person, in a small dialog
 * that keeps the page, then runs the change again with `emailCode`.
 */
function useEmailCheck(): { confirm: <T>(run: (p?: Proof) => Promise<T>, title?: string) => Promise<T | undefined>; dialog: ReactNode } {
  const { t, api } = useScreens();
  const [state, setState] = useState<{ emailCheck: string; title?: string; run: (p: Proof) => Promise<void>; cancel: () => void } | null>(null);
  useReturnFocus(!!state);
  const [emailCode, setEmailCode] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [waived, setWaived] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // each opening of the dialog: a send left running does not hold back the next one's, nor speak in it
  const opened = useRef(0);
  const check = useOnce();
  const mail = useOnce();
  const confirm = useCallback(<T,>(run: (p?: Proof) => Promise<T>, title?: string): Promise<T | undefined> => {
    return run().catch((e) => {
      const to = emailCheckOf(e);
      if (to === null) throw e;
      return new Promise<T | undefined>((resolve, reject) => {
        setEmailCode(""), setSentTo(""), setWaived(false), setErr(null), setBusy(false);
        const mine = ++opened.current;
        // closed by the person, or another one opened since: this one writes nothing on the screen
        const gone = () => opened.current !== mine;
        setState({
          emailCheck: to,
          title,
          cancel: () => resolve(undefined),
          run: async (p: Proof) => {
            try {
              const out = await run(p);
              if (!gone()) setState(null);
              resolve(out);
            } catch (e2) {
              // no dialog left to say it in: the caller is told (it is not a cancellation)
              if (gone()) return reject(e2);
              if (ended(e2)) return setState(null), resolve(undefined); // the "signed out" window says it
              const again = emailCheckOf(e2);
              if (again !== null) {
                setState((st) => (st ? { ...st, emailCheck: again } : st));
                setErr((e2 as Error).message);
                return;
              }
              if (!(e2 instanceof ScreenError)) {
                setState(null);
                reject(e2);
                return;
              }
              setErr((e2 as Error).message);
            }
          },
        });
      });
    });
  }, []);
  const go = (p: Proof) => {
    const mine = opened.current;
    return check.once(async () => {
      if (!state) return;
      setErr(null);
      setBusy(true);
      try {
        await state.run(p);
      } finally {
        if (opened.current === mine) setBusy(false);
      }
    }, mine);
  };
  const sendEmail = () => {
    const mine = opened.current;
    return mail.once(async () => {
      setErr(null);
      setBusy(true);
      try {
        const r = await api.send<{ codeSentTo?: string; waived?: boolean }>("POST", "/v1/me/confirm/email");
        if (opened.current !== mine) return;
        if (r.waived) setWaived(true);
        else setSentTo(r.codeSentTo ?? "");
      } catch (e) {
        if (opened.current === mine) ended(e) ? setState(null) : setErr((e as Error).message);
      } finally {
        if (opened.current === mine) setBusy(false);
      }
    }, mine);
  };
  // waived: nothing to type, Continue repeats the call; else Continue needs the code
  const ready = waived || (!!sentTo && !!emailCode);
  const dialog = (
    <Dialog open={!!state} onOpenChange={(o) => {
      if (o || !state) return;
      // closed while the change runs: the caller still waits for its answer (a lock it holds stays held)
      if (!check.isRunning(opened.current)) state.cancel();
      opened.current++;
      setState(null);
    }} title={state?.title ?? t("common.confirmTitle")}
      footer={sentTo || waived ? <Button variant="primary" onClick={() => void go({ emailCode: emailCode || undefined })} disabled={busy || !ready}>{t("common.continue")}</Button> : null}>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {state ? (
        <div style={{ display: "grid", gap: 12 }}>
          <p style={{ margin: 0 }}>{t("confirm.emailWhy")}</p>
          {sentTo ? (
            <>
              <FormField label={t("confirm.emailCode", { email: sentTo })}>
                <TextInput value={emailCode} onChange={(e) => setEmailCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" dir="ltr" />
              </FormField>
              <div><Button variant="ghost" onClick={() => void sendEmail()} disabled={busy}>{t("confirm.again")}</Button></div>
            </>
          ) : waived ? null : (
            <div><Button onClick={() => void sendEmail()} disabled={busy}>{t("confirm.sendEmail", { email: state.emailCheck })}</Button></div>
          )}
        </div>
      ) : null}
    </Dialog>
  );
  return { confirm, dialog };
}

/** The masked email when `e` is qAuth's 403 EMAIL_CHECK_NEEDED (the first new second step after an admin reset), else null. */
export function emailCheckOf(e: unknown): string | null {
  if (!(e instanceof ScreenError) || e.code !== "EMAIL_CHECK_NEEDED") return null;
  const d = e.data as { emailCheck?: unknown } | undefined;
  return typeof d?.emailCheck === "string" ? d.emailCheck : "";
}
