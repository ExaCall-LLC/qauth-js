/**
 * @isdlc.ai/qauth — server-side SDK for products that use qAuth.
 *
 * Your product's BACKEND calls qAuth on behalf of the signed-in person,
 * with that person's own access token. Every call is that person acting,
 * with exactly the rights they have:
 *
 *   const qauth = new QAuth({ issuer: "https://acme.qapps.dev", clientId: "web-client-id" });
 *   const who = await qauth.verify(accessToken); // offline token check (Identity)
 *   const me = qauth.as(accessToken);          // the signed-in person
 *   await me.profile();                        // who they are + their orgs
 *   const org = me.org(orgId);                 // one of their organizations
 *   await org.members.list();
 *   await org.members.add({ email: "sara@shop.com", role: "manager", invite: true });
 *
 * qAuth's API address comes from the issuer's discovery document
 * (`qauth_api`); `baseUrl` sets it by hand instead (older qAuth servers,
 * local development without the edge).
 *
 * Only members of an organization can reach it (anyone else gets
 * "not found"). Inside it: admins manage the org; managers manage people
 * (never the admin role); members read.
 *
 * Never call qAuth from a browser with this SDK: tokens and API keys stay
 * on your server. Node 20+ (or any runtime with fetch and WebCrypto).
 */

export type Role = "admin" | "manager" | "member";

/** Paging of a list answer, as qAuth sends it. */
export interface Pagination {
  page: number;
  limit: number;
  total: number;
  total_pages: number;
  has_next: boolean;
  has_previous: boolean;
  /** @deprecated qAuth sends `total_pages`; this copy of it is kept for older code. */
  totalPages: number;
}

/** A list answer: the items plus paging (stable from v1). */
export interface Page<T> {
  items: T[];
  pagination: Pagination;
}

/**
 * One role of the person in an organization (`MyOrg.roles`). `viaOwner`:
 * held only because they are an Owner (the built-in Admin of a level the
 * organization holds; computed on every read, never stored).
 */
export interface MyOrgRole {
  id: string;
  name: string;
  /** The API's id (absent: an organization role). */
  app?: string;
  levelId?: string;
  /** A level's built-in admin is named just "Admin": group by level when an app has more than one. */
  levelName?: string;
  viaOwner?: boolean;
}

export interface MyOrg {
  id: string;
  name: string;
  role: Role;
  /**
   * The person's roles here: the ones given to them and, for an Owner under
   * the new organization model, the built-in Admin of every level the
   * organization holds in an app, marked `viaOwner: true`. Build contexts
   * from this (absent from an older qAuth).
   */
  roles?: MyOrgRole[];
  /** The parent organization (absent: a top organization). */
  parentOrgId?: string;
  /** Its level name when it is the same in every API it has levels in (each API has its own list: read `levels`). */
  levelName?: string;
  /**
   * The organization's own stored flag only: set by your tenant's admins.
   * An organization internal only through a level has `internalByLevel`
   * true instead; for "internal for any reason" check both.
   */
  isInternal: boolean;
  /** One of its levels in some API is internal (derived; see `isInternal`). */
  internalByLevel?: boolean;
  /**
   * Its levels in each API (API id -> that API's own levels, top first).
   * Empty: no levels (everything works as without levels).
   */
  levels: Record<string, LevelRef[]>;
  /**
   * The claims each API's mappings pick out of this organization's and the
   * person's metadata (API id -> claims; JSON types kept). Only for the APIs
   * the person uses here (they hold a role there) that have mappings with
   * values (absent otherwise, and from an older qAuth).
   */
  claims?: Record<string, Record<string, unknown>>;
}

/** One level of an API's own list (Operator, Provider, Customer…). */
export interface LevelRef {
  id: string;
  name: string;
}

/** What setting a child's new admin did (never a password). */
export interface NewAdminResult {
  /** An existing member who got the admin roles. */
  userId?: string;
  /** An invitation went to the email. */
  invited: boolean;
  invitationId?: string;
}

/** What happens to the current admins when the new admin first signs in. */
export type HandoverThen = "remove" | "member";

/** Starts an admin handover (EXA-1100). */
export interface NewHandover {
  /** The new admin: an account that exists, or a new one. */
  email: string;
  /** Email a new account a link to choose a password. */
  invite?: boolean;
  /** `"all"` or empty: every current admin; else one admin's user id. */
  outgoing?: string;
  /** `remove`: they leave the organization; `member`: they stay as ordinary members. */
  then: HandoverThen;
}

/** One admin handover. `status`: pending (waiting for the new admin's first sign-in), completing, completed, cancelled or expired. */
export interface Handover {
  id: string;
  orgId: string;
  newUserId: string;
  newEmail: string;
  outgoing: string[];
  outgoingEmails: string[];
  allAdmins: boolean;
  then: HandoverThen;
  status: "awaiting_approval" | "offered" | "pending" | "completing" | "completed" | "cancelled" | "expired";
  needsAccept?: boolean;
  acceptedAt?: string;
  approvedBy?: string;
  startedBy: string;
  startedAt: string;
  expiresAt: string;
  endedAt?: string;
  result?: string;
}

/** The answer to starting a handover (`initialAdminPassword` is shown once). */
export interface HandoverStarted {
  handover: Handover;
  adminExisting: boolean;
  initialAdminPassword?: string;
  invited: boolean;
  warnings?: string[];
}

/** An organization's levels in each API (API id -> level ids). */
export interface OrgLevels {
  orgId: string;
  levels: Record<string, string[]>;
  /**
   * The organization's access to the API a level change was made in; absent on a read, and when
   * it could not be read after the change (`partial`).
   */
  apiAccess?: "active" | "pending" | "off";
  /** Says so when a level was given and the access is not active. */
  accessNote?: string;
  /**
   * The change is stored, but part of this answer could not be read. What is absent is then
   * unknown, not empty (an app missing from `levels`, `apiAccess`): read the levels again.
   */
  partial?: boolean;
}

export interface Profile {
  id: string;
  login: string;
  name?: string;
  email?: string;
  orgs: MyOrg[];
}

export interface Org {
  id: string;
  tenantId: string;
  name: string;
  /** A second sign-in step for this org's people in every app (stricter only). */
  mfaRequired: boolean;
  /** The ways this org's people may use for the second step; absent = whatever each app accepts. It only narrows. */
  secondStepMethods?: SecondStepMethod[];
  /** Its managed people may also join other organizations. */
  membersMayJoinOthers: boolean;
  /** Your own id for it, if set. */
  externalId?: string;
  /** The parent organization (absent: a top organization). */
  parentOrgId?: string;
  /** @deprecated Always empty: levels are per API (`org.levels()`). */
  levelId?: string;
  /** Its level name when it is the same in every API it has levels in. */
  levelName?: string;
  /** The organization's own stored flag only (set by your tenant's admins); internal through a level shows `internalByLevel`: check both for "internal for any reason". */
  isInternal?: boolean;
  /** One of its levels in some API is internal (derived, in lists). */
  internalByLevel?: boolean;
  /** How many admins it has (the new model: Owners and Admins); present when you read one organization or list them. */
  adminCount?: number;
  /** False is "No admin yet": created by your tenant before its admin was known; the tenant adds the first admin. */
  hasAdmin?: boolean;
  /** "not_invited" while the first admin is named and not invited yet (`sendInvitation: false`); in lists. */
  firstAdminStatus?: "not_invited";
  createdAt: string;
}

/** A new child organization (`org.subOrgs.create`). */
export interface NewSubOrg {
  name: string;
  /**
   * Its first admin (optional): left out, the child has no admin, no
   * invitation and no email. Anyone, you or someone of your organization too.
   * An existing account is added as it is; a new one gets its sign-in details
   * by email (never in the answer to an organization).
   */
  adminEmail?: string;
  /** The explicit form of leaving `adminEmail` out; not together with an `adminEmail`. */
  noAdmin?: boolean;
  /**
   * The first admin's display name (optional, with `adminEmail`): the name of a new account and
   * the greeting in its email. An existing account's name is never changed.
   */
  adminName?: string;
  /**
   * The first admin's language, `"ar"` or `"en"` (optional): the email and the accept page use it,
   * and it becomes a new account's preferred language.
   */
  adminLanguage?: "ar" | "en";
  /**
   * The first admin's phone in E.164, e.g. `+966501234821` (optional): saved on a new account as
   * not verified. qAuth sends no SMS or call for it; the person verifies it later as usual.
   * A wrong value is a 422 with field errors.
   */
  adminPhone?: string;
  /**
   * The web or mobile app the first admin's email is sent as (optional, with `adminEmail`).
   * Your key must be allowed to send as it (403 otherwise; 422 when the id is not one of the
   * tenant's web or mobile apps). Left out with an organization's key, qAuth picks an app the
   * key may send as. When it may send as none and an email is due, the answer is 422 and
   * nothing is created: naming one would not help, the tenant has to open a sign-in app to the
   * key's organization.
   */
  adminAppId?: string;
  /**
   * Levels per API (API id -> ids of that API's own levels), each directly
   * below one of the parent's levels there (new organization model: or below another level
   * the child holds, a chain with no gaps whose top sits below the parent's; the parent has
   * rights over the top only). Left out: in each API, the level directly below
   * the parent's lowest level that has one below it.
   */
  levels?: Record<string, string[]>;
  /**
   * New organization model: the API (id) it is made in. A key can only use its own APIs;
   * left out, it is the only API the parent holds levels in. Not together with `levels`.
   */
  api?: string;
  /** New organization model: its level in `api`; left out, the level directly below the parent's there. */
  level?: string;
  /** Its own new account pool (white label); otherwise the parent's. */
  isolatedDirectory?: boolean;
  /** Your own id for it (optional): unique in your tenant, at most 200 characters. */
  externalId?: string;
  /** @deprecated The old single level: refused when set. Give `levels`. */
  levelId?: string;
  /**
   * Email the first admin (a new account gets a single-use link to choose its
   * password; no password in the email or the answer). Always on for a new account when an organization creates its
   * child: it never sees a password. Your tenant needs a default email channel.
   */
  invite?: boolean;
  /**
   * `false` (with `adminEmail`): name the first admin and tell nobody. Nobody is an admin until
   * you send the invitation (`resendFirstAdmin`) and the person accepts it. The answer has
   * `adminUserId` and `invitationStatus: "not_sent"`, the same whether or not the address has an
   * account; a new person gets no account yet and can't sign in. For an organization's API key,
   * or a management token on the new organization model. Left out: as before.
   */
  sendInvitation?: boolean;
}

/** A child organization just created. */
export interface CreatedSubOrg {
  org: Org;
  /** Only for your tenant's own admins, when the account was new and not emailed: show once. Never from a parent. */
  initialAdminPassword?: string;
  /** The email already had an account in the pool: it was reused. */
  adminExisting: boolean;
  /** The first admin was emailed. */
  invited?: boolean;
  /** With `sendInvitation: false`: the id the first admin has, or will have. */
  adminUserId?: string;
  /** With `sendInvitation: false`: the invitation kept for later. */
  invitationId?: string;
  invitationStatus?: "not_sent";
}

/** What naming a child's first admin did (`subOrgs.inviteFirstAdmin`, `resendFirstAdmin`). */
export interface FirstAdmin {
  orgId: string;
  /** Set when the email already had an account: it became the child's Owner at once. */
  userId?: string;
  adminExisting: boolean;
  /** A new person was emailed an invitation; they become the child's Owner when they accept. The link never comes back to you. */
  invited?: boolean;
  invitationId?: string;
  expiresAt?: string;
  /** With `sendInvitation: false`: nothing was sent; `userId` is the id the person has or will have. */
  invitationStatus?: "not_sent";
  warnings?: string[];
}

/** One level an organization holds in an API. */
export interface ExistingOrgLevel {
  id: string;
  name: string;
}

/** An organization a person is already an Owner of (`existingOrgs.find`). */
export interface ExistingOrg {
  orgId: string;
  name: string;
  /** It can use the API today. */
  hasAccess: boolean;
  /** The levels it holds in the API. */
  levels: ExistingOrgLevel[];
  /** Its parent in the API is the organization you asked about. */
  underThisParent: boolean;
  /**
   * From `find` only (`bringIn` names no address): the person proved the address you asked about
   * (a link or a code emailed to it). When false, confirm with the person before using this
   * organization.
   */
  ownerEmailProven?: boolean;
  /** It has no parent in the API: `existingOrgs.bringIn` can put it under the tenant organization there. */
  canBringIn: boolean;
}

/** A member's password reset: `updated`; `emailed` is always false (kept for compatibility). */
export interface PasswordReset {
  updated: boolean;
  emailed: boolean;
}

/** One role a person holds in an organization, from any space. */
export interface MemberRole {
  id: string;
  name: string;
  /** "organization" (running the organization) or an API app's id. */
  space: string;
  spaceName: string;
  /** The level of an app role. A level's built-in admin is named just "Admin": group by level when an app has more than one. */
  levelId?: string;
  levelName?: string;
}

/** A role of the organization and whether the caller may give it (decided by qAuth). */
export interface GivableRole {
  id: string;
  name: string;
  description?: string;
  /** "organization" or an API app's id. */
  space: string;
  spaceName: string;
  /** A starter role every organization gets. */
  starter?: boolean;
  /** This organization's own role. */
  own?: boolean;
  /** What it lets people do, as names. */
  orgPermissions: string[];
  permissions: string[];
  canGive: boolean;
  /** Why it can't be given: what the caller lacks (names). */
  missing?: string[];
  /** The role's level (absent: floating) and its name. */
  levelId?: string;
  levelName?: string;
  /** The level's built-in Admin (always every permission of that level). */
  builtIn?: boolean;
  /** Why it can't be given here: the organization lacks its level for that API. */
  reason?: string;
}

export interface Member {
  id: string;
  login: string;
  name?: string;
  email?: string;
  /** @deprecated One-word summary kept for older apps; use `roles`. */
  role: Role;
  /** Every role the person holds here, from every space. */
  roles?: MemberRole[];
  /** The organization permissions those roles add up to (keys). */
  orgPermissions?: string[];
  /** A managed account (its email is at a domain the org verified). */
  managed: boolean;
  managedBy?: string;
  /** The id of the organization that owns the account (`managedBy` is its name): show "Managed by X" only in other organizations. */
  managedByOrgId?: string;
  [k: string]: unknown;
}

export interface NewMember {
  email: string;
  givenName?: string;
  familyName?: string;
  /** @deprecated Use `roleIds`. Default "member". */
  role?: Role;
  /** Roles to give at once (ids from `givableRoles()`); you can't give more than you hold. */
  roleIds?: string[];
  /**
   * Email the person through your tenant's own email channel: a new account
   * gets a single-use link (7 days) to choose its password, never a password;
   * an existing account a note that it joined.
   */
  invite?: boolean;
  /**
   * The person's number, when your app knows it (with the country code). It is
   * saved as not confirmed: the first correct code the person types at sign-in
   * confirms it, and until then it is never a second step. 403 when the app
   * setting "Who can set a person's phone number" does not let apps.
   */
  phone?: string;
}

/** A member's phone as your app set it (`org.members.setPhone`). */
export interface MemberPhone {
  /** The confirmed number, else the one waiting to be confirmed. */
  number?: string;
  /** The person typed the first correct code. An unconfirmed number never counts as a second step. */
  confirmed: boolean;
  /** `app`, `admin` or absent (the person set it). */
  setBy?: string;
  /** The way the person's sign-in opens on. */
  preferred?: string;
}

/** The second-step ways: text message, WhatsApp, phone call, email code, authenticator app. */
export type SecondStepMethod = "sms" | "whatsapp" | "call" | "email" | "authenticator";

/** One second-step way with the person's state, in My account. */
export interface SecondStepWay {
  method: SecondStepMethod | "recovery";
  status: "ready" | "not_set_up" | "unconfirmed" | "backup";
  preferred: boolean;
}

/** An app named in an answer about sign-in access. */
export interface AccessApp {
  appId: string;
  name: string;
}

/** The member an invitation gave access to. */
export interface InvitedMember {
  id: string;
  login: string;
  name?: string;
}

