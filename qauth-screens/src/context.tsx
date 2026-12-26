import { useReturnFocus } from "./focus.js";
import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Dialog } from "@isdlc.ai/ui";
import { createTransport, ScreenError, type Transport } from "./transport.js";
import { translator, type Locale, type MessageKey, type T } from "./i18n.js";

interface Ctx {
  api: Transport;
  t: T;
  locale: Locale;
  onSignInAgain?: () => void;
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
   * answers 401 SESSION_ENDED (the token's sign-in is over) the screens say
   * so and offer this. qAuth asks for no new sign-in before a change.
   */
  onSignInAgain?: () => void;
  children: ReactNode;
}

/** Wrap the screens once; they talk to your backend's proxy. */
export function QAuthScreens({ basePath = "/qauth", locale = "en", messages, transport, onSignInAgain, children }: QAuthScreensProps) {
  // the callback by reference: a new arrow on each render never rebuilds the transport (or reloads the screens)
  const signIn = useRef(onSignInAgain);
  signIn.current = onSignInAgain;
  const hasSignIn = !!onSignInAgain;
  const [ended, setEnded] = useState(false);
  useReturnFocus(ended);
  const value = useMemo(() => {
    const t = translator(locale, messages);
    return { api: plainAnswers(transport ?? createTransport(basePath, undefined, locale), t, () => setEnded(true)), t, locale, onSignInAgain: hasSignIn ? () => signIn.current?.() : undefined };
  }, [basePath, locale, messages, transport, hasSignIn]);
  return (
    <C.Provider value={value}>
      <div dir={locale === "ar" ? "rtl" : "ltr"} lang={locale}>
        {children}
        <Dialog open={ended} onOpenChange={(o) => { if (!o) setEnded(false); }} title={value.t("ended.title")}
          footer={value.onSignInAgain ? <Button variant="primary" onClick={() => { setEnded(false); value.onSignInAgain?.(); }}>{value.t("ended.signIn")}</Button> : null}>
          <p style={{ margin: 0 }}>{value.t("ended.body")}</p>
        </Dialog>
      </div>
    </C.Provider>
  );
}

export function useScreens(): Ctx {
  const c = useContext(C);
  if (!c) throw new Error("Wrap qAuth screens in <QAuthScreens>.");
  return c;
}

/**
 * qAuth's two plain answers, said in the screens' own words on every screen:
 * 401 SESSION_ENDED (the token's sign-in is over: `onEnded` opens the "sign in
 * again" offer) and 403 TOKEN_NEEDS_CLIENT (a security change with a token
 * that names no client). qAuth asks for nothing else before an action.
 */
export function plainAnswers(api: Transport, t: T, onEnded: () => void): Transport {
  const plain = (e: unknown): never => {
    if (e instanceof ScreenError && e.code === "SESSION_ENDED") {
      onEnded();
      throw new ScreenError(e.status, e.code, t("ended.body"), e.data);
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
