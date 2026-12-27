/**
 * Offline access-token verification: your backend checks a person's access
 * token itself, with the issuer's published keys, without calling qAuth.
 *
 *   const verifier = new Verifier({
 *     issuers: ["https://acme.qapps.dev"],   // each tenant has its own issuer
 *     clientIds: ["web-client-id"],           // the apps whose tokens your API accepts
 *   });
 *   const who = await verifier.verify(accessToken); // Identity, or throws QAuthError (401)
 *
 * A token is accepted only when: its `iss` is one of `issuers` (exact match;
 * no other issuer is ever contacted); it is signed with one of that issuer's
 * keys (from discovery's jwks_uri) with a public-key algorithm the issuer
 * publishes (never `none` or HMAC); it is within exp/nbf (with leeway); and it
 * was issued to one of `clientIds` (its `client_id`). Only ACCESS tokens pass:
 * a token carrying ID-token claims (azp, at_hash, nonce, auth_time, sid, amr) or a
 * header `typ` other than JWT / at+jwt is refused (NOT_ACCESS_TOKEN). Identify the person by `subject` (plus `issuer`),
 * never by email or name.
 */
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  customFetch,
  decodeJwt,
  decodeProtectedHeader,
  jwtVerify,
  type JSONWebKeySet,
  type JWTPayload,
  type JWTVerifyGetKey,
} from "jose";
import { QAuthError, TokenErrorCode } from "./errors.js";
import type { KeyCheck } from "./index.js";

/** The public-key algorithms a token may use. */
const ASYMMETRIC = new Set(["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA", "Ed25519"]);
/** Header `typ` values an access token may carry (or none). */
const ACCESS_TYPES = new Set(["jwt", "at+jwt", "application/at+jwt"]);
/** Claims only ID tokens carry: a token with any of them is not an access token. */
const ID_TOKEN_CLAIMS = ["azp", "at_hash", "nonce", "auth_time", "sid", "amr"];
/** When the issuer's discovery names no algorithms. */
const DEFAULT_ALGS = ["RS256", "ES256", "EdDSA"];

/** How an MCP server checks its organizations' keys: through a client (`QAuth`) and the id of the MCP server app in qAuth. */
export interface AcceptKeys {
  client: { validateKey(apiKey: string, opts?: { app?: string; clientIp?: string }): Promise<KeyCheck> };
  /** The MCP server app's id: a key made for another server is refused. */
  app: string;
}

/** Narrows one `verify` call. */
export interface VerifyOptions {
  /** The caller's address as YOUR OWN trusted proxy saw it: an MCP key with an address list is refused unless it is on the list. */
  clientIp?: string;
}

