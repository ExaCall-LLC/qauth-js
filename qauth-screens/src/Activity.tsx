import { Badge, Table, type UiColumn } from "@isdlc.ai/ui";
import { useScreens } from "./context.js";
import { Section, useLoad } from "./shared.js";
import type { MessageKey } from "./i18n.js";

interface Event {
  id: number;
  type: string;
  result?: "success" | "refused" | "failed";
  actor?: string;
  target?: string;
  targetType?: string;
  actorName?: string;
  appName?: string;
  ip?: string;
  reason?: string;
  userAgent?: string;
  at: string;
}

/** What an event means to the person. */
const LABELS: Record<string, MessageKey> = {
  "orgs.members.password_reset": "activity.ev.passwordSet",
  "accounts.second_steps.reset_burst": "activity.ev.manyResets",
  "accounts.second_steps.reset_unnotified": "activity.ev.resetUntold",
  "accounts.credentials.reset_pair": "activity.ev.bothReset",
  "tenants.admins.second-steps.reset": "activity.ev.stepsReset",
  "tenants.admins.password-reset": "activity.ev.signInReset", "tenants.admins.one-time-password": "activity.ev.signInReset",
  "tenants.admins.status.updated": "activity.ev.accountStatus", "team.status.updated": "activity.ev.accountStatus",
  "tenants.admins.removed": "activity.ev.adminRemoved", "team.removed": "activity.ev.adminRemoved",
  "orgs.members.removed": "activity.ev.removedFromOrg",
  "accounts.second_steps.reenrol_code_sent": "activity.ev.codeSent", "codes.sent": "activity.ev.codeSent", "verification.sent": "activity.ev.codeSent",
  "accounts.second_steps.reenrol_channel_changed": "activity.ev.adminChange",
  "accounts.second_steps.reenrol_unchecked": "activity.ev.checkSkipped",
  "accounts.second_steps.reenrolled": "activity.ev.setUpAfterReset",
  "signin.second_step_way": "activity.ev.otherWay",
  "signin.account_removed": "activity.ev.listRemoved",
  "signin.email_code": "activity.ev.emailCodeOk",
  "codes.checked_ok": "activity.ev.codeOk", "verification.verified": "activity.ev.codeOk",
  "verification.consumed": "activity.ev.codeUsed",
  "codes.wrong": "activity.ev.wrongCode", "verification.failed": "activity.ev.wrongCode",
  "codes.expired": "activity.ev.codeExpired", "codes.used_up": "activity.ev.codeExpired", "verification.expired": "activity.ev.codeExpired",
  "verification.locked": "activity.ev.codeLocked",
  "token.refresh_refused": "activity.ev.notRenewed",
  "signin.succeeded": "activity.ev.signedIn", "signin.single_sign_on": "activity.ev.signedIn",
  "signin.failed": "activity.ev.wrongPassword",
  "signin.refused": "activity.ev.refused",
  "signin.denied": "activity.ev.denied",
  "signin.second_factor": "activity.ev.secondStep", "signin.reverify.passed": "activity.ev.secondStep",
  "signin.second_factor_failed": "activity.ev.wrongCode", "signin.code_failed": "activity.ev.wrongCode", "signin.proof_failed": "activity.ev.wrongCode", "accounts.second_steps.reenrol_code_wrong": "activity.ev.wrongCode",
  "signin.stepped_up": "activity.ev.steppedUp", "me.step.verify": "activity.ev.steppedUp", "me.passkeys.step.verify": "activity.ev.steppedUp",
  "signin.reset_requested": "activity.ev.resetAsked", "signin.reset": "activity.ev.resetAsked",
  "signin.reset_completed": "activity.ev.passwordChanged", "me.password.updated": "activity.ev.passwordChanged", "me.password": "activity.ev.passwordChanged",
  "session.signed_out": "activity.ev.signedOut", "me.sessions.removed": "activity.ev.signedOut", "me.sessions": "activity.ev.signedOut",
  "session.ended_idle": "activity.ev.ended", "session.ended_max_length": "activity.ev.ended", "session.central_ended": "activity.ev.ended", "session.replaced": "activity.ev.ended", "session.limit_signed_out": "activity.ev.ended",
  "me.authenticator.created": "activity.ev.authenticatorStarted",
  "me.authenticator.verify": "activity.ev.authenticatorOn", "signin.authenticator_added": "activity.ev.authenticatorOn",
  "me.authenticator.removed": "activity.ev.authenticatorOff",
  "me.phone.created": "activity.ev.phoneStarted",
  "me.phone.verify": "activity.ev.phoneOn", "signin.phone_added": "activity.ev.phoneOn",
  "me.phone.removed": "activity.ev.phoneOff", "accounts.phone.removed": "activity.ev.phoneOff", "orgs.members.phone.removed": "activity.ev.phoneOff",
  "accounts.phone.updated": "activity.ev.phoneChanged", "orgs.members.phone.updated": "activity.ev.phoneChanged",
  "signin.phone_disowned": "activity.ev.phoneDisowned",
  "me.passkeys.created": "activity.ev.passkeyStarted", "me.passkeys.begin.created": "activity.ev.passkeyStarted",
  "signin.passkey_added": "activity.ev.passkeyOn", "passkey.added": "activity.ev.passkeyOn", "me.passkeys.verify": "activity.ev.passkeyOn", "me.passkeys.finish.created": "activity.ev.passkeyOn",
  "me.passkeys.removed": "activity.ev.passkeyOff", "passkey.undone": "activity.ev.passkeyOff",
  "me.passkeys.updated": "activity.ev.passkeyRenamed",
  "passkey.notice_sent": "activity.ev.passkeyNotice",
  "signin.passkey_pick_refused": "activity.ev.passkeyRefused",
  "me.recovery-codes": "activity.ev.recoveryCodes",
  "me.tokens.created": "activity.ev.tokenOn", "me.tokens": "activity.ev.tokenOn", "me.management_tokens.created": "activity.ev.tokenOn", "me.management_tokens": "activity.ev.tokenOn",
  "me.tokens.removed": "activity.ev.tokenOff",
  "me.tokens.updated": "activity.ev.tokenChanged", "me.management_tokens.updated": "activity.ev.tokenChanged",
  "me.tokens.disabled": "activity.ev.tokenDisabled", "me.tokens.disable.created": "activity.ev.tokenDisabled", "me.management_tokens.disabled": "activity.ev.tokenDisabled",
  "me.tokens.enabled": "activity.ev.tokenEnabled", "me.tokens.enable.created": "activity.ev.tokenEnabled", "me.management_tokens.enabled": "activity.ev.tokenEnabled",
  "me.step.created": "activity.ev.stepAsked", "me.passkeys.step.created": "activity.ev.stepAsked", "signin.reverify.asked": "activity.ev.stepAsked",
  "signin.reverify.failed": "activity.ev.stepFailed",
  "signin.code_sent": "activity.ev.codeSent", "signin.proof_code_sent": "activity.ev.codeSent", "me.confirm.email.created": "activity.ev.codeSent",
  "signin.email_proven": "activity.ev.emailConfirmed",
  "me.second-step.preferred.updated": "activity.ev.preferredWay",
  "me.sessions.activity.created": "activity.ev.activity", "me.sessions.activity": "activity.ev.activity",
  "device.authorization_started": "activity.ev.deviceStarted", "device.pairing_code_created": "activity.ev.deviceStarted", "me.pairing-codes.created": "activity.ev.deviceStarted",
  "device.approved": "activity.ev.deviceOn", "device.paired": "activity.ev.deviceOn", "me.device-approvals.created": "activity.ev.deviceOn",
  "device.denied": "activity.ev.deviceRefused", "device.code_tries_exceeded": "activity.ev.deviceRefused", "device.number_mismatch": "activity.ev.deviceRefused", "device.pair_refused": "activity.ev.deviceRefused",
  "me.devices.removed": "activity.ev.deviceOff", "me.devices": "activity.ev.deviceOff", "accounts.devices.removed": "activity.ev.deviceOff", "orgs.members.devices.removed": "activity.ev.deviceOff",
  "me.devices.updated": "activity.ev.deviceChanged",
  "me.agents.removed": "activity.ev.agentOff",
  "me.handovers.accept.created": "activity.ev.handoverAccepted",
  "me.handovers.decline.created": "activity.ev.handoverDeclined",
  "signin.signed_up": "activity.ev.signedUp", "users.created": "activity.ev.signedUp",
  "signin.single_sign_on.skipped": "activity.ev.ssoSkipped",
  "session.limit_refused": "activity.ev.limitRefused",
  "session.restarted": "activity.ev.restarted",
  "accounts.second-steps.reset": "activity.ev.stepsReset", "orgs.members.second-steps.reset": "activity.ev.stepsReset",
 
  "orgs.members.reset-password.created": "activity.ev.signInReset",
  "accounts.removed": "activity.ev.accountRemoved", "account.deleted": "activity.ev.accountRemoved",
  "accounts.status.updated": "activity.ev.accountStatus",
  "accounts.unlock": "activity.ev.accountUnlocked",
  "accounts.sessions.removed": "activity.ev.sessionsEnded",
  "accounts.name.updated": "activity.ev.accountChanged", "accounts.external-id.updated": "activity.ev.accountChanged", "accounts.metadata": "activity.ev.accountChanged", "accounts.metadata.updated": "activity.ev.accountChanged",
};

