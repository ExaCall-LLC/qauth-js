import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Button, FormField } from "@isdlc.ai/ui";
import { TextInput } from "./fields.js";
import { useScreens } from "./context.js";
import { Section } from "./shared.js";
import { ScreenError } from "./transport.js";
import { MIN_CODE_DIGITS, codeDigits, outcomeOf, type CodeAttempt, type CodeResult } from "./codeStepRules.js";
import { useOnce } from "./once.js";

export type { CodeAttempt, CodeResult } from "./codeStepRules.js";

interface Sent {
  id: string;
  via: "email" | "phone";
  to: string;
  expiresAt: string;
}
interface Live extends Sent {
  /** How many minutes it works, as of when it was sent. */
  minutes: number;
}

export interface CodeStepProps {
  /**
   * What the code is for, 1 to 64 characters on one line, e.g. "Transfer 500 SAR". The person sees it in the
   * message they get and in their activity log, so write it for them.
   */
  purpose: string;
  /** Where the code goes: the person's verified email (default) or confirmed phone. */
  via?: "email" | "phone";
  /**
   * How many digits the code has. Default 6 (a code qAuth sends by email). A code by phone is made by your code
   * provider: pass its length (SaudiOTP's default application: 4).
   */
  length?: number;
  /** The wait before "Send again", in seconds. Default 30, the platform's own default; qAuth enforces its real setting. */
  resendAfter?: number;
  /** Heading. Default "Confirm with a code". */
  title?: ReactNode;
  /** What is being confirmed, e.g. "500 SAR to Hesham". Default: the purpose. */
  summary?: ReactNode;
  /**
   * Your app's answer to what the person typed. Send `{ id, code }` to YOUR backend, in the same request that
   * does the action; it calls qAuth's check with the person's token and YOUR purpose (never the one from the
   * browser), does the action only when valid, and answers with qAuth's check answer. The window shows what that
   * means (wrong code with the tries left, expired, too many tries) and sends a new code when this one is over.
   * Throw to say the call itself failed (a 429 with `retryAfter` is shown as "wait a moment").
   */
  onCode: (attempt: CodeAttempt) => Promise<CodeResult>;
  /** Called once, when your backend answered valid (the action is done): close the window, show the result. */
  onConfirmed: () => void;
  onCancel?: () => void;
}

const MINUTE = 60_000;

/** What CodeStep and CodeDialog share; `bare` leaves out the card (the dialog is the frame), `onChecking` says while the app's backend is checking. */
export interface CodeBodyProps extends Omit<CodeStepProps, "title" | "summary"> {
  bare?: boolean;
  title?: ReactNode;
  summary?: ReactNode;
  onChecking?: (checking: boolean) => void;
}

/**
 * "Confirm with a code": the window an app wraps around any action it chose to confirm. It never decides
 * whether a code is needed (that is the app's own setting; render it only for an action that needs one). It
 * sends the code to the signed-in person (through your backend's qauthProxy), takes the code (typed or pasted,
 * Arabic digits too), offers "Send again" after the wait, and says plainly what went wrong. English and Arabic.
 */
export function CodeStep(props: CodeStepProps) {
  return <CodeBody {...props} />;
}

