// A fake qAuth for the BFF tests: discovery, JWKS (fake-issuer.mjs) plus the
// authorize step, a token endpoint (PKCE S256, client auth, rotating refresh
// tokens with reuse detection) and cookie helpers. No network.
import { createHash, randomUUID } from "node:crypto";
import { createBff, MemorySessionStore } from "../dist/index.js";
import { fakeIssuer, ISSUER, CLIENT } from "./fake-issuer.mjs";

export const SITE = "https://portal.example.com";
export const REDIRECT = `${SITE}/auth/callback`;
export { ISSUER, CLIENT };

export async function idp() {
  const iss = await fakeIssuer();
  iss.setDiscovery({
    authorization_endpoint: `${ISSUER}/oauth/v2/authorize`,
    token_endpoint: `${ISSUER}/oauth/v2/token`,
    end_session_endpoint: `${ISSUER}/oidc/v1/end_session`,
  });
  const x = {
    iss, codes: new Map(), refresh: new Map(), tokenCalls: [], refreshCalls: 0, refreshDelayMs: 0, failRefresh: 0,
    expiresIn: 300, idOverrides: {}, idSignOpts: {}, nextSid: 1, lastAuthorize: null,
  };
  iss.route(`${ISSUER}/oauth/v2/token`, async (_url, init) => {
    const p = new URLSearchParams(String(init.body));
    const auth = init.headers.authorization ?? init.headers.Authorization;
    x.tokenCalls.push({ params: Object.fromEntries(p), auth });
    const err = (status, error) => Response.json({ error }, { status });
    // an app people sign in to: the client's name comes from the form or from Basic, and no secret is checked
    const id = auth?.startsWith("Basic ") ? atob(auth.slice(6)).split(":")[0] : p.get("client_id");
    if (id !== CLIENT) return err(400, "invalid_client");
    if (p.get("grant_type") === "authorization_code") {
      const c = x.codes.get(p.get("code"));
      x.codes.delete(p.get("code"));
      if (!c || c.redirect_uri !== p.get("redirect_uri")) return err(400, "invalid_grant");
      const v = p.get("code_verifier") ?? "";
      if (createHash("sha256").update(v).digest("base64url") !== c.challenge) return err(400, "invalid_grant");
      return Response.json(await x.mint(c.sub, c.sid, c.nonce));
    }
    if (p.get("grant_type") === "refresh_token") {
      x.refreshCalls++;
      if (x.refreshDelayMs) await new Promise((r) => setTimeout(r, x.refreshDelayMs));
      if (x.failRefresh > 0) {
        x.failRefresh--;
        return new Response("down", { status: 503 });
      }
      const r = x.refresh.get(p.get("refresh_token"));
      if (!r || r.used) {
        if (r) for (const v of x.refresh.values()) if (v.family === r.family) v.used = true; // reuse: the whole family dies
        return err(400, "invalid_grant");
      }
      r.used = true;
      return Response.json(await x.mint(r.sub, r.sid, null, r.family));
    }
    return err(400, "unsupported_grant_type");
  });
  // as qAuth answers for an app people sign in to: it has no secret, so Basic is
  // refused here; a revoked refresh token takes its whole sign-in with it.
  // The discovery document names this address only after x.offerRevocation().
  x.revoked = [];
  x.failRevoke = false;
  iss.route(`${ISSUER}/oauth/v2/revoke`, async (_url, init) => {
    const p = new URLSearchParams(String(init.body));
    const auth = init.headers.authorization ?? init.headers.Authorization;
    if (auth || p.get("client_id") !== CLIENT) return Response.json({ error: "invalid_client" }, { status: 401 });
    if (x.failRevoke) return Response.json({ error: "server_error" }, { status: 500 });
    x.revoked.push(p.get("token"));
    const r = x.refresh.get(p.get("token"));
    if (r) for (const v of x.refresh.values()) if (v.family === r.family) v.used = true;
    return new Response(null, { status: 200 });
  });
  x.offerRevocation = () => iss.setDiscovery({
    authorization_endpoint: `${ISSUER}/oauth/v2/authorize`, token_endpoint: `${ISSUER}/oauth/v2/token`,
    revocation_endpoint: `${ISSUER}/oauth/v2/revoke`, end_session_endpoint: `${ISSUER}/oidc/v1/end_session`,
  });
  x.mint = async (sub, sid, nonce, family = randomUUID()) => {
    const rt = `rt-${randomUUID()}`;
    x.refresh.set(rt, { sub, sid, family, used: false });
    const at = await iss.sign({ sub, jti: randomUUID() });
    const out = { access_token: at, refresh_token: rt, token_type: "Bearer", expires_in: x.expiresIn };
    if (nonce !== null) {
      out.id_token = await iss.sign(
        { sub, aud: CLIENT, azp: CLIENT, nonce, sid, name: "Sara Ali", email: "sara@example.com", email_verified: true, client_id: undefined, ...x.idOverrides },
        x.idSignOpts,
      );
    }
    return out;
  };
  /** What the browser does at qAuth: follow the login redirect, sign in as `sub`, get the callback address. */
  x.authorize = (location, { sub = "user-1", sid = `sid-${x.nextSid++}` } = {}) => {
    const u = new URL(location);
    const q = u.searchParams;
    x.lastAuthorize = Object.fromEntries(q);
    const code = `code-${randomUUID()}`;
    x.codes.set(code, { challenge: q.get("code_challenge"), nonce: q.get("nonce"), redirect_uri: q.get("redirect_uri"), sub, sid });
    return `${q.get("redirect_uri")}?code=${code}&state=${q.get("state")}`;
  };
  return x;
}