export interface VerifierOptions {
  /** Accepted issuers (`iss`), exactly as the tokens carry them, e.g. https://acme.qapps.dev */
  issuers: string | string[];
  /** Clients whose tokens are accepted (checked against `client_id`). At least one, unless `acceptAgents` is set. */
  clientIds?: string[];
  /** Also require this audience (any of them, when several). Unset = any audience: only `clientIds` restricts. */
  audience?: string | string[];
  /**
   * Also accept the signed access tokens AI agents get for your MCP server (an API registered in qAuth
   * with an MCP resource URL): set `audience` to that URL and `issuers` to the tenant's issuer;
   * `clientIds` may then be empty. An agent token carries an `act` claim (RFC 8693) naming the agent's
   * client. Agents register their own clients, so for them `clientIds` is not checked, the audience is
   * (`audience` is required with this option, and `issuers` must be exactly one: your tenant's issuer). Every other token is checked as before.
   */
  acceptAgents?: boolean;
  /**
   * Also accept an organization's MCP keys (`qmk_…`) for this MCP server (use it with `acceptAgents`). A key is checked
   * with qAuth (`POST /auth/validate`, through `client.validateKey`) and is valid only for the server named in `app`
   * (the MCP server app's id). The identity has `kind: "key"`, the key's organization (`org`), its permissions cut to the
   * server's list (`permissions`), the server's id (`mcp`) and `subject` "key:<id>". A kept answer (the client's `keyCacheSeconds`) holds a revoked key for its time: leave it at 0 (the default) at an MCP server, or keep it to a few seconds. Pass the caller's address in
   * `verify(token, { clientIp })` when a key may carry an address list.
   */
  acceptKeys?: AcceptKeys;
  /**
   * At one of YOUR APIs: also accept the tokens an MCP server got for your API by exchanging an AI agent's token for
   * the person (RFC 8693, EXA-1843). Lists the ids of the MCP server apps (their app ids in qAuth) you trust. Set
   * `audience` to your API's id and `issuers` to the tenant's issuer (exactly one); `clientIds` may be empty. An
   * exchanged token has no `client_id` and an `act` chain of exactly two levels (the MCP server, then the agent's
   * client); it is accepted only when the outer actor is the token's `mcp` claim and is in this list, and the chain is
   * neither deeper nor shallower. The identity has `exchanged: true`, `kind: "exchanged"`, `mcp`, `org`, `permissions`
   * (the person's permissions in your API cut to the server's list and the scope asked) and `actChain`. It lives ten
   * minutes at most.
   */
  trustedMcp?: string[];
  /** Leeway for exp/nbf/iat in seconds. Default 60. */
  clockToleranceSeconds?: number;
  /** Narrow the algorithms further (public-key ones only). Default: what the issuer's discovery publishes. */
  algorithms?: string[];
  /** Your own fetch for discovery and keys (tests, proxies). Default: the global fetch. */
  fetch?: typeof fetch;
  /** Timeout for discovery and key fetches, in ms. Default 5000. */
  timeoutMs?: number;
  /** On a token whose key id is unknown, refetch the keys at most this often (seconds). Default 30. */
  keysCooldownSeconds?: number;
  /** Refetch the keys after this long even when every key id is known (seconds). Default 600. */
  keysMaxAgeSeconds?: number;
  /** Keep each issuer's discovery document this long (seconds). Default 3600. */
  discoveryCacheSeconds?: number;
  /** After a failed discovery or key fetch, answer 503 at once (without fetching) for this long (seconds). Default 5. */
  failureBackoffSeconds?: number;
  /**
   * Fixed keys instead of discovery (tests, pinned keys): a JWKS or a jose key
   * getter. Used for every accepted issuer; algorithms default to RS256, ES256, EdDSA.
   */
  keys?: JSONWebKeySet | JWTVerifyGetKey;
  /** The current time (tests). */
  now?: () => Date;
}

/** The kinds of caller at an MCP server: an AI agent's token from agent sign-in, or an organization's MCP key (checked through qAuth). */
export const IdentityKinds = { Agent: "agent", Key: "key", Exchanged: "exchanged" } as const;
export type IdentityKind = (typeof IdentityKinds)[keyof typeof IdentityKinds];

/** The person (or app) an access token speaks for. */
export interface Identity {
  /** The person's id at the issuer: key everything on this (with `issuer`). */
  subject: string;
  /** The client the token was issued to. */
  clientId: string;
  /** True when the token was made for an AI agent acting for the person (only with `acceptAgents`); `clientId` is then the agent's client. */
  agent?: boolean;
  /** What kind of caller the token is: `"agent"` for an AI agent's token from agent sign-in (only with `acceptAgents`), `"exchanged"` for a token an MCP server exchanged for your API (only with `trustedMcp`). */
  kind?: IdentityKind;
  /** True for a token an MCP server got by exchanging an agent's token (only with `trustedMcp`); `clientId` is then empty and `mcp` is the server. */
  exchanged?: boolean;
  /** The delegation chain (`act`, RFC 8693), outermost first: the agent's client for an agent's token, the MCP server then the agent's client for an exchanged one. */
  actChain?: string[];
  /** For an agent token: the id of the MCP server app the token was made for (the `mcp` claim; absent on a token made before MCP servers had their own apps). */
  mcp?: string;
  /** For an agent token: the organization the person chose when they let the agent in; it acts for them there only. */
  org?: string;
  /**
   * For an agent token: the person's permissions in your API in `org`, as they were when the token was made
   * (at most ten minutes ago). `undefined` means the token does not carry them (qAuth leaves the claim out
   * past 2048 bytes): ask `GET /v1/me/permissions` with the agent's token. `[]` means the person holds none.
   */
  permissions?: string[];
  issuer: string;
  /**
   * Not set for qAuth access tokens: they carry no `sid` (a token with one is
   * an ID token and is refused). Read the session id from the ID token
   * (`sessionIdOf(idToken)`) where you need it.
   */
  sessionId?: string;
  expiresAt: Date;
  /** Every claim of the token. */
  claims: JWTPayload;
  /** The access token itself, for calls to qAuth as this person. Never send it to the browser. */
  token: string;
}