export interface AddedMember {
  user: { id: string; login: string; email?: string };
  /** Set only when a NEW account was created and invite was false: show it once. */
  initialPassword?: string;
  /** The email already had an account in the directory: it was reused. */
  existing: boolean;
  /** An invitation email went out through your channel. */
  invited?: boolean;
  /** An invitation made without an email channel: the link comes back once, to hand to the person. */
  acceptUrl?: string;
  /** The organization they join when they accept. */
  joinsOrgId?: string;
  /** Limited apps of the roles given that the person was let in to. */
  accessAdded?: AccessApp[];
  /** Those the caller may not add them to (an Owner does). */
  accessNotAdded?: AccessApp[];
}

/** An organization's white-label sign-in look (logo, colours, light or dark, language) and its design. */
export interface Branding {
  appId?: string;
  orgId?: string;
  displayName?: string;
  accent: string;
  background: string;
  mode: "auto" | "light" | "dark";
  language: "auto" | "en" | "ar";
  hasLogo: boolean;
  logoUrl?: string;
  design: Design;
  updatedAt?: string;
}

/** Changes a look. `logo` is base64 (PNG, JPEG or WebP); empty colours inherit; no `design` keeps the saved one. */
export interface BrandingSpec {
  displayName?: string;
  logo?: string;
  removeLogo?: boolean;
  accent?: string;
  /** The page background, #rrggbb. */
  background?: string;
  mode?: "auto" | "light" | "dark";
  language?: "auto" | "en" | "ar";
  design?: Design;
}

/** A text in English and Arabic (plain text). */
export interface I18nText {
  en: string;
  ar: string;
}

/**
 * A side-panel block: heading (text, size, align, color), text (text, align,
 * color), image (image = a picture's hash, alt, width, align), list (items,
 * color), link (label, url: https only, style link|filled|outline, align) or
 * spacer (size). `id` is the block's own.
 */
export interface DesignBlock {
  id: string;
  type: "heading" | "text" | "image" | "list" | "link" | "spacer";
  text?: I18nText;
  size?: "s" | "m" | "l";
  align?: "start" | "center" | "end";
  color?: string;
  image?: string;
  alt?: I18nText;
  width?: number;
  items?: { en: string[]; ar: string[] };
  label?: I18nText;
  url?: string;
  style?: "link" | "filled" | "outline";
}

/** A sign-in look's layout, form-side settings and side panel. Empty values inherit. */
export interface Design {
  layout?: "simple" | "split";
  /** Logical: mirrors in Arabic. */
  formSide?: "start" | "end";
  /** The form side's colour, #rrggbb. */
  panelBackground?: string;
  text?: string;
  corners?: "sharp" | "soft" | "round";
  button?: "filled" | "outline";
  /** One of `DesignView.limits.fonts`. */
  font?: string;
  securedBy?: boolean;
  /** The sign-in step's own title and subtitle (empty = qAuth's words). */
  texts?: { en: { title: string; subtitle: string }; ar: { title: string; subtitle: string } };
  panel?: {
    background: { kind: "color" | "gradient" | "image"; color?: string; from?: string; to?: string; angle?: number; image?: string; overlay?: string; overlayOpacity?: number };
    blocks: DesignBlock[];
  };
  phone?: "hidden" | "banner";
}

/** An organization's look as qAuth answers it: its own, what it inherits, the platform's limits. */
export interface DesignView {
  level: "tenant" | "app" | "org";
  own: boolean;
  look: Branding;
  inherited: Branding;
  inheritedFrom: { level: "builtin" | "tenant" | "app" | "org"; id?: string; name?: string };
  limits: { fonts: string[]; logoMaxKb: number; imageMaxKb: number; maxBlocks: number; shortTextMax: number; longTextMax: number; listItemsMax: number };
  name?: string;
}

/** A picture kept for designs; designs name it by `hash`. */
export interface DesignFile {
  hash: string;
  contentType: string;
  size: number;
}

export interface OrgDomain {
  id: string;
  orgId: string;
  domain: string;
  /** Put this value in a TXT record at _qauth-verify.<domain>, then call verify(). */
  token: string;
  /** Set once the TXT record was found. */
  verifiedAt?: string;
  createdAt: string;
}

export interface Invitation {
  id: string;
  orgId: string;
  email: string;
  /** @deprecated Use `roleIds`. */
  role: Role;
  /** Roles the person gets on accepting. */
  roleIds?: string[];
  appId?: string;
  returnUrl?: string;
  /** "not_sent": a first admin named and not invited yet (`sendInvitation: false`); no link works. */
  status: "pending" | "accepted" | "revoked" | "locked" | "not_sent";
  /** Pending but past its 7 days: resend it. */
  expired: boolean;
  invitedBy: string;
  invitedByName?: string;
  /** The web or mobile app the invitation is sent as (branding, sign-in address, email channel). */
  fromAppId?: string;
  appName?: string;
  createdAt: string;
  expiresAt: string;
  acceptedBy?: string;
  acceptedAt?: string;
}

export interface NewInvitation {
  email: string;
  /** @deprecated Use `roleIds`. Default "member". */
  role?: Role;
  /** Roles the person gets on accepting (ids from `givableRoles()`); checked now, given then. */
  roleIds?: string[];
  /** The app they are invited to (shown on qAuth's page). */
  appId?: string;
  /** "Continue" after accepting; must be on one of the app's own addresses. */
  returnUrl?: string;
  /**
   * Default true: qAuth emails the link through your tenant's email channel.
   * false: deliver it yourself; acceptUrl comes back once.
   */
  send?: boolean;
}

export interface SentInvitation {
  invitation: Invitation;
  sent: boolean;
  /** Only with send=false. Shown once; whoever has it can accept. */
  acceptUrl?: string;
  /** `"access_given"`: the person is already a member and was given access to the app, so there is no invitation. */
  outcome?: "invited" | "access_given";
  member?: InvitedMember;
  accessGiven?: boolean;
  notified?: boolean;
  apps?: string[];
  accessNotAdded?: AccessApp[];
}

export interface SSOConnection {
  orgId: string;
  kind: "oidc";
  displayName: string;
  issuer: string;
  clientId: string;
  mode: "optional" | "required";
  /** The client secret is stored by qAuth's engine and never returned. */
  secretSet: boolean;
  /** A public client (PKCE, no secret), e.g. another qAuth tenant's web client. */
  publicClient?: boolean;
  callbackUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface SSOState {
  connected: boolean;
  /** Register this redirect address at the company's provider. */
  callbackUrl: string;
  connection?: SSOConnection;
  /** Apps the organization can use that sign in from another directory: company sign-in does not cover them. */
  otherDirectoryApps?: SSOOtherApp[];
}

/** An app the organization can use whose people sign in from another directory. */
export interface SSOOtherApp {
  id: string;
  name: string;
  directoryId: string;
  directoryName: string;
}

export interface SSOSpec {
  /** What people see, e.g. "Contoso account". */
  displayName: string;
  /** e.g. https://login.microsoftonline.com/<tenant id>/v2.0 */
  issuer: string;
  clientId: string;
  /** Required the first time (unless a public client); omit to keep the stored one. */
  clientSecret?: string;
  /**
   * A public client (PKCE, no secret). Also assumed when no secret is given
   * to a qAuth issuer (its discovery serves qauth_api and takes token auth
   * method "none"); never for another provider.
   */
  publicClient?: boolean;
  /** optional (default): a button; required: no password sign-in or reset. */
  mode?: "optional" | "required";
}

/** What to publish to prove the org owns the domain. */
export interface AddedDomain {
  domain: OrgDomain;
  /** The DNS name of the TXT record: _qauth-verify.<domain>. Its value is domain.token. */
  record: string;
  /** The TXT record's name (same as record). */
  txtName?: string;
  /** The TXT record's value (same as domain.token). */
  txtValue?: string;
}

export interface ApiKey {
  id: string;
  /** "" for the tenant's own keys. */
  orgId: string;
  kind?: "m2m" | "pat";
  /** A personal token's person. */
  userId?: string;
  /** API permission ids the key may use. */
  permissions?: string[];
  name: string;
  /** The first characters, to recognise a key. */
  prefix: string;
  scopes: string[];
  apps: string[];
  createdAt: string;
  expiresAt?: string;
  revokedAt?: string;
  /** Someone switched the key off by hand (apiKeys.disable): refused on every use until enabled. Apart from pausedAt. */
  disabledAt?: string;
  disabledBy?: string;
  /** Stopped by the system (its organization was suspended, or its maker is gone): resumed or adopted, never enabled. */
  pausedAt?: string;
  /** The app whose token minted the key (the organization API) or the personal token (EXA-626); null when made in qAuth's Console or Portal. */
  createdVia?: KeyCreatedVia | null;
}

/** The product that minted a key: its app and the OAuth client_id of the person's token. */
export interface KeyCreatedVia {
  appId: string;
  clientId: string;
}

/** What apiKeys.update changes; a field left out stays. qAuth asks no proof for it (your app decides when a change needs a code: `codes.send` / `codes.check`). */
export type UpdateApiKey = {
  name?: string;
  /** The key's whole new list of API permission ids (only your own API's). */
  permissions?: string[];
  /**
   * A new end date (EXA-1083): stays within the API's limit counted from now for a key your app made, and is
   * refused for a key that already expired (409 KEY_EXPIRED: make a new one).
   */
  expiresAt?: string;
  /** Take the end date away (not for a key made from an app). */
  noExpiry?: boolean;
} & LegacyProof;

/**
 * What tokens.update changes (EXA-1083); a field left out stays. qAuth asks no proof for a change.
 * Only qAuth's own My account (a Console or Portal session) may call these routes: with a product's access token qAuth
 * answers 403, so they are for code running inside the Console or Portal, not for a product's backend.
 */
export type UpdatePersonalToken = {
  name?: string;
  permissions?: string[];
  expiresAt?: string;
  noExpiry?: boolean;
} & LegacyProof;

/** One API permission a key made by your app may carry. */
export interface KeyPermissionChoice {
  id: string;
  key: string;
  name: string;
  group: string;
  apiId: string;
  apiName: string;
  levelName?: string;
  /** False when the person doesn't hold it (no escalation). */
  canGive: boolean;
}
/** One of the organization's own qAuth permissions a key may carry. */
export interface KeyPowerChoice {
  key: string;
  name: string;
  group: string;
  canGive: boolean;
}
/** One API's limit on keys made from an app. */
export interface KeyApiLimit {
  apiId: string;
  apiName: string;
  maxDays: number;
}
/** What a key made by your app may carry and how long it may live. */
export interface KeyOptions {
  permissions: KeyPermissionChoice[];
  powers: KeyPowerChoice[];
  apis: KeyApiLimit[];
  /** The latest end a new key may have, in days (the strictest of the APIs). */
  maxDays: number;
  /** A key may also never end. */
  neverOk: boolean;
}

export interface NewApiKey {
  name: string;
  /** API permission ids the key may use (never more than you hold; only the organization's own levels' and floating ones). */
  permissions?: string[];
  /**
   * qAuth's organization-API scopes (qauth:org:*). A key with only scopes (no
   * permission) is for qAuth's organization routes: no API accepts it
   * (/auth/validate answers 401).
   */
  scopes?: string[];
  /** App ids the key is for; the org must be able to use each of them. */
  apps?: string[];
  /**
   * Required when your app mints the key (the organization API), unless
   * `noExpiry`: at most the API's limit (default 365 days), else 422.
   */
  expiresAt?: string;
  /** The key never ends. Accepted while no API of the key lowers the limit below 365 days (`apiKeys.options().neverOk`); never with `expiresAt`. */
  noExpiry?: boolean;
  /** The organization's own qAuth permissions the key carries (`apiKeys.options().powers`): never more than the person holds, never the Owners power. */
  powers?: string[];
  /** @deprecated qAuth no longer asks for a proof; ignored (and not sent). Your app decides when to ask a code (`codes.send` / `codes.check`). */
  password?: string;
  /** @deprecated qAuth no longer asks for a proof; ignored (and not sent). */
  code?: string;
  /** @deprecated qAuth no longer asks for a proof; ignored (and not sent). */
  phoneCode?: string;
}

/** One API's permissions a person may put in a personal token. */
export interface TokenChoice {
  apiId: string;
  apiName: string;
  permissions: Permission[];
}

export interface NewPersonalToken {
  orgId: string;
  name: string;
  /** Permission ids from tokens.choices(); only ones the person holds (from your app: only your own API's). */
  permissions: string[];
  /** From your app: at most the API's limit (default 90 days); left out, that limit. */
  expiresAt?: string;
  /** @deprecated qAuth no longer asks for a proof; ignored (and not sent). Your app decides when to ask a code (`codes.send` / `codes.check`). */
  password?: string;
  /** @deprecated qAuth no longer asks for a proof; ignored (and not sent). */
  code?: string;
  /** @deprecated qAuth no longer asks for a proof; ignored (and not sent). */
  phoneCode?: string;
}

export interface MintedApiKey {
  key: ApiKey;
  /** The key itself. Shown ONCE: hand it over now, qAuth keeps only a hash. */
  secret: string;
}

export interface App {
  id: string;
  name: string;
  [k: string]: unknown;
}

export interface Permission {
  id: string;
  key: string;
  name: string;
  group?: string;
  [k: string]: unknown;
}

export interface OrgPermission {
  key: string;
  name: string;
  group: string;
}

export interface AppRole {
  id: string;
  appId: string;
  /** Empty for the app's built-in roles; the org's id for its own roles. */
  orgId?: string;
  name: string;
  description: string;
  /** Permission ids of the app. */
  permissions: string[];
  /** Organization-management permission keys granted alongside the app role. */
  orgPermissions?: string[];
  /** Its level (absent: a floating role). */
  levelId?: string;
  createdAt: string;
}

export interface RoleSpec {
  name: string;
  description?: string;
  /** Permission ids of the app. */
  permissions: string[];
  /** Optional qAuth organization-management permission keys. */
  orgPermissions?: string[];
  /**
   * Its level (your tenant's level id): it holds only that level's
   * permissions plus floating ones, and is given only where the organization
   * has the level. Left out: a floating role (floating permissions only).
   */
  levelId?: string;
}

export interface PersonRoles {
  userId: string;
  login: string;
  name?: string;
  roleIds: string[];
}

export interface AuditEntry {
  id: number;
  type: string;
  actor?: string;
  actorName?: string;
  /** person, api_key, platform_admin, setup_key or system. */
  actorType?: string;
  /** The actor's name at the time (email, key name). */
  actorDisplay?: string;
  /** The organization through which a parent acted on a child organization. */
  actingOrgId?: string;
  targetType?: string;
  target?: string;
  targetName?: string;
  /** success, refused or failed. */
  result?: "success" | "refused" | "failed";
  /** Why it was refused or failed (a short code). */
  reason?: string;
  /** The fields a change touched, before and after (secrets redacted). */
  changes?: Record<string, { before: unknown; after: unknown }>;
  ip?: string;
  userAgent?: string;
  requestId?: string;
  orgId?: string;
  appId?: string;
  at: string;
  /** The event's place in the log's hash chain. */
  seq?: number;
  hash?: string;
  /** The event's own id (unique; not part of the hash). */
  uid?: string;
  [k: string]: unknown;
}

/** The audit log's filters (the same on every audit list). */
export interface AuditQuery {
  limit?: number;
  /** An event id: events older than it (the next page). */
  before?: number;
  /** Event types starting with this, e.g. "signin.". */
  type?: string;
  /** Prefixes, comma-separated (a type group). */
  group?: string;
  /** An id, or part of a name or email. */
  actor?: string;
  target?: string;
  result?: "success" | "refused" | "failed";
  app?: string;
  ip?: string;
  /** A request id (X-Request-ID). */
  request?: string;
  /** RFC 3339 time or YYYY-MM-DD. */
  from?: string;
  to?: string;
}

/** One record, as qAuth stores it. `parent`/`chain`: "type:id" or "organization" (the top). */
export interface RecordView {
  type: string;
  id: string;
  org: string;
  parent: string;
  /** Nearest parent first, ending with "organization". */
  chain: string[];
  createdAt: string;
  updatedAt: string;
}

/** Who a record role is for (or a check/lookup is about): a person or an API key. */
export type RecordSubject = { user: string } | { key: string };

/** When a record role holds: every part given must be met. Missing request context (ip, attrs) fails closed. */
export interface RecordConditions {
  /** RFC 3339: not before this instant. */
  validFrom?: string;
  /** RFC 3339: not after this instant. */
  validUntil?: string;
  /** Allowed weekly windows in a time zone (IANA name); `from`/`to` are "HH:MM". */
  schedule?: {
    timeZone: string;
    windows: { days: ("sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat")[]; from: string; to: string }[];
  };
  /** CIDR ranges or single addresses the request must come from. */
  ipRanges?: string[];
  /** A CEL expression over the request attributes, e.g. `attrs.amount < 10000`. */
  rule?: string;
}

/**
 * What the request looks like, for conditions: the caller's address and attributes (a rule reads `attrs.<name>`).
 * Counted only when your backend vouches for it: an organization API key on the call (on a person's call the SDK
 * adds your `apiKey` as `X-API-Key`). Without a key it is still sent, and the answer says `needs: ["trusted_context"]`.
 */
export type RecordContext = { ip?: string; attrs?: Record<string, string | number | boolean> };

/** The `ip=` and `attr.<name>=` query parameters of a context (values as strings; the server parses numbers and booleans). */
function contextQuery(c?: RecordContext): Record<string, string> {
  const q: Record<string, string> = {};
  if (c?.ip) q.ip = c.ip;
  for (const [k, v] of Object.entries(c?.attrs ?? {})) q[`attr.${k}`] = String(v);
  return q;
}

/** One role held on a record. `on`: where it was given ("type:id" or "organization"); `inherited`: from a parent. */
export interface RecordAccessRow {
  subject: { type: "user" | "key"; id: string; name: string };
  role: string;
  on: string;
  inherited: boolean;
  /** When the role holds (as stored). */
  conditions?: RecordConditions;
  /** The conditions have run out (e.g. `validUntil` passed): the role no longer applies. */
  expired?: boolean;
  /** The person is deactivated: the role stays given but counts for nothing until they are reactivated. */
  deactivated?: boolean;
}

/** A role the caller may give on a record; `within`: the conditions it may be given only inside. */
export interface RecordMayGive {
  role: string;
  within?: RecordConditions;
}

/** What may be given on a record: the roles its type takes, which of them the caller may give, and whether any. */
export interface RecordGiving {
  roles: string[];
  mayGive: RecordMayGive[];
  canGive: boolean;
}

/** One question for `records.check`: may the subject use `permission` on `record` ("type:id")? */
export interface RecordCheck {
  permission: string;
  record: string;
}

/** The answer to one RecordCheck (same order); `error` e.g. "RECORD_NOT_FOUND". */
export interface RecordCheckResult {
  allowed: boolean;
  error?: string;
  /** On a false answer caused by missing context: "ip", "attrs" or "attrs.<name>", or "trusted_context" (the context was not vouched for by an org key). */
  needs?: string[];
}

export interface Effective {
  app: string;
  org: string;
  /** Set when asked about a record: its "type:id". */
  record?: string;
  /** With `record`: the roles held there or on a parent (`on`). */
  recordRoles?: { role: string; on: string; conditions?: RecordConditions }[];
  /** With `record` and a context: permissions that depend on request context not (fully) given: what holds them and what is needed ("ip", "attrs", "attrs.<name>"). */
  conditional?: { permission: string; on: string; needs: string[] }[];
  /** false: a grant on the record has dates or a schedule, so the answer may change with the time alone (never kept). */
  cacheable?: boolean;
  roles: string[];
  /** The `roles` held only because the person is an Owner (absent from an older qAuth). */
  viaOwner?: string[];
  permissions: string[];
  orgPermissions?: string[];
}

/** The person's account page. */
export interface MySecurity {
  email: string;
  hasPassword: boolean;
  /** Signs in with the company account only (no password or factors here). */
  companyManaged: boolean;
  authenticator: boolean;
  /** Masked, when a verified phone is set. */
  phone?: string;
  /** Unused recovery codes left. */
  recoveryCodes: number;
  /** Passkeys (created on the sign-in page after a second step). */
  passkeys: { id: string; name: string }[];
  /** A number an admin or an app set that the person has not confirmed yet (masked); it is not a second step until they do. */
  phonePending?: string;
  /** The way sign-in opens on (absent = none chosen). */
  preferred?: string;
  /** Every second-step way with the person's state. */
  ways: SecondStepWay[];
  /** What the person's organization offers; `phoneEdit`: they may set or change their own phone. */
  offered: { authenticator: boolean; phone: boolean; phoneEdit: boolean };
}

/**
 * What a call may carry with it. qAuth no longer asks for a proof before an action: `password`, `code` and
 * `phoneCode` are ignored (and never sent), kept so existing code still compiles. Your app decides when an action
 * needs a code (`codes.send` / `codes.check`). Only `emailCode` is read: after an admin reset of second steps, the
 * first new one answers 403 `EMAIL_CHECK_NEEDED` (`error.data.emailCheck` = the masked verified email) and asks the code
 * POST /v1/me/confirm/email sent there.
 */
export type Proof = {
  /** @deprecated qAuth no longer asks for a proof; ignored (and not sent). */
  password?: string;
  /** @deprecated qAuth no longer asks for a proof; ignored (and not sent). */
  code?: string;
  /** @deprecated qAuth no longer asks for a proof; ignored (and not sent). */
  phoneCode?: string;
  /** The code POST /v1/me/confirm/email sent to the verified email, answering 403 `EMAIL_CHECK_NEEDED` (after an admin reset of second steps). */
  emailCode?: string;
};

/** The fields of a body that are a proof of old: only `emailCode` is ever sent. */
type LegacyProof = Pick<Proof, "password" | "code" | "phoneCode">;

/** Drops the ignored proof fields from a request body (`emailCode` stays). */
const noProof = <T extends object>(o: T | undefined): Omit<T, "password" | "code" | "phoneCode"> => {
  const { password: _p, code: _c, phoneCode: _ph, ...rest } = (o ?? {}) as Record<string, unknown>;
  return rest as Omit<T, "password" | "code" | "phoneCode">;
};

export interface SessionInfo {
  id: string;
  createdAt: string;
  lastUsed: string;
  /** The browser or app, as it described itself. */
  device?: string;
  ip?: string;
}

import type { SessionState } from "./idle.js";
import { QAuthError, parseRetryAfter } from "./errors.js";
import { TtlCache } from "./cache.js";
import { Verifier, secureUrl, type ConnectMiddleware, type Identity } from "./verify.js";

export { QAuthError };

export interface QAuthOptions {
  /**
   * Your tenant's issuer, e.g. https://acme.qapps.dev (with `clientId`): qAuth's
   * API address is read once from its discovery document (`qauth_api`), and a
   * token Verifier for this issuer and client is built for you.
   */
  issuer?: string;
  /** Your app's client id: the tokens `verify()` accepts (with `issuer`). */
  clientId?: string;
  /** An organization's API key (qak_...) for machine calls: `org(id)` and `withKey()` use it. */
  apiKey?: string;
  /**
   * qAuth's address by hand, e.g. https://auth.example.com (instead of reading
   * it from the issuer's discovery; older qAuth servers, local development).
   */
  baseUrl?: string;
  /** Your own fetch (tests, proxies). Default: the global fetch. */
  fetch?: typeof fetch;
  /** Per-request timeout in ms. Default 15000. */
  timeoutMs?: number;
  /**
   * How long `permissions()` / `can()` / `orgs()` keep an answer, per person,
   * app and organization (seconds). Default 60; 0 = always ask qAuth.
   */
  permissionsCacheSeconds?: number;
  /**
   * How long `validateKey()` keeps an answer (seconds). Default 0: every
   * check asks qAuth, so a revoked key stops at once. 30 is a good value for
   * busy APIs (a revoked key then works for up to 30 s more).
   */
  keyCacheSeconds?: number;
  /**
   * A token Verifier: `permissions()`, `can()` and `orgs()` given a raw token
   * verify it offline first and cache per person (`sub`). Without one, a raw
   * token's answers are cached per token.
   */
  verifier?: Verifier;
  /**
   * The qAuth API hosts (host[:port]) a discovery document may name as
   * `qauth_api`. Default `DEFAULT_TRUSTED_API_HOSTS` (auth.qapps.dev). The issuer
   * is the trust root for tokens only: an issuer naming any other API address is
   * refused, so a tenant's DNS can't send your tokens and keys elsewhere. Your
   * own qAuth (staging, self-hosted): add its host here, or set `baseUrl`.
   */
  trustedApiHosts?: string[];
  /** After a failed discovery read, the next call waits this long before reading again (seconds). Default 5. */
  discoveryRetrySeconds?: number;
  /** The current time in ms (tests). */
  now?: () => number;
}

/** The qAuth API hosts trusted by default as an issuer's `qauth_api`. */
export const DEFAULT_TRUSTED_API_HOSTS: readonly string[] = ["auth.qapps.dev"];

/** The person's browser, for calls your server makes for them (QAuth.as). Both fields are optional. */
export interface BrowserDetails {
  /** Their browser's User-Agent (header X-QAuth-Client-UA). */
  userAgent?: string;
  /** Their browser's address (header X-QAuth-Client-IP; ignored by qAuth when it doesn't parse). */
  ip?: string;
}

/** The headers for BrowserDetails: control characters dropped, at most 512 characters each. */
export function browserHeaders(b?: BrowserDetails): Record<string, string> {
  const out: Record<string, string> = {};
  // eslint-disable-next-line no-control-regex
  const clean = (v?: string) => (v ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 512).trim();
  for (const [k, v] of [["x-qauth-client-ua", b?.userAgent], ["x-qauth-client-ip", b?.ip]] as const) {
    const c = clean(v);
    if (c) out[k] = c;
  }
  return out;
}

/** qAuth's API address: fixed, or read from the issuer's discovery. */
type Base = string | (() => Promise<string>);

type Query = Record<string, string | number | undefined>;

class Transport {
  constructor(
    private readonly base: Base,
    private readonly f: typeof fetch,
    private readonly timeoutMs: number,
    private readonly auth: Record<string, string>,
    /** Headers added only to a call that carries a context (a person's call: the app's org key, so the server trusts ip/attrs). */
    private readonly contextAuth?: Record<string, string>,
  ) {}

