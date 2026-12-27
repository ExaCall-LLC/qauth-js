# @isdlc.ai/qauth

Server-side SDK for products that use **qAuth**. Your backend:

- **verifies access tokens offline** (the issuer's published keys, no qAuth call) and protects
  routes with ready middleware;
- asks **what the person may do** (`can`, `permissions`), with a short cache;
- calls qAuth on behalf of the signed-in person, with **that person's own access token**:
  their organizations, members, roles, domains, API keys and audit log, so your customers'
  admins can manage their organization inside your product without ever seeing qAuth;
- validates API keys your customers' systems present to your API.

Node 20+ (20.3+ for the BFF kit; built-in `fetch` and WebCrypto), or any runtime that has both (Deno, Bun, workers).
One runtime dependency: [`jose`](https://github.com/panva/jose) for token signatures.

## Install

Public, no account or token needed:

```bash
npm install https://github.com/ExaCall-LLC/qauth-js/releases/download/qauth-v0.41.0/isdlc.ai-qauth-0.41.0.tgz
```

Every version is a release of [github.com/ExaCall-LLC/qauth-js](https://github.com/ExaCall-LLC/qauth-js/releases)
(MIT): tag `qauth-vX.Y.Z`, file `isdlc.ai-qauth-X.Y.Z.tgz`. The package name stays `@isdlc.ai/qauth`, so
imports don't change. To update, change both numbers in the address.

Apps that already use the `@isdlc.ai` registry can keep it (same versions):

```bash
npm config set @isdlc.ai:registry https://git.qapps.dev/api/packages/isdlc/npm/
npm install @isdlc.ai/qauth
```

## Quick start for a backend

```ts
import { QAuth, identityOf, errorResponse } from "@isdlc.ai/qauth";

// Your tenant's issuer and your app's client id: that's all. qAuth's API address
// comes from the issuer's discovery (qauth_api); tokens are checked offline by a
// Verifier for this issuer and client; permission answers are kept 60 s per person.
const qauth = new QAuth({
  issuer: "https://acme.qapps.dev",      // exactly as tokens carry it
  clientId: "<your app's client id>",    // the app whose tokens your API accepts
  apiKey: process.env.QAUTH_ORG_API_KEY, // optional: an organization's key for qauth.org(id)
});

// Express / Connect
app.use("/api", qauth.middleware());              // 401 + WWW-Authenticate when the token is refused
app.get("/api/notes", async (req, res) => {
  const who = identityOf(req)!;                   // { subject, clientId, issuer, expiresAt, claims, token }
  const org = req.get("x-org-id")!;
  if (!(await qauth.can(who, { app: NOTES_API_ID, org }, "notes:read"))) return res.status(403).end();
  res.json(await notesOf(org));
});

// Next.js route handler, Hono, workers (fetch-style)
export async function GET(request: Request) {
  try {
    const who = await qauth.authenticate(request);
    // …
  } catch (e) {
    return errorResponse(e);                      // 401 / 503 with the JSON envelope
  }
}
```

A tenant with several [sign-in authorities](../../docs/sign-in-domain.md#several-sign-in-authorities) has one issuer per authority: give each app its own, and an API that apps of two authorities call accepts both.

The issuer is trusted for tokens only; the API address it names must be a known qAuth host (`auth.qapps.dev`;
add yours with `trustedApiHosts`). Several clients, an audience, or an older qAuth server (its discovery has no `qauth_api`)? Pass your
own `verifier: new Verifier({ issuers, clientIds })` (below) and/or `baseUrl: "https://auth.qapps.dev"`.

Decide on **permission keys** (`notes:read`), never on role names: roles are data each
organization edits. Key your own data on `subject` (with `issuer`), never on email.

## Verify access tokens (offline)

```ts
const verifier = new Verifier({
  issuers: ["https://acme.qapps.dev", "https://shop.example.com"], // one per tenant you serve
  clientIds: ["web-client", "mobile-client"],
  audience: "notes-api",          // optional: also require this audience (unset = any audience; only clientIds restricts)
  clockToleranceSeconds: 60,      // default 60
  keysCooldownSeconds: 30,        // unknown key id: refetch the keys at most this often (default 30)
  keysMaxAgeSeconds: 600,         // refetch the keys this often anyway (default 600)
  discoveryCacheSeconds: 3600,    // keep each issuer's discovery this long (default 3600)
  failureBackoffSeconds: 5,       // after a failed discovery/key fetch, answer 503 at once this long (default 5)
  // algorithms: ["RS256"],       // narrow further (public-key only); default: what discovery publishes
  // keys: jwks,                  // fixed keys instead of discovery (tests, pinned keys)
});
const who = await verifier.verify(token); // Identity, or throws QAuthError
```

A token is accepted only when:

- its `iss` is one of `issuers`, exactly. Any other issuer is refused before anything is fetched. Issuers and
  the keys address must be `https://` (`http://` only for localhost / 127.0.0.1); redirects are never followed;
- it is signed with one of that issuer's keys (`jwks_uri` from `<issuer>/.well-known/openid-configuration`)
  with a public-key algorithm the issuer publishes (RS256, ES256, EdDSA…). `none` and HMAC are always refused;
- it is within `exp` / `nbf` (with the leeway), has `exp`, and `sub` is a non-empty string;
- it was issued to one of `clientIds`: its `client_id` (required; `azp` is never used instead);
- it is an **access token**. qAuth's ID tokens are signed with the same keys, carry `client_id` and `typ: JWT`
  too, so any token with an ID-token claim (`azp`, `at_hash`, `nonce`, `auth_time`, `sid`, `amr`) is refused, and so is a
  header `typ` other than `JWT` or `at+jwt` (no `typ` is fine).

Refusals are `QAuthError`s with status 401 and one of these codes (`TokenErrorCode`):
`TOKEN_MISSING`, `TOKEN_MALFORMED`, `TOKEN_EXPIRED`, `TOKEN_NOT_YET_VALID`, `WRONG_ISSUER`, `WRONG_CLIENT`,
`NOT_ACCESS_TOKEN`, `WRONG_AUDIENCE`, `BAD_SIGNATURE`. When the issuer's discovery or keys can't be fetched the answer is
503 `KEYS_UNAVAILABLE` (try again; it is not a sign-in problem). A failure is kept only for
`failureBackoffSeconds` (default 5), so a down issuer answers 503 at once instead of every request waiting.

Without `audience` any audience is accepted: the client (`client_id`) is what restricts tokens to your apps.
`Identity.sessionId` is not set for qAuth access tokens (they carry no `sid`); read the session id from the
ID token with `sessionIdOf(idToken)`.

Key rotation needs nothing from you: a token with a new key id makes the verifier refetch the keys
(at most once per cooldown), and a retired key stops verifying once it is gone from the JWKS.

## Middleware

- **Express / Connect** (also plain `node:http`): `verifier.middleware()` verifies the
  `Authorization: Bearer` token and puts the Identity on `req.identity` (`identityOf(req)`). Refused:
  401 with `WWW-Authenticate: Bearer realm="api", error="invalid_token", error_description="<code>"`
  (no `error` when no token was sent), and the JSON envelope. `middleware({ optional: true })` lets
  requests without a token through (no identity); a bad token is still refused.
- **Fetch-style** (Next.js route handlers, Hono, Deno, Bun, workers): `await verifier.authenticate(request)`
  returns the Identity or throws; `errorResponse(e)` turns the refusal into the same 401 / 503 `Response`.
- `bearerToken(header)` reads a well-formed `Bearer` header, if you build your own.
- `verifier.reset()` drops every cached discovery document and key set (they are fetched again on the next token).

## Permissions: can and permissions

```ts
await qauth.can(who, { app: appId, org: orgId }, "notes:read");   // true / false
await qauth.permissions(who, { app: appId, org: orgId });         // { roles, permissions, orgPermissions }
await qauth.orgs(who);                                            // [{ id, name, role }]
await qauth.forget(who);                                          // drop what is cached about the person
```

`who` is an Identity from the verifier, or the person's raw access token. These call qAuth with the
person's own token. `can` answers false when the person is not a member of the org (qAuth's 403/404);
a 401 (their session is over: signed out, idle, too long) still throws, so you can end your session too.

**Caching.** Answers are kept per person, app and organization for `permissionsCacheSeconds`
(default 60; `0` = always ask). Within that time an answer is reused **without asking qAuth again**:
a removed role, or the person's qAuth session ending (signed out, idle, too long), only shows after the
cache time. The access token itself is still checked offline on every request (expiry included). If an
action must see a session end at once, use `permissionsCacheSeconds: 0` or call `qauth.forget(who)` first. Concurrent questions
share one call; refusals and failures are never cached. The cache is keyed on the verified `sub`
(an Identity, or a raw token when the `QAuth` has a `verifier`); without a verifier a raw token's
answers are kept per token, never per an unverified `sub`.

## Caching API-key checks

`validateKey` asks qAuth every time by default, so a revoked key stops at once. A busy API may keep
answers briefly:

```ts
const qauth = new QAuth({ baseUrl, keyCacheSeconds: 30 }); // a revoked key then works up to 30 s more
const check = await qauth.validateKey(presentedKey, { app: appId });
if (!keyMay(check, appId, "records:read")) { /* 401 / 403 */ }
check.claims?.crm_id; // what the API's claim mappings pick out of the key's organization's metadata
                      // (a personal token: and its person's); present when `app` is named
qauth.forgetKeys(); // e.g. right after you revoked a key
```

Answers (valid or not) are kept per key and app, keyed on a SHA-256 of the key; the key itself is
never stored. Failures are never cached.

## Act as the signed-in person

```ts
import { QAuth, QAuthError } from "@isdlc.ai/qauth";

const qauth = new QAuth({ baseUrl: "https://auth.example.com" });

// In a request handler of YOUR backend, with the person's access token
// (from your session; never send it to the browser to call qAuth directly):
const me = qauth.as(accessToken);
const profile = await me.profile();            // { id, email, orgs: [{ id, name, role }] }
const org = me.org(profile.orgs[0].id);

await org.members.list();                       // { items, pagination }
// roles come from qAuth, with whether you may give each (no escalation)
const roles = await org.givableRoles(); // [{ id, name, space, spaceName, canGive, missing? }]
const nurse = roles.find((r) => r.name === "Nurse" && r.canGive);
await org.members.add({ email: "sara@shop.com", roleIds: [nurse.id], invite: true });
await org.members.setRoles(userId, [nurse.id]); // replaces the person's roles in every space
await org.members.remove(userId);

// Child organizations: any first admin (a new one is emailed, never a password back);
// a parent sees a child's people read-only and never manages them
const kids = await org.subOrgs.list();          // only the children you reach
const made = await org.subOrgs.create({ name: "Branch", adminEmail: "boss@branch.com" }); // made.invited
await me.org(made.org.id).members.list();       // read-only for the parent

// Invitations: the person accepts on qAuth's page (existing account, or a new
// one with a password they choose) and only then joins
await org.invitations.create({ email: "lina@shop.com", roleIds: [nurse.id], appId, returnUrl: "https://app.example.com/welcome" });
await org.invitations.list();          // pending / expired / locked / revoked
await org.invitations.resend(invitationId);
await org.invitations.revoke(invitationId);

// The org's own roles for one of your apps, from the app's permissions
const perms = await org.roles.permissions(appId);
const role = await org.roles.create(appId, { name: "Night shift", permissions: [perms.items[0].id] });
await org.assignments.set({ appId, userId, roleIds: [role.id] });
await me.permissions({ app: appId, org: org.id });  // { roles, permissions }

// Verified email domains (accounts at the domain become the org's managed accounts)
const { domain, record } = await org.domains.add("shop.com");
// publish a TXT record named `record` with the value `domain.token`, then:
await org.domains.verify(domain.id);

// API keys for the org's systems (the secret is shown once)
const { key, secret } = await org.apiKeys.create({ name: "Billing sync", apps: [appId] });
await org.apiKeys.revoke(key.id);

// Company sign-in (OpenID Connect; admins; for emails at the org's verified domains)
const { callbackUrl } = await org.sso.get();  // register this at the provider
await org.sso.set({ displayName: "Contoso account", issuer: "https://login.microsoftonline.com/<tenant>/v2.0",
  clientId, clientSecret, mode: "required" });  // or "optional"

// Settings, security, audit
await org.setSecurity({ mfaRequired: true });
await org.audit({ limit: 50 });

// My account (the person's own): password, authenticator, phone, recovery codes, sessions.
// Except the current password when changing it, qAuth asks for no proof (password, code, passkey) before a change: your app decides when an action needs a code (codes.send / codes.check).
await me.account.security();
await me.account.changePassword(current, next); // current: their password now ("" if they have none)
const { uri } = await me.account.authenticator.start();   // show as a QR code
await me.account.authenticator.verify("123456");
await me.account.authenticator.remove();
await me.account.phone.add("+966512345678"); await me.account.phone.verify(code);
const { codes } = await me.account.recoveryCodes(); // shown once
await me.account.sessions.list(); // only your app's own sessions
await me.account.sessions.endAll(); // signs out everywhere
// Answers to handle: 401 SESSION_ENDED (the sign-in is over: send the person to sign in again), 403 TOKEN_NEEDS_CLIENT
// (a security change with a token that names no client), 403 EMAIL_CHECK_NEEDED (error.data.emailCheck = the masked email;
// after an admin reset of second steps the first new one asks the code POST /v1/me/confirm/email sent: repeat with { emailCode }).

// Server to server: an organization's API key on its own org (scopes qauth:org:read,
// qauth:org:members, qauth:org:roles, qauth:org:audit; never settings, security,
// company sign-in, keys or the admin role)
await qauth.withKey(orgApiKey).org(orgId).members.list();

// On YOUR API: check a key one of your customers' systems sent you
const check = await qauth.validateKey(presentedKey, { app: appId });
if (!check.valid) { /* 401 */ }
```

## Records

Records are things of your app (workspace, project, ...) in a tree under the organization. Give a role on one
record and it holds on everything below it. A record is `"type:id"`; its types and roles are defined in your API.
Every call is on `qauth.org(orgId).records`, and the same with the organization first on `qauth.records` (`qauth.records.put(orgId, "project:p_1", { parent: "workspace:ws_1" })`).

```ts
const org = qauth.org(orgId);                                   // with your org API key
await org.records.put("workspace:ws_1");                        // directly under the organization
await org.records.put("project:p_1", { parent: "workspace:ws_1" });
await org.records.access.grant("workspace:ws_1", { user: userId }, "Builder");   // role by name; { key: keyId } for a key
await org.records.access.list("project:p_1");                   // page of { subject, role, on, inherited }
await org.records.access.listWithGiving("project:p_1");         // { rows: page as above, giving: { roles, mayGive: [{ role, within? }], canGive } }
await org.records.check([{ permission: "project:write", record: "project:p_1" }], { subject: { user: userId } });  // [{ allowed }]
await org.records.lookup("project", { permission: "project:read", subject: { user: userId } });  // { ids, nextCursor? }
await org.records.delete("workspace:ws_1", { cascade: true });  // { deleted: ["workspace:ws_1", "project:p_1"] }

// the signed-in person: add `record` to the scope (cached apart from the organization-level answer)
await qauth.can(who, { app: appId, org: orgId, record: "project:p_1" }, "project:write");
```

### Conditions

A role on a record can hold only under conditions: a time span (`validFrom`, `validUntil`), weekly `schedule` windows,
`ipRanges` (CIDR or one address) and a `rule` (a CEL expression over `attrs`). Every part given must be met.

```ts
const given = await org.records.access.grant("project:p_1", { user: userId }, "Builder", {
  conditions: { validUntil: "2027-01-31T23:59:59Z", ipRanges: ["203.0.113.0/24"], rule: "attrs.amount < 10000" },
});                                                              // { granted, created, conditions } (as stored; giving the role again replaces them)
const [r] = await org.records.check(
  [{ permission: "project:write", record: "project:p_1" }],
  { subject: { user: userId }, context: { ip: "203.0.113.7", attrs: { amount: 2500 } } },
);                                                               // { allowed, needs? }
await org.records.lookup("project", { permission: "project:write", context: { ip: "203.0.113.7" } });
await qauth.permissions(who, { app: appId, org: orgId, record: "project:p_1", context: { ip: "203.0.113.7" } }); // .conditional lists what still needs context
```

IP and rule conditions need your backend's org key on the call; from a browser they never pass. With a person's
token, the SDK adds your `apiKey` as `X-API-Key` next to it, but only on calls that carry a `context`; with no
`apiKey` configured the context is still sent, and the answer says `needs: ["trusted_context"]` (qAuth ignored
the ip and attributes because nothing vouched for them).

Context you leave out fails closed: a condition that needs an `ip` or an attribute is not met, and a false answer
carries `needs` (`"ip"`, `"attrs"`, `"attrs.amount"`) saying what was missing. Access list rows show `conditions`
and `expired`. Answers asked with a `context` are never cached by `qauth.permissions` / `qauth.can`.

Every call takes `app` (the API whose record types apply) when the caller has none of its own and more than one API
defines the type. A malformed record throws an `Error` before any request.

## Who may do what

- Only **members** of an organization can reach it; for anyone else qAuth answers
  "not found" (an admin of another organization, a person of another tenant).
- **Admins** manage the organization: settings, security, domains, API keys, the
  audit log, and people of any role.
- **Managers** manage people and the org's roles, but never the admin role (they
  cannot make anyone admin, nor change or remove an admin).
- **Members** read the organization, its apps and its domains.

Every change is recorded in your tenant's audit log with the person as the actor,
and your Automation rules see it like a change made in the qAuth Console.

## The proxy for the ready-made screens

`@isdlc.ai/qauth-screens` (members, invitations, roles, company sign-in, my account) call
YOUR backend, which forwards to qAuth with the person's token from your session:

```ts
import { qauthProxy } from "@isdlc.ai/qauth";
const proxy = qauthProxy({ baseUrl: process.env.QAUTH_URL!, mount: "/qauth",
  accessToken: async (req) => (await getSession(req))?.accessToken ?? null });
// Next.js: app/qauth/[...path]/route.ts
export const GET = proxy, POST = proxy, PUT = proxy, DELETE = proxy;
```

It passes only `/v1/me/*` and `/v1/orgs/*`, refuses `..` and encoded slashes, needs the header
`x-qauth-request: 1` on every change (CSRF), and never forwards cookies.

## Backend for frontend: sign-in, session and forwarding

For a browser app (a portal shell with micro-frontends) your backend can hold the person's tokens, so the browser
holds only an HttpOnly session cookie. `createBff` does the sign-in (PKCE S256, state, nonce, ID-token checks),
the server session (pluggable store, idle and absolute lifetimes, single-flight refresh with rotation, a new id at
every sign-in), logout (local, qAuth's end-session address, back-channel logout) and forwards the page's calls to
your product APIs with the person's access token:

```ts
import { createBff, MemorySessionStore } from "@isdlc.ai/qauth";

const bff = createBff({
  issuer: "https://acme.qapps.dev", clientId: "web-client-id", // no clientSecret: a qAuth app has none (PKCE)
  redirectUri: "https://portal.example.com/auth/callback",
  store: new MemorySessionStore(), // development only: give it Redis or a database (SessionStore: get, set, delete)
});
const auth = bff.handler("/auth"); // GET /auth/login, GET /auth/callback, POST /auth/logout, GET /auth/me, POST /auth/backchannel-logout
const api = bff.forwarder({
  mount: "/api", orgHeader: "x-org-id",
  upstreams: { qphone: { baseUrl: "https://api.exacall.com/qphone", paths: [/^\/v1\/.*$/] } }, // /api/qphone/v1/... -> upstream
});
// Next.js: export const GET = api, POST = api, PUT = api, PATCH = api, DELETE = api;
// Node: toNodeHandler(api, { origin: "https://portal.example.com" })
// your own code: const session = await bff.getSession(req) (null when signed out), bff.requireSession(req) (throws 401)
```

The forwarder follows `qauthProxy`'s rules (path allow-list, no traversal, the CSRF header on changes, no cookies
either way, JSON bodies capped, streams unbuffered). A person's access token has the app's client id as `aud`: a
product API checks issuer, signature and expiry with `Verifier`, then `qauth.permissions(token, { app, org })`.
The guide: [docs/backend-for-frontend.md](../../docs/backend-for-frontend.md) (at `/docs/backend-for-frontend`).

## Confirm an action with a code (action verification)

For a sensitive action in your app, such as a transfer, send a one-time code to the signed-in person's own phone or email (or ask for their authenticator app), on a template your tenant defined in the Console:

```ts
// in the app, signed in
const v = await qauth.as(token).verifications.start("Money transfer", { amount: "500", currency: "SAR" });
// show v.sentTo ("+966•••••5678") and a code box
const r = await qauth.as(token).verifications.check(v.requestId, code); // { status: "verified" }

// your backend, before moving the money
await qauth.as(token).verifications.consume(v.requestId, {
  template: "Money transfer",
  variables: { amount: "500", currency: "SAR" }, // exactly the values verified
}); // throws (409) unless verified by this person for these values, and never used before
```

The code always goes to the account's own verified phone or email; you can't choose the destination. Whether an action needs a new code each time is your app's choice.

### One-time codes for the actions your app chooses (`codes`)

Your app decides which actions need a code; qAuth never asks for one by itself. With the person's own access token (a JWT that names your app's client), your backend sends them a code (their verified email, or `via: "phone"` for a confirmed phone) and checks what they typed. A code is bound to the person, your app and the `purpose`; it works once, for 5 minutes, with 5 wrong tries. Both calls are in the Go SDK too (`Codes.Send`, `Codes.Check`).

```ts
const purpose = "Transfer 500 SAR"; // built from the facts of the action on your backend, never taken from the browser
const sent = await qauth.as(token).codes.send({ purpose });             // { id, via, to (masked), purpose, expiresAt }
// ...the person types the code (the screens' <CodeDialog> does it); in the request that does the action:
const answer = await qauth.as(token).codes.check({ id: sent.id, code, purpose }); // purpose is required
if (answer.valid) { /* do the action, once */ }
else { /* answer.reason: "wrong" (answer.triesLeft), "too_many_tries", "expired", "used", "not_found" */ }
```

A send or a check that comes too soon throws `QAuthError` 429 `RATE_LIMITED` with `retryAfter` (seconds). A person with no verified email (or confirmed phone) is a 422: `isNoWayToSendCode(error)`. Check on your backend, in the same request that does the action: the code is spent by its check, so a "valid" that only the browser saw proves nothing. See [docs/codes.md](../../docs/codes.md) (at `/docs/codes`).

## Step-up (confirm it's them before a sensitive action)

Switch on **Step-up** for the app (Console › app › Sign-in). Then, before a
sensitive action, send the person through sign-in again with `max_age=0`;
qAuth asks for a fresh second step (a remembered device doesn't count, and
someone with no second step sets one up).

```ts
import { stepUpParams, isFreshStepUp } from "@isdlc.ai/qauth";

const startedAt = new Date();               // keep it in your session
// redirect to your usual authorize URL, adding stepUpParams ({ max_age: "0" })
// … back on your callback, with the NEW access token:
const last = await qauth.as(newAccessToken).account.lastStepUp(clientId);
if (isFreshStepUp(last, startedAt)) { /* allow the action */ }
```

The record is kept per person and client, not per browser session, so
always compare it with your own `startedAt` and keep the window short.

## Idle sign-out (session rules)

An app's Sign-in settings can end sessions after so long idle and after a maximum length
(an organization can only make them stricter). qAuth ends sessions on time even when the
app is closed, and refuses to refresh an ended session; access tokens live 15 minutes, so
an ended session stops working within that.

Your screen's half, without the ready-made screens:

```ts
import { QAuth, watchIdle, sessionIdOf } from "@isdlc.ai/qauth";

const sid = sessionIdOf(idToken);
const me = new QAuth({ baseUrl }).as(accessToken).account; // server side, or call your proxy
const watch = watchIdle({
  sessionId: sid,
  source: {
    state: () => me.sessions.state(sid),
    activity: () => me.sessions.activity(sid),
    // instant sign-out: qAuth's stream says the moment the session ends elsewhere
    events: (signal) => me.sessions.events(sid, { signal }),
  },
  onWarn: ({ reason, secondsLeft }) => showCountdown(reason, secondsLeft), // reason: idle | max_length
  onActive: () => hideCountdown(),
  onEnded: (reason) => signOutLocally(reason), // signed_out | idle | max_length | suspended | replaced | ...
});
// "Stay signed in" → watch.stillHere()
```

Activity is shared by every tab of the session; times are seconds left, so a wrong device
clock doesn't matter. While the stream is down it reconnects with backoff and asks `state`
every `pollSeconds` (option; else qAuth's; else 45). `qauthProxy` passes the stream through
unbuffered. `@isdlc.ai/qauth-screens` has it ready as `<IdleWarning>`.

## Add a passkey from your app

People add another passkey on **your app's own page**: your page runs the browser's passkey creation
itself, and qAuth gives it a begin/finish ceremony through its API, with the person's access token from
your app's client. Every app a tenant registers is the tenant's own, so qAuth takes the browser's answer
from your page and checks it (see [Passkeys](https://auth.qapps.dev/docs/passkeys) for the whole design and why).

```ts
import { createPasskey, PasskeyStepNeeded, startPasskeyStep, verifyPasskeyStep } from "@isdlc.ai/qauth";

async function onAddPasskeyClick(accessToken: string) {
  const opts = { apiBase: "https://auth.qapps.dev", accessToken };
  try {
    const r = await createPasskey(opts); // mode: "auto" | "page" | "popup"
    if (r.result === "added") console.log(`Passkey added: ${r.name}`); // "cancelled": nothing changed
  } catch (e) {
    if (e instanceof PasskeyStepNeeded) {
      // qAuth asks for a step (e.ways names the ways): ask a code inline
      const s = await startPasskeyStep(opts, "email"); // or "code" (authenticator app), "sms"
      await verifyPasskeyStep(opts, { way: "email", step: s.step, code: prompt("Code") ?? "" });
      await createPasskey(opts);
    }
  }
}
```

`createPasskey` can throw `PasskeyStepNeeded` with `ways: ["email"]` for someone adding their first passkey: start and verify the `email` way as any other.

- **No fresh sign-in:** qAuth asks no proof or fresh sign-in before an app adds a passkey (the app decides when an
  action needs a code). The app setting `passkeyAddFreshness` is retired: ignored. `PasskeyStepNeeded` and the inline
  step helpers answer a step when one is asked.
- **Where:** your page's origin must be one of your apps' redirect URI origins (`https`; `localhost` only with
  the app's `passkeyAddDevOrigins`). CORS answers the four routes for those origins only.
- **One passkey for the tenant:** the passkey belongs to the tenant's passkey home (its issuer address), so it
  signs in on every app of the tenant. Browsers with Related Origin Requests (Chrome, Safari, Edge) make it on
  your page; Firefox gets a small qAuth pop-up on the home (`mode: "auto"`). Call `createPasskey` from a click.
- **Your server keeps the tokens?** Your page calls your own endpoints; they call
  `qauth.as(token).account.passkeys.begin({ origin })` and `.finish({ origin, ceremony, credential })`
  (and `.step` / `.verifyStep`), passing the options and the browser's answer through
  (`decodeOptions` / `encodeCredential` convert them).
- **Signed in twice?** Nothing to do: qAuth ties each access token to its own sign-in when it issues it.
- **Calling from your server?** Pass the person's browser too: `qauth.as(token, { userAgent, ip })` (headers
  `X-QAuth-Client-UA`, `X-QAuth-Client-IP`). The passkey's name, the notice email and the audit then show their
  browser (marked app-supplied), and the step's code and lockout counts are theirs, not your server's. They never
  grant access.
- **After it:** the activity log has `passkey.added` (app, origin, path), and the person is emailed a notice
  with a link to remove it.
- `addPasskey` (the embedded qAuth page of 0.28.0) is removed: use `createPasskey`.

## The tenant API with a management token

For your backend, with no person signed in: `qauth.withToken(managementToken)` gives `orgs`, `org(orgId)` (members, invitations, assignments, subOrgs, levels, first admin), `roles`, `apiLevels` and `checkAccess`. To ask whether a person still holds a permission: `await qauth.withToken(token).checkAccess(apiId, { orgId, userId, permission })` (`tenant.read`; never cached). Each method is one `/tenant` route and needs a right on the token; nothing here makes a key or a token. Listing an API's permissions and roles needs `tenant.apps` or another managing right, not `tenant.read` alone.

## Errors

Every refusal is a `QAuthError` with:

- `status`: the HTTP status (`0` when qAuth could not be reached or did not answer in time: code `UNAVAILABLE`, with `cause`);
- `code`: stable (`UNAUTHORIZED`, `FORBIDDEN`, `RESOURCE_NOT_FOUND`, `VALIDATION_ERROR`, `CONFLICT`, `RATE_LIMITED`…,
  and the token codes above);
- `message`: plain words you can show;
- `requestId`: qAuth's request id, for support;
- `retryAfter`: seconds to wait before trying again, when qAuth says so (429 and 503 with `Retry-After`);
- `fields`: per-field problems on a `VALIDATION_ERROR`.

qAuth calls never follow redirects (a redirect would carry the token or API key to another host): a 3xx is
`UNEXPECTED_REDIRECT`. An empty, `.` or `..` id is refused before anything is sent (400 `VALIDATION_ERROR`).

List answers carry `pagination` as qAuth sends it: `page`, `limit`, `total`, `total_pages`, `has_next`,
`has_previous` (`totalPages` is kept as a deprecated copy of `total_pages`).

`parseRetryAfter(header)` turns a `Retry-After` value (seconds or an HTTP date) into seconds, if you call
qAuth yourself.

```ts
try {
  await org.members.add({ email: "x@shop.com", role: "admin" });
} catch (e) {
  if (e instanceof QAuthError && e.status === 403) { /* not allowed */ }
}
```

## Not in this version

A "this device" marker in the session list (tokens don't name their session).

## Changes

- **0.73.3** (2026-12-27): `me.account.changePassword(current, next)` sends `current`: qAuth now checks it (EXA-2669). **Upgrade: earlier versions never send it, so their call is refused (`422 CURRENT_PASSWORD_REQUIRED`) for anyone who has a password.** The signature is unchanged. Nothing removed.
- **0.73.2** (2026-12-27): `createPasskey` sends its pop-up only to qAuth's own address (https, or http on this machine; no user name; the pop-up's path; the passkey's host); anything else answers `{result: "error"}` (qAuth EXA-2621). Nothing removed.
- **0.73.1** (2026-12-27): a renewal that fails on qAuth's side is never read as signed out. The forwarder answers 503 `REFRESH_UNAVAILABLE` instead of passing on the API's 401; `qauthProxy` answers 503 instead of failing when `accessToken` cannot renew; a sign-in that returns while qAuth is down answers 503, not `CODE_REFUSED`; `pollDeviceToken` keeps polling while qAuth is unavailable (qAuth EXA-2654). Nothing removed.
- **0.73.0** (2026-12-27): `pageOrigin` on `qauthProxy` and the backend-for-frontend forwarder, for an app behind a reverse proxy: its fixed public address, told to qAuth as the page a change is for (never build it from the request). Nothing removed.
- **0.72.2** (2026-12-27): `qauthProxy` and the backend-for-frontend forwarder tell qAuth which page a change is for (`x-qauth-page-origin`), so a passkey is offered only where it can work (qAuth EXA-2621). Nothing removed.
- **0.72.1** (2026-12-26): `qauthProxy` passes the browser's `Accept-Language` on, so qAuth's messages come in the person's language. Nothing removed.
- **0.72.0** (2026-12-26): for apps that create organizations from their own admin interface (qAuth EXA-2603). `org.existingOrgs.find(email, apiId)` (each row says `ownerEmailProven`) and `.bringIn(orgId, apiId, levelIds)` (also on the management-token client): the organizations a person already owns, and bringing one with no parent in an API under the tenant organization there. `sendInvitation: false` on `subOrgs.create`, `subOrgs.inviteFirstAdmin`, `orgs.create` and `org.inviteFirstAdmin` names a first admin and tells nobody until `resendFirstAdmin`. `Org.firstAdminStatus`. Needs a qAuth server with EXA-2603. Nothing removed.
- **0.71.0** (2026-12-26): the SDK can be asked for a second step when qAuth asks for it: `PasskeyStepNeeded` is no longer deprecated, and `startPasskeyStep` / `verifyPasskeyStep` also take `call`, `whatsapp` and `recovery` (new type `CodeStepWay`). Nothing removed.
- **0.70.0** (2026-12-23): the tenant API for a backend with a management token (qAuth EXA-1782): organizations and sub-organizations, members, invitations, roles, levels, and `checkAccess` / `CheckAccess`, what a person holds in an API now, by user id or email. Needs a qAuth server with EXA-1782 for `userId` and for a `tenant.read` token to run the check. Also: `subOrgs.byExternalId` refuses an empty id instead of listing every child. Nothing removed.
- **0.69.0** (2026-12-23; not released on its own, it is part of 0.70.0): a sign-in callback loaded twice at once now sends its code once (qAuth EXA-2251). The second load waits up to five seconds for the first and goes on to the requested page only if that sign-in worked; it sets no cookie. Optional new `SessionStore.take`: read and delete in one step (Redis `GETDEL`); without it `lock` is used, and a store with neither behaves as before across instances. A callback replayed by the same browser within a minute of a sign-in that worked is now redirected to the page instead of answering `STATE_EXPIRED`. Nothing removed.
- **0.68.2** (2026-12-23; not released on its own, it is part of 0.70.0): `toNodeHandler`: a request body over the forwarder's size limit now gets its 413 (qAuth EXA-2032). Without a stated length the connection was dropped and the browser saw only a network error. When a handler cancels the request body, or refuses a request (400 and above) before all of it arrived, the answer is sent, up to 1 MiB more of the request is read and thrown away, and the connection is closed, after at most two seconds. The browser gets the answer unless it goes on sending far beyond the limit. This also bounds the other refusals that never read the body (403, 404, 405, back-channel logout's 400), where a large unread body could hold the connection. A handler of your own that cancels the body and answers below 400 may see that answer cut off after those two seconds. Nothing removed.
- **0.68.1** (2026-12-22; not released on its own, it is part of 0.70.0): sign-out in the backend-for-frontend kit (qAuth EXA-2190, EXA-2060). Once the session record is deleted, a store that fails while tidying up no longer stops sign-out: the refresh token is revoked and the end-session address carries `id_token_hint` (a warning is logged). A failure before that still answers 503 and keeps the cookie. The `clientSecret` option of `createBff` is **deprecated and ignored**: an app people sign in to has no secret, and with one set qAuth refused to revoke the refresh token at sign-out. It is never sent now, at sign-in, refresh or sign-out, and a warning is logged at start. A revocation that fails is logged, without the token. Also: a store that fails while back-channel logout runs now answers 503 as documented (the request was rejected before), a store that fails at sign-in answers 503 too, and a failed read of the session lists is no longer taken for an empty list. Nothing removed.
- **0.67.1** (2026-12-22): fixes to `toNodeHandler` (qAuth EXA-1991). An upstream that breaks mid-stream now destroys the browser's connection, so the browser's read fails instead of looking complete. A slow reader no longer piles up `close` listeners; a browser that leaves before the answer no longer leaves the upstream stream open; the handler's promise never rejects (a response header Node refuses, or a handler that answers nothing, answers 500). An answer's headers are sent before its first byte, so a quiet event stream opens at once. On HTTP/1.0 a broken stream resets the connection, except on a Unix socket or on TLS this server terminates, where it closes like a whole answer. A HEAD answer ends at once. `qauthProxy` passes a 204, 205 or 304 on without a body instead of failing with a 500. Nothing removed.
- **0.67.0** (2026-12-22): `NewSubOrg.adminAppId` names the web or mobile app a child's first admin is emailed as when the child is created (qAuth EXA-1915). `OrgLevels` gains `apiAccess` and `accessNote`, answered by `setLevels`, and `partial`, set when part of the answer could not be read (absent then means unknown, not empty) (EXA-1912). Nothing removed.
- **0.66.0** (2026-12-22): a parent's key can name the app of a child's first-admin invitation (qAuth EXA-1906): `subOrgs.inviteFirstAdmin(childId, email, { appId })` sends it as that web or mobile app (its name, sign-in address and email channel). The key must be allowed to send as it: its organization can use the app, and, for a key naming APIs, the app uses every API the key names or calls only APIs the key names. Needs a qAuth server with this change; an older one ignores the field. Nothing else changes.
- **0.65.0** (2026-12-20): MCP servers call their APIs for the person (qAuth EXA-1843). New `ExchangeClient` (`new ExchangeClient({ issuer, clientId, clientSecret })`, then `exchange(agentToken, { resource, scope? })`: RFC 8693 token exchange with the server's own credential; a refusal is a `QAuthError` whose `code` is the OAuth error). New `VerifierOptions.trustedMcp` (at your API: accept the tokens trusted MCP servers got by exchanging an agent's token; `audience` = your API's id, exactly one issuer), `IdentityKinds.Exchanged` (`"exchanged"`), `Identity.exchanged` and `Identity.actChain` (also set on an agent's token: `[agentClient]`); `requireAgentPermission` accepts an exchanged identity. Additive; an exhaustive `switch` on `Identity.kind` must now handle `"exchanged"`. An agent verifier no longer takes a token that carries a nested `act` chain as an agent's. See [MCP servers](../../docs/mcp-servers.md#call-your-apis-for-the-person).
- **0.64.0** (2026-12-19): each app chooses a channel of every kind (qAuth EXA-1695). `SessionSettings.channels` (`SessionChannels {email?, sms?, whatsapp?, otp?}`: the id, or on a write the name, of one of your own channels of that kind; `""` = the tenant's default; a kind left out keeps the saved value). `emailChannel` is the older name of `channels.email` and keeps working. Additive: a channel left out of a save keeps its saved value (an older SDK that does not know `channels` clears nothing); `""` is the default. Changing a channel is a security setting. Upgrade notes: [Versioning](../../docs/versioning.md).
- **0.63.0** (2026-12-18): an MCP server takes its organizations' own keys (qAuth EXA-1588, part b). `acceptKeys: { client, app }` (with `acceptAgents`) makes the Verifier accept an organization's MCP key (`qmk_…`): it is checked with qAuth (`POST /auth/validate`, through `client.validateKey`) and is valid only for the MCP server `app` names. `verify(token, { clientIp })` passes the caller's address for a key's address list. The identity of a key has `kind: "key"`, `org`, `mcp`, the key's `permissions` (cut to the server's list) and `subject` `key:<id>`; `requireAgentPermission` works for both kinds. New types `AcceptKeys` and `VerifyOptions`; `KeyCheck.key.mcp` and `kind: "key"`. Additions only.
- **0.62.0** (2026-12-18): the first admin's invitation carries the person's name, language and phone (qAuth EXA-1601). `subOrgs.inviteFirstAdmin(childId, email, { name?, language?, phone?, idempotencyKey? })` and `NewSubOrg.adminName`, `adminLanguage` (`"ar" | "en"`) and `adminPhone` (E.164). The email greets the person by name and arrives in their language; a new account gets the name, the preferred language and the phone (not verified: qAuth sends no SMS or call for it); an existing account is never changed. A wrong value is a 422 with field errors; a resend keeps the details. Additions only.
- **0.61.0** (2026-12-18): MCP servers are their own kind of app in qAuth (EXA-1588). An agent's token now says which MCP server it is for and what kind of caller it is: `identity.mcp` (the token's `mcp` claim: the MCP server app's id; absent on a token made before) and `identity.kind` (`IdentityKinds.Agent` for an AI agent; `IdentityKinds.Key` is the kind of an organization's MCP key, which qAuth adds next; type `IdentityKind`). The token's permissions are the person's permissions in the APIs the server uses, cut to the server's list, so `requireAgentPermission` and `identity.permissions` read the cut list. A Verifier with `acceptAgents` now says plainly that a plain API key (`qak_…`) or a personal access token is not accepted at an MCP server (it was refused before as malformed). Additions only.
- **0.60.0** (2026-12-17): qAuth no longer asks for a proof, a code or a new sign-in before an action (EXA-1384): your app decides, with `codes.send` / `codes.check`. `Proof`'s `password`, `code` and `phoneCode` (and the same fields of `NewApiKey`, `NewPersonalToken`, `UpdateApiKey`, `UpdatePersonalToken`) are `@deprecated`, ignored and no longer sent; the proof arguments of `authenticator.remove`, `phone.remove`, `passkeys.remove`, `sessions.endAll` and `devices.signOutAll` are optional and ignored; `changePassword(current, next)` sends only the new password. `Proof.emailCode` stays (`authenticator.start`, `phone.add`, `recoveryCodes`). The answers `CONFIRM_NEEDED` and `FRESH_SIGN_IN_REQUIRED` no longer exist. New answers: 401 `SESSION_ENDED` (the token's sign-in is over), 403 `TOKEN_NEEDS_CLIENT` (a security change with a token that names no client), 403 `EMAIL_CHECK_NEEDED` with `error.data.emailCheck` (the first new second step after an admin reset). The app setting `passkeyAddFreshness` is retired (ignored). Nothing removed; upgrade notes in [Versioning](../../docs/versioning.md).
- **0.59.0** (2026-12-17): one-time codes for the actions your app chooses to confirm (qAuth EXA-1384). `qauth.as(token).codes.send({ purpose, via?, lang? })` sends the signed-in person a code (verified email by default, `via: "phone"` for a confirmed phone) and answers `{ id, via, to, purpose, expiresAt }`; `codes.check({ id, code, purpose })` answers `{ valid: true }` (the code is spent) or `{ valid: false, reason, triesLeft? }` (`wrong`, `too_many_tries`, `expired`, `used`, `not_found`). New types `SendCodeOptions`, `SentCode`, `CheckCodeOptions`, `CodeCheck`, `CodeReason`, `CodeVia` and `isNoWayToSendCode(error)` (a 422 for a person with no way to get the code). `purpose` is required on both calls. `qauthProxy` passes `POST /v1/codes` (never the check: your backend checks) and a 429's `Retry-After`, for the screens' `<CodeStep>`. Additions only.
- **0.58.0** (2026-12-16): who owns an account, and a level's Admin by level (qAuth EXA-1422). `Member.managedByOrgId` is the id of the organization that owns a managed account (`managedBy` is its name): show "Managed by X" only in other organizations. `MemberRole` and `MyOrgRole` gain `levelName` (and `MemberRole.levelId`): a level's built-in admin is now named just "Admin", so group by level when an app has more than one. Additions only.
- **0.57.0** (2026-12-15): an IP allow-list for an organization's API keys (qAuth EXA-1293). `validateKey(key, { clientIp })`: the address of the caller who presented the key, as your own trusted proxy saw it (never a header the caller can set); it is sent as `X-QAuth-Client-IP` and read only for a key with an address list (`key.addressLimited` is then true). A key used from an address it does not allow, or with none, makes `validateKey` throw a `QAuthError` (status 401) with code `KeyAddressErrorCode.NotAllowed` (`IP_NOT_ALLOWED`) or `KeyAddressErrorCode.Required` (`IP_REQUIRED`: no usable address was sent, your own fault; `IP_NOT_ALLOWED` means the customer used the key from another place); never kept in the cache, not a wrong-key attempt: don't count it as one. The key cache keeps one answer per key for a key without a list, and one per key and address for one with a list. Nothing changes for code that passes no `clientIp` and for keys without a list. Needs the qAuth with address lists; against an older one the header is ignored.
- **0.56.0** (2026-12-15): a deactivated person is allowed nothing (qAuth EXA-1260). `RecordAccessRow.deactivated` is true on the rows of a deactivated person (the role stays given and counts for nothing until they are reactivated). Checks, lookups and `can()` for a deactivated person answer not allowed from qAuth, with no `error`. Additions only.
- **0.55.0** (2026-12-15): keys made with your app's token have no special cap (qAuth EXA-1176). `NewApiKey.noExpiry` (a key that never ends; send `expiresAt` or `noExpiry`, never both or neither) and `NewApiKey.powers` (the organization's own qAuth permissions, only what the person holds, never the Owners power). `expiresAt` may be up to the API's limit, now 365 days by default. New `apiKeys.options(apps?)` returns `KeyOptions`: the API permissions of your app's APIs (`KeyPermissionChoice`, with `canGive`), the organization's own qAuth permissions (`KeyPowerChoice`), each API's limit (`KeyApiLimit`), `maxDays` and `neverOk`. Needs the qAuth with `GET /v1/orgs/{id}/key-options`.
- **0.54.0** (2026-12-14): verifications are a plain API (qAuth EXA-1159). `qauth.withToken(managementToken)` (a management token with the right `tenant.verifications`) gives a `BackendClient`: `startVerification({ to, via, template?, variables?, app?, locale? })` sends a code to a phone or an email by `sms`, `whatsapp`, `call` or `email` with qAuth's built-in message (nothing to set up; a template is optional) and returns the `id`; `resendVerification(id, via?)`; `checkVerification(id, code)` returns the verdict (`approved`, `wrong_code` with `triesLeft`, `expired`, `too_many_tries`). No proof and no tie to an action: your backend acts on the verdict. A tenant with no sender for the way gets 422 `via_unavailable`. `StartedVerification` gains `id` and `via`, `VerificationCheck` gains `verdict`. Additions only.
- **0.53.0** (2026-12-14): second-step ways and a phone set by your app (qAuth EXA-1160). `org.members.setPhone(userId, phone)` and `removePhone` and `NewMember.phone` save a member's number as NOT confirmed (the person's first correct code confirms it; until then it is never a second step; 403 when the app setting "Who can set a person's phone number" does not let apps); `org.setSecondStepMethods(methods | null)` narrows the ways an organization's people may use (`sms`, `whatsapp`, `call`, `email`, `authenticator`; it only tightens what each app accepts) and `Org.secondStepMethods` reads it; `account.setPreferredSecondStep(method)` picks the way sign-in opens on; `MySecurity` gains `phonePending`, `preferred`, `ways` (`SecondStepWay`) and `offered.phoneEdit`; types `MemberPhone`, `SecondStepWay`, `SecondStepMethod`. Additions only.
- **0.52.0** (2026-12-14): a parent names its child's first admin (qAuth EXA-1137). `subOrgs.inviteFirstAdmin(childId, email, { idempotencyKey })`, `resendFirstAdmin(childId)` and `cancelFirstAdmin(childId)` (the parent's own key with `qauth:org:suborgs`; direct children with no admin only: 409 `admin_exists` / `invite_pending`, 404 otherwise); type `FirstAdmin`. An existing account becomes the child's Owner at once; a new person is emailed an invitation and becomes Owner when they accept. Additions only.
- **0.51.0** (2026-12-14): a child organization needs no admin (qAuth EXA-1136). `NewSubOrg.adminEmail` is optional (left out: no admin, no invitation, no email, `invited` false) and `subOrgs.byExternalId` finds a direct child by your own id for it. Additions only (`adminEmail` is now optional in the type).
- **0.50.0** (2026-12-13): claims from your tenant's metadata (qAuth EXA-1114). `KeyCheck.claims` (what the API's claim mappings pick out of the key's organization's metadata, and for a personal token its person's; present, possibly empty, when `validateKey` names an `app`) and `MyOrg.claims` (API id -> claims, for the APIs the person uses in that organization). JSON types are kept; you get a copy of the kept answer. Tenants set the metadata and the mappings in the Console, the tenant API or the app definition file (`settings.claims`). Upgrade notes: [Versioning](../../docs/versioning.md).
- **0.49.0** (2026-12-13): app-branded invitation and access emails (qAuth EXA-1113). `Invitation.fromAppId` and `appName` say which web or mobile app an invitation is sent as; `SessionSettings.emailChannel` and `inviterShown` set the app's own email channel and who the emails name. Additive: send the settings you read back, as before.
- **0.48.0** (2026-12-13): hand over an organization's admin role (qAuth EXA-1100). `org.handovers.start({ email, then: "remove" | "member", outgoing })`, `list(open)` and `cancel(id)`; types `NewHandover`, `Handover`, `HandoverStarted`, `HandoverThen`. The new admin joins as a member now and becomes the admin when they first sign in; nothing changes for the current admins until then. Signed-in admins only (a key gets 403). Additions only. The named person with an account must accept first (a pending item in My account or an emailed link), a handover can wait for a second Owner (`awaiting_approval`, `offered`).
- **0.47.0** (2026-12-13): `Org.adminCount` and `Org.hasAdmin` (qAuth EXA-1099): how many admins an organization has; `hasAdmin: false` is "No admin yet", an organization your tenant created before its admin was known. Additions only.
- **0.46.0** (2026-12-13): "when someone is already signed in to another app" and "coming back after being away" are two settings again (qAuth EXA-1105). `SessionSettings.singleSignOn` (`let_in`, `quick_check` = a quick check every time, `full_sign_in`, or "" = not chosen) and `OrgSessionSettings.singleSignOn` (`quick_check` or `full_sign_in`); `reverifyOnReuse` is "coming back" under `let_in` (minutes, `never`, `default`), and `"always"` is saved as `singleSignOn: "quick_check"`. Upgrade notes: [Versioning](../../docs/versioning.md).
- **0.45.0** (2026-12-12): a product's token may end only its own sessions and devices (qAuth EXA-1095). `account.devices.list()` shows only your app's devices (`otherDevices` counts the rest), `devices.signOut` and `update` work on your app's own devices only (403 `NOT_YOUR_SESSION`), and `devices.signOutAll(opts, proof?)` takes the person's `Proof` (403 `CONFIRM_NEEDED` without it). `account.sessions.list()` lists only the sessions your app signed in (the access token's `client_id`; the count of the person's others, no detail, is in the answer's `meta.otherSessions`), and `account.sessions.end(id)` ends your app's own sign-in on that session: any other session of the person is 403 `NOT_YOUR_SESSION`, as for a token that names no client (an opaque token). `account.sessions.endAll(proof?)` now takes the person's `Proof`: from your app without one qAuth answers 403 `CONFIRM_NEEDED` (what to ask is in `error.data`), or send the person to qAuth's `/ui/signout` page. qAuth's own My account is unchanged. Upgrade notes: [Versioning](../../docs/versioning.md).
- **0.44.0** (2026-12-11): AI agents of any person of a tenant (qAuth EXA-1082, part B). `Identity` has `org` (the organization the person chose when they let the agent in) and `permissions` (their permissions in your API there, the token's `permissions` claim; `undefined` when qAuth left the list out because it is over 2048 bytes: ask `GET /v1/me/permissions` with the agent's token). New `requireAgentPermission(identity, permission)`: returns, or throws a 403 `FORBIDDEN` or a 403 `PERMISSIONS_NOT_CARRIED` (`PermissionsNotCarried`). Agent tokens last at most ten minutes and qAuth re-checks the person on every refresh. Agents approved before this (no organization) get `invalid_grant` on refresh and must be approved again.
- **0.43.0** (2026-12-11): edit and switch off keys and tokens (qAuth EXA-1083). `apiKeys.update` takes `expiresAt` and `noExpiry` (earlier always works; later or none needs the person's `Proof`; an ended key is never extended: 409 `KEY_EXPIRED`). New `tokens.update(id, {name, permissions, expiresAt, noExpiry, ...Proof})`, `tokens.disable(id)` and `tokens.enable(id)` for personal tokens: only qAuth's own My account (a Console or Portal session) may call them; with a product's token qAuth answers 403. `qauthProxy` passes `PATCH` (mount it as `PATCH = proxy` too). Setup keys are made with a setup key, not with this SDK, so there are no setup-key calls here.
- **0.42.1** (2026-12-11): BFF kit hardening (qAuth EXA-1085, same changes in the Go kit): logout answers 503 `STORE_UNAVAILABLE` (cookie kept) when the store fails and revokes the latest refresh token, read again under the refresh lock; the back-channel logout token-id lock lives 60 s and the id is recorded only after the sessions ended; `Upstream.paths` patterns must be anchored (`^...$`) or `forwarder` throws; `errorRedirect` puts `error=` before any `#fragment`; answers that are not event streams are capped by `maxResponseBytes` (default 10 MiB, else 502 `UPSTREAM_TOO_LARGE`); past 50 sessions per qAuth session or person the oldest session ends instead of falling out of reach of back-channel logout.
- **0.42.0** (2026-12-11): MCP servers behind qAuth (qAuth EXA-1082): `Verifier` option `acceptAgents` accepts the signed access tokens AI agents get for your MCP server (an `act` claim naming the token's own client; `clientIds` may then be empty), with exactly one pinned issuer and `audience` (your MCP server's address) required; `Identity.agent` says which kind it was. Other tokens are checked as before. See [Put your MCP server behind qAuth](https://auth.qapps.dev/docs/mcp-servers).
- **0.41.0** (2026-12-11): the backend-for-frontend kit: `createBff` (`login`, `callback`, `logout`, `me`, `backChannelLogout`, `getSession`, `requireSession`, `handler`, `forwarder`), `SessionStore` (get, set, delete, optional `lock`) and `MemorySessionStore` (development only), `toNodeHandler`, `safeReturnTo`, and `Verifier.verifySigned` (ID and logout tokens). Needs Node 20.3+ (`AbortSignal.any`). Additions only (qAuth EXA-1081).
- **0.40.0** (2026-12-10): `records.access.listWithGiving` (`RecordGiving`, `RecordMayGive`): the access list plus which roles the record takes and which the caller may give, and within what conditions. Record grant conditions and request context: `RecordConditions`, `RecordContext`; `records.access.grant(..., { conditions })`, `conditions` and `expired` on access rows, `context` on `records.check`, `records.lookup` and `Scope` (never cached), `RecordCheckResult.needs`, `Effective.conditional`, `Effective.cacheable` (false: a role on the record has dates or a schedule, so `permissions` and `can` don't keep that answer) (qAuth EXA-1047).
- **0.39.0** (2026-12-10): doc comments only: on the new organization model a child may hold a chain of levels (its top directly below one of the parent's), and the parent has rights over the top only (qAuth EXA-1056). No behaviour change.
- **0.37.0** (2026-12-10): `org.records` (put, get, delete, access.list/grant/revoke, check, lookup) and `Scope.record`: one record's roles and permissions for the signed-in person (`Effective.record`, `.recordRoles`) (qAuth EXA-1047).
- **0.36.0** (2026-12-09): `org.apiKeys.update`, `.disable` and `.enable`; `ApiKey.disabledAt`, `.disabledBy` and `.pausedAt` (qAuth EXA-1033).
- **0.35.0** (2026-12-08): `org(child).deleteFromApp(api?)`: on the new organization model a parent's key deletes a child from one app (levels, roles, parent row and access there go; with no app left it is soft-deleted) (qAuth EXA-1003).
- **0.34.0** (2026-12-08): `NewOrgSpec.api` and `.level` on create: on the new organization model a child is made in one API (`api`, with a key only its own API;
  left out, the only API the parent holds levels in) at one `level` (left out: directly below the parent's). Callers that send neither keep working (qAuth EXA-1002).
- **0.33.0** (2026-12-07): `MyOrg.roles` (`MyOrgRole`) and `Effective.viaOwner`: under the new organization model an Owner's computed
  power is visible to apps: the built-in Admin of every level the organization holds, marked `viaOwner: true` (qAuth EXA-939).
- **0.32.0** (2026-12-02): `Proof.emailCode`: after an admin reset of a person's second steps, the first new one also asks
  for the code `POST /v1/me/confirm/email` sent to their verified email (`CONFIRM_NEEDED`'s `data.emailCheck`; qAuth EXA-765).
- **0.31.0** (2026-11-30): personal tokens from your app (qAuth EXA-626): `tokens.create` takes the person's confirm step
  (`password`, `code`, `phoneCode`) and works with your app's token when its `personalTokensFromApp` setting is on (only your
  own API, ending within the API's limit, `createdVia` names your app); `tokens.list`/`revoke` with your app's token reach only
  the tokens it made. `SessionSettings.personalTokensFromApp` and the organizations' `personalTokensFromApp` (only false).
- **0.30.0** (2026-11-28): `qauth.as(token, { userAgent, ip })` (`BrowserDetails`, optional) sends the person's browser
  (`X-QAuth-Client-UA`, `X-QAuth-Client-IP`) on every call, for the passkey's name, the notice email, the audit and the
  inline step's limits; never for access (qAuth EXA-640).
- **0.29.0** (2026-11-28): **breaking:** `addPasskey` (the embedded qAuth page) is removed. `createPasskey({ apiBase, accessToken })`
  (browser): add a passkey on your own page (begin/finish through qAuth's API; qAuth's pop-up on the tenant's passkey home where the
  browser has no related origins, Firefox); the inline check `confirmWithPasskey`, `startPasskeyStep`, `verifyPasskeyStep`
  (`PasskeyStepNeeded` when a check is asked); server helpers
  `account.passkeys.begin / finish / step / verifyStep`. `SessionSettings.passkeyAddFreshness` (retired, ignored), `passkeyAddDevOrigins`;
  `embedPasskeyPage` / `embedPasskeyDevOrigins` are retired (always false) (qAuth EXA-630).
- **0.28.0** (2026-11-28): `addPasskey({ signInHost, clientId, mode })` (browser): people add another passkey without
  leaving your page. It opens qAuth's "Add a passkey" page on your app's sign-in host in a frame (or a pop-up in
  Firefox), and resolves `{ result: "added" | "cancelled" | "error", name? }`, taking the result only from the sign-in
  host's origin. The app's `embedPasskeyPage` setting must be on. `SessionSettings.embedPasskeyPage` and
  `embedPasskeyDevOrigins` (localhost origins, development only) are new (qAuth EXA-625).
- **0.27.0** (2026-11-27): minting or revoking an organization's API key with your app's token (`apiKeys.create`, `apiKeys.revoke`) needs a recent sign-in to your app (the platform's `freshSignInMinutes`) or a step-up there, else 403 `FRESH_SIGN_IN_REQUIRED`; minting then asks the person to confirm it's them (`password`, `code`, `phoneCode`; 403 `CONFIRM_NEEDED`). Your app revokes only keys it minted (a Console key or another app's: 403). The key may use only your app's own APIs (403 otherwise), never qAuth's `qauth:org:*` scopes (403: make those in the Console), and `expiresAt` is required, at most the API's limit (default 90 days; 422). Keys carry `createdVia` (`appId`, `clientId`; null for Console keys), also in `validateKey` (qAuth EXA-627).
- **0.26.3** (2026-11-26): comments only: `invite` on adding a member or creating a child now says what qAuth does: a new account is emailed a single-use link (7 days) to choose its password; no password is ever emailed or returned.
- **0.26.2** (2026-11-26): docs only: changes to how the person signs in (password, authenticator app, phone, passkeys, recovery codes) made with your app's token need a recent sign-in to your app with their own credentials (the platform's `freshSignInMinutes`) or a step-up there, else 403 `FRESH_SIGN_IN_REQUIRED`: send them to sign in again, then retry. A password in the request never stands in for it, and the token must be a JWT access token (opaque tokens can't). Personal tokens are made only in qAuth's own My account (Console, Portal): `tokens.create` with your app's token gets 403; list and revoke still work. Reads and sign-outs are not affected (qAuth EXA-489).
- **0.26.1** (2026-11-26): each API has its own list of levels: `LevelRef` and `levels` name that API's levels; `Org.levelId` is always empty (deprecated) and `NewSubOrg.levelId` is refused when set (give `levels`); `levelName` is the organization's level name when it is the same in every API. `MyOrg.internalByLevel` says one of its levels is internal (`isInternal` stays its own flag).
- **0.26.0** (2026-11-26): "confirm it's you", one rule for every change to second steps: `authenticator.start(proof)`
  and `phone.add(phone, proof)` take a proof now; a person with an authenticator app confirms with their password and a
  code (`{ password, code }`), others with their password. A missing part is a 403 `CONFIRM_NEEDED`. Needs a qAuth
  server with it.
- **0.25.1** (2026-11-26): docs only: an organization key may have only qAuth scopes (`qauth:org:*`) and no API permission; such a key is for qAuth's organization routes and can't use your API.
- **0.25.0** (2026-11-26): instant sign-out. `watchIdle` takes `source.events` (qAuth's session stream,
  `me.account.sessions.events(sid, { clientId, signal })`) and calls `onEnded` the moment the session ends, for any
  reason; it reconnects with backoff and polls `state` every `pollSeconds` while the stream is down (option, else
  qAuth's `pollSeconds` in the state answer, else 45). `qauthProxy` passes the session's stream through unbuffered.
  `SessionEnd` adds `access_removed`, `suspended`, `replaced`; `SessionState.pollSeconds`; `StreamResponse`.
- **0.24.0** (2026-11-26): the sign-in page and "verify again when the shared sign-in is reused" in `SessionSettings`
  (`signinForm`, `skipChooser`, `skipLastEmail`, `skipPasskeyAutofill`, `emailCodeSignIn`, `skipCompanyByDomain`,
  `reverifyOnReuse`: `ReverifyOnReuse` = minutes or `"always" | "never" | "default"`) and in an organization's stricter
  `OrgSessionSettings`.
- **0.23.0** (2026-11-26): company sign-in and domains. `SSOSpec.publicClient` (a client without a secret, PKCE, such
  as another qAuth tenant's web client), `SSOConnection.publicClient`, `SSOState.otherDirectoryApps` (apps the
  organization can use that sign in from another directory: company sign-in does not cover them), and
  `AddedDomain.txtName` / `txtValue` (the TXT record to publish).
- **0.22.0** (2026-11-26): child organizations from the parent. `subOrgs.create` takes `externalId` and
  `{ idempotencyKey }` (a retry answers the same child; another request with the key is 409); `org(child).rename`,
  `setExternalId` and `setLevels` (a direct child, from its parent: `org.suborgs.manage` / `org.suborgs.create`, or the
  parent's key with the new scope `qauth:org:suborgs`).
- **0.21.0** (2026-11-25): `devices.list` marks `current` only for the `session` you pass (no guessing);
  `devices.signOutAll` takes `session` and answers 400 unless your device is named (`session`/`keep`) or `includeCurrent`.
- **0.20.0** (2026-11-25): the audit log. `AuditEntry` gains its own id (`uid`), who (`actorType`, `actorDisplay`, `actingOrgId`), what
  (`targetType`, `targetName`, `changes` before/after), the result (`result`, `reason`), where (`ip`, `userAgent`,
  `requestId`) and its place in the chain (`seq`, `hash`); `org.audit()` takes the audit log's filters (`AuditQuery`:
  `type`, `group`, `actor`, `target`, `result`, `app`, `ip`, `request`, `from`, `to`); `account.activity()` reads the
  person's own recent activity. Additions only.
- **0.19.0** (2026-11-25): `me.account.devices.signOutAll` keeps the calling device unless `includeCurrent`; `list`
  marks `current` from `session` (your ID token's sid), else your token's client's most recently active session.
  `SessionSettings.idleByType` and `OrgSessionSettings.idleByType` (idle per device type; TVs never idle by default).
- **0.18.0** (2026-11-25): sessions and devices. `me.account.devices`: `list({ app })` (every device with the counts
  against the app's limits; `current` marks this one), `update(id, { name, shared })`, `signOut(id)`,
  `signOutAll({ type, app, keep })`, `pairingCode(appId, { clientId })` (Add a device; needs a recent sign-in),
  `lookup(code)` (place, `choices` for number matching, `otherNetwork`) and `approve(code, { number, confirmPlace,
  signOut, clientId })` / `deny(code)` (409 `CONFIRM_PLACE`, 409 `SESSION_LIMIT` with the sessions in `error.data`,
  403 `FRESH_SIGN_IN_REQUIRED`).
  `org.members.devices / endDevice / endDevices` (admins), `org.sessionSettings.get / set` (stricter only).
  Device side: `startDeviceSignIn` (with `matchNumber` to show), `pollDeviceToken`, `pairDevice`. `QAuthError.data`.
- **0.17.0** (2026-11-25): child organizations. `org.subOrgs.list()` and
  `org.subOrgs.create({ name, adminEmail | noAdmin, levels, isolatedDirectory, levelId, invite })`: the first admin may be
  anyone, you too (an existing account is added as it is; a new one is emailed, no password comes back).
  `org.members.resetPassword(userId, { password, changeRequired })` (your own organization). A parent organization
  never manages a child's people: it sees them read-only, and adding, removing, resetting or giving roles there
  answers 403. `org.newAdmin` is deprecated (your tenant sets a new admin). `RoleSpec.levelId` and
  `AppRole.levelId`; `Org` gains `parentOrgId`, `levelId`, `levelName`, `externalId`, `isInternal`. Types
  `NewSubOrg`, `CreatedSubOrg`, `PasswordReset`. Additions only.
- **0.16.0** (2026-11-24): levels per product. `MyOrg` gains `parentOrgId`, `levelName`, `isInternal` and
  `levels` (API id -> your tenant's levels there, top first); `GivableRole` gains `levelId`, `levelName`,
  `builtIn` and `reason`; `org.levels()` and `org.newAdmin(email)` (a child's direct parent sets its new admin:
  an existing member gets the roles, anyone else is invited by email; never a password). Types `LevelRef`,
  `OrgLevels`, `NewAdminResult`. Additions only.
- **0.15.0** (2026-11-24): `org.branding` (`get`, `set`, `remove`: the white-label look, as the Go SDK has) and
  `org.design` (`get`, `set`, `reset`, `addPicture`): the organization's sign-in page design with its layout (simple
  or split, form at the start or end), form-side settings, side-panel blocks and the platform's limits. Types
  `Branding`, `BrandingSpec`, `Design`, `DesignBlock`, `DesignView`, `DesignFile`.
- **0.14.0** (2026-11-24): `new QAuth({ issuer, clientId, apiKey? })`: set up from your tenant's issuer and your
  app's client id alone. qAuth's API address is read once from the issuer's discovery document (`qauth_api`; the
  document must name the issuer, the address must be https://, http:// only on localhost; redirects never followed;
  a failed read is tried again after `discoveryRetrySeconds`, default 5), and a `Verifier` for that issuer and client
  is built and used by `permissions()`/`can()`/`orgs()` (`qauth.verifier`, `qauth.verify()`, `qauth.authenticate()`,
  `qauth.middleware()`). `apiKey` + `qauth.org(id)` (or `withKey()` without an argument) for machine calls;
  `qauth.apiUrl()`. The API address is pinned: `qauth_api` must be a trusted qAuth host (`DEFAULT_TRUSTED_API_HOSTS`:
  auth.qapps.dev; `trustedApiHosts` for staging or your own qAuth; otherwise `UNTRUSTED_API`). Needs a qAuth server with `qauth_api` in discovery (otherwise set `baseUrl`). Nothing removed:
  `new QAuth({ baseUrl })` works as before.
- **0.13.0** (2026-11-24): backends. `Verifier` (offline access-token check: issuers, clientIds, audience, leeway,
  discovery and key rotation), `verifier.middleware()` for Express/Connect, `verifier.authenticate(request)` +
  `errorResponse(e)` for fetch-style handlers, `identityOf`, `bearerToken`, `verifier.reset()`. `qauth.can()`, `qauth.permissions()`,
  `qauth.orgs()`, `qauth.forget()` with a per-person cache (`permissionsCacheSeconds`, default 60; `verifier` option).
  `validateKey` cache (`keyCacheSeconds`, default 0 = live as before) and `forgetKeys()`. `QAuthError` gains
  `retryAfter` (and `parseRetryAfter`); a network failure or timeout is now a `QAuthError` (status 0, `UNAVAILABLE`) instead of a raw
  fetch error. The Verifier takes only access tokens (`client_id` required; ID tokens refused: `NOT_ACCESS_TOKEN`);
  https:// issuers and keys only (http:// on localhost); a 5 s backoff after a failed key fetch. qAuth calls never
  follow redirects (`UNEXPECTED_REDIRECT`); empty / `.` / `..` ids are refused before sending. `Pagination` now types
  what qAuth sends (`total_pages`, `has_next`, `has_previous`); `totalPages` was never filled before and is now a
  deprecated copy of `total_pages`.
  **Node 20+** (was 18): token verification needs WebCrypto, and so does `validateKey`, which now hashes keys
  with it for its cache. New dependency `jose`. Nothing removed or renamed.
- **0.11.0** (2026-11-23): personal access tokens. `as(token).tokens.choices(orgId)`, `.create({ orgId, name,
  permissions, expiresAt })`, `.list()`, `.revoke(id)`. A token is checked like an API key (`kind: "pat"`) and never
  holds more than its person does at that moment. Nothing removed.
- **0.10.0** (2026-11-23): API keys hold permissions. `apiKeys.create({ permissions, expiresAt })`; `validateKey`
  answers `permissions` (API id → permission keys, live), `owner` (organization or the tenant) and `kind`; helper
  `keyMay(check, apiId, "records:read")`. Older keys (`scopes`, `apps`) keep working. Nothing removed.
- **0.9.0** (2026-11-22): roles from every space. `org.givableRoles()`, `org.members.setRoles()`, `roleIds` on
  `members.add` and `invitations.create`, `roles` on members. The one-word `role` / `setRole` still work
  (deprecated). Nothing removed.