export function CodeBody({ purpose, via = "email", length = 6, resendAfter = 30, title, summary, onCode, onConfirmed, onCancel, bare, onChecking }: CodeBodyProps) {
  const { t, api, locale } = useScreens();
  const checking = useRef(onChecking);
  checking.current = onChecking;
  const [sent, setSent] = useState<Live | null>(null);
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false); // this code can't be used any more: only a new one
  const [done, setDone] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [waitUntil, setWaitUntil] = useState(0);
  const started = useRef(false);
  const inflight = useRef(false);
  const alive = useRef(true);
  const send = useRef<(() => Promise<void>) | null>(null);
  const confirmed = useRef(onConfirmed);
  confirmed.current = onConfirmed;
  const digits = Math.min(12, Math.max(MIN_CODE_DIGITS, Math.floor(length) || 6));

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // the clock runs while a code is out, and while a send is refused for a while
  const waiting = waitUntil > now;
  useEffect(() => {
    if (done || (!sent && !waiting)) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [sent, done, waiting]);
  // one reading of the clock for both: two readings (or an older `now`) show "31 s" for a 30 s wait
  const holdSending = useCallback((ms: number) => {
    const from = Date.now();
    setNow(from), setWaitUntil(from + ms);
  }, []);
  // the "wait N s" alert of a refused send goes when the wait does: the button is back
  const waitAlert = useRef<string | null>(null);
  useEffect(() => {
    const said = waitAlert.current;
    if (waiting || !said) return;
    waitAlert.current = null;
    setErr((e) => (e === said ? null : e));
  }, [waiting]);

  const problem = useCallback(
    (e: unknown, sending: boolean): string => {
      const x = e as Partial<ScreenError> & { status?: number; retryAfter?: number };
      if (x?.status === 429) {
        const s = Number.isFinite(x.retryAfter) && (x.retryAfter as number) > 0 ? Math.ceil(x.retryAfter as number) : 0;
        const said = s ? t("codeStep.slowIn", { s }) : t("codeStep.slow");
        if (s && sending) holdSending(s * 1000), (waitAlert.current = said); // the wait before sending again; a check too soon only asks to try once more
        return said;
      }
      if (sending && x?.status === 422 && (x.data as { reason?: string } | undefined)?.reason === "no_way") return t(via === "phone" ? "codeStep.noWayPhone" : "codeStep.noWayEmail");
      return t(sending ? "codeStep.sendFailed" : "codeStep.checkFailed");
    },
    [t, via, holdSending],
  );

  const { once } = useOnce();
  const sendCode = useCallback(() => once(async () => {
    setErr(null), setBusy(true), setText("");
    waitAlert.current = null;
    try {
      const r = await api.send<Sent>("POST", "/v1/codes", { purpose, via, lang: locale });
      if (!alive.current) return;
      setSent({ ...r, minutes: Math.max(1, Math.round((Date.parse(r.expiresAt) - Date.now()) / MINUTE)) }), setOver(false), holdSending(Math.max(0, resendAfter) * 1000);
    } catch (e) {
      if (alive.current) setErr(problem(e, true));
    } finally {
      if (alive.current) setBusy(false);
    }
  }), [api, purpose, via, locale, resendAfter, problem, holdSending, once]);
  send.current = sendCode;

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void send.current?.();
  }, []);

  const submit = async (raw: string) => {
    const code = codeDigits(raw, digits);
    if (!sent || busy || inflight.current || done || over || code.length < MIN_CODE_DIGITS) return;
    inflight.current = true;
    checking.current?.(true);
    setErr(null), setBusy(true);
    try {
      const o = outcomeOf(await onCode({ id: sent.id, code, purpose }));
      if (o.kind === "confirmed") {
        // the action is done: the app hears of it even when the window went away meanwhile
        if (alive.current) setDone(true);
        confirmed.current();
        return;
      }
      if (!alive.current) return;
      setText("");
      if (o.kind === "retry") {
        setErr(o.tries === undefined ? t("codeStep.checkFailed") : t(`codeStep.tries.${new Intl.PluralRules(locale === "ar" ? "ar" : "en").select(o.tries)}` as never, { n: o.tries }));
      } else {
        setOver(true);
        setErr(t(`codeStep.${o.message}` as never));
      }
    } catch (e) {
      if (alive.current) setErr(problem(e, false));
    } finally {
      inflight.current = false;
      checking.current?.(false);
      if (alive.current) setBusy(false);
    }
  };

  const expired = !!sent && !done && now >= Date.parse(sent.expiresAt);
  const dead = over || expired;
  const left = Math.max(0, Math.ceil((waitUntil - now) / 1000));
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!busy && sent && !dead && !done) input.current?.focus(); // back in the box after a wrong code
  }, [busy, sent, dead, done]);

  const content = (
    <>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {done ? (
        <Alert tone="success">{t("codeStep.done")}</Alert>
      ) : sent ? (
        <form
          style={{ display: "grid", gap: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            void submit(text);
          }}
        >
          <p style={{ margin: 0 }} role="status" aria-live="polite">
            {t("codeStep.sent", { to: sent.to })} {t("codeStep.expires", { m: sent.minutes })}
          </p>
          {expired && !over ? <Alert tone="info">{t("codeStep.expired")}</Alert> : null}
          {dead ? null : (
            <FormField label={t("codeStep.code")}>
              <TextInput
                value={text}
                onChange={(e) => {
                  const v = codeDigits(e.target.value, digits);
                  setText(v);
                  if (v.length === digits) void submit(v);
                }}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={digits * 2}
                dir="ltr"
                ref={input}
                readOnly={busy}
              />
            </FormField>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {dead ? (
              <Button type="button" variant="primary" onClick={() => void sendCode()} disabled={busy || left > 0}>
                {left > 0 ? t("codeStep.againIn", { s: left }) : t("codeStep.newCode")}
              </Button>
            ) : (
              <>
                <Button type="submit" variant="primary" disabled={busy || codeDigits(text, digits).length < MIN_CODE_DIGITS}>
                  {t("codeStep.confirm")}
                </Button>
                <Button type="button" variant="ghost" onClick={() => void sendCode()} disabled={busy || left > 0}>
                  {left > 0 ? t("codeStep.againIn", { s: left }) : t("codeStep.again")}
                </Button>
              </>
            )}
            {onCancel ? (
              <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
                {t("common.cancel")}
              </Button>
            ) : null}
          </div>
        </form>
      ) : busy ? (
        <p style={{ margin: 0 }} role="status">
          {t("codeStep.sending")}
        </p>
      ) : (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button variant="primary" onClick={() => void sendCode()} disabled={left > 0}>
            {left > 0 ? t("codeStep.againIn", { s: left }) : t("codeStep.newCode")}
          </Button>
          {onCancel ? (
            <Button variant="ghost" onClick={onCancel}>
              {t("common.cancel")}
            </Button>
          ) : null}
        </div>
      )}
    </>
  );
  if (bare) return <div style={{ display: "grid", gap: 12 }}>{content}</div>;
  return (
    <Section title={title ?? t("codeStep.title")} hint={summary ?? t("codeStep.for", { purpose })}>
      {content}
    </Section>
  );
}