  /** The extra headers for a call with this context: none when it has no ip or attrs. */
  contextHeaders(c?: RecordContext): Record<string, string> | undefined {
    return c && (c.ip || Object.keys(c.attrs ?? {}).length) ? this.contextAuth : undefined;
  }

  async call<T>(method: string, path: string, body?: unknown, query?: Query, extra?: Record<string, string>): Promise<T> {
    return (await this.raw(method, path, body, query, extra)).data as T;
  }

  /**
   * A stream (Server-Sent Events): the raw answer, its body read as it
   * comes; stopped by the signal. No timeout (a stream stays open), never
   * a redirect.
   */
  async stream(path: string, query?: Query, signal?: AbortSignal): Promise<Response> {
    if (path.split("?")[0].split("/").slice(1).some((p) => p === "" || p === "." || p === "..")) {
      throw new QAuthError(400, "VALIDATION_ERROR", "An id in the request is empty or not allowed.");
    }
    const url = new URL((typeof this.base === "string" ? this.base : await this.base()) + path);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    }
    return this.f(url, { method: "GET", headers: { accept: "text/event-stream", ...this.auth }, signal, redirect: "manual" });
  }

  async list<T>(path: string, query?: Query): Promise<Page<T>> {
    return (await this.listMeta<T>(path, query)).page;
  }

  /** Like `list`, also the envelope's `meta` object (empty when absent). */
  async listMeta<T>(path: string, query?: Query): Promise<{ page: Page<T>; meta: Record<string, unknown> }> {
    const env = await this.raw("GET", path, undefined, query);
    const p = (env.pagination ?? {}) as Partial<Pagination>;
    const pagination = { ...p, totalPages: p.total_pages ?? p.totalPages ?? 0 } as Pagination;
    return { page: { items: (env.data as T[]) ?? [], pagination }, meta: (env.meta ?? {}) as Record<string, unknown> };
  }

  private async raw(method: string, path: string, body?: unknown, query?: Query, extra?: Record<string, string>): Promise<Record<string, unknown>> {
    // an empty, "." or ".." segment would reach another route: refuse before sending
    if (path.split("?")[0].split("/").slice(1).some((p) => p === "" || p === "." || p === "..")) {
      throw new QAuthError(400, "VALIDATION_ERROR", "An id in the request is empty or not allowed.");
    }
    const url = new URL((typeof this.base === "string" ? this.base : await this.base()) + path);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    }
    const headers: Record<string, string> = { accept: "application/json", ...(extra ?? {}), ...this.auth };
    if (body !== undefined) headers["content-type"] = "application/json";
    let res: Response;
    try {
      res = await this.f(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
        // never follow: a redirect would carry the token or API key to another host
        redirect: "manual",
      });
    } catch (e) {
      // network failure or timeout: still one error type (status 0)
      const timedOut = (e as { name?: string })?.name === "TimeoutError";
      throw new QAuthError(0, "UNAVAILABLE", timedOut ? "qAuth did not answer in time." : "Could not reach qAuth.", undefined, undefined, undefined, { cause: e });
    }
    if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
      throw new QAuthError(res.status, "UNEXPECTED_REDIRECT", "qAuth answered with a redirect; it was not followed.", res.headers.get("x-request-id") ?? undefined);
    }
    const retryAfter = parseRetryAfter(res.headers.get("retry-after"));
    let env: Record<string, unknown> = {};
    try {
      env = (await res.json()) as Record<string, unknown>;
    } catch {
      throw new QAuthError(res.status, "BAD_RESPONSE", `qAuth answered HTTP ${res.status} without its JSON envelope`, res.headers.get("x-request-id") ?? undefined, undefined, retryAfter);
    }
    if (!res.ok || env.success === false) {
      const err = (env.error ?? {}) as { code?: string; message?: string; fields?: Record<string, string[]> };
      const meta = (env.meta ?? {}) as { request_id?: string };
      const e = new QAuthError(res.status, err.code ?? "ERROR", err.message ?? String(env.message ?? `HTTP ${res.status}`), meta.request_id ?? res.headers.get("x-request-id") ?? undefined, err.fields, retryAfter);
      if (env.data !== undefined && env.data !== null) e.data = env.data;
      throw e;
    }
    return env;
  }
}

const seg = (s: string) => encodeURIComponent(s);

/** "type:id" into its two path segments; throws on a malformed record. */
function recordPath(record: string): string {
  const m = typeof record === "string" ? /^([a-z][a-z0-9_]{0,63}):([A-Za-z0-9_-]{1,128})$/.exec(record) : null;
  if (!m) throw new Error(`QAuth records: "${record}" is not a record ("type:id", e.g. "project:p_1")`);
  return `${seg(m[1])}/${seg(m[2])}`;
}

function recordSubject(s: RecordSubject): { type: "user" | "key"; id: string } {
  const user = "user" in s ? s.user : undefined;
  const key = "key" in s ? s.key : undefined;
  if (!!user === !!key) throw new Error("QAuth records: a subject is { user: id } or { key: id }");
  return user ? { type: "user", id: user } : { type: "key", id: key as string };
}

/** One organization, as the signed-in person sees it. */
export class OrgClient {
  constructor(private readonly t: Transport, readonly id: string) {}

  private p(rest = "") {
    return `/v1/orgs/${seg(this.id)}${rest}`;
  }

  get(): Promise<Org> {
    return this.t.call("GET", this.p());
  }
  /** Admins: may this org's people also belong to other organizations? */
  updateSettings(s: { membersMayJoinOthers: boolean }): Promise<Org> {
    return this.t.call("PUT", this.p("/settings"), s);
  }
  /** Admins: require a second sign-in step for this org's people. */
  setSecurity(s: { mfaRequired: boolean }): Promise<Org> {
    return this.t.call("PUT", this.p("/security"), s);
  }
  /** Admins: narrow the second-step ways this org's people may use (it only tightens what each app accepts); `null` goes back to whatever each app accepts. */
  setSecondStepMethods(methods: SecondStepMethod[] | null): Promise<Org> {
    return this.t.call("PUT", this.p("/security"), { secondStepMethods: methods });
  }
  /** Every role of this organization, with whether you may give it and why not. */
  async givableRoles(): Promise<GivableRole[]> {
    return (await this.t.call<{ roles: GivableRole[] }>("GET", this.p("/givable-roles"))).roles;
  }
  /** The apps this org can use. */
  apps(): Promise<Page<App>> {
    return this.t.list(this.p("/apps"));
  }
  /** The organization's levels in each API. */
  levels(): Promise<OrgLevels> {
    return this.t.call("GET", this.p("/levels"));
  }
  /**
   * @deprecated Since 0.17.0 a parent organization never manages a child's
   * people: setting a new admin of an organization that lost its admins is
   * your tenant's (Console, or `POST /tenant/orgs/{id}/new-admin`). From an
   * organization this answers 403.
   */
  newAdmin(email: string): Promise<NewAdminResult> {
    return this.t.call("POST", this.p("/new-admin"), { email });
  }

