import { useReturnFocus } from "./focus.js";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Dialog, FormField, Select } from "@isdlc.ai/ui";
import { TextInput } from "./fields.js";
import { useScreens } from "./context.js";
import type { useOnce } from "./once.js";
import { ScreenError } from "./transport.js";
import { errorWordsKey } from "./orgKeysRules.js";
import { addsAccess, canEditEnd, canSaveEdit, dayOf, editBody, endChange, listDiff, removesAccess, type EditDraft, type EditableKeyLike, type EndChoice } from "./keyEditRules.js";

// Edit, switch off and switch on an API key or a personal token (EXA-1083).
// One dialog for both: the list says where to send the change, and what
// the key may be given (its permission picker). The server decides; the
// rules (keyEditRules.ts) only keep the screen from offering what it refuses.

/**
 * A failed call in the person's language: qAuth's own sentence is English, so
 * in Arabic (and for a sign-in that is too old, in both) the screens' own
 * words say it; in English a specific sentence from qAuth stays.
 */
export function useWords(): (e: unknown) => string {
  const { t, locale } = useScreens();
  return (e) => {
    const err = e instanceof ScreenError ? e : null;
    const key = errorWordsKey(err?.status, err?.code);
    if (key && (locale === "ar" || key === "ended.body" || key === "needsClient.body" || key === "okeys.err.signedOut" || key === "kedit.err.expired" || !err?.message)) return t(key);
    return err ? err.message : t("okeys.err.other");
  };
}

/** A key or token as the lists give it (the parts these dialogs use). */
export interface EditTarget extends EditableKeyLike {
  id: string;
  prefix: string;
}

/** The list's lock: it outlives a dialog closed mid-change, so the same change is not sent from the next one. */
type Lock = Pick<ReturnType<typeof useOnce>, "busy" | "once">;

/** False once the dialog is gone: a late answer must not close the one opened since. */
function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  return alive;
}

const box = { borderRadius: 8, padding: "9px 12px", fontSize: 13 } as const;