/** The same, when the reader did it to someone else (the list never names that person). */
const DID: Partial<Record<MessageKey, MessageKey>> = {
  "activity.ev.passwordSet": "activity.did.passwordSet",
  "activity.ev.bothReset": "activity.did.bothReset",
  "activity.ev.resetUntold": "activity.did.resetUntold",
  "activity.ev.removedFromOrg": "activity.did.removedFromOrg",
  "activity.ev.accountRemoved": "activity.did.accountRemoved",
  "activity.ev.stepsReset": "activity.did.stepsReset",
  "activity.ev.signInReset": "activity.did.signInReset",
  "activity.ev.sessionsEnded": "activity.did.sessionsEnded",
  "activity.ev.phoneOff": "activity.did.phoneOff",
  "activity.ev.phoneChanged": "activity.did.phoneChanged",
  "activity.ev.deviceOff": "activity.did.deviceOff",
  "activity.ev.accountStatus": "activity.did.accountStatus",
  "activity.ev.accountUnlocked": "activity.did.accountUnlocked",
  "activity.ev.accountChanged": "activity.did.accountChanged",
  "activity.ev.signedUp": "activity.did.signedUp",
  "activity.ev.adminRemoved": "activity.did.adminRemoved",
};

/** Events that can be about another person than the one who did them. */
const ABOUT_PEOPLE = /^(account|accounts|orgs\.members|users|tenants\.admins|team)\./;