  /**
   * Hand the admin role to someone new (signed-in admins only; a key is
   * refused, 403). The person joins as an ordinary member now and nothing
   * changes for the current admins until the new admin first signs in; then
   * the new admin is made an admin first and the outgoing admins leave or
   * become members. Expires after 7 days; can be cancelled while it waits.
   */
  readonly handovers = {
    start: (h: NewHandover): Promise<HandoverStarted> => this.t.call("POST", this.p("/handovers"), h),
    /** Newest first; `open` true: only those still waiting. */
    list: (open = false): Promise<Page<Handover>> => this.t.list(this.p("/handovers"), open ? { status: "open" } : undefined),
    cancel: (id: string): Promise<Handover> => this.t.call("DELETE", this.p(`/handovers/${seg(id)}`)),
  };

  readonly members = {
    list: (): Promise<Page<Member>> => this.t.list(this.p("/members")),
    add: (m: NewMember): Promise<AddedMember> => this.t.call("POST", this.p("/members"), m),
    /** @deprecated Use `setRoles`. */
    setRole: (userId: string, role: Role): Promise<unknown> => this.t.call("PUT", this.p(`/members/${seg(userId)}`), { role }),
    /** Replace the person's roles in every space at once (ids from `givableRoles()`). */
    setRoles: (userId: string, roleIds: string[]): Promise<{ updated: boolean }> =>
      this.t.call("PUT", this.p(`/members/${seg(userId)}/roles`), { roleIds }),
    remove: (userId: string): Promise<{ removed: boolean }> => this.t.call("DELETE", this.p(`/members/${seg(userId)}`)),
    /**
     * Set a member's phone number from your app. Saved as not confirmed: the
     * person confirms it with the first correct code at sign-in; until then it
     * never counts as a second step. Changing a confirmed number makes the new
     * one unconfirmed and emails the person. 403 when the app setting "Who can
     * set a person's phone number" does not let apps.
     */
    setPhone: (userId: string, phone: string): Promise<MemberPhone> => this.t.call("PUT", this.p(`/members/${seg(userId)}/phone`), { phone }),
    /** Remove a member's phone number, confirmed or not. */
    removePhone: (userId: string): Promise<MemberPhone> => this.t.call("DELETE", this.p(`/members/${seg(userId)}/phone`)),
    /**
     * Set a member's new password (directory rules apply; needs
     * org.people.reset_password in this organization). Only the
     * organization's own admins, its own key and your tenant can: a parent
     * organization never manages a child's people (403).
     */
    resetPassword: (userId: string, opts: { password?: string; changeRequired?: boolean } = {}): Promise<PasswordReset> =>
      this.t.call("POST", this.p(`/members/${seg(userId)}/reset-password`), opts),
    /** Admins: a member's signed-in devices in the apps this organization uses. */
    devices: (userId: string): Promise<Page<Device>> => this.t.list(this.p(`/members/${seg(userId)}/devices`)),
    /** Admins: end one of a member's devices (never rename or add one for them). */
    endDevice: (userId: string, deviceId: string): Promise<{ removed: boolean; count: number }> =>
      this.t.call("DELETE", this.p(`/members/${seg(userId)}/devices/${seg(deviceId)}`)),
    /** Admins: end all of a member's devices in the apps this organization uses. */
    endDevices: (userId: string): Promise<{ removed: boolean; count: number }> => this.t.call("DELETE", this.p(`/members/${seg(userId)}/devices`)),
  };

  /**
   * Organizations a person already owns, for an app that creates organizations from its own
   * admin interface. Only the TENANT organization's own API key with the scope
   * `qauth:org:existing` (the permission "Find a person's existing organizations",
   * `org.existing.find`; this client's organization is the tenant organization); every other
   * caller gets 403.
   */
  readonly existingOrgs = {
    /** An offer to make, never a block. Empty for an unknown email and for a person who owns nothing. */
    find: (email: string, apiId: string): Promise<ExistingOrg[]> =>
      this.t.call("POST", this.p("/existing-orgs/search"), { email, api: apiId }),
    /**
     * Make the tenant organization the parent, in this API only, of an organization that has
     * none there, with these levels. Its other apps stay as they are. The key needs
     * `org.suborgs.create` too. 409 `parent_exists` when another organization is its parent there.
     */
    bringIn: (orgId: string, apiId: string, levelIds: string[]): Promise<ExistingOrg> =>
      this.t.call("PUT", this.p(`/existing-orgs/${seg(orgId)}/levels/${seg(apiId)}`), { levelIds }),
  };

  /**
   * Child organizations. `list` shows only the children you reach (through
   * a level: one level below). `create` needs org.suborgs.create in a role
   * of the level directly above each level the child gets (or this
   * organization's API key with qauth:org:members). A parent sees its
   * children and their people (read-only); it never manages their people.
   */
  readonly subOrgs = {
    /** Each child carries `createdAt`. */
    list: (): Promise<Page<Org>> => this.t.list(this.p("/suborgs")),
    /**
     * The child with your own id for it (the `externalId` it was created
     * with): a list of one, or empty. Only what `list` shows you.
     */
    byExternalId: async (externalId: string): Promise<Page<Org>> => {
      requireExternalId(externalId);
      return this.t.list(this.p("/suborgs"), { externalId });
    },
    /**
     * With `idempotencyKey` (one you make per creation, 1 to 255 printable
     * characters) a retry is safe: the same key and request within qAuth's
     * window (24 hours by default) answer the same child, never a second
     * one; another request with that key is refused (409).
     */
    create: (s: NewSubOrg, opts: { idempotencyKey?: string } = {}): Promise<CreatedSubOrg> =>
      this.t.call("POST", this.p("/suborgs"), s, undefined, opts.idempotencyKey ? { "idempotency-key": opts.idempotencyKey } : undefined),
    /**
     * Name the first admin of a direct child that has none: the one narrow
     * thing a parent's own key (`qauth:org:suborgs`) may do for a child's
     * people. An existing account becomes the child's Owner at once; a new
     * person is emailed an invitation that makes them Owner when they accept.
     * 409 `admin_exists` once the child has an admin, 409 `invite_pending`
     * while an invitation waits; 404 for a child that is not a direct child.
     * With `idempotencyKey` a retry by the same key answers the first answer, with no second email.
     *
     * `name`, `language` (`"ar"` | `"en"`) and `phone` (E.164) describe the person, all optional:
     * the email greets them by name and arrives in their language, and a new account gets the
     * name, the preferred language and the phone (saved as not verified; qAuth sends no SMS or
     * call for it). An existing account is never changed. A wrong value is a 422 with field
     * errors; a resend keeps the details.
     *
     * `appId` (optional) is the web or mobile app the invitation is sent as: its name, sign-in
     * address and email channel. Your key must be allowed to send as it: your organization can use
     * the app, and, for a key that names APIs, the app uses every API the key names or calls only
     * APIs the key names (403 otherwise; 422 when the id is not one of the tenant's web or mobile
     * apps). A resend keeps it, and is refused once that app was deleted (cancel and invite again).
     * Left out, qAuth picks an app your key may send as; 422 when there is none and an email is
     * due (the tenant's admins have to open a sign-in app to your organization).
     *
     * `sendInvitation: false` tells nobody: the person is not an admin until `resendFirstAdmin`
     * sends the invitation and they accept it. Calling this again with it replaces the unsent
     * one (that is how a wrong address is corrected).
     */
    inviteFirstAdmin: (childId: string, email: string, opts: { idempotencyKey?: string; name?: string; language?: "ar" | "en"; phone?: string; appId?: string; sendInvitation?: boolean } = {}): Promise<FirstAdmin> =>
      this.t.call("POST", this.p(`/suborgs/${seg(childId)}/first-admin`), { email, name: opts.name, language: opts.language, phone: opts.phone, appId: opts.appId, sendInvitation: opts.sendInvitation }, undefined, opts.idempotencyKey ? { "idempotency-key": opts.idempotencyKey } : undefined),
    /**
     * A new link and seven more days for the child's pending first-admin
     * invitation (emailed to the person only; the old link stops working).
     * It also sends one kept with `sendInvitation: false`. 404 when none is pending.
     */
    resendFirstAdmin: (childId: string): Promise<FirstAdmin> => this.t.call("POST", this.p(`/suborgs/${seg(childId)}/first-admin/resend`)),
    /** Withdraw the child's pending first-admin invitation. 404 when none is pending. */
    cancelFirstAdmin: (childId: string): Promise<{ removed: boolean }> => this.t.call("DELETE", this.p(`/suborgs/${seg(childId)}/first-admin`)),
  };

  /**
   * Rename the organization: a direct child from its parent (with
   * org.suborgs.manage, or the parent's key with qauth:org:suborgs), or the
   * organization by its own admins. Unique among its siblings.
   */
  rename(name: string): Promise<Org> {
    return this.t.call("PUT", this.p(), { name });
  }
  /**
   * New organization model: delete this child from one app (API), as its parent
   * in that app with the parent's key that carries qauth:org:suborgs:delete: its levels, its
   * people's roles, its parent row and its access there go; its other apps stay.
   * With no app left it is soft-deleted (the tenant can restore it). `api` left
   * out: the one app your key is its parent in. Refused (409) while it has
   * child organizations in that app. Nothing is notified.
   */
  deleteFromApp(api?: string): Promise<{ removed: boolean; softDeleted?: boolean; purgeAfter?: string }> {
    return this.t.call("DELETE", this.p(), undefined, api ? { api } : undefined);
  }
  /**
   * Set your own id for a direct child (`""` clears it): its parent (org.suborgs.manage
   * in a role of the parent, or the parent's key with qauth:org:suborgs) or your
   * tenant; never the organization's own people. Unique in your tenant.
   */
  setExternalId(externalId: string): Promise<Org> {
    return this.t.call("PUT", this.p("/external-id"), { externalId });
  }
  /**
   * Set a direct child's levels in one API, from its parent: the same rule as
   * creating it (each level directly below one of the parent's; new organization
   * model: or below another level the child holds, a chain). Refused when
   * a child of the child, or someone holding a role of a level taken away,
   * would be left without it (409), and for the child's last level (403).
   */
  setLevels(apiId: string, levelIds: string[]): Promise<OrgLevels> {
    return this.t.call("PUT", this.p(`/levels/${seg(apiId)}`), { levelIds });
  }

  /**
   * Sessions & devices for one app, made stricter for this organization's
   * people (never looser than the app's: qAuth refuses that with 422).
   */
  readonly sessionSettings = {
    get: (appId: string): Promise<OrgSessionSettingsView> => this.t.call("GET", this.p(`/apps/${seg(appId)}/session-settings`)),
    /** `{}` goes back to the app's settings. */
    set: (appId: string, override: OrgSessionSettings): Promise<OrgSessionSettingsView> =>
      this.t.call("PUT", this.p(`/apps/${seg(appId)}/session-settings`), override),
  };

  /**
   * Invitations: no account exists until the person accepts on qAuth's page
   * (with their existing account, or by choosing their own password).
   */
  readonly invitations = {
    list: (): Promise<Page<Invitation>> => this.t.list(this.p("/invitations")),
    create: (i: NewInvitation): Promise<SentInvitation> => this.t.call("POST", this.p("/invitations"), i),
    /** A new link and 7 more days; the old link stops working. */
    resend: (invitationId: string, opts: { send?: boolean } = {}): Promise<SentInvitation> =>
      this.t.call("POST", this.p(`/invitations/${seg(invitationId)}/resend`), opts),
    revoke: (invitationId: string): Promise<{ removed: boolean }> => this.t.call("DELETE", this.p(`/invitations/${seg(invitationId)}`)),
  };

  /**
   * Company sign-in (OpenID Connect: Entra ID, Google Workspace, Okta...).
   * Admins only. Applies to emails at the org's verified domains.
   */
  readonly sso = {
    get: (): Promise<SSOState> => this.t.call("GET", this.p("/sso")),
    set: (s: SSOSpec): Promise<SSOState> => this.t.call("PUT", this.p("/sso"), s),
    remove: (): Promise<{ removed: boolean }> => this.t.call("DELETE", this.p("/sso")),
  };

  /**
   * The white-label sign-in look (logo, colours, light or dark, language).
   * No `app` = the organization's own; an app's id = its look for that app.
   */
  readonly branding = {
    get: (app?: string): Promise<Branding> => this.t.call("GET", this.p("/branding"), undefined, { app }),
    set: (spec: BrandingSpec, app?: string): Promise<Branding> => this.t.call("PUT", this.p("/branding"), spec, { app }),
    remove: (app?: string): Promise<{ removed: boolean }> => this.t.call("DELETE", this.p("/branding"), undefined, { app }),
  };

  /**
   * The sign-in page design: the look with its layout (simple or split, form
   * at the start or end), form-side settings and side panel. Admins with
   * settings rights change it. No `app` = the organization's own look.
   */
  readonly design = {
    get: (app?: string): Promise<DesignView> => this.t.call("GET", this.p("/design"), undefined, { app }),
    set: (spec: BrandingSpec, app?: string): Promise<DesignView> => this.t.call("PUT", this.p("/design"), spec, { app }),
    /** Inherit again. */
    reset: (app?: string): Promise<{ removed: boolean }> => this.t.call("DELETE", this.p("/design"), undefined, { app }),
    /** Keep a picture (PNG, JPEG, WebP or GIF as base64); use its `hash` in the panel. */
    addPicture: (base64: string): Promise<DesignFile> => this.t.call("POST", this.p("/design/files"), { data: base64 }),
  };

  readonly domains = {
    list: (): Promise<Page<OrgDomain>> => this.t.list(this.p("/domains")),
    add: (domain: string): Promise<AddedDomain> => this.t.call("POST", this.p("/domains"), { domain }),
    verify: (domainId: string): Promise<OrgDomain> => this.t.call("POST", this.p(`/domains/${seg(domainId)}/verify`)),
    remove: (domainId: string): Promise<{ removed: boolean }> => this.t.call("DELETE", this.p(`/domains/${seg(domainId)}`)),
  };

  readonly apiKeys = {
    list: (): Promise<Page<ApiKey>> => this.t.list(this.p("/api-keys")),
    create: (k: NewApiKey): Promise<MintedApiKey> => this.t.call("POST", this.p("/api-keys"), noProof(k)),
    /** What a key made by your app may carry (your app's APIs' permissions, the organization's own qAuth powers, what the person may give) and how long it may live. */
    options: (apps?: string[]): Promise<KeyOptions> => this.t.call("GET", this.p("/key-options"), undefined, apps?.length ? { apps: apps.join(",") } : undefined),
    revoke: (keyId: string): Promise<{ removed: boolean }> => this.t.call("DELETE", this.p(`/api-keys/${seg(keyId)}`)),
    /** Change the name, permissions and end date of a key your app made; removing works on its next use. */
    update: (keyId: string, u: UpdateApiKey): Promise<ApiKey> => this.t.call("PATCH", this.p(`/api-keys/${seg(keyId)}`), noProof(u)),
    /** Switch a key off: refused on every use, secret and permissions kept. */
    disable: (keyId: string): Promise<ApiKey> => this.t.call("POST", this.p(`/api-keys/${seg(keyId)}/disable`)),
    /** End a switch-off (never a pause the system made). */
    enable: (keyId: string): Promise<ApiKey> => this.t.call("POST", this.p(`/api-keys/${seg(keyId)}/enable`)),
  };