export function EditKeyDialog({
  k,
  url,
  picker,
  label,
  allowNone = false,
  onClose,
  onDone,
  lock: { busy, once },
}: {
  k: EditTarget;
  /** Where the change goes (PATCH): the key's or token's own path. */
  url: string;
  /** The permission picker: what the person may put in (never shown for a key with none to give). */
  picker: (value: string[], onChange: (v: string[]) => void) => ReactNode;
  /** A permission id as a name for the summary ("" = not listed, left out). */
  label: (id: string) => string;
  /** Offer "Never ends" (a personal token may; a key made from an app always ends). */
  allowNone?: boolean;
  onClose: () => void;
  onDone: () => unknown;
  lock: Lock;
}) {
  const { t, api, locale } = useScreens();
  useReturnFocus(true); // shown only while open
  const words = useWords();
  const was = k.permissions ?? [];
  const [name, setName] = useState(k.name);
  const [perms, setPerms] = useState<string[]>(was);
  const [mode, setMode] = useState<EndChoice["mode"]>("keep");
  const [date, setDate] = useState(dayOf(k.expiresAt));
  const [err, setErr] = useState<string | null>(null);
  const alive = useAlive();
  const end: EndChoice = mode === "date" ? { mode, date } : { mode };
  const draft: EditDraft = { name, permissions: perms, end };
  const body = editBody(k, draft);
  const adds = addsAccess(k, draft);
  const removes = removesAccess(k, draft);
  const diff = listDiff(was, perms);
  const addedNames = diff.added.map(label).filter(Boolean).join(", ");
  const removedNames = diff.removed.map(label).filter(Boolean).join(", ");
  const change = endChange(k.expiresAt, end);
  const editEnd = canEditEnd(k);
  const shown = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(locale === "ar" ? "ar" : undefined) : "");
  const emptied = was.length > 0 && perms.length === 0;
  const save = async () => {
    if (!body) return;
    setErr(null);
    try {
      const out = await api.send("PATCH", url, body);
      if (out !== undefined) {
        await onDone();
        if (alive.current) onClose();
      }
    } catch (e) {
      setErr(words(e));
    }
  };
  const endOptions = [
    { value: "keep", label: k.expiresAt ? t("kedit.end.keep", { date: shown(k.expiresAt) }) : t("kedit.end.keepNever") },
    { value: "date", label: t("kedit.end.date") },
    ...(allowNone && k.expiresAt ? [{ value: "none", label: t("kedit.end.none") }] : []),
  ];
  return (
    <>
      <Dialog
        open
        onOpenChange={(o) => (o ? null : onClose())}
        title={t("kedit.title", { name: k.name })}
        description={t("kedit.secret", { prefix: k.prefix })}
        footer={
          <span style={{ display: "inline-flex", gap: 8 }}>
            <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
            <Button variant="primary" onClick={() => void once(save)} disabled={!canSaveEdit(k, draft, busy)}>{t("kedit.save")}</Button>
          </span>
        }
      >
        <div style={{ display: "grid", gap: 14 }}>
          {err ? <Alert tone="danger">{err}</Alert> : null}
          {k.disabledAt ? <Alert tone="info">{t("kedit.disabledNote")}</Alert> : null}
          <FormField label={t("common.name")} required>
            <TextInput value={name} onChange={(e) => setName(e.target.value)} />
          </FormField>
          <FormField label={t("kedit.ends")} hint={editEnd ? undefined : t("kedit.endOver")}>
            <div style={{ display: "grid", gap: 4 }}>
            {editEnd ? (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <div style={{ minWidth: 190 }}>
                  <Select value={mode} onValueChange={(v) => setMode(v as EndChoice["mode"])} options={endOptions} aria-label={t("kedit.ends")} />
                </div>
                {mode === "date" ? <TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label={t("kedit.endDay")} /> : null}
              </div>
            ) : (
              <span style={{ fontSize: 13 }}>{shown(k.expiresAt)}</span>
            )}
            {change === "invalid" ? <span role="alert" style={{ fontSize: 12, color: "var(--exa-color-danger, #B42318)" }}>{t("kedit.endPast")}</span> : null}
            </div>
          </FormField>
          {was.length || perms.length ? <FormField label={t("kedit.perms")}><div>{picker(perms, setPerms)}</div></FormField> : null}
          {adds ? (
            <div role="status" style={{ ...box, background: "#FFFAEB", border: "1px solid #FEDF89", color: "#7A2E0E" }}>
              <b style={{ display: "block", marginBottom: 2 }}>{t("kedit.addsTitle")}</b>
              {addedNames ? <div>{t("kedit.adds", { items: addedNames })}</div> : null}
              {change === "later" ? <div>{t("kedit.addsLater")}</div> : null}
              {change === "never" ? <div>{t("kedit.addsNever")}</div> : null}
            </div>
          ) : null}
          {removes ? (
            <div role="status" style={{ ...box, background: "#ECFDF3", border: "1px solid #ABEFC6", color: "#05603A" }}>
              <b style={{ display: "block", marginBottom: 2 }}>{t("kedit.removesTitle")}</b>
              {removedNames ? <div>{t("kedit.removes", { items: removedNames })}</div> : null}
              {change === "earlier" ? <div>{t("kedit.removesEarlier")}</div> : null}
              <div style={{ marginTop: 4 }}>{t("kedit.removesTail")}</div>
            </div>
          ) : null}
          {emptied ? <Alert tone="info">{t("kedit.keepOne")}</Alert> : null}
        </div>
      </Dialog>
    </>
  );
}

/** The On/off question for one key or token: says what happens, and asks once. `act` makes the call. */
export function SwitchKeyDialog({ k, disable, act, onClose, onDone, lock: { busy, once } }: { k: EditTarget; disable: boolean; act: () => Promise<unknown>; onClose: () => void; onDone: () => unknown; lock: Lock }) {
  const { t } = useScreens();
  useReturnFocus(true); // shown only while open
  const words = useWords();
  const [err, setErr] = useState<string | null>(null);
  const alive = useAlive();
  const go = async () => {
    setErr(null);
    try {
      await act();
      await onDone();
      if (alive.current) onClose();
    } catch (e) {
      setErr(words(e));
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? null : onClose())}
      title={t(disable ? "kedit.offTitle" : "kedit.onTitle", { name: k.name })}
      description={t(disable ? "kedit.offBody" : "kedit.onBody")}
      footer={
        <span style={{ display: "inline-flex", gap: 8 }}>
          <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="primary" onClick={() => void once(go)} disabled={busy}>{t(disable ? "kedit.off" : "kedit.on")}</Button>
        </span>
      }
    >
      {!disable && k.pausedAt ? <Alert tone="warning">{t("kedit.onPaused")}</Alert> : null}
      {err ? <Alert tone="danger">{err}</Alert> : null}
    </Dialog>
  );
}
