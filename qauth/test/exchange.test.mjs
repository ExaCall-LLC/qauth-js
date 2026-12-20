// EXA-1843: an API accepts the tokens an MCP server got by exchanging an agent's token (trustedMcp), and an MCP server
// exchanges with its own credential (ExchangeClient).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Verifier, QAuthError, TokenErrorCode, IdentityKinds, ExchangeClient, requireAgentPermission } from "../dist/index.js";
import { fakeIssuer, CLIENT } from "./fake-issuer.mjs";

const API = "api-1";
const refused = (code) => (e) => e instanceof QAuthError && e.code === code && e.status === 401;

const setup = async (opts = {}) => {
  const iss = await fakeIssuer();
  const v = new Verifier({ issuers: [iss.issuer], audience: API, trustedMcp: ["mcp-1"], fetch: iss.fetch, ...opts });
  const ex = (over = {}) =>
    iss.sign({ client_id: undefined, aud: API, mcp: "mcp-1", org: "org-1", permissions: ["docs:read"], act: { sub: "mcp-1", act: { sub: "qac_agent" } }, jti: "agx_1", ...over }, { typ: "at+jwt" });
  return { iss, v, ex };
};

test("trustedMcp: an exchanged token from a trusted server passes, with its chain", async () => {
  const { v, ex } = await setup();
  const id = await v.verify(await ex());
  assert.equal(id.exchanged, true);
  assert.equal(id.kind, IdentityKinds.Exchanged);
  assert.equal(id.agent, undefined);
  assert.equal(id.clientId, "");
  assert.equal(id.mcp, "mcp-1");
  assert.equal(id.org, "org-1");
  assert.equal(id.subject, "user-1");
  assert.deepEqual(id.actChain, ["mcp-1", "qac_agent"]);
  assert.deepEqual(id.permissions, ["docs:read"]);
  requireAgentPermission(id, "docs:read");
  assert.throws(() => requireAgentPermission(id, "docs:write"));
});

test("trustedMcp: an untrusted server, a chain that is not two levels, an outer actor that is not the mcp claim, another audience", async () => {
  const { v, ex } = await setup();
  const bad = {
    untrusted: { mcp: "mcp-2", act: { sub: "mcp-2", act: { sub: "a" } } },
    oneLevel: { act: { sub: "mcp-1" } },
    noAct: { act: undefined },
    actorNotMcp: { act: { sub: "mcp-9", act: { sub: "a" } } },
    threeLevels: { act: { sub: "mcp-1", act: { sub: "a", act: { sub: "b" } } } },
    noMcp: { mcp: undefined },
    emptyInner: { act: { sub: "mcp-1", act: { sub: "" } } },
    innerNotObject: { act: { sub: "mcp-1", act: "x" } },
  };
  for (const [name, over] of Object.entries(bad)) {
    await assert.rejects(v.verify(await ex(over)), refused(TokenErrorCode.WrongClient), name);
  }
  await assert.rejects(v.verify(await ex({ aud: "api-2" })), refused(TokenErrorCode.WrongAudience));
  // a chain on a token that has a client_id is never an agent's: checked as an ordinary client's (none listed)
  await assert.rejects(v.verify(await ex({ client_id: "mcp-1" })), refused(TokenErrorCode.WrongClient));
});

test("an exchanged token needs trustedMcp; an agent verifier is not fooled by a chain; the configuration is checked", async () => {
  const iss = await fakeIssuer();
  const ex = (over = {}) => iss.sign({ client_id: undefined, aud: API, mcp: "mcp-1", act: { sub: "mcp-1", act: { sub: "a" } }, ...over }, { typ: "at+jwt" });
  const agents = new Verifier({ issuers: [iss.issuer], audience: API, acceptAgents: true, fetch: iss.fetch });
  await assert.rejects(agents.verify(await ex()), refused(TokenErrorCode.WrongClient));
  await assert.rejects(agents.verify(await ex({ client_id: "qac_abc", act: { sub: "qac_abc", act: { sub: "x" } } })), refused(TokenErrorCode.WrongClient));
  const one = await agents.verify(await ex({ client_id: "qac_abc", act: { sub: "qac_abc" } }));
  assert.deepEqual(one.actChain, ["qac_abc"]);
  assert.throws(() => new Verifier({ issuers: [iss.issuer], trustedMcp: ["m"], fetch: iss.fetch }), /audience/);
  assert.throws(() => new Verifier({ issuers: [iss.issuer, "https://o.qapps.test"], audience: API, trustedMcp: ["m"], fetch: iss.fetch }), /exactly one issuer/);
  assert.throws(() => new Verifier({ issuers: [iss.issuer], audience: API, trustedMcp: [""], fetch: iss.fetch }), /empty/);
  void CLIENT;
});

test("ExchangeClient: asks with the credential, returns the token, a refusal is a QAuthError with the OAuth code", async () => {
  let seen;
  const fetch = async (url, init) => {
    seen = { url, init, form: new URLSearchParams(init.body) };
    const res = seen.form.get("resource");
    if (res === "bad-api") return new Response(JSON.stringify({ error: "invalid_target", error_description: "that is not an API this MCP server uses" }), { status: 400 });
    if (res === "redirect") return new Response(null, { status: 302, headers: { location: "https://evil.example.com/" } });
    return new Response(JSON.stringify({ access_token: "tok", token_type: "Bearer", expires_in: 599, scope: "docs:read docs:write" }), { status: 200 });
  };
  const now = new Date("2026-01-01T00:00:00Z");
  const c = new ExchangeClient({ issuer: "https://id.example.com/", clientId: "mcp 1", clientSecret: "qxc_s/ecret", fetch, now: () => now });
  const tok = await c.exchange("agent-token", { resource: "api-1", scope: ["docs:read", "docs:write"] });
  assert.equal(tok.accessToken, "tok");
  assert.equal(tok.expiresAt.getTime(), now.getTime() + 599000);
  assert.deepEqual(tok.scope, ["docs:read", "docs:write"]);
  assert.equal(seen.url, "https://id.example.com/mcp/oauth/token");
  assert.equal(seen.form.get("grant_type"), "urn:ietf:params:oauth:grant-type:token-exchange");
  assert.equal(seen.form.get("subject_token"), "agent-token");
  assert.equal(seen.form.get("subject_token_type"), "urn:ietf:params:oauth:token-type:access_token");
  assert.equal(seen.form.get("scope"), "docs:read docs:write");
  assert.equal(seen.form.get("client_secret"), null);
  assert.equal(seen.init.redirect, "manual");
  const [u, p] = Buffer.from(seen.init.headers.authorization.replace("Basic ", ""), "base64").toString().split(":");
  assert.equal(decodeURIComponent(u), "mcp 1");
  assert.equal(decodeURIComponent(p), "qxc_s/ecret");
  await assert.rejects(c.exchange("agent-token", { resource: "bad-api" }), (e) => e instanceof QAuthError && e.code === "invalid_target" && e.status === 400);
  await assert.rejects(c.exchange("agent-token", { resource: "redirect" }), (e) => e instanceof QAuthError && e.code === "UNEXPECTED_REDIRECT");
  await assert.rejects(c.exchange("", { resource: "api-1" }), (e) => e instanceof QAuthError && e.code === "BAD_REQUEST");
  assert.throws(() => new ExchangeClient({ issuer: "http://id.example.com", clientId: "m", clientSecret: "s" }), /https/);
  assert.throws(() => new ExchangeClient({ issuer: "https://id.example.com", clientId: "m", clientSecret: "" }), /required/);
});
