import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "../workers/api/src/auth";
import { callbackVoidId, confirmVoidIdBinding, reauthenticateVoidIdBinding, startVoidId } from "../workers/api/src/oidc";

const issuer = "https://account.boomdee.dpdns.org/api/auth";
const callback = "https://call.boomdee.dpdns.org/api/auth/voidid/callback";
const metadata = {
  issuer,
  authorization_endpoint: `${issuer}/oauth2/authorize`,
  token_endpoint: `${issuer}/oauth2/token`,
  userinfo_endpoint: `${issuer}/oauth2/userinfo`,
  jwks_uri: `${issuer}/jwks`,
};
function b64(value: Uint8Array | string) {
  const data = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return Buffer.from(data).toString("base64url");
}
function d1(sqlite: DatabaseSync) {
  function prepare(sql: string) {
    return { bind: (...values: any[]) => ({
      first: async () => sqlite.prepare(sql).get(...values) || null,
      run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
    }) };
  }
  return { prepare, batch: async (statements: Array<{ run: () => Promise<unknown> }>) => {
    sqlite.exec("BEGIN");
    try { const results = []; for (const statement of statements) results.push(await statement.run()); sqlite.exec("COMMIT"); return results; }
    catch (cause) { sqlite.exec("ROLLBACK"); throw cause; }
  } };
}
function cookieFrom(response: Response, name: string) {
  const header = response.headers.get("set-cookie") || "";
  const match = header.match(new RegExp(`(?:^|,\\s*)${name}=([^;]+)`));
  if (!match) throw new Error(`Missing ${name} cookie`);
  return `${name}=${match[1]}`;
}

afterEach(() => vi.unstubAllGlobals());

