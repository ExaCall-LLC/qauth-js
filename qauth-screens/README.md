# @isdlc.ai/qauth-screens

Ready-made qAuth screens to put inside your product, so your customers' people manage
their account and their organization without ever seeing qAuth:

- `<MyAccount />`: password, authenticator app (QR code), phone (SMS / call), recovery
  codes, where you're signed in (sign out one device, or everywhere);
- `<OrgMembers orgId appId? />`: people (role, remove) and invitations (invite, resend, withdraw); with
  the tenant's new organization model on, also each person's built-in role (Owner, Admin, Member),
  the Owner rules, Owner changes that wait, and removed Owners' undo links. Inside an app (`appId`, or
  the app your backend's token belongs to) it is the app's own people screen: **With access** and
  **Others in your organization** (with **Give access**), only the app's roles and the organization's,
  **Remove from <app>** apart from **Remove from organization**;
- `<OrgRoles orgId appId />`: an app's roles in the organization (the app's own and the
  organization's), and who holds which; with the new model on, **Clone** a role;
- the new organization model's screens for an organization's Owners and Admins (each shows
  nothing while the tenant's setting is off): `<OrgWaitingChanges orgId />` (changes that wait:
  approve or cancel), `<OrgAppAccess orgId />` (who signs in to each app, per person),
  `<OrgLevels orgId />` (an app's levels, add the next level down, "children follow"),
  `<OrgUndoLinks orgId />`; `useOrgModel(orgId)` says whether the model is on and the person's role;
- `<OrgOrphanedKeys orgId />` (deprecated, removed next release): orphaned keys no longer exist (EXA-1602), so it only
  shows a short note and calls nothing; remove it from your screens;
- `<OrgApiKeys orgId appId? appIds? />`: the organization's API keys, for its Owners and Admins: each key as what it allows
  (listed once), a new key (no proof asked: your app decides when to ask a code), revoke. `appIds` (or the one-app
  `appId`): the APIs' app ids it is for. The picker has a section per API, then per permission group, then the
  organization's own qAuth permissions ("Organization (qAuth)": people, roles, activity), limited to what the person holds. The end is
  what the server allows (up to the API's limit, 365 days by default, or "Never"); nothing is fixed in the screen.
  Needs qAuth with `GET /v1/orgs/{id}/key-options`;
- `<RecordAccess orgId record="project:p_1" app? labels? roles? readOnly? />`: who has access to one record of your app:
  one table of every role (given here, from a record above, from the organization), **Give access** to a person or an API key
  of the organization (optionally with conditions: dates, days and hours, IP ranges, a rule), **Edit conditions**, **Renew** an
  expired grant, **Take away**; qAuth says which roles the type takes and which the person may give (greyed otherwise; a role
  held only under conditions starts as those limits and can only be narrowed), and the screen is read-only when they may give
  none; IP ranges and rules are judged only when your backend checks with its organization key (a browser's own address is
  never trusted); names only when qAuth sends them (EXA-1047);
- `<OrgCompanySignIn orgId />`: the organization's company sign-in (OpenID Connect);
- `<ConfirmAction template variables onVerified />`: confirm a sensitive action with a
  one-time code sent to the person's own phone or email (or their authenticator app):
  where it went, the code box, send again, call me instead. `onVerified(requestId)` gives
  you the request id; your backend then consumes it with the same values before acting
  (`qauth.as(token).verifications.consume(...)` in `@isdlc.ai/qauth`).

- `<CodeDialog open purpose onCode onConfirmed onClose />`: the normal one-time-code pop-up (opens over the
  page, traps focus, closes on success, Cancel and Esc), and `<CodeStep purpose onCode onConfirmed />` (the
  same as a card in the page): "Confirm with a code" around any action your app chose
  to confirm (your own setting decides; the window never does). It sends a one-time code to the
  signed-in person through your `qauthProxy` (needs `@isdlc.ai/qauth` 0.59.0), takes it typed or pasted
  (Arabic digits too), offers Send again after a wait, and says what went wrong (wrong code with the
  tries left, expired, too many tries, too soon, no way to reach the person). `onCode({ id, code,
  purpose })` is your call to YOUR backend, which checks with `qauth.as(token).codes.check(...)` and does
  the action in the same request, then answers qAuth's check answer; `onConfirmed()` follows a valid one.
  The browser never checks (a check spends the code, so only your backend can know it was right).

English and Arabic (right-to-left). Built on `@isdlc.ai/ui`.

## Install

The screens' peer dependencies (`@isdlc.ai/ui`, `@isdlc.ai/react-i18n`, `@isdlc.ai/tokens`) are on the
`@isdlc.ai` registry only, so the app needs that registry (token in your user `~/.npmrc`):

```bash
npm config set @isdlc.ai:registry https://git.qapps.dev/api/packages/isdlc/npm/
npm install @isdlc.ai/qauth @isdlc.ai/qauth-screens
```

The package itself is also a public release of
[github.com/ExaCall-LLC/qauth-js](https://github.com/ExaCall-LLC/qauth-js/releases) (MIT): tag
`qauth-screens-vX.Y.Z`, file `isdlc.ai-qauth-screens-X.Y.Z.tgz`, e.g.
`https://github.com/ExaCall-LLC/qauth-js/releases/download/qauth-screens-v0.11.0/isdlc.ai-qauth-screens-0.11.0.tgz`.

## 1. Your backend: mount the proxy

The screens call your own backend, which forwards to qAuth with the signed-in person's
token from your session (`@isdlc.ai/qauth`):

```ts
import { qauthProxy } from "@isdlc.ai/qauth";
const proxy = qauthProxy({ baseUrl: process.env.QAUTH_URL!, mount: "/qauth",
  accessToken: async (req) => (await getSession(req))?.accessToken ?? null });
// Next.js: app/qauth/[...path]/route.ts
export const GET = proxy, POST = proxy, PUT = proxy, DELETE = proxy;
```

## 2. Your app: show the screens

```tsx
import { QAuthScreens, MyAccount, OrgMembers } from "@isdlc.ai/qauth-screens";
import "@isdlc.ai/ui/styles.css"; // with your @isdlc.ai/tokens theme

<QAuthScreens basePath="/qauth" locale="ar">
  <MyAccount />
  <OrgMembers orgId={currentOrg.id} />
</QAuthScreens>
```

```tsx
<ConfirmAction template="Money transfer" variables={{ amount: "500", currency: "SAR" }}
  summary="500 SAR to Hesham" onVerified={(id) => submitTransfer({ verification: id })} />
```

Confirm any action your app chose with a code (see [docs/codes.md](../../docs/codes.md)): the window sends the
code and takes it; your backend checks it and does the action, in one request:

```tsx
<CodeDialog open={asking} purpose="Transfer 500 SAR to Hesham" summary="500 SAR to Hesham"
  onCode={({ id, code }) => postTransfer({ codeId: id, code })} // your backend checks and acts; answers qAuth's check answer
  onConfirmed={() => setDone(true)} onClose={() => setAsking(false)} />
```

Idle sign-out: put `<IdleWarning>` once in your signed-in layout. It counts the person's
activity (across every tab of the session), reports it to qAuth at most once a minute, and
warns with a countdown before the session ends ("Stay signed in" keeps it). qAuth ends the
session on time even when the app is closed; the rules (idle time, maximum length) are the
app's Sign-in settings, made stricter per organization.

```tsx
import { sessionIdOf } from "@isdlc.ai/qauth";

<IdleWarning sessionId={sessionIdOf(idToken)} onEnded={() => signOutLocally()} onSignOut={() => signOut()} onSignIn={() => goToSignIn()} />
```

Instant sign-out: it keeps the session's stream open through your proxy and ends the moment
the session ends elsewhere; with `onSignIn` it says why ("You were signed out from another
device", ...) and returns to your sign-in. Without a stream it checks every `pollSeconds`.

What each person can do is decided by qAuth (admins, managers, members), so the same
screen shows refusals as messages; show the org screens to the roles that use them.
Change any text with `messages={{ "account.title": "Security" }}`.

**`onSignInAgain` (optional, a last resort).** Nobody is sent to sign in again for an action: leave it out and the
screens never offer it. An app that wants to offer it where nothing else works (a passkey that can't be used on the
page, an ended sign-in) passes a function that starts a sign-in with **`prompt=login`** and returns to the same page.
An ordinary sign-in link is not enough: qAuth still has the person signed in, signs them straight back in with that
session, and they are exactly where they were. The screens call it only when the person presses the button. **A new sign-in does not always pass a second step:** with the app's **Step-up** switch on, `prompt=login` always
asks for one; with it off, a sign-in after a password can pass none (a remembered device, or an app that asks no
second step), and the person then meets the same message. It helps when they sign in with their passkey.

```tsx
const signInAgain = () =>
  location.assign(`/auth/login?prompt=login&returnTo=${encodeURIComponent(location.pathname + location.search)}`);
<QAuthScreens basePath="/qauth" onSignInAgain={signInAgain}>…</QAuthScreens>
```

Your sign-in route passes `prompt` on. With the backend-for-frontend kits, on that route:
`bff.login(req, { authorizeParams: { prompt: "login" } })` (TypeScript), or
`bff.LoginWith(w, r, qauth.LoginOptions{AuthorizeParams: map[string]string{"prompt": "login"}})` (Go). Pass it only
when your own request asked for it.

## Changes

- **0.33.2** (2026-12-27): My account says a missing or wrong current password at its field (qAuth now checks it, EXA-2669), and asks someone with no password for none. Recent activity says "Not done: current password". Nothing removed.
- **0.33.1** (2026-12-27): fix (EXA-2621). The passkey window is sent only to qAuth's own pop-up address (https, or http on this machine; no user name; the pop-up's path); anything else closes it and says it could not answer. A host page that cuts the link to the window (`Cross-Origin-Opener-Policy: same-origin`) is told so, without "try again". The authenticator's QR code is drawn as SVG, so `default-src 'self'` shows it. Nothing removed.
- **0.33.0** (2026-12-27): a passkey the page can't use (Firefox, a page past the browser's list) is asked in qAuth's own small window ([what your page needs](../../docs/passkeys.md#what-a-host-page-needs)): no `same-origin` Cross-Origin-Opener-Policy, and `allow-popups` if sandboxed. Without `onSignInAgain` no text says to sign in again. Includes everything of 0.32.4, which was not released on its own.
- **0.32.4** (2026-12-27): fixes (EXA-2621). Recent activity says "Refused" only for a real refusal: a change stopped for a second step or a code keeps its name and says "Not done: …"; something that did not work says so. New `signOutScope` for apps that share one address. After your own sign-out `<IdleWarning>` says you signed out, not "from another device" (`signedOutByYou()` for your own window). On a phone the sessions list is one column, so "Sign out" needs no sideways scrolling. Device rows go when the sign-in is over. Nothing removed.
- **0.32.3** (2026-12-27): fixes (EXA-2621). A passkey that can't be used on the page is no longer offered; the step says to sign in again, with a button when you pass `onSignInAgain`. A cancelled passkey prompt says so. A 401 for an ended or invalid token opens the "You were signed out" window (once, also beside `<IdleWarning>`); new `endedNotice={false}` with `onEnded` for an app with its own window (`onEnded` may answer false when the sign-in is still there). Recent activity says when you did something to someone else's account. Recent activity uses plain names. No text names qAuth. Fields are 16px on touch devices, so iOS no longer zooms in. Nothing removed.
- **0.32.2** (2026-12-27): fix (EXA-2636). **Sent once:** a double press, Enter twice or a press during a slow answer no longer sends a change again, in: `<MyAccount>` (password, authenticator, phone, preferred way, passkeys, recovery codes, sessions, handovers), the second-step and email-check dialogs, `<MyTokens>`, `<MyDevices>`, `<DeviceApproval>`, `<ConfirmAction>`, sending a code again (`<CodeStep>`), `<OrgMembers>` (roles, invitations, access, removal, password and second-step resets), `<OrgRoles>` (new, clone, remove), company sign-in, branding and domain, child organizations, handover, API keys, `<RecordAccess>`, waiting changes, parent requests, app access, levels and undo links. **Not covered:** the role picker of `<OrgRoles>` (each pick saves the whole list). The buttons stay off until the list has been read again. **Focus:** after a change the keyboard focus returns to the same button, without scrolling the page; if that button is gone (a removed row) it goes to the heading of its section, never to another control (this replaces 0.32.1's "nearest control", also for dialogs; when the whole section is gone the focus is left alone). Table rows are no longer drawn anew on each change. **Another organization:** when `orgId` (or the app, or the record) changes, the organization screens, `<RecordAccess>` and `<ResetSecondSteps>` (its `path`) start afresh: open dialogs, typed values and messages of the one before are dropped, and nothing of it is sent to the new one. The handover dialog stays to show its result. **Dialogs:** the email check can be closed while its change runs (the buttons stay off until the answer, which is still shown); Cancel of `<ConfirmAction>` stays usable while your `onVerified` runs; a late answer no longer closes a dialog opened since for: inviting, editing a person's roles, giving record access, editing or switching a key or token. Nothing removed.
- **0.32.1** (2026-12-26): a dialog the screens open gives the keyboard focus back when it closes (to the button that was pressed, else the nearest control). The refusals of the second-step dialog are said in the screen's language, by qAuth's code. The default transport asks qAuth for its texts in the screen's `locale`. Nothing removed.
- **0.32.0** (2026-12-26): the screens can ask for a second step when qAuth asks for it (`<MyAccount>`: passkey, authenticator code, a code by text, call or WhatsApp, a recovery code), then do what was pressed. English and Arabic. Your proxy must pass `/v1/me/step` (`qauthProxy` does). Nothing removed.
- **0.31.3** (2026-12-26): the reset-second-steps dialog says that a person who lost their passkey needs "Also remove their passkeys" (EXA-2614). Text only, English and Arabic.
- **0.31.2** (2026-12-22): fix (EXA-2033): declining an admin handover in `<MyHandovers />` worked but showed "HTTP 204" as an error and left the item on screen. The screens now take a 204 or 205 answer as success with no data. Nothing removed.
- **0.31.1** (2026-12-22): fixes in `<CodeStep>` / `<CodeDialog>` (EXA-1632): the resend wait could read a second more than it is ("Send again in 31 s" for 30 s), and after a first send refused as too soon the button did not count down or come back; the "wait" alert of a refused send now goes when the wait ends. Nothing removed.
- **0.31.0** (2026-12-18): orphaned keys no longer exist (EXA-1602): an API key belongs to its organization, not to the person who made it. `<OrgOrphanedKeys>` is deprecated and shows only a short note (it calls nothing; it will be removed next release); `<OrgApiKeys>` has no orphaned state any more.
- **0.30.0** (2026-12-17): qAuth no longer asks for a password, a code, a passkey or a new sign-in before an action (EXA-1384): your app decides, with `<CodeDialog>` / `<CodeStep>`. The "Confirm it's you" dialog (password, authenticator code, SMS code, passkey) and the "Sign in again to make this change" dialog are gone from `<MyAccount>`, `<MyDevices>`, `<OrgApiKeys>`, `<OrgOrphanedKeys>`, `<ResetSecondSteps>` and the key editor: their calls just run, with no proof sent. What stays: the email check after an admin reset of a person's second steps (403 `EMAIL_CHECK_NEEDED`, `data.emailCheck`): the screen asks the code emailed to the person (`POST /v1/me/confirm/email` sends it) and repeats the call with `emailCode` (`useConfirm()` now does only this; `ConfirmNeeds` and `Proof` shrink to it). A call that answers 401 `SESSION_ENDED` opens a "You were signed out" window that offers `onSignInAgain`; 403 `TOKEN_NEEDS_CLIENT` is said in plain words. Removed messages (both languages): the confirm dialog's, `fresh.title`, `fresh.body`, `steps.confirmTitle`, `kedit.addsTail`. Needs `@isdlc.ai/qauth` 0.59.0 or later, as before.
- **0.29.0** (2026-12-17): `<CodeDialog>`, the normal one-time-code pop-up (opens over the page, focus trap, closes on success, Cancel and Esc), and `<CodeStep>`, the same as a card (qAuth EXA-1384): "Confirm with a code" around any action your app chose. **The peer dependency `@isdlc.ai/qauth` is now `>=0.59.0`: taking this version means upgrading the TypeScript SDK to 0.59.0 or later in the same step** (an app on an older SDK stays on screens 0.28.x). Sends a one-time code to the signed-in person through your `qauthProxy` (needs `@isdlc.ai/qauth` 0.59.0, which passes `POST /v1/codes` and a 429's `Retry-After`), takes it typed or pasted (Arabic digits too), Send again after a wait, wrong code with the tries left, expired, too many tries, too soon, and no way to reach the person. It never decides whether a code is needed and never checks a code itself: `onCode({ id, code, purpose })` is your call to your backend, `onConfirmed()` follows a valid answer. English and Arabic, right to left. `ScreenError.retryAfter`. Additive.
- **0.28.0** (2026-12-15): every value people must copy has a Copy button that says "Copied" to screen readers too (EXA-1312): `<OrgIdLine>` and the custom sign-in domain's hostname and CNAME target in `<OrgBranding>`. Additions only.
- **0.27.0** (2026-12-15): `<OrgApiKeys>` handles several APIs in one screen and drops the "guardian" limits (qAuth EXA-1176). New `appIds` (the apps whose APIs it is for; `appId` still works): one key list, one picker with a section per API and per permission group. A key may also carry the organization's own qAuth permissions (a section "Organization (qAuth)"), only what the person holds (anything else is shown greyed). The end choices come from the server: up to the API's limit (365 days by default; the strictest of the APIs), and **Never** when the server allows it; Edit offers "Never ends" the same way. English and Arabic. Needs qAuth with `GET /v1/orgs/{id}/key-options` (reads what to offer, instead of `GET /v1/orgs/{id}/apps/{app}/permissions`).
- **0.26.0** (2026-12-14): second-step ways in `<MyAccount>` (qAuth EXA-1160). A "Ways to confirm it's you" section lists text message, WhatsApp, phone call, email, authenticator app and recovery codes with the person's state, marks the preferred way and lets them make another one preferred (`PUT /v1/me/second-step/preferred`; asks "confirm it's you" in place, never a forced sign-in); the phone section shows a number an admin or an app set as "not confirmed yet" and, where the apps don't let people set their own number, says so instead of the add form. English and Arabic. Needs the qAuth with these routes; older ones simply show no ways section. Additive.
- **0.25.1** (2026-12-15): `<OrgApiKeys>` never sends the person to sign in again (qAuth EXA-1181): switching a key back on asks "confirm it's you" in place, like making one; a recent sign-in to the app is enough on its own. Needs qAuth with EXA-1181.
- **0.25.0** (2026-12-13): hand over an organization's admin role (qAuth EXA-1100). New `<OrgHandover orgId admins? />`, also shown inside `<OrgMembers>` (outside an app view; for the organization's Owners with the new model, for admins and managers otherwise, and nothing at all for a person qAuth refuses): the waiting handover with a Cancel button, or a dialog that names the new admin and chooses what happens to the current admins when they first sign in. English and Arabic. Additive. New `<MyHandovers />` (inside `<MyAccount>`): the pending item where a named person with an account accepts or declines; `<OrgHandover>` shows the awaiting-approval and awaiting-accept states.
- **0.24.0** (2026-12-12): sessions and devices from your app (qAuth EXA-1095). `<MyDevices>` lists only this app's devices and says how many the person has on other apps; "Sign out all TVs / all other devices" asks "confirm it's you". `<MyAccount>`'s "Where you're signed in" lists only this app's own sessions and says "You're also signed in on N other apps and devices" for the rest (no detail); "Sign out everywhere" asks "confirm it's you" (`CONFIRM_NEEDED`: their password, plus a code when they have one) before it signs them out. English and Arabic.
- **0.23.0** (2026-12-11): edit and switch off keys and tokens (qAuth EXA-1083). `<OrgApiKeys>` rows of keys your app made get Edit (name, permissions, end date) and Switch off / Switch on; `<MyTokens>` gets the same, with "Never ends" allowed, only where it can create (qAuth's own My account; `canEditTokens` overrides). Adding a permission or moving the end date later says so and asks "confirm it's you"; taking away never does. A switched-off key or token shows as "Switched off". English and Arabic. `Transport.send` takes `PATCH` (the Console's `createTransport` already passes it; a proxy from `@isdlc.ai/qauth` 0.43.0 does too).
- **0.22.0** (2026-12-10): `OrgMembers` inside an app (qAuth EXA-1072). With `appId`, or when qAuth knows the app from your
  backend's token (`givable-roles` answers `app`, each person has `canUse`): **With access** and **Others in <organization>**
  tabs; **Give access** on the second only where the person may manage the app's access; the roles listed and given are the
  app's and the organization's, and saving keeps a person's roles in other apps; inviting an email already in the organization
  gives it access to the app (and the roles picked) and emails them, with no invitation; **Remove from <app>** removes their
  access and roles in the app, **Remove from organization** stays a separate action. English and Arabic. Without an app the
  screen is unchanged. Needs qAuth with EXA-1072.
- **0.21.0** (2026-12-10): `RecordAccess` (qAuth EXA-1047), who has access to one record of your app (`record="project:p_1"`):
  one table with a row per person or API key and role, saying where each role comes from (given here, a record above, the
  organization; only the first can be changed here); conditions as labels under the role (dates, days and hours, IP ranges,
  a rule; "Not now" outside a schedule's hours; expired grants stay listed with **Renew**); **Give access** to a person or
  API key of the organization with a role the record's type takes and optional conditions; **Edit conditions**; **Take away**
  after a short confirm. `labels` names records (`{"workspace:ws_1": "Marketing"}`); `roles` and `readOnly` override what qAuth says
  (`meta.giving` of the access list: the type's roles, the ones the person may give, with their `within` limits; none to give
  means read-only); a FORBIDDEN answer turns the screen read-only. `Transport` gains an optional `getWithMeta` (the envelope's
  `meta` beside `data`); without `meta.giving` (an older server) every role is offered. Names and emails appear only when qAuth sends
  them (the caller may see the organization's people); the screen never reads the member list to fill them in. **Edit conditions** with every condition removed sends
  `conditions: null` (qAuth removes them; left out, it keeps them). While qAuth has conditions switched off (409
  `CONDITIONS_DISABLED`, during a rolling deploy) the dialog says so in plain words. Saving unchanged conditions leaves `conditions` out; Edit and Renew only on roles the
  person may give. The form says that IP ranges and rules are judged only when your backend checks with its organization key,
  never from an address a browser sends for itself. English and Arabic, right-to-left.
- **0.20.0** (2026-12-10): `OrgLevels` offers "Add a level" only to a person who holds `org.levels.add` and for an app whose setting lets an organization hold the levels below its own (`lowerLevelsApply`), and says so when the app's setting is what stops it. `mayAddLevel(holdsPermission, lowerLevelsApply)`, `addLevelOffByApp`, `levelRows` (chains and where children sit). Needs the qAuth with EXA-1056 (`canAddLevel` on the org-model read, `lowerLevelsApply` per app).
- **0.18.0** (2026-12-02): `OrgWaitingChanges` shows a request for a different parent in one app (qAuth EXA-852: "<parent> asks to be your parent in <app>") with **Approve** and **Reject**, and says how it ended (applied, or why not). New `OrgAskToParent({ orgId })`: an Owner or Admin of an organization asks to be the parent of another one in an app, finding it by its exact name; withdraw lists its waiting requests. English and Arabic. New `OrgIdLine({ orgId })` (an organization's id with a Copy button; also on `OrgWaitingChanges`): a lookup by name that meets several organizations of one name asks for the organization's id. Needs the qAuth with `GET /v1/orgs/{id}/app-parent-candidates`.
- **0.17.0** (2026-12-02): `OrgOrphanedKeys` (an Owner adopts or revokes the keys whose maker left; a key that appoints
  Owners asks for a recent sign-in, shown as "Sign in again" with `onSignInAgain`) and `OrgApiKeys` (the organization's
  keys as what they allow, a new key from the app's API permissions, revoke). English and Arabic, right-to-left
  (qAuth EXA-857). A key with qAuth powers (people, roles, activity) or copied from a role is made in the Console: an
  app's token never makes those.
- **0.16.0** (2026-12-02): the new organization model's screens for an organization's own Owners (qAuth EXA-858), shown only
  while the tenant's setting is on (`GET /v1/orgs/{id}/org-model`; off or unreadable: every screen is as before and the new
  ones show nothing). `OrgMembers` gains each person's **built-in role** (Owner, Admin, Member; only an Owner changes it),
  the Owner rules in words (the last Owner can't leave, Owners are told, a change made by a key waits 24 hours), a
  confirmation before an Owner is removed, a banner for Owner changes that wait, and the undo links of removed Owners.
  A change that answers "pending" is shown as **waiting**, never as done. New screens: `OrgWaitingChanges` (list, approve,
  cancel: what qAuth says the person may), `OrgAppAccess` (who signs in to each app, per person), `OrgLevels` (an app's levels,
  "add the next level down", "children follow"), `OrgUndoLinks`; `OrgRoles` gains **Clone** (`POST /v1/orgs/{id}/roles/{role}/clone`).
  Also `useOrgModel(orgId)` (with `reload`). An Owner who gives up their own Owner role confirms first and the screens read their role again; an Admin who limits an app they sign in to only because it is open is warned; an undo link a person may not end is disabled with the reason. English and Arabic. **Update to 0.16.0** to use them; qAuth must have the `org-model` and
  `owner-undo` routes (EXA-858). Older screens keep working.
- **0.15.0** (2026-12-02): "Confirm it's you" asks the email check after an admin reset of the person's second steps:
  the first new second step (authenticator app, phone, passkey, recovery codes) also needs a code emailed to their
  verified email (`emailCheck` in `CONFIRM_NEEDED`; "Email a code" sends it with `POST /v1/me/confirm/email`; a recent
  sign-in never stands in for it). English and Arabic (qAuth EXA-765). **Update to 0.15.0:** older screens show
  that dialog without the code field (an empty confirm step) for a person whose second steps an admin reset.
- **0.14.0** (2026-12-01): `ResetSecondSteps`: an admin resets a person's second steps (the authenticator app, the
  phone, the recovery codes; passkeys only when ticked) and signs them out everywhere, after "Confirm it's you" when
  their sign-in isn't recent; qAuth emails the person. A panel with what the person has, or `compact` for a table row.
  `OrgMembers` offers it on each person (`POST /v1/orgs/{id}/members/{user}/second-steps/reset`, qAuth EXA-742).
- **0.13.1** (2026-11-27): `RecentActivity` names `passkey.added` (a passkey added on qAuth's page from your app) "Passkey added" (qAuth EXA-625).
- **0.13.0** (2026-11-26): `MyAccount`'s changes to how the person signs in, from your app's page without a recent
  sign-in, answer 403 `FRESH_SIGN_IN_REQUIRED` (qAuth EXA-489): the screens say so in plain words and offer "Sign in
  again" when you pass `onSignInAgain` to `<QAuthScreens>` (send the person to your sign-in, then back). Personal
  tokens are made only in qAuth's own My account: `MyTokens` lists and revokes them and says where they're made;
  "New token" shows only with `canCreate` (`MyAccount`'s `createTokens`), for qAuth's own apps.
- **0.12.0** (2026-11-26): "Confirm it's you" in `MyAccount`: a change to second steps runs at once and asks to
  confirm only when qAuth answers `CONFIRM_NEEDED`, in a small dialog with just what the person has (their password,
  plus a code when they have an authenticator app, or an existing passkey alone), the email shown read-only; never a
  set-up first. Adding, removing and setting up the authenticator app and a phone, removing a passkey and new recovery
  codes all use it (`useConfirm()` for your own changes). Where qAuth can make passkeys on the page (`passkeysHere`,
  qAuth's Console and Portal), "Add a passkey" makes one right there. Needs a qAuth server with `CONFIRM_NEEDED`.
- **0.11.0** (2026-11-26): instant sign-out. `<IdleWarning>` listens on the session's stream (through your
  `qauthProxy`; needs `@isdlc.ai/qauth` 0.25.0+, older versions poll) and ends at once when the session ends elsewhere;
  with `onSignIn` it says why ("You were signed out from another device", suspended, ...; English and Arabic) and
  returns to your sign-in after `returnAfterSeconds` (default 3). `pollSeconds`; `Transport.stream`.
- **0.10.0** (2026-11-26): `<MyAccount sessions={false} tokens={false} activity={false} onAddPasskey={…}>`: leave
  sections out, put your own (e.g. `<MyDevices />`) under the title as children, and show "Add a passkey" (your app
  starts a fresh sign-in; the passkey is made on the sign-in pages after the second step). `<MyDevices />` gets
  "Sign out all other devices" when this device is known (it stays signed in). Passkeys can be renamed
  (`PUT /v1/me/passkeys/{id}`; needs a qAuth server with that route). qAuth's own Console and Portal use
  these screens for their people's My account. English and Arabic.
- **0.9.1** (2026-11-26): `<OrgCompanySignIn>`: a "Public client (PKCE, no secret)" choice (no secret asked when ticked)
  and a warning listing the organization's apps in another directory, which company sign-in does not cover.
- **0.9.0** (2026-11-25): `<MyDevices session={sid} />`: pass your ID token's sid so this device is marked and stays
  signed in when signing out all TVs (without it, "Sign out all TVs" signs out every TV).
- **0.8.0** (2026-11-25): `RecentActivity` (My account › Security › Recent activity: the person's own sign-ins,
  refused attempts and security changes, from `GET /v1/me/activity`), part of `MyAccount`. English and Arabic.
- **0.7.1** (2026-11-25): counted words read right ("1 device", Arabic singular, dual and plural forms).
- **0.7.0** (2026-11-25): `<MyDevices />` (My account › Devices: every device with the counts against the app's
  limits, rename, mark shared, sign out one or all TVs, Add a device with a pairing code) and
  `<DeviceApproval code? clientId? />` (approve a TV's code from your app: the place first, the device's own name
  labelled, a warning on another network with a confirmation, number matching; at the limit the person picks a device
  to sign out). `ScreenError.data`. Needs a qAuth server with the 0.18 routes (`/v1/me/devices`).
- **0.6.1** (2026-11-24): works with `@isdlc.ai/qauth` 0.9 up to any 0.x (was 0.9.x only on npm's 0.x rules),
  including 0.13. No code change.
- **0.6.0** (2026-11-23): `MyAccount` gains "Personal access tokens" (also `<MyTokens />` alone): make a token from
  your own permissions (grouped; a group ticks all), choose when it expires, see and revoke your tokens.
- **0.5.0** (2026-11-22): `OrgMembers` shows every role a person holds (from every space), Edit roles uses
  qAuth's "can give" answer (roles you can't give are greyed out with the reason), invitations carry roles.
  Needs `@isdlc.ai/qauth` 0.9 and a qAuth server with `/givable-roles` (live on staging since 2026-11-19).