  /**
   * Records: things of your app (workspace, project, ...) in a tree under the
   * organization, with roles given on one record and inherited below it.
   * A record is "type:id"; `app` picks the API whose record types apply
   * (left out: the caller's own, else the only API defining the type).
   */
  readonly records = {
    /** Create the record, or move it under `parent` ("type:id"; left out: directly under the organization). */
    put: (record: string, o: { parent?: string; app?: string } = {}): Promise<RecordView> =>
      this.t.call("PUT", this.p(`/records/${recordPath(record)}`), { parent: o.parent ?? "" }, { app: o.app }),
    get: (record: string, o: { app?: string } = {}): Promise<RecordView> =>
      this.t.call("GET", this.p(`/records/${recordPath(record)}`), undefined, { app: o.app }),
    /** Delete the record; with `cascade` its children too. Answers the ids removed ("type:id"), the record first. */
    delete: (record: string, o: { cascade?: boolean; app?: string } = {}): Promise<{ deleted: string[] }> =>
      this.t.call("DELETE", this.p(`/records/${recordPath(record)}`), undefined, { cascade: o.cascade ? "true" : undefined, app: o.app }),
    access: {
      /** Who holds which role on the record (including those inherited from parents). */
      list: (record: string, o: { app?: string } = {}): Promise<Page<RecordAccessRow>> =>
        this.t.list(this.p(`/records/${recordPath(record)}/access`), { app: o.app }),
      /** `list`, plus what the caller may give on this record (`giving`, from the answer's `meta.giving`; absent from an older qAuth). */
      listWithGiving: async (record: string, o: { app?: string } = {}): Promise<{ rows: Page<RecordAccessRow>; giving?: RecordGiving }> => {
        const { page, meta } = await this.t.listMeta<RecordAccessRow>(this.p(`/records/${recordPath(record)}/access`), { app: o.app });
        return { rows: page, giving: meta.giving as RecordGiving | undefined };
      },
      /**
       * Give the person or key the role (by name) on the record. `created`: false when they already had it.
       * `conditions` limit when it holds (422 CONDITION_INVALID when malformed; 400 for an unknown field or `{}`):
       * given again, an object replaces them, `null` removes them, and left out keeps them (`changed` false: nothing changed).
       * The answer carries them as stored (normalized; the giver's own rule may be ANDed in).
       */
      grant: (record: string, subject: RecordSubject, role: string, o: { app?: string; conditions?: RecordConditions | null } = {}): Promise<{ granted: boolean; created: boolean; changed: boolean; conditions?: RecordConditions }> =>
        this.t.call("PUT", this.p(`/records/${recordPath(record)}/access`), { subject: recordSubject(subject), role, conditions: o.conditions }, { app: o.app }),
      revoke: (record: string, subject: RecordSubject, role: string, o: { app?: string } = {}): Promise<{ revoked: boolean }> => {
        const s = recordSubject(subject);
        return this.t.call("DELETE", this.p(`/records/${recordPath(record)}/access`), undefined, { subjectType: s.type, subjectId: s.id, role, app: o.app });
      },
    },
    /** Many permission questions at once; answers in the same order. With `context`, conditions are judged against it; a false answer for missing context says what in `needs`. `subject` left out: the caller (a person may only ask about themselves). */
    check: async (checks: RecordCheck[], o: { subject?: RecordSubject; app?: string; context?: RecordContext } = {}): Promise<RecordCheckResult[]> => {
      for (const c of checks) recordPath(c.record);
      const body = { subject: o.subject ? recordSubject(o.subject) : undefined, checks, context: o.context };
      return (await this.t.call<{ results: RecordCheckResult[] }>("POST", this.p("/check"), body, { app: o.app }, this.t.contextHeaders(o.context))).results;
    },
    /** The ids of records of `type` where the subject (left out: the caller) has `permission`; page on with `cursor`/`nextCursor`. */
    lookup: (type: string, o: { permission: string; subject?: RecordSubject; limit?: number; cursor?: string; app?: string; context?: RecordContext }): Promise<{ ids: string[]; nextCursor?: string }> => {
      recordPath(`${type}:x`);
      const s = o.subject ? recordSubject(o.subject) : undefined;
      return this.t.call("GET", this.p(`/records/${seg(type)}`), undefined, {
        permission: o.permission,
        subject: s ? `${s.type}:${s.id}` : undefined,
        limit: o.limit,
        cursor: o.cursor,
        app: o.app,
        ...contextQuery(o.context),
      }, this.t.contextHeaders(o.context));
    },
  };

  /** The org's own roles for one app (built on the app's permissions). */
  readonly roles = {
    permissions: (appId: string): Promise<Page<Permission>> => this.t.list(this.p(`/apps/${seg(appId)}/permissions`)),
    /** The app's built-in roles plus this org's own. */
    list: (appId: string): Promise<Page<AppRole>> => this.t.list(this.p(`/apps/${seg(appId)}/roles`)),
    create: (appId: string, r: RoleSpec): Promise<AppRole> => this.t.call("POST", this.p(`/apps/${seg(appId)}/roles`), r),
    update: (roleId: string, r: RoleSpec): Promise<AppRole> => this.t.call("PUT", this.p(`/roles/${seg(roleId)}`), r),
    remove: (roleId: string): Promise<{ removed: boolean }> => this.t.call("DELETE", this.p(`/roles/${seg(roleId)}`)),
  };

  /** Who holds which roles of one app in this org. */
  readonly assignments = {
    list: (appId: string): Promise<Page<PersonRoles>> => this.t.list(this.p("/app-roles"), { app: appId }),
    set: (a: { appId: string; userId: string; roleIds: string[] }): Promise<{ updated: boolean }> =>
      this.t.call("PUT", this.p("/app-roles"), a),
  };

  /** Admins: the org's audit log, newest first. `before` is an event id. */
  audit(q: AuditQuery = {}): Promise<Page<AuditEntry>> {
    return this.t.list(this.p("/audit"), q as Query);
  }
}

/** The signed-in person (their access token). */
export class PersonClient {
  constructor(private readonly t: Transport) {}

  /** Who the person is, and their organizations with their role in each. */
  profile(): Promise<Profile> {
    return this.t.call("GET", "/v1/me");
  }
  orgs(): Promise<Page<MyOrg>> {
    return this.t.list("/v1/me/orgs");
  }
  /** The person's roles and permissions in one app, inside one org. */
  permissions(q: { app: string; org: string; record?: string; context?: RecordContext }): Promise<Effective> {
    const { context, ...rest } = q;
    return this.t.call("GET", "/v1/me/permissions", undefined, { ...rest, ...contextQuery(context) }, this.t.contextHeaders(context));
  }
  /** One of the person's organizations. */
  org(orgId: string): OrgClient {
    return new OrgClient(this.t, orgId);
  }

  /**
   * Personal access tokens, for scripts and tools acting as this person in
   * one organization: a subset of their own permissions, in APIs that accept
   * personal tokens, checked like an API key and never more than they hold.
   */
  readonly tokens = {
    /** With your app's token: only the tokens your app made (createdVia). */
    list: (): Promise<Page<ApiKey>> => this.t.list("/v1/me/tokens"),
    /** Per API: the permissions the person can put in a token for this org (with your app's token: only your own API's). */
    choices: (orgId: string): Promise<Page<TokenChoice>> => this.t.list("/v1/me/token-choices", { org: orgId }),
    /**
     * Make a personal token. With your app's token (EXA-626): only when your app's personalTokensFromApp setting is on
     * (else 403), only your own API's permissions (another API's: 403), ending within
     * the API's limit; the token names your app (createdVia) and the person is emailed.
     */
    create: (tk: NewPersonalToken): Promise<MintedApiKey> => this.t.call("POST", "/v1/me/tokens", noProof(tk)),
    revoke: (tokenId: string): Promise<{ removed: boolean }> => this.t.call("DELETE", `/v1/me/tokens/${seg(tokenId)}`),
    /** Edit a personal token (EXA-1083). qAuth's own My account only: with a product's token it is 403. */
    update: (tokenId: string, u: UpdatePersonalToken): Promise<ApiKey> => this.t.call("PATCH", `/v1/me/tokens/${seg(tokenId)}`, noProof(u)),
    /** Switch a token off: refused everywhere like a revoked one, secret and end date kept. My account only (403 otherwise). */
    disable: (tokenId: string): Promise<ApiKey> => this.t.call("POST", `/v1/me/tokens/${seg(tokenId)}/disable`),
    /** End a switch-off; the end date is as it was. My account only (403 otherwise). */
    enable: (tokenId: string): Promise<ApiKey> => this.t.call("POST", `/v1/me/tokens/${seg(tokenId)}/enable`),
  };

  /**
   * Action verification: confirm a sensitive action (a transfer, a change of
   * email) with a one-time code sent to this person's OWN phone or email, or
   * from their authenticator app. Your backend must call `consume` with
   * exactly what it is about to do before acting; it answers yes once.
   */
  readonly verifications = {
    /** Sends a code for an action. `template` is the template's id or name. */
    start: (template: string, variables: Record<string, string> = {}, opts: { channel?: VerifyChannel; locale?: string } = {}): Promise<StartedVerification> =>
      this.t.call("POST", "/v1/verifications", { template, variables, ...opts }),
    /** Sends the code again, or by another of the person's channels. */
    resend: (requestId: string, opts: { channel?: VerifyChannel; locale?: string } = {}): Promise<StartedVerification> =>
      this.t.call("POST", `/v1/verifications/${seg(requestId)}/resend`, opts),
    /** Checks the code the person typed. */
    check: (requestId: string, code: string): Promise<VerificationCheck> =>
      this.t.call("POST", `/v1/verifications/${seg(requestId)}/check`, { code }),
    /**
     * Your backend, before acting: throws (409) unless this person verified
     * this template for exactly these values, recently, and it was never used.
     */
    consume: (requestId: string, expect: { template: string; variables?: Record<string, string> }): Promise<ConsumedVerification> =>
      this.t.call("POST", `/v1/verifications/${seg(requestId)}/consume`, { template: expect.template, variables: expect.variables ?? {} }),
  };

  /**
   * One-time codes for the actions YOUR app chooses to confirm (EXA-1384). Your app decides when an action needs a
   * code and enforces the answer; qAuth never asks for one by itself. Call these from your backend with the person's
   * own access token (a JWT that names your app's client): `send` mails (or texts) a code to that person only, never
   * to an address you name; `check` says whether what they typed is right, and spends the code. A code is bound to
   * the person, your app and the `purpose`; it works once, for 5 minutes, with 5 wrong tries.
   *
   * Check on your backend, in the same request that does the action, and name the purpose yourself (never take it
   * from the browser): a `{ valid: true }` that only the browser saw proves nothing to your backend.
   */
  readonly codes = {
    /**
     * Sends the code. `purpose` (required, 1 to 64 characters on one line) is shown to the person and in the activity
     * log: write it for them ("Transfer 500 SAR"). Throws QAuthError: 429 `RATE_LIMITED` with `retryAfter` (seconds),
     * 422 with `isNoWayToSendCode(error)` when the person has no verified email or confirmed phone for `via`.
     */
    send: (o: SendCodeOptions): Promise<SentCode> => this.t.call("POST", "/v1/codes", o),
    /**
     * Checks what the person typed, for the code `id` that `send` answered and the same `purpose` (required). Answers
     * `{ valid: true }` once (the code is spent), or `{ valid: false, reason }`: `wrong` (with `triesLeft`),
     * `too_many_tries`, `expired`, `used` or `not_found`. A check that comes too soon after the last one throws 429
     * `RATE_LIMITED` with `retryAfter` and costs no try.
     */
    check: (o: CheckCodeOptions): Promise<CodeCheck> => this.t.call("POST", "/v1/codes/check", o),
  };