describe("isolated VoidID authorization and binding integration", () => {
  it.each(["RS256", "EdDSA"])("accepts %s, binds only after reauthentication and confirmation, signs in again, and rejects conflicting identities", async (jwtAlgorithm) => {
    const sqlite = new DatabaseSync(":memory:");
    try {
      sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY, username TEXT, display_name TEXT, password_hash TEXT, is_temporary INTEGER, expires_at TEXT); CREATE TABLE sessions(id TEXT PRIMARY KEY, user_id TEXT, token_hash TEXT, expires_at TEXT, created_at TEXT, revoked_at TEXT); CREATE TABLE login_attempts(key TEXT PRIMARY KEY, window_started_at INTEGER NOT NULL, attempts INTEGER NOT NULL CHECK(attempts >= 0));");
      sqlite.exec(readFileSync(new URL("../migrations/0008_oidc_identities.sql", import.meta.url), "utf8"));
      sqlite.exec(readFileSync(new URL("../migrations/0009_oidc_pending_bindings.sql", import.meta.url), "utf8"));
      const password = "local-only-password";
      const passwordHash = await hashPassword(password);
      sqlite.prepare("INSERT INTO users VALUES(?1,?2,?3,?4,0,NULL)").run("user-a", "alice", "Alice", passwordHash);
      sqlite.prepare("INSERT INTO users VALUES(?1,?2,?3,?4,0,NULL)").run("user-b", "bob", "Bob", passwordHash);
      const environment = { DB: d1(sqlite), VOIDID_ENABLED: "true", VOIDID_CLIENT_ID: "test-client", VOIDID_CLIENT_SECRET: "test-secret", VOIDID_REDIRECT_URI: callback } as any;
      const signingAlgorithm = jwtAlgorithm === "RS256" ? "RSASSA-PKCS1-v1_5" : "Ed25519";
      const keyPair = jwtAlgorithm === "RS256"
        ? await crypto.subtle.generateKey({ name: signingAlgorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])
        : await crypto.subtle.generateKey({ name: signingAlgorithm }, true, ["sign", "verify"]);
      const jwk = { ...await crypto.subtle.exportKey("jwk", keyPair.publicKey), kid: "local-key", alg: jwtAlgorithm, use: "sig" };
      let nonce = "";
      let challenge = "";
      let subject = "subject-a";
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/health")) return Response.json({ ok: true, service: "VoidNexus" });
        if (url.endsWith("/.well-known/openid-configuration")) return Response.json(metadata);
        if (url === metadata.jwks_uri) return Response.json({ keys: [jwk] });
        if (url === metadata.userinfo_endpoint) return Response.json({ sub: subject });
        if (url === metadata.token_endpoint) {
          const auth = new Headers(init?.headers).get("authorization");
          expect(auth).toBe(`Basic ${btoa("test-client:test-secret")}`);
          expect(init?.redirect).toBe("error");
          const form = new URLSearchParams(String(init?.body));
          expect(form.get("client_secret")).toBeNull();
          expect(form.get("code")).toBe("local-code");
          expect(form.get("redirect_uri")).toBe(callback);
          const computedChallenge = b64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(form.get("code_verifier")!))));
          expect(computedChallenge).toBe(challenge);
          const header = b64(JSON.stringify({ alg: jwtAlgorithm, kid: "local-key" }));
          const payload = b64(JSON.stringify({ iss: issuer, aud: "test-client", sub: subject, nonce, exp: Math.floor(Date.now() / 1000) + 300 }));
          const signing = `${header}.${payload}`;
          const signature = await crypto.subtle.sign(signingAlgorithm, keyPair.privateKey, new TextEncoder().encode(signing));
          return Response.json({ id_token: `${signing}.${b64(new Uint8Array(signature))}`, access_token: "local-access-token" });
        }
        throw new Error(`Unexpected URL: ${url}`);
      }));
      async function initiate() {
        const start = await startVoidId(new Request("https://call.boomdee.dpdns.org/api/auth/voidid/start"), environment);
        const location = new URL(start.headers.get("location")!);
        nonce = location.searchParams.get("nonce")!;
        challenge = location.searchParams.get("code_challenge")!;
        expect(location.searchParams.get("code_challenge_method")).toBe("S256");
        const state = location.searchParams.get("state")!;
        const txCookie = cookieFrom(start, "sc_oidc_tx");
        const result = await callbackVoidId(new Request(`${callback}?code=local-code&state=${state}`, { headers: { Cookie: txCookie } }), environment);
        return { result, txCookie, state };
      }
      const first = await initiate();
      expect(first.result.headers.get("location")).toBe("/login?oidc_binding=1");
      const cookies = `${first.txCookie}; ${cookieFrom(first.result, "sc_oidc_pending")}`;
      const request = (suffix: string, data: object, extra = "") => new Request(`https://call.boomdee.dpdns.org/api/auth/voidid/binding/${suffix}`, { method: "POST", headers: { Cookie: `${cookies}${extra}`, "content-type": "application/json" }, body: JSON.stringify(data) });
      await expect(reauthenticateVoidIdBinding(request("reauth", { username: "alice", password: "wrong" }), environment)).rejects.toMatchObject({ status: 401 });
      expect(sqlite.prepare("SELECT count(*) AS n FROM oidc_identities").get()?.n).toBe(0);
      await expect(confirmVoidIdBinding(request("confirm", {}), environment)).rejects.toMatchObject({ status: 401 });
      expect((await reauthenticateVoidIdBinding(request("reauth", { username: "alice", password }), environment)).status).toBe(200);
      expect(sqlite.prepare("SELECT count(*) AS n FROM oidc_identities").get()?.n).toBe(0);
      const confirmed = await confirmVoidIdBinding(request("confirm", {}), environment);
      expect(confirmed.headers.get("location")).toBe("/dashboard");
      expect(cookieFrom(confirmed, "sc_session")).toMatch(/^sc_session=.+/);
      expect(sqlite.prepare("SELECT user_id FROM oidc_identities WHERE issuer=?1 AND subject=?2").get(issuer, "subject-a")?.user_id).toBe("user-a");
      await expect(confirmVoidIdBinding(request("confirm", {}), environment)).rejects.toMatchObject({ status: 400 });
      const repeat = await initiate();
      expect(repeat.result.headers.get("location")).toBe("/dashboard");
      expect(cookieFrom(repeat.result, "sc_session")).toMatch(/^sc_session=.+/);
      await expect(callbackVoidId(new Request(`${callback}?code=local-code&state=${repeat.state}`, { headers: { Cookie: repeat.txCookie } }), environment)).rejects.toMatchObject({ status: 400 });
      subject = "subject-b";
      const conflict = await initiate();
      const conflictCookies = `${conflict.txCookie}; ${cookieFrom(conflict.result, "sc_oidc_pending")}`;
      const conflictRequest = (suffix: string, data: object) => new Request(`https://call.boomdee.dpdns.org/api/auth/voidid/binding/${suffix}`, { method: "POST", headers: { Cookie: conflictCookies, "content-type": "application/json" }, body: JSON.stringify(data) });
      await reauthenticateVoidIdBinding(conflictRequest("reauth", { username: "alice", password }), environment);
      await expect(confirmVoidIdBinding(conflictRequest("confirm", {}), environment)).rejects.toMatchObject({ status: 409 });
      expect(sqlite.prepare("SELECT count(*) AS n FROM oidc_identities").get()?.n).toBe(1);
      expect(sqlite.prepare("SELECT user_id FROM oidc_identities WHERE issuer=?1 AND subject=?2").get(issuer, "subject-a")?.user_id).toBe("user-a");
      expect(sqlite.prepare("SELECT status FROM oidc_pending_bindings WHERE issuer=?1 AND subject=?2").get(issuer, "subject-b")?.status).toBe("reauthenticated");
    } finally { sqlite.close(); }
  });
});