type IssuerKeys = { keys: JWTVerifyGetKey; algorithms: string[] };

class KeysFetchFailed extends Error {}

const refuse = (code: TokenErrorCode, message: string, cause?: unknown) =>
  new QAuthError(code === TokenErrorCode.KeysUnavailable ? 503 : 401, code, message, undefined, undefined, undefined, cause ? { cause } : undefined);

export class Verifier {
  private readonly issuers: Set<string>;
  private readonly clients: Set<string>;
  private readonly f: typeof fetch;
  private readonly leeway: number;
  private readonly narrow?: string[];
  private readonly fixed?: JWTVerifyGetKey;
  private readonly discovered = new Map<string, { at: number; p: Promise<IssuerKeys>; failed?: boolean }>();

  constructor(private readonly o: VerifierOptions) {
    const iss = typeof o?.issuers === "string" ? [o.issuers] : (o?.issuers ?? []);
    if (!iss.length || iss.some((i) => !i)) throw new Error("Verifier: at least one issuer is required");
    if (o.acceptAgents && iss.length !== 1) throw new Error("Verifier: acceptAgents needs exactly one issuer (your tenant's issuer, pinned)");
    if (o.acceptAgents && !(Array.isArray(o.audience) ? o.audience.length : o.audience)) {
      throw new Error("Verifier: acceptAgents needs an audience (your MCP server's resource URL)");
    }
    if (o.clientIds?.some((c) => !c)) throw new Error("Verifier: a client id is empty");
    if (o.trustedMcp?.length) {
      if (iss.length !== 1) throw new Error("Verifier: trustedMcp needs exactly one issuer (your tenant's issuer, pinned)");
      if (!(Array.isArray(o.audience) ? o.audience.length : o.audience)) throw new Error("Verifier: trustedMcp needs an audience (your API's id)");
      if (o.trustedMcp.some((m) => !m)) throw new Error("Verifier: trustedMcp holds an empty MCP server id");
    }
    if (!o.clientIds?.length && !o.acceptAgents && !o.trustedMcp?.length) throw new Error("Verifier: at least one client id is required");
    if (o.algorithms?.some((a) => !ASYMMETRIC.has(a))) throw new Error("Verifier: only public-key algorithms are allowed");
    if (o.algorithms && !o.algorithms.length) throw new Error("Verifier: algorithms must not be empty");
    for (const i of iss) {
      if (!secureUrl(i)) throw new Error(`Verifier: issuer ${i} must be an https:// address (http:// only for localhost)`);
    }
    this.issuers = new Set(iss);
    this.clients = new Set(o.clientIds ?? []);
    this.f = o.fetch ?? globalThis.fetch.bind(globalThis);
    this.leeway = o.clockToleranceSeconds ?? 60;
    this.narrow = o.algorithms;
    if (o.keys) this.fixed = typeof o.keys === "function" ? o.keys : createLocalJWKSet(o.keys);
  }