export function clock(start = Date.now()) {
  const c = { t: start, now: () => new Date(c.t), ms: () => c.t, advance: (s) => (c.t += s * 1000) };
  return c;
}

/** A browser's cookies. */
export class Jar {
  m = new Map();
  take(res) {
    for (const line of res.headers.getSetCookie()) {
      const [kv, ...attrs] = line.split(";");
      const i = kv.indexOf("=");
      const name = kv.slice(0, i).trim();
      const value = kv.slice(i + 1).trim();
      const gone = attrs.some((a) => /^\s*max-age=0/i.test(a)) || value === "";
      if (gone) this.m.delete(name);
      else this.m.set(name, value);
    }
  }
  header() {
    return [...this.m].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

export function request(path, { method = "GET", jar, headers = {}, body } = {}) {
  const h = new Headers(headers);
  if (jar?.m.size) h.set("cookie", jar.header());
  return new Request(SITE + path, { method, headers: h, body, duplex: body && typeof body !== "string" ? "half" : undefined });
}

export async function setup({ secret, bff: bffOpts = {}, idpOpts } = {}) {
  const fake = await idp(idpOpts);
  const clk = clock();
  const store = new MemorySessionStore({ now: clk.ms });
  const bff = createBff({
    issuer: ISSUER, clientId: CLIENT, clientSecret: secret, redirectUri: REDIRECT, store, fetch: fake.iss.fetch, now: clk.now, ...bffOpts,
  });
  const jar = new Jar();
  /** The whole sign-in as one browser; resolves to { res (the callback's), jar }. */
  async function signIn({ returnTo, sub, sid, browser = jar } = {}) {
    const q = returnTo === undefined ? "" : `?returnTo=${encodeURIComponent(returnTo)}`;
    const l = await bff.login(request(`/auth/login${q}`, { jar: browser }));
    browser.take(l);
    const cb = fake.authorize(l.headers.get("location"), { sub, sid });
    const res = await bff.callback(request(cb.slice(SITE.length), { jar: browser }));
    browser.take(res);
    return res;
  }
  return { fake, clk, store, bff, jar, signIn };
}
