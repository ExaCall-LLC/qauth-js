import { useReturnFocus } from "./focus.js";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Dialog, FormField } from "@isdlc.ai/ui";
import { TextInput } from "./fields.js";
import { useScreens } from "./context.js";
import { ScreenError } from "./transport.js";
import { answerPasskey, passkeysAvailable } from "./webauthn.js";
import type { MessageKey } from "./i18n.js";
import { useOnce } from "./once.js";

/** The ways qAuth offers, in the order it sends them. Others (a newer qAuth's) are left out. */
const LABELS: Record<string, MessageKey> = {
  passkey: "step.use.passkey", code: "confirm.use.authenticator", sms: "confirm.use.sms", call: "confirm.use.voice",
  whatsapp: "step.use.whatsapp", email: "confirm.use.email", recovery: "step.use.recovery",
};
/** qAuth's refusals of a step, by code; one not listed here shows qAuth's own text. */
const REFUSALS: Record<string, MessageKey> = {
  STEP_CODE_WRONG: "step.err.wrong", STEP_RECOVERY_WRONG: "step.err.recovery", STEP_CODE_EXPIRED: "step.err.expired",
  STEP_TRIES: "step.err.tries", STEP_LOCKED: "step.err.locked", RATE_LIMITED: "step.err.locked",
  STEP_SEND_LIMIT: "step.err.sendLimit", STEP_SEND_FAILED: "step.err.send", STEP_WAY_UNAVAILABLE: "step.err.way",
  BUSY: "step.err.busy",
};

/** Refusals of the passkey way that mean it can't be used from this page: trying again won't help. */
const NOT_HERE = ["ORIGIN_NOT_ALLOWED", "STEP_WAY_UNAVAILABLE"];
/** The same from the browser (no related origins, an address it won't take). Cancel and time-out are NotAllowedError or AbortError. */
const notHere = (e: unknown) =>
  e instanceof ScreenError ? NOT_HERE.includes(e.code) : !passkeysAvailable() || ["SecurityError", "NotSupportedError"].includes((e as Error).name);

/** The sign-in is over: the dialog gives way to the "signed out" window. */
export const ended = (e: unknown) => e instanceof ScreenError && e.code === "SESSION_ENDED";

/** A code is typed at once for these; the others first ask qAuth to send one (or to challenge the passkey). */
const TYPED = ["code", "recovery"];

/** The ways when `e` is qAuth's 403 STEP_NEEDED, else null. */
export function stepWaysOf(e: unknown): string[] | null {
  if (!(e instanceof ScreenError) || e.code !== "STEP_NEEDED") return null;
  const ways = (e.data as { ways?: unknown } | undefined)?.ways;
  return Array.isArray(ways) ? ways.filter((w): w is string => typeof w === "string" && w in LABELS) : [];
}

interface Open {
  ways: string[];
  done: () => void;
  cancel: () => void;
}

/**
 * The inline second step: runs a change; when qAuth answers STEP_NEEDED it asks
 * for the person's second step, in a small dialog that keeps the page, then
 * runs the change again by itself. Resolves to undefined when the person closes
 * it; a dialog closed (or a page left) runs nothing afterwards.
 */