  /** Check an access token. Resolves to who it speaks for; throws QAuthError (401, or 503 when keys can't be fetched). */
  async verify(token: string, call: VerifyOptions = {}): Promise<Identity> {
    if (!token) throw refuse(TokenErrorCode.Missing, "No access token was sent.");
    if (token.startsWith("qmk_")) return this.verifyKey(token, call);
    if (this.o.acceptAgents && (token.startsWith("qak_") || !token.includes("."))) {
      // an MCP server takes the signed tokens of agent sign-in only: a plain API key or a personal access token
      // (both opaque) is refused, so a script's broad key can't be pasted into an agent
      throw refuse(TokenErrorCode.NotAccessToken, "A plain API key or personal access token is not accepted at an MCP server.");
    }
    let iss: unknown;
    let alg: unknown;
    let typ: unknown;
    try {
      iss = decodeJwt(token).iss;
      ({ alg, typ } = decodeProtectedHeader(token));
    } catch (e) {
      throw refuse(TokenErrorCode.Malformed, "The access token is not a signed token.", e);
    }
    if (typeof alg !== "string" || !ASYMMETRIC.has(alg)) {
      throw refuse(TokenErrorCode.BadSignature, "The access token is not signed with a public-key algorithm.");
    }
    if (typ !== undefined && !(typeof typ === "string" && ACCESS_TYPES.has(typ.toLowerCase()))) {
      throw refuse(TokenErrorCode.NotAccessToken, "This is not an access token.");
    }
    // exact match BEFORE any fetch: an unknown issuer is never contacted
    if (typeof iss !== "string" || !this.issuers.has(iss)) {
      throw refuse(TokenErrorCode.WrongIssuer, "The access token is from an issuer this service does not accept.");
    }
    const ik = await this.issuerKeys(iss);
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, ik.keys, {
        issuer: iss,
        audience: this.o.audience,
        algorithms: ik.algorithms,
        requiredClaims: ["exp", "sub"],
        clockTolerance: this.leeway,
        currentDate: this.o.now?.(),
      }));
    } catch (e) {
      throw mapJoseError(e);
    }
    if (typeof payload.sub !== "string" || !payload.sub) throw refuse(TokenErrorCode.Malformed, "The access token names no person (sub).");
    // ID tokens are signed by the same keys and carry client_id too: refuse anything with ID-token claims
    if (ID_TOKEN_CLAIMS.some((c) => c in payload)) throw refuse(TokenErrorCode.NotAccessToken, "This is not an access token.");
    const client = typeof payload.client_id === "string" && payload.client_id ? payload.client_id : undefined;
    const { chain, nested } = actChainOf(payload.act);
    if (!client && this.o.trustedMcp?.length && nested) return this.exchangedIdentity(payload, iss, chain, token);
    if (!client) throw refuse(TokenErrorCode.WrongClient, "The access token names no client (client_id).");
    const act = payload.act as { sub?: unknown } | undefined;
    // an agent's own token has ONE level of act: a chain is an exchanged token, never an agent's
    const agent = !nested && !!this.o.acceptAgents && typeof act === "object" && act !== null && typeof act.sub === "string" && act.sub === client;
    if (!agent && !this.clients.has(client)) throw refuse(TokenErrorCode.WrongClient, "The access token was issued to an app this service does not accept.");
    return {
      subject: payload.sub as string,
      clientId: client,
      ...(agent ? { agent: true, kind: IdentityKinds.Agent, actChain: chain } : {}),
      ...(agent && typeof payload.mcp === "string" ? { mcp: payload.mcp } : {}),
      ...(agent && typeof payload.org === "string" ? { org: payload.org } : {}),
      ...(agent && Array.isArray(payload.permissions) ? { permissions: payload.permissions.filter((p): p is string => typeof p === "string") } : {}),
      issuer: iss,
      expiresAt: new Date((payload.exp as number) * 1000),
      claims: payload,
      token,
    };
  }

  /** A token an MCP server exchanged for your API (`trustedMcp`): no client, a chain of exactly two, from a server you trust. */
  private exchangedIdentity(payload: JWTPayload, iss: string, chain: string[], token: string): Identity {
    const mcp = typeof payload.mcp === "string" ? payload.mcp : "";
    if (chain.length !== 2 || !chain[0] || !chain[1] || !mcp || chain[0] !== mcp) {
      throw refuse(TokenErrorCode.WrongClient, "The token's act chain is not an MCP server acting for an agent.");
    }
    if (!this.o.trustedMcp!.includes(mcp)) throw refuse(TokenErrorCode.WrongClient, "The token was made for an MCP server this API does not trust.");
    return {
      subject: payload.sub as string,
      clientId: "",
      kind: IdentityKinds.Exchanged,
      exchanged: true,
      mcp,
      ...(typeof payload.org === "string" ? { org: payload.org } : {}),
      ...(Array.isArray(payload.permissions) ? { permissions: payload.permissions.filter((p): p is string => typeof p === "string") } : {}),
      actChain: chain,
      issuer: iss,
      expiresAt: new Date((payload.exp as number) * 1000),
      claims: payload,
      token,
    };
  }

  /** An organization's MCP key: checked with qAuth (never offline), valid only at the server named in `acceptKeys.app`. */
  private async verifyKey(token: string, call: VerifyOptions): Promise<Identity> {
    const ak = this.o.acceptKeys;
    if (!ak?.client || !ak.app) throw refuse(TokenErrorCode.NotAccessToken, "An MCP key is not accepted at this server.");
    const kc = await ak.client.validateKey(token, { app: ak.app, ...(call.clientIp ? { clientIp: call.clientIp } : {}) });
    if (!kc.valid || !kc.key || kc.key.mcp !== ak.app) throw refuse(TokenErrorCode.NotAccessToken, "The MCP key is not valid, or it was revoked or has expired.");
    const perms = [...new Set(Object.values(kc.key.permissions ?? {}).flat())].sort();
    return {
      subject: `key:${kc.key.id}`,
      clientId: "",
      kind: IdentityKinds.Key,
      mcp: kc.key.mcp,
      org: kc.key.orgId,
      permissions: perms,
      issuer: "",
      expiresAt: kc.key.expiresAt ? new Date(kc.key.expiresAt) : new Date(8640000000000000),
      claims: {},
      token,
    };
  }

  /**
   * Check a signed token that is NOT an access token (an ID token or a
   * back-channel logout token): signature (public-key algorithms the issuer
   * publishes), exact issuer, audience and expiry. `types` lists the header
   * `typ` values accepted (lower case; "" = no typ at all). Resolves to the
   * claims; throws QAuthError. The caller checks the claims that are its own
   * (nonce, events, ...).
   */
  async verifySigned(token: string, o: { audience: string; types: string[] }): Promise<JWTPayload> {
    if (!token) throw refuse(TokenErrorCode.Missing, "No token was sent.");
    let iss: unknown;
    let alg: unknown;
    let typ: unknown;
    try {
      iss = decodeJwt(token).iss;
      ({ alg, typ } = decodeProtectedHeader(token));
    } catch (e) {
      throw refuse(TokenErrorCode.Malformed, "The token is not a signed token.", e);
    }
    if (typeof alg !== "string" || !ASYMMETRIC.has(alg)) {
      throw refuse(TokenErrorCode.BadSignature, "The token is not signed with a public-key algorithm.");
    }
    const t = typeof typ === "string" ? typ.toLowerCase() : "";
    if (typ !== undefined && typeof typ !== "string") throw refuse(TokenErrorCode.Malformed, "The token's type is not text.");
    if (!o.types.includes(t)) throw refuse(TokenErrorCode.NotAccessToken, "This is not the kind of token expected here.");
    if (typeof iss !== "string" || !this.issuers.has(iss)) {
      throw refuse(TokenErrorCode.WrongIssuer, "The token is from an issuer this service does not accept.");
    }
    const ik = await this.issuerKeys(iss);
    try {
      const { payload } = await jwtVerify(token, ik.keys, {
        issuer: iss,
        audience: o.audience,
        algorithms: ik.algorithms,
        requiredClaims: ["exp", "iat"],
        clockTolerance: this.leeway,
        currentDate: this.o.now?.(),
      });
      return payload;
    } catch (e) {
      throw mapJoseError(e);
    }
  }

  /**
   * Framework-free: the Bearer token of a fetch-style Request (Next.js route
   * handlers, Hono, Deno, Bun, workers), verified. Throws QAuthError; turn it
   * into an answer with `errorResponse(e)`.
   */
  authenticate(request: Request): Promise<Identity> {
    return this.verify(bearerToken(request.headers.get("authorization")) ?? "");
  }

  /**
   * Express / Connect middleware: verifies the Bearer token and puts the
   * Identity on `req.identity` (read it with `identityOf(req)`); otherwise
   * answers 401 with WWW-Authenticate (503 when the issuer's keys can't be
   * fetched). `optional: true` lets requests without a token through (no identity).
   */
  middleware(opts: { optional?: boolean } = {}): ConnectMiddleware {
    return (req, res, next) => {
      const token = bearerToken(headerOf(req, "authorization"));
      if (!token && opts.optional) return next();
      this.verify(token ?? "").then(
        (id) => {
          req.identity = id;
          next();
        },
        (e) => {
          if (!(e instanceof QAuthError)) return next(e);
          const a = answerFor(e);
          res.statusCode = a.status;
          for (const [k, v] of Object.entries(a.headers)) res.setHeader(k, v);
          res.end(a.body);
        },
      );
    };
  }

  /** Drop the cached discovery and keys of every issuer (they are fetched again on the next token). */
  reset(): void {
    this.discovered.clear();
  }

  private nowMs(): number {
    return (this.o.now?.() ?? new Date()).getTime();
  }

  private backoffMs(): number {
    return (this.o.failureBackoffSeconds ?? 5) * 1000;
  }

  private issuerKeys(iss: string): Promise<IssuerKeys> {
    if (this.fixed) {
      return Promise.resolve({ keys: this.fixed, algorithms: this.narrow ?? DEFAULT_ALGS });
    }
    const now = this.nowMs();
    const hit = this.discovered.get(iss);
    const ttl = hit?.failed ? this.backoffMs() : (this.o.discoveryCacheSeconds ?? 3600) * 1000;
    if (hit && now - hit.at < ttl) return hit.p;
    const p = this.discover(iss);
    const entry: { at: number; p: Promise<IssuerKeys>; failed?: boolean } = { at: now, p };
    this.discovered.set(iss, entry);
    p.catch(() => {
      // a failure is kept only for the short backoff: a down issuer answers 503 fast
      entry.failed = true;
      entry.at = this.nowMs();
    });
    return p;
  }

  private async discover(iss: string): Promise<IssuerKeys> {
    const timeout = this.o.timeoutMs ?? 5000;
    let doc: { issuer?: unknown; jwks_uri?: unknown; id_token_signing_alg_values_supported?: unknown };
    try {
      const res = await this.f(`${iss.replace(/\/+$/, "")}/.well-known/openid-configuration`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(timeout),
        redirect: "manual",
      });
      if (!res.ok) throw new Error(`discovery answered HTTP ${res.status}${res.status >= 300 && res.status < 400 ? " (redirect not followed)" : ""}`);
      doc = (await res.json()) as typeof doc;
    } catch (e) {
      throw refuse(TokenErrorCode.KeysUnavailable, "Could not read the issuer's sign-in settings. Please try again.", e);
    }
    if (doc.issuer !== iss) {
      throw refuse(TokenErrorCode.KeysUnavailable, "The issuer's discovery document names another issuer.");
    }
    if (typeof doc.jwks_uri !== "string" || !doc.jwks_uri) {
      throw refuse(TokenErrorCode.KeysUnavailable, "The issuer's discovery document names no keys address.");
    }
    if (!secureUrl(doc.jwks_uri)) {
      throw refuse(TokenErrorCode.KeysUnavailable, "The issuer's keys address is not https://.");
    }
    const published = Array.isArray(doc.id_token_signing_alg_values_supported)
      ? (doc.id_token_signing_alg_values_supported as unknown[]).filter((a): a is string => typeof a === "string")
      : [];
    let algorithms = (published.length ? published : DEFAULT_ALGS).filter((a) => ASYMMETRIC.has(a));
    if (this.narrow) algorithms = algorithms.filter((a) => this.narrow!.includes(a));
    if (!algorithms.length) {
      throw refuse(TokenErrorCode.KeysUnavailable, "The issuer publishes no public-key algorithm this service accepts.");
    }
    const remote = createRemoteJWKSet(new URL(doc.jwks_uri), {
      timeoutDuration: timeout,
      cooldownDuration: (this.o.keysCooldownSeconds ?? 30) * 1000,
      cacheMaxAge: (this.o.keysMaxAgeSeconds ?? 600) * 1000,
      // never follow a redirect; the fetch is jose's own (with its timeout), not tied to any caller
      [customFetch]: (url: string, init: RequestInit) => this.f(url, { ...init, redirect: "manual" }),
    });
    // a failure to FETCH the keys is "unavailable" (503), not a bad token;
    // after one, answer at once for the backoff instead of fetching again
    let failedAt = -Infinity;
    const keys: JWTVerifyGetKey = async (header, token) => {
      if (this.nowMs() - failedAt < this.backoffMs()) {
        const cached = remote.fresh ? remote.jwks()?.keys : undefined;
        if (!cached || !header.kid || !cached.some((k) => k.kid === header.kid)) {
          throw new KeysFetchFailed("the issuer's keys could not be fetched a moment ago");
        }
      }
      try {
        return await remote(header, token);
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === "ERR_JWKS_NO_MATCHING_KEY" || code === "ERR_JWKS_MULTIPLE_MATCHING_KEYS") throw e;
        failedAt = this.nowMs();
        throw new KeysFetchFailed("could not fetch the issuer's keys", { cause: e });
      }
    };
    return { keys, algorithms };
  }
}

