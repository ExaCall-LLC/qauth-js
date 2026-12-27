import { useState } from "react";
import { Alert, Button } from "@isdlc.ai/ui";
import { useScreens } from "./context.js";
import { Note, Section, useLoad, type Msg } from "./shared.js";
import { useOnce } from "./once.js";

interface Mine {
  id: string;
  orgName: string;
  status: string;
  startedBy: string;
  canAccept: boolean;
}

/**
 * My account's pending item (EXA-1100): admin handovers that name the
 * signed-in person. An account that exists is not added to the organization
 * until it accepts here (or from the emailed link). Nothing renders when none
 * names the person.
 */
export function MyHandovers() {
  const { t, api } = useScreens();
  const list = useLoad<Mine[]>("/v1/me/handovers");
  const [msg, setMsg] = useState<Msg>(null);
  const { busy, once } = useOnce();
  const answer = async (id: string, what: "accept" | "decline") => {
    setMsg(null);
    try {
      await api.send("POST", `/v1/me/handovers/${encodeURIComponent(id)}/${what}`, {});
      setMsg({ tone: "success", text: t(what === "accept" ? "ho.accepted" : "ho.declined") });
      await list.reload();
    } catch (e) {
      setMsg({ tone: "danger", text: (e as Error).message });
    }
  };
  const items = list.data ?? [];
  if (list.error && !items.length) return null; // an old server without it: nothing to show
  if (!items.length && !msg) return null;
  return (
    <Section title={t("ho.mineTitle")} hint={t("ho.mineHint")}>
      <Note msg={msg} />
      {items.map((h) => (
        <Alert key={h.id} tone="info">
          <span style={{ display: "inline-flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <span>{t(h.canAccept ? "ho.mineOffered" : h.status === "awaiting_approval" ? "ho.mineApproval" : "ho.minePending", { org: h.orgName, by: h.startedBy })}</span>
            {h.canAccept ? (
              <>
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void once(() => answer(h.id, "accept"))}>{t("ho.accept")}</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void once(() => answer(h.id, "decline"))}>{t("ho.decline")}</Button>
              </>
            ) : null}
          </span>
        </Alert>
      ))}
    </Section>
  );
}
