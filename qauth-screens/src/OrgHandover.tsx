import { useState } from "react";
import { Alert, Button, Checkbox, Dialog, FormField, Select } from "@isdlc.ai/ui";
import { TextInput } from "./fields.js";
import { useScreens } from "./context.js";
import { scopeOf } from "./scope.js";
import { Note, Section, useLoad, type Msg } from "./shared.js";
import { useOnce } from "./once.js";
import { useReturnFocus } from "./focus.js";

interface Handover {
  id: string;
  newEmail: string;
  outgoingEmails: string[];
  allAdmins: boolean;
  then: "remove" | "member";
  status: string;
  expiresAt: string;
}
interface Started {
  invited?: boolean;
  initialAdminPassword?: string;
}
/** A current admin the person may choose to replace on their own. */
export interface HandoverAdmin {
  id: string;
  login: string;
}

/**
 * Hand over the organization's admin role (EXA-1100): the waiting handover
 * with a cancel button, or the dialog that starts one. For the
 * organization's admins, signed in (a key is refused by qAuth).
 */
export function OrgHandover(props: Parameters<typeof OrgHandoverScreen>[0]) {
  return <OrgHandoverScreen key={scopeOf(props.orgId)} {...props} />;
}

function OrgHandoverScreen({ orgId, admins = [] }: { orgId: string; admins?: HandoverAdmin[] }) {
  const { t, api } = useScreens();
  const base = `/v1/orgs/${encodeURIComponent(orgId)}/handovers`;
  const list = useLoad<Handover[]>(`${base}?status=open`);
  const [msg, setMsg] = useState<Msg>(null);
  const waiting = (list.data ?? []).filter((h) => ["awaiting_approval", "offered", "pending", "completing"].includes(h.status));
  const { busy, once } = useOnce();
  const [starting, setStarting] = useState(false); // the start dialog: it stays while open, also while the list is read again
  const cancel = async (id: string) => {
    setMsg(null);
    try {
      await api.send("DELETE", `${base}/${encodeURIComponent(id)}`);
      setMsg({ tone: "success", text: t("ho.cancelled") });
      await list.reload();
    } catch (e) {
      setMsg({ tone: "danger", text: (e as Error).message });
    }
  };
  if (list.status === 403) return null; // not for this person: qAuth decides who may hand over
  return (
    <Section title={t("ho.title")} hint={t("ho.hint")}>
      <Note msg={msg} />
      {list.error ? <Alert tone="danger">{list.error}</Alert> : null}
      {waiting.map((h) => (
        <Alert key={h.id} tone="info">
          <span style={{ display: "inline-flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <span>
              {t(h.status === "awaiting_approval" ? "ho.waitingApproval" : h.status === "offered" ? "ho.waitingAccept" : "ho.waiting", {
                email: h.newEmail,
                who: h.allAdmins ? t("ho.allAdmins") : h.outgoingEmails.join(", "),
                then: t(h.then === "remove" ? "ho.thenRemove" : "ho.thenMember"),
                date: new Date(h.expiresAt).toLocaleDateString(),
              })}
            </span>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void once(() => cancel(h.id))}>{t("ho.cancel")}</Button>
          </span>
        </Alert>
      ))}
      {starting || (!list.loading && waiting.length === 0) ? <StartHandover base={base} admins={admins} open={starting} setOpen={setStarting} onDone={list.reload} /> : null}
    </Section>
  );
}

function StartHandover({ base, admins, open, setOpen, onDone }: { base: string; admins: HandoverAdmin[]; open: boolean; setOpen: (open: boolean) => void; onDone: () => void }) {
  const { t, api } = useScreens();
  useReturnFocus(open); // its button is gone once a handover waits
  const [email, setEmail] = useState("");
  const [invite, setInvite] = useState(false);
  const [outgoing, setOutgoing] = useState("all");
  const [then, setThen] = useState<"remove" | "member">("member");
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<{ email: string; out: Started } | null>(null);
  const { busy, once } = useOnce();
  const save = async () => {
    setErr(null);
    try {
      const out = await api.send<Started>("POST", base, { email: email.trim(), invite, outgoing, then });
      setDone({ email: email.trim(), out: out ?? {} });
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (v) setEmail(""), setInvite(false), setOutgoing("all"), setThen("member"), setErr(null), setDone(null);
      }}
      trigger={<Button>{t("ho.start")}</Button>}
      title={t("ho.title")}
      description={t("ho.hint")}
      footer={done ? <Button variant="primary" onClick={() => setOpen(false)}>{t("common.done")}</Button> : <Button variant="primary" onClick={() => void once(save)} disabled={busy || !email.trim()}>{t("ho.start")}</Button>}
    >
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {done ? (
        <Alert tone="success">{t(done.out.invited ? "ho.startedInvited" : "ho.started", { email: done.email })}</Alert>
      ) : (
        <div style={{ display: "grid", gap: 12 }}>
          <FormField label={t("ho.newAdmin")} required>
            <TextInput type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
          </FormField>
          <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
            <Checkbox checked={invite} onCheckedChange={(v) => setInvite(Boolean(v))} />
            <span>{t("ho.invite")}</span>
          </label>
          <FormField label={t("ho.outgoing")}>
            <Select value={outgoing} onValueChange={setOutgoing} options={[{ value: "all", label: t("ho.allAdmins") }, ...admins.map((a) => ({ value: a.id, label: a.login }))]} aria-label={t("ho.outgoing")} />
          </FormField>
          <FormField label={t("ho.then")}>
            <Select value={then} onValueChange={(v) => setThen(v === "remove" ? "remove" : "member")} options={[{ value: "member", label: t("ho.thenMember") }, { value: "remove", label: t("ho.thenRemove") }]} aria-label={t("ho.then")} />
          </FormField>
        </div>
      )}
    </Dialog>
  );
}