/** https://, or http:// on this machine only (local development). */
export function secureUrl(u: string): boolean {
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

/** `pageOrigin` as an app may set it: a plain https origin (http on this machine). Anything else is a mistake, said at start. */
export function checkedPageOrigin(v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  if (!secureUrl(v) || v.includes("*") || new URL(v).origin !== v) throw new Error(`pageOrigin must be your app's own address like "https://app.example.com" (no path), not ${JSON.stringify(v)}`);
  return v;
}

function mapJoseError(e: unknown): QAuthError {
  if (e instanceof QAuthError) return e;
  if (e instanceof KeysFetchFailed) return refuse(TokenErrorCode.KeysUnavailable, "Could not fetch the issuer's keys. Please try again.", e);
  const code = (e as { code?: string }).code;
  const claim = (e as { claim?: string }).claim;
  switch (code) {
    case "ERR_JWT_EXPIRED":
      return refuse(TokenErrorCode.Expired, "The access token has expired.", e);
    case "ERR_JWT_CLAIM_VALIDATION_FAILED":
      if (claim === "iss") return refuse(TokenErrorCode.WrongIssuer, "The access token is from an issuer this service does not accept.", e);
      if (claim === "aud") return refuse(TokenErrorCode.WrongAudience, "The access token is not meant for this service.", e);
      if (claim === "nbf" || claim === "iat") return refuse(TokenErrorCode.NotYetValid, "The access token is not valid yet.", e);
      return refuse(TokenErrorCode.Malformed, `The access token is missing or has a wrong ${claim ?? "claim"}.`, e);
    case "ERR_JWS_SIGNATURE_VERIFICATION_FAILED":
    case "ERR_JOSE_ALG_NOT_ALLOWED":
    case "ERR_JWKS_NO_MATCHING_KEY":
    case "ERR_JWKS_MULTIPLE_MATCHING_KEYS":
    case "ERR_JOSE_NOT_SUPPORTED":
      return refuse(TokenErrorCode.BadSignature, "The access token's signature could not be verified.", e);
    default:
      return refuse(TokenErrorCode.Malformed, "The access token could not be read.", e);
  }
}

/** The token of an `Authorization: Bearer <token>` header (undefined when there is none). */
export function bearerToken(header: string | null | undefined): string | undefined {
  const m = /^Bearer[ \t]+([^\s]+)[ \t]*$/i.exec(header ?? "");
  return m?.[1];
}

/** The minimal request/response shapes the middleware needs (Express, Connect, node:http). */
export interface MiddlewareRequest {
  headers: Record<string, string | string[] | undefined>;
  identity?: Identity;
}
export interface MiddlewareResponse {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body?: string): unknown;
}
export type ConnectMiddleware = (req: MiddlewareRequest, res: MiddlewareResponse, next: (err?: unknown) => void) => void;

