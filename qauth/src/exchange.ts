import { QAuthError } from "./errors.js";
import { secureUrl } from "./verify.js";

/** Sets up an `ExchangeClient`: the credential of YOUR MCP server (made in the Console, on the server's page) and the tenant's issuer. */
export interface ExchangeConfig {
  /** The tenant's issuer address (https; http only for localhost): the one your agents sign in at. */
  issuer?: string;
  /** Your MCP server app's id in qAuth. */
  clientId: string;
  /** The exchange credential's secret (`qxc_…`), shown once when it was made. Keep it on your server only. */
  clientSecret: string;
  /** Overrides the issuer's token endpoint (default `<issuer>/mcp/oauth/token`). */
  tokenEndpoint?: string;
  /** Your own fetch (tests, proxies). Default: the global fetch. It must not follow redirects: the secret would go with it. */
  fetch?: typeof fetch;
  /** Timeout in ms. Default 15000. */
  timeoutMs?: number;
  /** The current time (tests). */
  now?: () => Date;
}

/** What to ask for. */
export interface ExchangeOptions {
  /** The API's id (one your MCP server uses in qAuth): the token's audience. */
  resource: string;
  /** Ask for fewer permissions than the person holds there inside your server's list (permission keys). A permission outside the cut is refused (`invalid_scope`), never ignored. */
  scope?: string[];
}

/** A token for one of your APIs, for the person an agent acts for. There is no refresh token: exchange again with the agent's token. */
export interface ExchangedToken {
  accessToken: string;
  tokenType: string;
  /** When it stops working (never later than the agent token's end; ten minutes at most). */
  expiresAt: Date;
  /** The permission keys the token carries. */
  scope: string[];
}

/**
 * What an MCP server uses to call its own APIs for the person (RFC 8693 token exchange at the tenant's issuer). The
 * agent's token alone is never enough: the server shows its own credential (client_secret_basic).
 */
export class ExchangeClient {
  private readonly endpoint: string;
  private readonly f: typeof fetch;

  constructor(private readonly c: ExchangeConfig) {
    if (!c?.clientId || !c.clientSecret) throw new Error("ExchangeClient: clientId and clientSecret are required");
    const endpoint = c.tokenEndpoint ?? (c.issuer && secureUrl(c.issuer) ? `${c.issuer.replace(/\/+$/, "")}/mcp/oauth/token` : "");
    if (!endpoint || !secureUrl(endpoint)) throw new Error("ExchangeClient: the issuer (or tokenEndpoint) must be an https:// address (http:// only for localhost)");
    this.endpoint = endpoint;
    this.f = c.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /**
   * Swap an agent's access token (the one your MCP server was called with) for a short token for one of your APIs, as
   * the person. A refusal throws a QAuthError whose `code` is the OAuth error (`invalid_grant`: the token or the
   * approval is over, `invalid_target`: not an API the server uses, `invalid_scope`: more than the person may give,
   * `invalid_client`: the credential, `unauthorized_client`: the server's switch or the tenant's setting is off).
   */
  async exchange(agentToken: string, o: ExchangeOptions): Promise<ExchangedToken> {
    if (!agentToken || !o?.resource) throw new QAuthError(0, "BAD_REQUEST", "exchange needs the agent's token and the API (resource).");
    const form = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: agentToken,
      subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
      resource: o.resource,
    });
    if (o.scope?.length) form.set("scope", o.scope.join(" "));
    const basic = btoa(`${encodeURIComponent(this.c.clientId)}:${encodeURIComponent(this.c.clientSecret)}`);
    let res: Response;
    try {
      res = await this.f(this.endpoint, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", authorization: `Basic ${basic}` },
        body: form.toString(),
        signal: AbortSignal.timeout(this.c.timeoutMs ?? 15000),
      });
    } catch (e) {
      throw new QAuthError(0, "UNAVAILABLE", "qAuth could not be reached.", undefined, undefined, undefined, { cause: e });
    }
    if (res.status >= 300 && res.status < 400) throw new QAuthError(res.status, "UNEXPECTED_REDIRECT", "The token endpoint answered a redirect.");
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* not JSON: handled below */
    }
    if (res.status !== 200) {
      const code = typeof body.error === "string" && body.error ? body.error : "BAD_RESPONSE";
      const message = typeof body.error_description === "string" ? body.error_description : "The token endpoint refused the exchange.";
      throw new QAuthError(res.status, code, message);
    }
    if (typeof body.access_token !== "string" || !body.access_token || typeof body.expires_in !== "number" || body.expires_in <= 0) {
      throw new QAuthError(res.status, "BAD_RESPONSE", "The token endpoint's answer is not an access token.");
    }
    const now = this.c.now?.() ?? new Date();
    return {
      accessToken: body.access_token,
      tokenType: typeof body.token_type === "string" ? body.token_type : "Bearer",
      expiresAt: new Date(now.getTime() + body.expires_in * 1000),
      scope: typeof body.scope === "string" ? body.scope.split(/\s+/).filter(Boolean) : [],
    };
  }
}