export function useStep(): { through: <T>(run: () => Promise<T>) => Promise<T | undefined>; dialog: ReactNode } {
  const { t, api, locale, onSignInAgain } = useScreens();
  const [open, setOpen] = useState<Open | null>(null);
  const [way, setWay] = useState("");
  const [step, setStep] = useState<{ step?: string; sentTo?: string } | null>(null);
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // the passkey was found not to work from this page or browser: it is no longer offered
  const [noPasskey, setNoPasskey] = useState(false);
  // the request the dialog is for; null once it is closed or the page left, so
  // that an answer arriving later does nothing
  const current = useRef<object | null>(null);
  useEffect(() => () => void (current.current = null), []);
  useReturnFocus(!!open);
  const { once } = useOnce(); // tied to the dialog's opening: one left running does not hold back the next

  const through = useCallback(<T,>(run: () => Promise<T>): Promise<T | undefined> => {
    return run().catch((e) => {
      const ways = stepWaysOf(e);
      if (ways === null) throw e;
      return new Promise<T | undefined>((resolve, reject) => {
        setWay(ways[0] ?? ""), setStep(null), setCode(""), setErr(null), setBusy(false), setNoPasskey(false);
        current.current = {};
        setOpen({ ways, done: () => void run().then(resolve, reject), cancel: () => resolve(undefined) });
      });
    });
  }, []);

  const dir = locale === "ar" ? "rtl" : "ltr";
  // the pop-up is drawn outside the screens' wrapper: its frame gets the direction too (as CodeDialog)
  const frame = useCallback((el: HTMLElement | null) => {
    const d = el?.closest('[role="dialog"]');
    d?.setAttribute("dir", dir);
    d?.setAttribute("lang", locale);
  }, [dir, locale]);

  const close = () => {
    current.current = null;
    open?.cancel();
    setOpen(null);
  };
  const passed = () => {
    current.current = null;
    const o = open;
    setOpen(null);
    o?.done();
  };
  const choose = (w: string) => {
    setWay(w), setStep(null), setCode(""), setErr(null);
  };
  const refusal = (e: unknown) => (e instanceof ScreenError && REFUSALS[e.code] ? t(REFUSALS[e.code]!) : null);
  // asks qAuth to start the way: a code is sent, or (passkey) the browser is asked at once
  const start = () => once(async () => {
    setErr(null), setBusy(true);
    const mine = current.current;
    const closed = () => current.current !== mine;
    try {
      const s = await api.send<{ step?: string; sentTo?: string; options?: unknown }>("POST", "/v1/me/step",
        way === "passkey" ? { way, origin: window.location.origin } : { way });
      if (closed()) return;
      if (way === "passkey") {
        const answer = await answerPasskey(s.options);
        if (closed()) return;
        await api.send("POST", "/v1/me/step/verify", { way, step: s.step, answer });
        if (!closed()) passed();
      } else setStep(s), setCode("");
    } catch (e) {
      if (closed()) return; // a later opening of the dialog is not told about this one
      if (ended(e)) return close(); // the "signed out" window says it
      if (way !== "passkey") setErr(refusal(e) ?? (e instanceof ScreenError ? e.message : t("step.err.send")));
      else if (notHere(e)) {
        setNoPasskey(true), setWay(open?.ways.find((w) => w !== "passkey") ?? ""), setStep(null), setCode("");
      } else setErr(refusal(e) ?? t("step.passkeyFailed"));
    } finally {
      if (!closed()) setBusy(false);
    }
  }, current.current);
  const verify = () => once(async () => {
    setErr(null), setBusy(true);
    const mine = current.current;
    try {
      await api.send("POST", "/v1/me/step/verify", { way, ...(step?.step ? { step: step.step } : {}), code: code.trim() });
      if (current.current === mine) passed();
    } catch (e) {
      if (current.current !== mine) return;
      if (ended(e)) return close();
      const said = refusal(e) ?? (e as Error).message;
      // a texted or spoken code is checked once, right or wrong: ask for a new one
      const spent = way === "sms" || way === "call";
      setErr(spent && e instanceof ScreenError && e.code === "STEP_CODE_WRONG" ? t("step.err.wrongNew") : said);
      setCode("");
      if (spent) setStep(null);
    } finally {
      if (current.current === mine) setBusy(false);
    }
  }, current.current);

  const typed = TYPED.includes(way) || (!!step && way !== "passkey");
  const ways = open?.ways.filter((w) => !(noPasskey && w === "passkey")) ?? [];
  const others = ways.filter((w) => w !== way);
  // nothing left to ask here: a new sign-in is the way on, when the person says so
  const stuck = !!open && ways.length === 0;
  const dialog = (
    <Dialog open={!!open} onOpenChange={(o) => { if (!o) close(); }} title={t("common.confirmTitle")}>
      {open ? (
        <div ref={frame} dir={dir} lang={locale} style={{ display: "grid", gap: 12 }}>
          {err ? <Alert tone="danger">{err}</Alert> : null}
          <p style={{ margin: 0 }}>{t(ways.includes("email") ? "step.whyEmail" : ways.length ? "step.why" : noPasskey ? "step.passkeyNotHere" : "step.stuck")}</p>
          {noPasskey && !stuck ? <Alert tone="info">{t("step.passkeyNotHereOther")}</Alert> : null}
          {stuck && onSignInAgain ? (
            <div><Button type="button" variant="primary" onClick={() => { close(); onSignInAgain(); }}>{t("ended.signIn")}</Button></div>
          ) : null}
          {typed ? (
            <form onSubmit={(e) => { e.preventDefault(); if (code.trim()) void verify(); }} style={{ display: "grid", gap: 12 }}>
              <FormField label={way === "recovery" ? t("step.recovery") : step?.sentTo ? t("confirm.emailCode", { email: step.sentTo }) : t("confirm.fromApp")}>
                <TextInput key={way} autoFocus value={code} onChange={(e) => setCode(e.target.value)} dir="ltr"
                  inputMode={way === "recovery" ? "text" : "numeric"} autoComplete={way === "recovery" ? "off" : "one-time-code"} />
              </FormField>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Button type="submit" variant="primary" disabled={busy || !code.trim()}>{t("common.continue")}</Button>
                {step ? <Button type="button" variant="ghost" onClick={() => void start()} disabled={busy}>{t("confirm.again")}</Button> : null}
              </div>
            </form>
          ) : way ? (
            <div><Button type="button" variant="primary" onClick={() => void start()} disabled={busy}>{t(LABELS[way]!)}</Button></div>
          ) : null}
          {others.map((w) => (
            <div key={w}><Button type="button" variant="ghost" onClick={() => choose(w)} disabled={busy}>{t(LABELS[w]!)}</Button></div>
          ))}
        </div>
      ) : null}
    </Dialog>
  );
  return { through, dialog };
}