  /**
   * My account. qAuth asks no proof (password, code, passkey) before a change: your app decides when an action
   * needs a code (`codes.send` / `codes.check`). The answers to know:
   * - 401 `SESSION_ENDED`: the token's sign-in is over; send the person to sign in again.
   * - 403 `TOKEN_NEEDS_CLIENT`: a security change with a token that names no client; sign in through your app's client.
   * - 403 `EMAIL_CHECK_NEEDED` (`error.data.emailCheck`, the masked email): after an admin reset of second steps, the
   *   first new one asks the code POST /v1/me/confirm/email emails; send it again as `emailCode`.
   * The token must be a JWT access token for security changes (opaque tokens can't).
   */
  readonly account = {
    security: (): Promise<MySecurity> => this.t.call("GET", "/v1/me/security"),
    /** Choose the way sign-in opens on: one of the ways the person has set up and confirmed; `""` clears it. Recovery codes can't be preferred. */
    setPreferredSecondStep: (method: SecondStepMethod | ""): Promise<{ preferred: string }> =>
      this.t.call("PUT", "/v1/me/second-step/preferred", { method }),
    /**
     * The person's recent activity, newest first: their sign-ins and
     * sign-outs (device, address), refused sign-ins, password, second-step,
     * passkey and token changes, and what an admin did to their account.
     */
    activity: (q: Omit<AuditQuery, "actor" | "target"> = {}): Promise<Page<AuditEntry>> => this.t.list("/v1/me/activity", q as Query),
    /**
     * `current` is the person's password now; qAuth refuses a missing or wrong one
     * (`CURRENT_PASSWORD_REQUIRED`, `CURRENT_PASSWORD_WRONG`, then `CURRENT_PASSWORD_TRIES`).
     * Pass `""` for someone who has no password yet.
     */
    changePassword: (current: string, next: string): Promise<{ updated: boolean }> =>
      this.t.call("PUT", "/v1/me/password", { current, new: next }),
    authenticator: {
      /** Returns the otpauth:// address (show it as a QR code) and its secret. */
      start: (proof: Proof = {}): Promise<{ uri: string; secret: string }> => this.t.call("POST", "/v1/me/authenticator", noProof(proof)),
      verify: (code: string): Promise<{ updated: boolean }> => this.t.call("POST", "/v1/me/authenticator/verify", { code }),
      remove: (_proof?: Proof): Promise<{ removed: boolean }> => this.t.call("DELETE", "/v1/me/authenticator", {}),
    },
    phone: {
      /** Sends a code to the number; it is saved once verify() gets the right code. */
      add: (phone: string, proof: Proof = {}): Promise<{ codeSentTo: string }> => this.t.call("POST", "/v1/me/phone", { phone, ...noProof(proof) }),
      verify: (code: string): Promise<{ updated: boolean }> => this.t.call("POST", "/v1/me/phone/verify", { code }),
      remove: (_proof?: Proof): Promise<{ removed: boolean }> => this.t.call("DELETE", "/v1/me/phone", {}),
    },
    passkeys: {
      /** Removes one of the person's passkeys (they are listed in security()). */
      remove: (passkeyId: string, _proof?: Proof): Promise<{ removed: boolean }> =>
        this.t.call("DELETE", `/v1/me/passkeys/${seg(passkeyId)}`, {}),
      /**
       * Add a passkey on your app's page when your server keeps the tokens
       * (EXA-630): your page calls your own endpoints, which call these with
       * the person's token, passing the options and the browser's answer
       * through. `origin` is your page's origin (the browser's answer must
       * name it). qAuth asks no proof or fresh sign-in (the retired
       * passkeyAddFreshness setting is ignored); if your server asks a check,
       * `step` and `verifyStep` do it.
       */
      begin: (opts: { origin: string; popup?: boolean }): Promise<PasskeyBegin> => this.t.call("POST", "/v1/me/passkeys/begin", opts),
      finish: (opts: { origin: string; ceremony: string; credential: unknown; name?: string }): Promise<{ id: string; name: string; rpId: string }> =>
        this.t.call("POST", "/v1/me/passkeys/finish", opts),
      step: (opts: { origin: string; way: "passkey" | "code" | "sms" | "email" }): Promise<{ way: string; step?: string; options?: unknown; sentTo?: string; expiresAt?: string }> =>
        this.t.call("POST", "/v1/me/passkeys/step", opts),
      verifyStep: (opts: { origin: string; way: "passkey" | "code" | "sms" | "email"; step?: string; answer?: unknown; code?: string }): Promise<{ confirmed: boolean; at: string }> =>
        this.t.call("POST", "/v1/me/passkeys/step/verify", opts),
    },
    /** Ten new single-use codes, shown once (the old ones stop working). No proof is asked; `emailCode` answers 403 `EMAIL_CHECK_NEEDED`. */
    recoveryCodes: (proof?: Proof): Promise<{ codes: string[] }> => this.t.call("POST", "/v1/me/recovery-codes", noProof(proof)),
    sessions: {
      /**
       * The sessions your app signed in (the access token's `client_id`); not the person's others. With a token
       * that names no client the list is empty. How many others the person has (no detail) is in the answer's
       * `meta.otherSessions` (`listMeta` on the transport; the ready-made screens show it).
       */
      list: (): Promise<Page<SessionInfo>> => this.t.list("/v1/me/sessions"),
      /**
       * Ends your app's own sign-in on that session (the app's sign-out). Any other session of the person is
       * 403 `NOT_YOUR_SESSION`: send them to qAuth's `/ui/signout` page to leave every app.
       */
      end: (sessionId: string): Promise<{ removed: boolean }> => this.t.call("DELETE", `/v1/me/sessions/${seg(sessionId)}`),
      /**
       * Signs the person out everywhere, here too: their tokens stop working at once. qAuth asks no proof; if your
       * app wants a code first, use `codes.send` / `codes.check` before calling. The argument is ignored. Or send
       * them to qAuth's `/ui/signout` page.
       */
      endAll: (_proof?: Proof): Promise<{ removed: boolean; count: number }> => this.t.call("DELETE", "/v1/me/sessions", {}),
      /**
       * The session's sign-out rules and time left (sessionId = the ID token's sid). With single sign-on
       * several apps share one sid, each with its own rules: pass your OAuth clientId (required then, unless your access token names it).
       */
      state: (sessionId: string, clientId?: string): Promise<SessionState> =>
        this.t.call("GET", `/v1/me/sessions/${seg(sessionId)}/state${clientQuery(clientId)}`),
      /** "Still here": resets the idle timer of YOUR app's session (pass your clientId). watchIdle sends it for you. */
      activity: (sessionId: string, clientId?: string): Promise<SessionState> =>
        this.t.call("POST", `/v1/me/sessions/${seg(sessionId)}/activity${clientQuery(clientId)}`),
      /**
       * Instant sign-out: the session's stream (Server-Sent Events: ready, ping, ended {reason}, reconnect), as a raw
       * Response read as it comes; stop it with the signal. watchIdle's `source.events` takes it as it is. On a server
       * (Node: no window), watchIdle with this source only watches: it reconnects, falls back to polling, and calls onEnded.
       */
      events: (sessionId: string, opts: { clientId?: string; signal?: AbortSignal } = {}): Promise<Response> =>
        this.t.stream(`/v1/me/sessions/${seg(sessionId)}/events`, { client: opts.clientId }, opts.signal),
    },
    /**
     * My account › Devices: everywhere the person is signed in to the
     * tenant's apps, with rename, mark shared, sign out one or every device
     * of a type; pairing codes (Add a device); and approving a TV's code.
     */
    devices: {
      /**
       * `app`: show the counts against that app's limits. `session`: the sid of your ID token
       * (`sessionIdOf(idToken)`): access tokens carry none, so without it no device is `current`.
       */
      list: (opts: { app?: string; session?: string } = {}): Promise<DeviceList> => this.t.call("GET", "/v1/me/devices", undefined, opts),
      /** Rename a device, or mark it shared (signs out sooner when idle; counts as a kiosk). */
      update: (deviceId: string, change: { name?: string; shared?: boolean }): Promise<Device> =>
        this.t.call("PUT", `/v1/me/devices/${seg(deviceId)}`, change),
      signOut: (deviceId: string): Promise<{ removed: boolean }> => this.t.call("DELETE", `/v1/me/devices/${seg(deviceId)}`),
      /**
       * Every device of a type (and app). Name your own device so it stays signed in (`session`:
       * your ID token's sid, or `keep`: its device id), or pass `includeCurrent` to sign it out
       * too; with neither qAuth answers 400 (it never guesses which device is yours). From your app
       * this reaches across apps; qAuth asks no proof (the app decides: `codes.send` / `codes.check`;
       * the second argument is ignored). `signOut` and `update` work on your app's own devices only (else 403
       * `NOT_YOUR_SESSION`); `list` shows only your app's devices, the count of the rest is `otherDevices`.
       */
      signOutAll: (opts: { type?: DeviceType; app?: string; session?: string; keep?: string; includeCurrent?: boolean } = {}, _proof?: Proof): Promise<{ removed: boolean; count: number }> =>
        this.t.call("DELETE", "/v1/me/devices", {}, {
          type: opts.type, app: opts.app, session: opts.session, keep: opts.keep, includeCurrent: opts.includeCurrent ? "true" : undefined,
        }),
      /**
       * Add a device: a single-use code (no I, O, 0 or 1) the device types under "Enter a pairing code".
       * qAuth asks no new sign-in for it (your app decides). `clientId`: your OAuth client, when your access token doesn't name it.
       */
      pairingCode: (appId: string, opts: { clientId?: string } = {}): Promise<PairingCode> =>
        this.t.call("POST", "/v1/me/pairing-codes", { appId }, { client: opts.clientId }),
      /** The device waiting for a TV code (or a computer's QR): show it before approving. Wrong codes count. */
      lookup: (code: string): Promise<WaitingDevice> => this.t.call("GET", `/v1/me/device-approvals/${seg(code)}`),
      /**
       * Approve: the device gets its own session. `number`: the one the
       * person picked from `lookup(code).choices` (the device shows it; a
       * wrong pick refuses the device for good). A device on another network
       * throws 409 `CONFIRM_PLACE` until the person confirms (`confirmPlace`).
       * At the app's limit: 409 `SESSION_LIMIT` with the sessions in
       * `error.data.sessions`; pass the ones the person picked in `signOut`.
       */
      approve: (code: string, opts: { number?: number; confirmPlace?: boolean; signOut?: string[]; clientId?: string } = {}): Promise<{ decision: "approve"; device: string }> =>
        this.t.call("POST", `/v1/me/device-approvals/${seg(code)}`, { decision: "approve", number: opts.number, confirmPlace: opts.confirmPlace, signOut: opts.signOut ?? [] }, { client: opts.clientId }),
      deny: (code: string): Promise<{ decision: "deny"; device: string }> => this.t.call("POST", `/v1/me/device-approvals/${seg(code)}`, { decision: "deny" }),
    },
    /**
     * The person's latest step-up for your OAuth client (null = none). Pair
     * it with stepUp: remember when you sent them, and accept the step-up
     * only if `isFreshStepUp(record, startedAt)`.
     */
    lastStepUp: async (clientId: string): Promise<StepUp | null> => {
      try {
        return await this.t.call<StepUp>("GET", `/v1/me/step-up?client=${encodeURIComponent(clientId)}`);
      } catch (e) {
        if (e instanceof QAuthError && e.status === 404) return null;
        throw e;
      }
    },
  };
}

/** POST /v1/me/passkeys/begin: creation options for the tenant's passkey home, and the ceremony (single use, 5 minutes). */
export interface PasskeyBegin {
  ceremony: string;
  /** For navigator.credentials.create (absent for a pop-up). */
  options?: unknown;
  rpId: string;
  expiresAt: string;
  /** A pop-up ceremony: open this address. */
  popupUrl?: string;
}

/** A device type sessions count as. */
export type DeviceType = "tv" | "phone" | "computer" | "other";

/** One signed-in device (one app session). */
export interface Device {
  id: string;
  name: string;
  type: DeviceType;
  /** signin | code (a TV code) | pairing | phone (a computer signed in with a phone). */
  kind: string;
  shared: boolean;
  appId: string;
  appName: string;
  clientId: string;
  place: string;
  startedAt: string;
  lastActiveAt: string;
  /** The device the call came from. */
  current: boolean;
}

/** How many devices are in use against a limit (type "" = all together; limit 0 = none). */
export interface DeviceCount {
  type: "" | DeviceType;
  inUse: number;
  limit: number;
}

export interface DeviceList {
  devices: Device[];
  appId?: string;
  counts?: DeviceCount[];
  /** Apps the person can add a device to. */
  apps: { id: string; name: string; pairing: boolean }[];
  /** From your app: how many more devices the person has on other apps (not listed, no detail). */
  otherDevices?: number;
}

export interface PairingCode {
  code: string;
  appId: string;
  appName: string;
  expiresAt: string;
  /** The app's device sign-in address (never the code itself). */
  url: string;
}

/** A device waiting for approval, as the person sees it before approving. */
export interface WaitingDevice {
  id: string;
  kind: "tv" | "phone";
  userCode: string;
  deviceName: string;
  deviceType: DeviceType;
  shared: boolean;
  appId: string;
  appName: string;
  place: string;
  askedAt: string;
  expiresAt: string;
  /** The app asks a second step: approve on the sign-in page (/tv) instead. */
  secondStep: boolean;
  /** Number matching: the device shows one of these; the person picks it (none = off). */
  choices?: number[];
  /** The device is on another network than the person approving (`approverPlace`): warn, and confirm. */
  otherNetwork: boolean;
  approverPlace?: string;
  /** A computer's QR from another network is refused by the app. */
  refusedOnOtherNetwork?: boolean;
  max: number;
  typeMax: number;
  inUse: number;
  typeInUse: number;
}

/** An app's session limits and device sign-in settings (see the API reference). */
export interface SessionSettings {
  maxSessions: number;
  perType: Partial<Record<DeviceType, number>>;
  atLimit: "ask" | "replace" | "refuse";
  replace: "least_recent" | "earliest";
  deviceSignIn: boolean;
  deviceCodeMinutes: number;
  pairing: boolean;
  pairingMinutes: number;
  pairingLength: number;
  wrongTries: number;
  wrongWindowMinutes: number;
  secondStep: boolean;
  phoneSignIn: boolean;
  phoneQrSeconds: number;
  sharedIdleMinutes: number;
  kioskQr: boolean;
  kioskType: DeviceType;
  orgDeviceLimit: number;
  /** Number matching is on unless this is true. */
  skipNumberMatch: boolean;
  phonePlaceMismatch: "refuse" | "warn";
  freshMinutes: number;
  ownAppOnly: boolean;
  skipNewDeviceEmail: boolean;
  skipReplacedEmail: boolean;
  pairingAppTries: number;
  /** Idle sign-out per device type: -1 never (TVs by default), 0 the app's usual rule, or minutes. */
  idleByType: Partial<Record<DeviceType, number>>;
  /** The first sign-in screen: the email only (default), or email and password together. */
  signinForm: "email_first" | "one_screen";
  /** No "Choose an account" list / last email / passkey autofill on this app's sign-in page. */
  skipChooser: boolean;
  skipLastEmail: boolean;
  skipPasskeyAutofill: boolean;
  /** "Email me a code" signs in with a one-time code instead of the password. */
  emailCodeSignIn: boolean;
  /** Emails at a verified domain are not sent to their company sign-in after the first screen. */
  skipCompanyByDomain: boolean;
  /** When someone is already signed in to another app: `let_in` (reuse the shared sign-in; `reverifyOnReuse` says when they come back), `quick_check` (ask a quick check every time), `full_sign_in` (never reuse it), or "" (not chosen: the tenant's default and `reverifyOnReuse`). */
  singleSignOn: "" | "let_in" | "quick_check" | "full_sign_in";
  /** Coming back after being away, under `let_in`: ask a quick check after this many minutes, `never`, or the tenant's default. `always` is no value of it any more: qAuth saves it as `singleSignOn: "quick_check"`. */
  reverifyOnReuse: ReverifyOnReuse;
  /** Retired (qAuth EXA-1384): ignored, always "session". qAuth asks no fresh sign-in before an app adds a passkey. */
  passkeyAddFreshness: "session" | number;
  /** Development only: the add-a-passkey API answers localhost origins of the redirect URIs too (off by default). */
  passkeyAddDevOrigins: boolean;
  /** The app may create a person's personal tokens for its own API with their token (tokens.create; off by default). */
  personalTokensFromApp: boolean;
  /** The id of one of your own email channels that carries every email for the app ("" = the default channel). */
  emailChannel?: string;
  /** Who invitation and access emails name as the sender (default "person"). */
  inviterShown?: "person" | "org" | "none";
  /** The channel this app sends through for each kind (qAuth EXA-1695), by id or (on a write) name; "" = the tenant's default of the kind. `email` is the same setting as `emailChannel` (the older name). A channel left out of a save keeps its saved value; `""` = the default. */
  channels?: SessionChannels;
  /** @deprecated Retired with the embedded add-a-passkey page (always false). */
  embedPasskeyPage: boolean;
  /** @deprecated Retired (always false). */
  embedPasskeyDevOrigins: boolean;
}

/** The channel an app chose for each kind of send: one of the tenant's OWN channels of that kind (another tenant's or another kind's is refused). "" = the tenant's default channel of the kind. */
export interface SessionChannels {
  /** Invitations, access notices, password resets, email codes. Left out of a save: keeps the saved value; `""`: the default. */
  email?: string;
  /** Text messages through an SMS channel. Left out of a save: keeps the saved value; `""`: the default. */
  sms?: string;
  /** WhatsApp sign-in and confirmation codes. Left out of a save: keeps the saved value; `""`: the default. */
  whatsapp?: string;
  /** The code provider: sign-in, second-step and quick-check codes by SMS and phone call, and their checks. Left out of a save: keeps the saved value; `""`: the default. */
  otp?: string;
}

/** Minutes (1 to 1440) without activity in the browser, or "never" | "default" (the tenant's rule). `"always"` is read for compatibility and saved as `singleSignOn: "quick_check"`. */
export type ReverifyOnReuse = number | "always" | "never" | "default";

/** An organization's stricter settings for one app (left out = the app's). */
export type OrgSessionSettings = Partial<Pick<SessionSettings, "maxSessions" | "perType" | "atLimit" | "replace" | "deviceSignIn" | "deviceCodeMinutes" | "pairing" | "pairingMinutes" | "wrongTries" | "secondStep" | "phoneSignIn" | "sharedIdleMinutes" | "kioskQr" | "freshMinutes">> & {
  /** Only `true` (stricter): number matching on for the organization's people. */
  numberMatch?: boolean;
  /** A shorter idle time per device type (minutes). */
  idleByType?: Partial<Record<DeviceType, number>>;
  /** Only "email_first" (stricter). */
  signinForm?: "email_first";
  /** Only true (stricter). */
  skipChooser?: boolean;
  skipLastEmail?: boolean;
  /** Only false (stricter). */
  emailCodeSignIn?: boolean;
  /** Only false (stricter): the app may not create this organization's people's personal tokens. */
  personalTokensFromApp?: boolean;
  /** Only `"quick_check"` (ask a quick check every time) or `"full_sign_in"` (stricter). */
  singleSignOn?: "quick_check" | "full_sign_in";
  /** Fewer minutes than the app's "coming back" rule (`"always"` is saved as `singleSignOn: "quick_check"`). */
  reverifyOnReuse?: number | "always";
};

export interface OrgSessionSettingsView {
  appId: string;
  appName: string;
  app: SessionSettings;
  override: OrgSessionSettings;
  effective: SessionSettings;
}

/** A completed step-up: when, and with which second step. */
/** How a verification code reaches the person. */
export type VerifyChannel = "sms" | "voice" | "email" | "authenticator";

/** Where the code went (masked), and the other channels the person can switch to. */
export interface StartedVerification {
  /** The verification's id (the same as `requestId`): send it with the code to check. */
  id: string;
  requestId: string;
  /** The way it went: sms, whatsapp, call or email. */
  via?: VerificationVia;
  channel: VerifyChannel | "whatsapp";
  sentTo: string;
  expiresAt: string;
  channels: VerifyChannel[];
}

/** verified, invalid (try again: triesLeft), or spent (start a new one). */
export interface VerificationCheck {
  status: "verified" | "invalid" | "spent";
  /** The answer: approved, wrong_code (see triesLeft), expired or too_many_tries. */
  verdict: VerificationVerdict;
  triesLeft: number;
}

/** Where a one-time code for an action goes: the person's verified email (default) or confirmed phone. */
export type CodeVia = "email" | "phone";

/** Asks for a one-time code for an action your app chose to confirm. */
export interface SendCodeOptions {
  /** What the code is for, 1 to 64 characters on one line. The person sees it, so write it for them. Required. */
  purpose: string;
  /** `email` (default) or `phone` (only a number the person has confirmed). */
  via?: CodeVia;
  /** The message's language, `en` or `ar`; left out, qAuth reads Accept-Language, else the message carries both. */
  lang?: "en" | "ar";
}

/** Where the code went (masked). The code itself is never in the answer. */
export interface SentCode {
  /** Send it back with the code to check it. */
  id: string;
  via: CodeVia;
  /** The destination, masked (`a•••@example.com`). */
  to: string;
  purpose: string;
  expiresAt: string;
}

/** Checks the code the person typed. */
export interface CheckCodeOptions {
  /** The id `codes.send` answered. */
  id: string;
  /** What the person typed. */
  code: string;
  /** The purpose your backend is about to act on (required): the code must be for exactly this. Never take it from the browser. */
  purpose: string;
}