/** The first part of the types qAuth writes for administrative work (a person who does it sees it in their own list). */
const ADMIN = /^(agent|agent-access|agent-clients|agent-exchange|agent-keys|agent-trust|agents|alert|api-access|app-access|app-permissions|app-roles|apps|audit|authorities|automations|channels|clients|console-name|console-sessions|definition-security|design|directories|grants|issuer|keys|management-tokens|mcp-servers|microsoft-app|pending-actions|platform|platform-channels|platform-management-tokens|record-access|records|removing-addresses|settings|setup|setup-keys|signin-reuse|signin-rules|staff-move|system|team|tenants|token|verification-messages|verification-settings|verification-templates|workflow|workflow-settings)(\.|$)/;

/** A change qAuth asked something for first keeps its own name (whatever was tried is named) and says why it was not done. */
const NOT_DONE: Partial<Record<string, MessageKey>> = {
  STEP_NEEDED: "activity.notDoneStep", CODE_NEEDED: "activity.notDoneCode", EMAIL_CHECK_NEEDED: "activity.notDoneCode",
  CURRENT_PASSWORD_REQUIRED: "activity.notDonePassword", CURRENT_PASSWORD_WRONG: "activity.notDonePassword", CURRENT_PASSWORD_TRIES: "activity.notDonePassword",
};
/** Alerts qAuth keeps as "failed": what they name did happen. */
const ALERTS = ["accounts.second_steps.reset_unnotified", "accounts.second_steps.reenrol_unchecked"];

const badgeOf = (e: Event): MessageKey | null => {
  if (!e.result || e.result === "success" || (e.result === "failed" && ALERTS.includes(e.type))) return null;
  if (e.result === "failed") return "activity.failed";
  return NOT_DONE[e.reason ?? ""] ?? "activity.refused";
};

/** Never a code: an event with no name of its own says what kind of thing happened. */
const nameOf = (type: string): MessageKey =>
  LABELS[type] ?? (type.startsWith("agent.") ? "activity.ev.agentActivity" : /^(org|orgs|org-domains|org-levels|org-model|org-moves)(\.|$)/.test(type) ? "activity.ev.orgChange" : ADMIN.test(type) ? "activity.ev.adminChange" : "activity.ev.other");

/**
 * The list holds what the reader did and what was done to them, and keeps the
 * actor only for the reader's own: with another target, they did it to someone else.
 */
const labelOf = (e: Event): MessageKey => {
  const name = nameOf(e.type);
  if (!e.actor || e.actor === e.target || !ABOUT_PEOPLE.test(e.type)) return name;
  // named by the device's own id: whose it was is not known here
  if (e.targetType === "device") return "activity.did.aDevice";
  return DID[name] ?? name;
};

/**
 * My account › Recent activity: the person's own sign-ins (where from, on
 * which device), refused attempts, and changes to their password, second
 * steps, passkeys and tokens, newest first (GET /v1/me/activity).
 */
export function RecentActivity({ limit = 20 }: { limit?: number }) {
  const { t, locale } = useScreens();
  const list = useLoad<Event[]>(`/v1/me/activity?limit=${limit}`);
  const when = (iso: string) => new Date(iso).toLocaleString(locale === "ar" ? "ar" : undefined);
  const cols: UiColumn<Event>[] = [
    { field: "at", header: t("activity.when"), render: (r) => when(r.at) },
    {
      field: "type",
      header: t("activity.what"),
      render: (r) => (
        <span style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          {t(labelOf(r))}
          {badgeOf(r) ? <Badge tone="warning">{t(badgeOf(r)!)}</Badge> : null}
        </span>
      ),
    },
    { field: "appName", header: t("activity.app"), render: (r) => r.appName || "—" },
    { field: "ip", header: t("activity.where"), render: (r) => (r.ip ? <code dir="ltr">{r.ip}</code> : "—") },
    { field: "userAgent", header: t("account.device"), render: (r) => <span style={{ fontSize: 12, opacity: 0.8 }}>{r.userAgent || "—"}</span> },
  ];
  return (
    <Section title={t("activity.title")} hint={t("activity.hint")}>
      <Table<Event> data={list.data ?? []} columns={cols} getRowId={(r) => String(r.id)} loading={list.loading} />
    </Section>
  );
}
