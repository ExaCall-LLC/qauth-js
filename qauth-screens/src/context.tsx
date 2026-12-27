import { useReturnFocus } from "./focus.js";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Dialog } from "@isdlc.ai/ui";
import { createTransport, ScreenError, type Transport } from "./transport.js";
import { dismissEndNotice, useEndNotice } from "./endNotice.js";
import { touchStyle } from "./fields.js";
import { translator, type Locale, type MessageKey, type T } from "./i18n.js";

interface Ctx {
  api: Transport;
  t: T;
  locale: Locale;
  onSignInAgain?: () => void;
  /** Which app's sessions these screens are of (the person's own sign-out is told to watchers of the same). */
  scope: string;
  /** The same calls without opening the "signed out" window: for a watcher that says it itself. */
  quiet: Transport;
}
const C = createContext<Ctx | null>(null);

export interface QAuthScreensProps {
  /** Where your backend mounted qauthProxy. Default "/qauth". */
  basePath?: string;
  locale?: Locale;
  /** Your own wording for any text. */
  messages?: Partial<Record<MessageKey, string>>;
  /** For tests or custom transports. */
  transport?: Transport;
  /**
   * Sends the person to sign in again (your app's sign-in). When a call
   * answers 401 SESSION_ENDED or UNAUTHORIZED (the sign-in is over, or the
   * token is no longer valid) the screens say so and offer this; so they do
   * where a second step can't be asked on the page. Called only when the
   * person presses the button.
   */
  onSignInAgain?: () => void;
  /**
   * The "You were signed out" window. Default true; false when your app says
   * it in a window of its own: then pass `onEnded` and show it there, or the
   * person is told nothing (the screens' dialogs just close).
   */
  endedNotice?: boolean;
  /**
   * A call said the sign-in is over (401). With `endedNotice={false}` your app
   * shows its own notice now, with a way to sign in. May be called more than once.
   * Answer (or resolve) false when you find the sign-in is still there: the
   * call then shows its own error, and nothing is closed or said.
   */
  onEnded?: () => void | boolean | Promise<void | boolean>;
  /**
   * Apps that share one address (origin): a name for this one, so that a
   * sign-out here is not said as the person's own by another's window.
   * Default: `basePath`.
   */
  signOutScope?: string;
  children: ReactNode;
}

/** Wrap the screens once; they talk to your backend's proxy. */
export function QAuthScreens({ basePath = "/qauth", locale = "en", messages, transport, onSignInAgain, endedNotice = true, onEnded, signOutScope, children }: QAuthScreensProps) {
  // the callback by reference: a new arrow on each render never rebuilds the transport (or reloads the screens)
  const signIn = useRef(onSignInAgain);
  signIn.current = onSignInAgain;
  const hasSignIn = !!onSignInAgain;
  const [ended, setEnded] = useState(false);
  const told = useRef(onEnded);
  told.current = onEnded;
  const { mine } = useEndNotice(ended && endedNotice, 1, () => setEnded(false)); // setEnded never changes
  useReturnFocus(mine);
  useEffect(touchStyle, []);
  const value = useMemo(() => {
    const t = translator(locale, messages);
    const raw = transport ?? createTransport(basePath, undefined, locale);
    return { api: plainAnswers(raw, t, async () => {
      if ((await told.current?.()) === false) return false;
      setEnded(true);
    }), quiet: plainAnswers(raw, t, () => undefined), t, locale, scope: signOutScope ?? basePath, onSignInAgain: hasSignIn ? () => signIn.current?.() : undefined };
  }, [basePath, locale, messages, transport, hasSignIn, signOutScope]);
  return (
    <C.Provider value={value}>
      <div dir={locale === "ar" ? "rtl" : "ltr"} lang={locale}>
        {children}
        <Dialog open={mine} onOpenChange={(o) => { if (!o) dismissEndNotice(); }} title={value.t("ended.title")}
          footer={value.onSignInAgain ? <Button variant="primary" onClick={() => { dismissEndNotice(); value.onSignInAgain?.(); }}>{value.t("ended.signIn")}</Button> : null}>
          <p style={{ margin: 0 }}>{value.t("ended.body")}</p>
        </Dialog>
      </div>
    </C.Provider>
  );
}

export function useScreens(): Ctx {
  const c = useContext(C);
  if (!c) throw new Error("Wrap these screens in <QAuthScreens>.");
  return c;
}

/**
 * qAuth's two plain answers, said in the screens' own words on every screen:
 * an ended sign-in (401 SESSION_ENDED, or 401 UNAUTHORIZED for a token that is
 * no longer valid: `onEnded` opens the "sign in again" offer; other 401 codes
 * are answers of their own) and 403 TOKEN_NEEDS_CLIENT (a security change with a token
 * that names no client). qAuth asks for nothing else before an action.
 */
export function plainAnswers(api: Transport, t: T, onEnded: () => unknown): Transport {
  const plain = async (e: unknown): Promise<never> => {
    if (e instanceof ScreenError && e.status === 401 && (e.code === "SESSION_ENDED" || e.code === "UNAUTHORIZED")) {
      // a host that can't tell (it threw) leaves it ended
      if ((await Promise.resolve(onEnded()).catch(() => true)) === false) throw e;
      throw new ScreenError(e.status, "SESSION_ENDED", t("ended.body"), e.data); // one code for the dialogs to close on
    }
    if (e instanceof ScreenError && e.code === "TOKEN_NEEDS_CLIENT") throw new ScreenError(e.status, e.code, t("needsClient.body"), e.data);
    throw e;
  };
  return {
    get: <R,>(path: string) => api.get<R>(path).catch(plain),
    ...(api.getWithMeta ? { getWithMeta: <R,>(path: string) => api.getWithMeta!<R>(path).catch(plain) } : {}),
    send: <R,>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown) => api.send<R>(method, path, body).catch(plain),
    ...(api.stream ? { stream: api.stream.bind(api) } : {}),
  };
}