/** Why a code did not pass. `not_found`: no such code for this person, app and purpose (they are never told apart). */
export type CodeReason = "wrong" | "too_many_tries" | "expired" | "used" | "not_found";

/** The answer to a check: `valid` (the code is spent) or why not. `triesLeft` comes with `wrong`. */
export type CodeCheck = { valid: true } | { valid: false; reason: CodeReason; triesLeft?: number };

/** True when `error` is qAuth saying the person has no way to get the code (no verified email, no confirmed phone, no sender): offer another way or another check. */
export function isNoWayToSendCode(error: unknown): boolean {
  return error instanceof QAuthError && error.status === 422 && (error.data as { reason?: string } | undefined)?.reason === "no_way";
}

/** How a code is sent. */
export type VerificationVia = "sms" | "whatsapp" | "call" | "email";

/** The answer to a code. */
export type VerificationVerdict = "approved" | "wrong_code" | "expired" | "too_many_tries";

/** Asks for a code to a phone or an email. */
export interface StartVerificationOptions {
  /** A phone number in international format (+966512345678) or an email address. */
  to: string;
  via: VerificationVia;
  /** Optional: a template's id or name from the Console (else the built-in message). */
  template?: string;
  variables?: Record<string, string>;
  /** A name shown in the message and in the Console's log. */
  app?: string;
  /** en (default) or ar. */
  locale?: "en" | "ar";
}

/** An organization for your tenant to create. */
export interface NewOrg extends NewSubOrg {
  /** The account pool it uses; left out: your tenant's default. */
  directoryId?: string;
  /** An organization of your own staff. */
  isInternal?: boolean;
}

/** An organization just created by your tenant. */
export interface CreatedOrg extends CreatedSubOrg {
  invitationId?: string;
  expiresAt?: string;
  /** It has no admin yet. */
  noAdmin?: boolean;
  warnings?: string[];
}

/** One of an API's levels. */
export interface ApiLevel {
  id: string;
  tenantId: string;
  apiId: string;
  name: string;
  depth: number;
  isInternal: boolean;
  createdAt: string;
  orgs: number;
  permissions: number;
  roles: number;
  adminRoleId?: string;
}

/** A person in an organization: name them with `userId` (their access token's `sub`) or `email`, exactly one. */
export type AccessQuery = { orgId: string; permission?: string } & ({ userId: string; email?: never } | { email: string; userId?: never });

/** What a person holds in an API, in one organization, now. */
export interface AccessCheck {
  /** They hold the `permission` asked about. */
  allowed: boolean;
  roles: string[];
  permissions: string[];
  orgPermissions: string[];
  /** Roles they hold only because they own the organization. */
  viaOwner?: string[];
  /** Why they hold nothing, or not this permission. */
  reason?: string;
  deactivated: boolean;
}

/** Removing a member: `removed` false with `pending` set means nothing changed yet, a second Owner has to approve it. */
export interface MemberRemoval {
  removed: boolean;
  pending?: { id: string; [k: string]: unknown };
}

/** An empty external id would be left out of the request and match everything. */
function requireExternalId(externalId: string): void {
  if (!externalId) throw new QAuthError(400, "VALIDATION_ERROR", "The external id is empty.");
}

/** Giving roles: `accessAdded` are the limited apps the person was let in to, `accessNotAdded` those the caller may not add them to (an Owner does). */
export interface RolesUpdated {
  updated: boolean;
  accessAdded?: AccessApp[];
  accessNotAdded?: AccessApp[];
}

/** One organization of your tenant, from `BackendClient.org`. */
export class BackendOrgClient {
  constructor(private readonly t: Transport, readonly id: string) {}

  private p(rest = "") {
    return `/tenant/orgs/${seg(this.id)}${rest}`;
  }

  get(): Promise<Org> {
    return this.t.call("GET", this.p());
  }
  rename(name: string): Promise<Org> {
    return this.t.call("PUT", this.p(), { name });
  }
  /** Your own id for it (`""` clears it). */
  setExternalId(externalId: string): Promise<Org> {
    return this.t.call("PUT", this.p("/external-id"), { externalId });
  }
  /** Its levels in each API. */
  levels(): Promise<OrgLevels> {
    return this.t.call("GET", this.p("/levels"));
  }
  setLevels(apiId: string, levelIds: string[]): Promise<OrgLevels> {
    return this.t.call("PUT", this.p(`/levels/${seg(apiId)}`), { levelIds });
  }
  /** Every role of the organization. */
  async givableRoles(): Promise<GivableRole[]> {
    return (await this.t.call<{ roles: GivableRole[] }>("GET", this.p("/givable-roles"))).roles;
  }
  /**
   * Name the first admin of an organization that has none. This route takes no idempotency key.
   * `sendInvitation: false` keeps it for later: `resendFirstAdmin` sends it.
   */
  inviteFirstAdmin(email: string, opts: { name?: string; language?: "ar" | "en"; phone?: string; appId?: string; sendInvitation?: boolean } = {}): Promise<FirstAdmin> {
    const held = opts.sendInvitation === false;
    return this.t.call("POST", this.p("/admins"), { email, invite: held ? undefined : true, name: opts.name, language: opts.language, phone: opts.phone, appId: opts.appId, sendInvitation: held ? false : undefined });
  }
  /** Send the pending first-admin invitation again, with a new link. */
  resendFirstAdmin(): Promise<FirstAdmin> {
    return this.t.call("POST", this.p("/admins/invitation/resend"));
  }
  cancelFirstAdmin(): Promise<{ removed: boolean }> {
    return this.t.call("DELETE", this.p("/admins/invitation"));
  }

  readonly members = {
    list: (): Promise<Page<Member>> => this.t.list(this.p("/members")),
    add: (m: NewMember): Promise<AddedMember> => this.t.call("POST", "/tenant/users", { ...m, orgId: this.id }),
    /** Replace the person's roles in every space at once (ids from `givableRoles()`). */
    setRoles: (userId: string, roleIds: string[]): Promise<RolesUpdated> =>
      this.t.call("PUT", this.p(`/members/${seg(userId)}/roles`), { roleIds }),
    /** Read the answer: taking out an Owner may wait for a second Owner. */
    remove: (userId: string): Promise<MemberRemoval> => this.t.call("DELETE", this.p(`/members/${seg(userId)}`)),
  };

  readonly invitations = {
    list: (): Promise<Page<Invitation>> => this.t.list(this.p("/invitations")),
    create: (i: NewInvitation): Promise<SentInvitation> => this.t.call("POST", this.p("/invitations"), i),
    resend: (invitationId: string, opts: { send?: boolean } = {}): Promise<SentInvitation> =>
      this.t.call("POST", this.p(`/invitations/${seg(invitationId)}/resend`), opts),
    revoke: (invitationId: string): Promise<{ removed: boolean }> => this.t.call("DELETE", this.p(`/invitations/${seg(invitationId)}`)),
  };

  /** Who holds which roles of one API in this organization. */
  readonly assignments = {
    list: (apiId: string): Promise<Page<PersonRoles>> => this.t.list(this.p("/app-roles"), { app: apiId }),
    set: (a: { apiId: string; userId: string; roleIds: string[] }): Promise<RolesUpdated> =>
      this.t.call("PUT", this.p("/app-roles"), { appId: a.apiId, userId: a.userId, roleIds: a.roleIds }),
  };

  /**
   * Organizations a person already owns (the management token needs `tenant.orglookup`), and
   * bringing one with no parent in an API under the tenant organization there (`tenant.orgs`).
   */
  readonly existingOrgs = {
    find: (email: string, apiId: string): Promise<ExistingOrg[]> =>
      this.t.call("POST", this.p("/existing-orgs/search"), { email, api: apiId }),
    bringIn: (orgId: string, apiId: string, levelIds: string[]): Promise<ExistingOrg> =>
      this.t.call("PUT", this.p(`/existing-orgs/${seg(orgId)}/levels/${seg(apiId)}`), { levelIds }),
  };

  readonly subOrgs = {
    list: (): Promise<Page<Org>> => this.t.list(this.p("/suborgs")),
    /** The direct child with your own id for it (404 when none): an external id is unique in your tenant. */
    byExternalId: async (externalId: string): Promise<Org> => {
      requireExternalId(externalId);
      const found = (await this.t.list<Org>(this.p("/suborgs"), { externalId })).items[0];
      if (!found) throw new QAuthError(404, "RESOURCE_NOT_FOUND", "No child organization has this external id.");
      return found;
    },
    /** With `idempotencyKey` a retry answers the same child. */
    create: (s: NewSubOrg, opts: { idempotencyKey?: string } = {}): Promise<CreatedOrg> =>
      this.t.call("POST", this.p("/suborgs"), s, undefined, opts.idempotencyKey ? { "idempotency-key": opts.idempotencyKey } : undefined),
  };
}

/**
 * Your app's backend acting with a management token (qak_...): one-time codes
 * (`tenant.verifications`) and the tenant API: organizations, members,
 * invitations, roles, API levels and `checkAccess`. Each method is one route; what
 * it needs is a right on the token (`tenant.read` to read, `tenant.orgs`,
 * `tenant.people`, `tenant.apps`). Nothing here makes a key or a token.
 */
export class BackendClient {
  constructor(private readonly t: Transport) {}

  /** Your tenant's organizations. */
  readonly orgs = {
    list: (): Promise<Page<Org>> => this.t.list("/tenant/orgs"),
    create: (o: NewOrg): Promise<CreatedOrg> => this.t.call("POST", "/tenant/orgs", o),
    /** The organization with your own id for it (404 when none). */
    byExternalId: async (externalId: string): Promise<Org> => {
      requireExternalId(externalId);
      return this.t.call("GET", `/tenant/orgs-by-external-id/${seg(externalId)}`);
    },
  };

  /** One organization of your tenant. */
  org(orgId: string): BackendOrgClient {
    return new BackendOrgClient(this.t, orgId);
  }

  /** Your apps' permissions and roles (`apiId` is the API's id). */
  readonly roles = {
    permissions: (apiId: string): Promise<Page<Permission>> => this.t.list(`/tenant/apps/${seg(apiId)}/permissions`),
    /** The API's roles; with `orgId`, also the roles that organization made for itself. */
    list: (apiId: string, opts: { orgId?: string } = {}): Promise<Page<AppRole>> => this.t.list(`/tenant/apps/${seg(apiId)}/roles`, { org: opts.orgId }),
    create: (apiId: string, r: RoleSpec): Promise<AppRole> => this.t.call("POST", `/tenant/apps/${seg(apiId)}/roles`, r),
    update: (roleId: string, r: RoleSpec): Promise<AppRole> => this.t.call("PUT", `/tenant/app-roles/${seg(roleId)}`, r),
    remove: (roleId: string): Promise<{ removed: boolean }> => this.t.call("DELETE", `/tenant/app-roles/${seg(roleId)}`),
  };

  /** An API's levels. */
  apiLevels(apiId: string): Promise<Page<ApiLevel>> {
    return this.t.list(`/tenant/apps/${seg(apiId)}/levels`);
  }

  /**
   * What a person holds in an API now, in one organization: whether they still
   * hold a permission before you act on their approval, or who may be named an
   * approver. Name the person with `userId` (their access token's `sub`) or
   * `email`, exactly one. Never cached. Needs `tenant.read`.
   */
  async checkAccess(apiId: string, q: AccessQuery): Promise<AccessCheck> {
    const d = await this.t.call<AccessCheck>("POST", `/tenant/apps/${seg(apiId)}/check`, q);
    return { ...d, allowed: d.allowed === true, deactivated: d.deactivated === true };
  }

  /**
   * Sends a code to a phone or an email by a way, with qAuth's built-in
   * message (or the `template` you name). A tenant with no sender for the way
   * gets a 422 with code `via_unavailable`.
   */
  startVerification(o: StartVerificationOptions): Promise<StartedVerification> {
    return this.t.call("POST", "/v1/verifications", o);
  }

  /** Sends a new code on the same verification, by the same way or another. The old code stops working. */
  resendVerification(id: string, via?: VerificationVia): Promise<StartedVerification> {
    return this.t.call("POST", `/v1/verifications/${seg(id)}/resend`, via ? { via } : {});
  }

  /** Sends the id and the code the person typed; the answer is the verdict. An approved code is spent. */
  checkVerification(id: string, code: string): Promise<VerificationCheck> {
    return this.t.call("POST", `/v1/verifications/${seg(id)}/check`, { code });
  }
}

/** What the backend learns, once. */
export interface ConsumedVerification {
  requestId: string;
  template: string;
  variables: Record<string, string>;
  channel: VerifyChannel;
  verifiedAt: string;
}

export interface StepUp {
  at: string;
  method: "authenticator" | "email" | "sms" | "voice" | "recovery code" | "company";
}

/**
 * Step-up: before a sensitive action, send the person to sign in again with
 * these extra authorize parameters (needs the app's Step-up switch, Console >
 * app > Sign-in). qAuth then asks for a fresh second step, even on a
 * remembered device. Note the time you sent them (`startedAt`), then check
 * `me.account.lastStepUp(clientId)` with the NEW tokens and `isFreshStepUp`.
 *
 * The record is per person and client, not per browser session: always
 * compare with your own `startedAt` (and keep the window short), so a step-up
 * done elsewhere earlier never counts here.
 */
export const stepUpParams = { max_age: "0" } as const;

/** The step-up happened after `startedAt` (and within `withinMs`, default 10 minutes). */
export function isFreshStepUp(record: StepUp | null, startedAt: Date, withinMs = 10 * 60_000): boolean {
  if (!record) return false;
  const at = new Date(record.at).getTime();
  return at >= startedAt.getTime() - 1000 && Date.now() - at <= withinMs;
}

export interface KeyCheck {
  valid: boolean;
  /**
   * The claims the API's mappings pick out of the key's organization's
   * metadata (a personal token: and its person's), under the claim names your
   * tenant chose; JSON types kept. Present (possibly empty) when `validateKey`
   * named an `app`; absent otherwise.
   */
  claims?: Record<string, unknown>;
  /** Set when valid: whose key it is and what it may do. */
  key?: {
    id: string;
    name: string;
    tenantId: string;
    orgId: string;
    /** "m2m" for a machine's key ("pat" later: a person's token). */
    kind?: "m2m" | "pat" | "key";
    /** The MCP server app's id an MCP key is for (absent for any other key). */
    mcp?: string;
    /** Whose key: an organization's integration, or the tenant's own services. */
    owner?: { type: "organization" | "tenant"; id: string };
    /** qAuth's own organization-API scopes (qauth:org:*), and older keys' scopes. */
    scopes: string[];
    /** The apps it works for right now (the org's live access). */
    apps: string[];
    /** What it may do, worked out live: API id -> permission keys. */
    permissions?: Record<string, string[]>;
    expiresAt?: string | null;
    /** The app whose token minted the key; null for keys made in qAuth's Console or Portal. */
    createdVia?: KeyCreatedVia | null;
    /**
     * The key has an address list (qAuth never says which addresses). The
     * answer holds for the `clientIp` you gave only; absent for a key without one.
     */
    addressLimited?: boolean;
  };
}

/**
 * Codes of a key refused because of the address it was used from (status 401,
 * thrown by `validateKey`). They are not wrong-key attempts: don't count them as such.
 */
export const KeyAddressErrorCode = {
  /** The key has an address list and the address given is not on it: the customer used the key from another place. */
  NotAllowed: "IP_NOT_ALLOWED",
  /** The key has an address list and no usable address was given (none, or one that cannot be read): the product's own fault. */
  Required: "IP_REQUIRED",
} as const;

/** Whether a checked key may use one permission of one API. */
export function keyMay(check: KeyCheck, apiId: string, permission: string): boolean {
  return !!check.valid && !!check.key?.permissions?.[apiId]?.includes(permission);
}

/** Who a permissions call is for: a verified Identity, or the person's raw access token. */
export type Who = Identity | string;

/** The organization and app a permission question is about. */
export interface Scope {
  app: string;
  org: string;
  /** Ask about one record ("type:id"): its roles (own and inherited) and permissions there, kept apart from the org-level answer. */
  record?: string;
  /**
   * With `record`: the request's address and attributes, for the record roles' conditions.
   * The answer depends on it, so it is never cached (every call asks qAuth).
   * The server counts ip/attrs only when your backend vouches: with `apiKey` set, the SDK sends it as `X-API-Key`
   * next to the person's token on a call that carries a context (never otherwise). Without an `apiKey` the context
   * is sent anyway and the answer says `needs: ["trusted_context"]`.
   */
  context?: RecordContext;
}