/** The Identity the middleware put on the request (undefined when none). */
export function identityOf(req: object): Identity | undefined {
  return (req as { identity?: Identity }).identity;
}

function headerOf(req: MiddlewareRequest, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

/** The answer for a refusal: status, headers (WWW-Authenticate on 401, Retry-After when known) and the JSON envelope. */
function answerFor(e: QAuthError): { status: number; headers: Record<string, string>; body: string } {
  const status = e.status || 502;
  const headers: Record<string, string> = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
  if (status === 401) {
    // RFC 6750: no error attribute when no credentials were sent
    headers["www-authenticate"] =
      e.code === TokenErrorCode.Missing
        ? 'Bearer realm="api"'
        : `Bearer realm="api", error="invalid_token", error_description="${e.code}"`;
  }
  if (e.retryAfter !== undefined) headers["retry-after"] = String(e.retryAfter);
  const message = status === 401 ? "Please sign in." : e.message;
  const body = JSON.stringify({ success: false, status, message: e.code, error: { code: e.code, message } });
  return { status, headers, body };
}

/** The act claim as a chain of subjects, outermost first; `nested` is true when it has more than one level (or is no object): the mark of an exchanged token. */
function actChainOf(act: unknown): { chain: string[]; nested: boolean } {
  const chain: string[] = [];
  let cur: unknown = act;
  let depth = 0;
  while (typeof cur === "object" && cur !== null && !Array.isArray(cur) && depth < 8) {
    const a = cur as { sub?: unknown; act?: unknown };
    chain.push(typeof a.sub === "string" ? a.sub : "");
    if (!("act" in a)) return { chain, nested: chain.length > 1 };
    cur = a.act;
    depth++;
  }
  return { chain, nested: chain.length > 0 || (act !== undefined && act !== null) };
}

/** The code of the refusal `requireAgentPermission` throws when the token carries no permissions list. */
export const PermissionsNotCarried = "PERMISSIONS_NOT_CARRIED";

/**
 * Check that the person an AI agent acts for holds `permission` in your API, in the organization they chose
 * (the token's `permissions` claim). Throws a 403 `FORBIDDEN` QAuthError when they don't (or the token is no
 * agent's or names no organization), and a 403 `PERMISSIONS_NOT_CARRIED` one when the token does not carry the
 * list: qAuth leaves it out past 2048 bytes. Then call `GET /v1/me/permissions` with the agent's token (it
 * answers for the token's organization) and decide from that. The claim is as old as the token (at most ten
 * minutes); qAuth re-checks the person's access every time the agent refreshes.
 */
export function requireAgentPermission(identity: Identity | undefined, permission: string): void {
  if (!identity || (!identity.agent && !identity.exchanged && identity.kind !== IdentityKinds.Key) || !identity.org) throw new QAuthError(403, "FORBIDDEN", "This is not an AI agent's token or an MCP key for an organization.");
  if (identity.permissions === undefined) {
    throw new QAuthError(403, PermissionsNotCarried, "The token does not carry the person's permissions (the list was too long): ask GET /v1/me/permissions with this token.");
  }
  if (!identity.permissions.includes(permission)) throw new QAuthError(403, "FORBIDDEN", "The person has not given this permission here.");
}

/**
 * A fetch-style Response for a refusal from `authenticate` (401 + WWW-Authenticate,
 * or 503). Anything that is not a QAuthError is rethrown.
 */
export function errorResponse(e: unknown): Response {
  if (!(e instanceof QAuthError)) throw e;
  const a = answerFor(e);
  return new Response(a.body, { status: a.status, headers: a.headers });
}