export class QAuth {
  private readonly base: Base;
  private readonly f: typeof fetch;
  private readonly timeoutMs: number;
  /** The token Verifier: yours, or the one built from `issuer` + `clientId`. */
  readonly verifier?: Verifier;
  private readonly apiKey?: string;
  private api?: { p: Promise<string>; failedAt?: number };
  private readonly perms: TtlCache<Effective>;
  private readonly orgLists: TtlCache<MyOrg[]>;
  private readonly keys: TtlCache<KeyCheck>;

  constructor(private readonly o: QAuthOptions) {
    if (!o?.baseUrl && !o?.issuer) throw new Error("QAuth: issuer (with clientId) or baseUrl is required");
    if (o.issuer !== undefined && !secureUrl(o.issuer)) throw new Error(`QAuth: issuer ${o.issuer} must be an https:// address (http:// only for localhost)`);
    if (o.issuer && !o.clientId && !o.verifier) throw new Error("QAuth: clientId is required with issuer");
    this.f = o.fetch ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = o.timeoutMs ?? 15000;
    this.base = o.baseUrl ? o.baseUrl.replace(/\/+$/, "") : () => this.discoverApi();
    this.verifier = o.verifier ?? (o.issuer && o.clientId ? new Verifier({ issuers: [o.issuer], clientIds: [o.clientId], fetch: o.fetch }) : undefined);
    this.apiKey = o.apiKey;
    const permsMs = (o.permissionsCacheSeconds ?? 60) * 1000;
    this.perms = new TtlCache(permsMs, o.now);
    this.orgLists = new TtlCache(permsMs, o.now);
    this.keys = new TtlCache((o.keyCacheSeconds ?? 0) * 1000, o.now);
  }

  /**
   * Server to server: an organization's API key (qak_...) acting on its own
   * organization, within its qauth:org:* scopes. It can never change
   * settings, security, company sign-in, keys or the admin role.
   */
  withKey(apiKey: string | undefined = this.apiKey): { org(orgId: string): OrgClient } {
    if (!apiKey) throw new Error("QAuth.withKey: the API key is required (pass it, or set apiKey)");
    const t = new Transport(this.base, this.f, this.timeoutMs, { "x-api-key": apiKey });
    return { org: (orgId: string) => new OrgClient(t, orgId) };
  }

  /**
   * Your app's backend with a management token (qak_...) that carries
   * "tenant.verifications": send one-time codes and check them.
   */
  withToken(managementToken: string): BackendClient {
    if (!managementToken) throw new Error("QAuth.withToken: the management token is required");
    return new BackendClient(new Transport(this.base, this.f, this.timeoutMs, { authorization: `Bearer ${managementToken}` }));
  }

  /** One organization with the `apiKey` you set (machine calls; see `withKey`). */
  org(orgId: string): OrgClient {
    return this.withKey().org(orgId);
  }

  /**
   * Records and roles on one record with the `apiKey` you set, the organization first:
   * `qauth.records.put(orgId, "project:p_1", { parent: "workspace:ws_1" })`. The same calls as
   * `qauth.org(orgId).records`.
   */
  get records() {
    const r = (orgId: string) => this.org(orgId).records;
    type R = OrgClient["records"];
    return {
      put: (orgId: string, ...a: Parameters<R["put"]>) => r(orgId).put(...a),
      get: (orgId: string, ...a: Parameters<R["get"]>) => r(orgId).get(...a),
      delete: (orgId: string, ...a: Parameters<R["delete"]>) => r(orgId).delete(...a),
      access: {
        list: (orgId: string, ...a: Parameters<R["access"]["list"]>) => r(orgId).access.list(...a),
        grant: (orgId: string, ...a: Parameters<R["access"]["grant"]>) => r(orgId).access.grant(...a),
        revoke: (orgId: string, ...a: Parameters<R["access"]["revoke"]>) => r(orgId).access.revoke(...a),
      },
      check: (orgId: string, ...a: Parameters<R["check"]>) => r(orgId).check(...a),
      lookup: (orgId: string, ...a: Parameters<R["lookup"]>) => r(orgId).lookup(...a),
    };
  }

  /**
   * qAuth's API address: `baseUrl`, or `qauth_api` from the issuer's discovery
   * (read once; a failed read is tried again after `discoveryRetrySeconds`).
   */
  apiUrl(): Promise<string> {
    return typeof this.base === "string" ? Promise.resolve(this.base) : this.base();
  }

  /** Check a person's access token offline (the Verifier for `issuer` + `clientId`). Throws QAuthError (401, or 503). */
  verify(accessToken: string): Promise<Identity> {
    return this.needVerifier().verify(accessToken);
  }

  /** The Bearer token of a fetch-style Request, verified (see Verifier.authenticate). */
  authenticate(request: Request): Promise<Identity> {
    return this.needVerifier().authenticate(request);
  }

  /** Express / Connect middleware that verifies the Bearer token (see Verifier.middleware). */
  middleware(opts: { optional?: boolean } = {}): ConnectMiddleware {
    return this.needVerifier().middleware(opts);
  }

  private needVerifier(): Verifier {
    if (!this.verifier) throw new Error("QAuth: no token Verifier (set issuer and clientId, or verifier)");
    return this.verifier;
  }

  private nowMs(): number {
    return this.o.now?.() ?? Date.now();
  }

  private discoverApi(): Promise<string> {
    const hit = this.api;
    if (hit && (hit.failedAt === undefined || this.nowMs() - hit.failedAt < (this.o.discoveryRetrySeconds ?? 5) * 1000)) return hit.p;
    const entry: { p: Promise<string>; failedAt?: number } = { p: this.readApi() };
    this.api = entry;
    entry.p.catch(() => {
      entry.failedAt = this.nowMs();
    });
    return entry.p;
  }

  /** Reads qauth_api from the issuer's discovery: never follows a redirect; the document must name this issuer; https only. */
  private async readApi(): Promise<string> {
    const iss = this.o.issuer as string;
    let doc: { issuer?: unknown; qauth_api?: unknown };
    let res: Response;
    try {
      res = await this.f(`${iss.replace(/\/+$/, "")}/.well-known/openid-configuration`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "manual",
      });
    } catch (e) {
      throw new QAuthError(0, "UNAVAILABLE", "Could not read the issuer's sign-in settings.", undefined, undefined, undefined, { cause: e });
    }
    if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
      throw new QAuthError(res.status, "UNEXPECTED_REDIRECT", "The issuer's discovery answered with a redirect; it was not followed.");
    }
    if (!res.ok) throw new QAuthError(res.status, "UNAVAILABLE", `The issuer's discovery answered HTTP ${res.status}.`);
    try {
      doc = (await res.json()) as typeof doc;
    } catch (e) {
      throw new QAuthError(502, "BAD_DISCOVERY", "The issuer's discovery is not a JSON document.", undefined, undefined, undefined, { cause: e });
    }
    if (doc.issuer !== iss) throw new QAuthError(502, "BAD_DISCOVERY", "The issuer's discovery document names another issuer.");
    if (typeof doc.qauth_api !== "string" || !doc.qauth_api) {
      throw new QAuthError(502, "BAD_DISCOVERY", "The issuer's discovery names no qAuth API (qauth_api): this qAuth server is older; set baseUrl.");
    }
    if (!secureUrl(doc.qauth_api)) throw new QAuthError(502, "BAD_DISCOVERY", "The qAuth API the issuer names is not an https:// address.");
    const trusted = (this.o.trustedApiHosts ?? DEFAULT_TRUSTED_API_HOSTS).map((h) => h.toLowerCase());
    if (!trusted.includes(new URL(doc.qauth_api).host.toLowerCase())) {
      throw new QAuthError(502, "UNTRUSTED_API", "This issuer names an API address that isn't a known qAuth address; pass baseUrl (or trustedApiHosts) if you run your own qAuth.");
    }
    return doc.qauth_api.replace(/\/+$/, "");
  }

  /**
   * Act as the signed-in person, with their access token. `browser` (optional, for calls your server makes for
   * them): `userAgent` and `ip`, their browser's (not your server's), for the passkey's name, the notice email,
   * the audit and the step's limits. They never grant access.
   */
  as(accessToken: string, browser?: BrowserDetails): PersonClient {
    if (!accessToken) throw new Error("QAuth.as: the person's access token is required");
    return new PersonClient(new Transport(this.base, this.f, this.timeoutMs, { ...browserHeaders(browser), authorization: `Bearer ${accessToken}` }, this.apiKey ? { "x-api-key": this.apiKey } : undefined));
  }

  /**
   * The person's roles and permissions in one app, inside one organization
   * (`{ roles, permissions, orgPermissions }`), kept per person, app and org
   * for `permissionsCacheSeconds` (default 60). Throws QAuthError (401: their
   * session is over; 403/404: not a member of the org).
   */
  async permissions(who: Who, scope: Scope): Promise<Effective> {
    const { token, key } = await this.whoKey(who);
    if (scope.context) return this.as(token).permissions(scope); // depends on the context: not cached
    return this.perms.get(`${key}p\n${scope.app}\n${scope.org}\n${scope.record ?? ""}`, () => this.as(token).permissions(scope), (e) => e.cacheable !== false);
  }

  /**
   * May the person use this permission KEY (e.g. "notes:read") of the app in
   * this org? Decide on permission keys, never on role names (roles are data
   * each organization edits). Answers false when qAuth says they are not a
   * member of the org (403/404); a 401 (session over) still throws.
   */
  async can(who: Who, scope: Scope, permission: string): Promise<boolean> {
    try {
      return (await this.permissions(who, scope)).permissions.includes(permission);
    } catch (e) {
      if (e instanceof QAuthError && (e.status === 403 || e.status === 404)) return false;
      throw e;
    }
  }

  /** The person's organizations (with their role in each), cached like permissions. */
  async orgs(who: Who): Promise<MyOrg[]> {
    const { token, key } = await this.whoKey(who);
    const orgs = await this.orgLists.get(`${key}o\n`, async () => (await this.as(token).orgs()).items);
    // answers are shared through the cache: hand out a copy of the claims
    return orgs.map((o) => (o.claims ? { ...o, claims: structuredClone(o.claims) } : o));
  }

  /**
   * Drop what is cached about a person (sign-out, a role change you made):
   * pass their Identity (or `{ issuer, subject }`), or the raw token you used.
   */
  async forget(who: Who | { issuer: string; subject: string }): Promise<void> {
    const prefixes: string[] = [];
    if (typeof who === "string") {
      prefixes.push(`t:${await sha256(who)}\n`);
      if (this.verifier) {
        try {
          const id = await this.verifier.verify(who);
          prefixes.push(identityKey(id));
        } catch {
          /* an invalid token has no person to forget */
        }
      }
    } else {
      prefixes.push(identityKey(who));
    }
    for (const p of prefixes) {
      this.perms.forget(p);
      this.orgLists.forget(p);
    }
  }

  /**
   * Check an API key one of your customers' systems presented to YOUR API.
   * Revoked or expired keys answer valid=false. `app` limits the check to one
   * of your apps. With `keyCacheSeconds` set, answers (valid or not) are kept
   * that long, keyed on a hash of the key (the key itself is never stored).
   *
   * `clientIp` (EXA-1293) is the address of the caller who presented the key,
   * as YOUR OWN trusted proxy saw it, never a header the caller can set.
   * qAuth reads it only for a key with an address list (`key.addressLimited`):
   * the key is then refused unless the address is on the list, by throwing a
   * QAuthError with status 401 and code `KeyAddressErrorCode.NotAllowed` (the
   * customer used the key from another place), or `.Required` when no usable
   * address was given (none, or one that cannot be read: your own fault) (never kept in the cache; not a wrong-key
   * attempt). A key without a list ignores it. The cache keeps one answer per
   * key for a key without a list, and one per key and address for one with a list.
   */
  async validateKey(apiKey: string, opts: { app?: string; clientIp?: string } = {}): Promise<KeyCheck> {
    if (!apiKey) return { valid: false };
    const base = `${await sha256(apiKey)}\n${opts.app ?? ""}`;
    let ip = (opts.clientIp ?? "").trim();
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
    if (mapped) ip = mapped[1]; // an IPv4-mapped address is the IPv4 one
    // an answer that holds for every address (the key has no list)
    const kept = this.keys.peek(base);
    const check =
      kept ??
      (await this.keys.get(`${base}\nip:${ip}`, async () => {
        const c = await this.checkKey(apiKey, { app: opts.app, clientIp: ip });
        if (!(c.valid && c.key?.addressLimited)) this.keys.put(base, c);
        return c;
      }));
    // answers are shared through the cache: hand out a copy of the claims
    return check.claims ? { ...check, claims: structuredClone(check.claims) } : check;
  }

  /** Drop every cached validateKey answer (e.g. right after you revoked a key). */
  forgetKeys(): void {
    this.keys.forget("");
  }

  private async checkKey(apiKey: string, opts: { app?: string; clientIp?: string }): Promise<KeyCheck> {
    const headers: Record<string, string> = { "x-api-key": apiKey };
    if (opts.app) headers["x-qauth-app"] = opts.app;
    if (opts.clientIp) headers["x-qauth-client-ip"] = opts.clientIp;
    try {
      return await new Transport(this.base, this.f, this.timeoutMs, headers).call<KeyCheck>("POST", "/auth/validate");
    } catch (e) {
      if (e instanceof QAuthError && e.status === 401 && (e.code === KeyAddressErrorCode.NotAllowed || e.code === KeyAddressErrorCode.Required)) throw e;
      if (e instanceof QAuthError && e.status === 401) return { valid: false };
      throw e;
    }
  }

  /** The token to call with, and the cache key: per person when verified, else per token. Never an unverified sub. */
  private async whoKey(who: Who): Promise<{ token: string; key: string }> {
    if (typeof who !== "string") {
      if (!who?.token) throw new Error("QAuth: the Identity has no token");
      return { token: who.token, key: identityKey(who) };
    }
    if (!who) throw new Error("QAuth: the person's access token is required");
    if (this.verifier) return { token: who, key: identityKey(await this.verifier.verify(who)) };
    return { token: who, key: `t:${await sha256(who)}\n` };
  }
}

function identityKey(id: { issuer: string; subject: string }): string {
  return `i:${id.issuer}\n${id.subject}\n`;
}

async function sha256(s: string): Promise<string> {
  const d = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

export { qauthProxy, type ProxyOptions } from "./proxy.js";
export { createBff, Bff, safeReturnTo, type BffOptions, type BffSession, type BffProfile } from "./bff.js";
export { MemorySessionStore, type SessionStore } from "./bff-store.js";
export { type ForwardOptions, type Upstream } from "./bff-forward.js";
export { toNodeHandler } from "./bff-node.js";
export { Verifier, bearerToken, errorResponse, identityOf, requireAgentPermission, PermissionsNotCarried, IdentityKinds, type IdentityKind, type AcceptKeys, type VerifyOptions, type VerifierOptions, type Identity, type ConnectMiddleware, type MiddlewareRequest, type MiddlewareResponse } from "./verify.js";
export { ExchangeClient, type ExchangeConfig, type ExchangeOptions, type ExchangedToken } from "./exchange.js";
export { TokenErrorCode, parseRetryAfter } from "./errors.js";
export { startDeviceSignIn, pollDeviceToken, pairDevice, type DeviceSignIn, type DeviceSignInOptions, type DeviceTokens } from "./device.js";
export {
  createPasskey, confirmWithPasskey, startPasskeyStep, verifyPasskeyStep, relatedOriginsSupported, decodeOptions, encodeCredential,
  PasskeyStepNeeded, PasskeyError, type CreatePasskeyOptions, type CreatedPasskey, type CodeStepWay,
} from "./passkeys.js";
export { watchIdle, sessionIdOf, type IdleWatch, type IdleWatchOptions, type IdleSource, type IdleWarning, type SessionState, type SessionEnd, type StreamResponse } from "./idle.js";

export default QAuth;

/** `?client=…` for the session calls ("" when no client is given). */
function clientQuery(clientId?: string): string {
  return clientId ? `?client=${encodeURIComponent(clientId)}` : "";
}
