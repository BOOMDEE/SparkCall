import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { appendSessionCookieIfNeeded, callbackVoidId, confirmVoidIdBinding, reauthenticateVoidIdBinding, startVoidId, verifyUserInfoSubject, voidIdAvailable } from "./oidc";
import { hashToken } from "./auth";

function db() {
  const run = vi.fn(async () => ({ success: true, meta: { changes: 1 } }));
  const bind = vi.fn(() => ({ run }));
  return { DB: { prepare: vi.fn(() => ({ bind })) } } as any;
}
const env = () => ({ ...db(), VOIDID_ENABLED: "true", VOIDID_CLIENT_ID: "client-test", VOIDID_CLIENT_SECRET: "server-only-secret", VOIDID_REDIRECT_URI: "https://call.boomdee.dpdns.org/api/auth/voidid/callback" });
function base64url(value: Uint8Array | string) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

describe("VoidID OIDC authorization-code + PKCE", () => {
  const metadata = { issuer: "https://account.boomdee.dpdns.org/api/auth", authorization_endpoint: "https://account.boomdee.dpdns.org/api/auth/authorize", token_endpoint: "https://account.boomdee.dpdns.org/api/auth/token", userinfo_endpoint: "https://account.boomdee.dpdns.org/api/auth/userinfo", jwks_uri: "https://account.boomdee.dpdns.org/api/auth/jwks" };
  beforeEach(() => vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/api/health")
    ? new Response(JSON.stringify({ ok: true, service: "VoidNexus" }), { headers: { "content-type": "application/json" } })
    : new Response(JSON.stringify(metadata), { headers: { "content-type": "application/json" } }))));
  afterEach(() => vi.unstubAllGlobals());
  it("discovers the issuer and sends state, nonce, and S256 PKCE without exposing the secret", async () => {
    const response = await startVoidId(new Request("https://call.example/api/auth/voidid/start"), env());
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location")!);
    expect(location.origin).toBe("https://account.boomdee.dpdns.org");
    expect(location.searchParams.get("client_id")).toBe("client-test");
    expect(location.searchParams.get("redirect_uri")).toBe("https://call.boomdee.dpdns.org/api/auth/voidid/callback");
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("state")).toHaveLength(43);
    expect(location.searchParams.get("nonce")).toHaveLength(43);
    expect(location.search).not.toContain("server-only-secret");
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
    expect(response.headers.get("set-cookie")).toContain("SameSite=Lax");
  });
  it("does not start when the server-only client secret is absent", async () => {
    await expect(startVoidId(new Request("https://call.example/api/auth/voidid/start"), { ...env(), VOIDID_CLIENT_SECRET: "" })).rejects.toBeInstanceOf(Response);
  });
  it("requires a healthy provider even when /start is requested directly", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/api/health")
      ? new Response(JSON.stringify({ ok: false, service: "VoidNexus" }), { headers: { "content-type": "application/json" } })
      : new Response(JSON.stringify(metadata), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const environment = env();
    await expect(startVoidId(new Request("https://call.example/api/auth/voidid/start"), environment)).rejects.toBeInstanceOf(Response);
    expect(environment.DB.prepare).not.toHaveBeenCalled();
  });
  it("rejects discovery endpoints outside the trusted issuer before starting an OIDC transaction", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/api/health")
      ? new Response(JSON.stringify({ ok: true, service: "VoidNexus" }), { headers: { "content-type": "application/json" } })
      : new Response(JSON.stringify({ ...metadata, token_endpoint: "https://attacker.example/token" }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const environment = env();
    await expect(startVoidId(new Request("https://call.example/api/auth/voidid/start"), environment)).rejects.toBeInstanceOf(Response);
    expect(environment.DB.prepare).not.toHaveBeenCalled();
  });
  it("does not consume or exchange a callback when the provider health check fails", async () => {
    const state = "valid-callback-state";
    const pendingTransaction = { id: "transaction-1", nonce: "nonce", code_verifier: "verifier", browser_hash: await hashToken(state), redirect_uri: "https://call.boomdee.dpdns.org/api/auth/voidid/callback" };
    const first = vi.fn().mockResolvedValue(pendingTransaction);
    const run = vi.fn().mockResolvedValue({ success: true, meta: { changes: 1 } });
    const DB = { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first, run })) })) };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/api/health")
      ? new Response(JSON.stringify({ ok: false, service: "VoidNexus" }), { headers: { "content-type": "application/json" } })
      : new Response(JSON.stringify(metadata), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const request = new Request(`https://call.example/api/auth/voidid/callback?code=auth-code&state=${state}`, { headers: { Cookie: `sc_oidc_tx=${state}` } });
    await expect(callbackVoidId(request, { ...env(), DB } as any)).rejects.toBeInstanceOf(Response);
    expect(run).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("uses client_secret_basic with form-encoded credentials and completes a signed callback", async () => {
    const environment = env();
    environment.VOIDID_CLIENT_ID = "client: with space";
    environment.VOIDID_CLIENT_SECRET = "secret: with + chars";
    const state = "valid-callback-state";
    const nonce = "callback-nonce";
    const transaction = { id: "transaction-1", nonce, code_verifier: "pkce-verifier", browser_hash: await hashToken(state), redirect_uri: environment.VOIDID_REDIRECT_URI };
    const keyPair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
    const jwk = { ...await crypto.subtle.exportKey("jwk", keyPair.publicKey), kid: "test-key" };
    const header = base64url(JSON.stringify({ alg: "RS256", kid: "test-key", typ: "JWT" }));
    const payload = base64url(JSON.stringify({ iss: metadata.issuer, aud: environment.VOIDID_CLIENT_ID, nonce, sub: "void-subject", exp: Math.floor(Date.now() / 1000) + 300 }));
    const signingInput = `${header}.${payload}`;
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, new TextEncoder().encode(signingInput));
    const idToken = `${signingInput}.${base64url(new Uint8Array(signature))}`;
    let tokenRequest: RequestInit | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = String(input);
      if (target.endsWith("/api/health")) return new Response(JSON.stringify({ ok: true, service: "VoidNexus" }), { headers: { "content-type": "application/json" } });
      if (target.endsWith("/.well-known/openid-configuration")) return new Response(JSON.stringify(metadata), { headers: { "content-type": "application/json" } });
      if (target === metadata.token_endpoint) { tokenRequest = init; return new Response(JSON.stringify({ id_token: idToken, access_token: "access-token" }), { headers: { "content-type": "application/json" } }); }
      if (target === metadata.jwks_uri) return new Response(JSON.stringify({ keys: [jwk] }), { headers: { "content-type": "application/json" } });
      if (target === metadata.userinfo_endpoint) return new Response(JSON.stringify({ sub: "void-subject" }), { headers: { "content-type": "application/json" } });
      throw new Error(`Unexpected OIDC request: ${target}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const DB = { prepare: vi.fn((query: string) => ({ bind: vi.fn(() => ({
      first: vi.fn(async () => query.includes("FROM oidc_transactions") ? transaction : null),
      run: vi.fn(async () => ({ success: true, meta: { changes: 1 } })),
    })) })) };
    const request = new Request(`https://call.example/api/auth/voidid/callback?code=auth-code&state=${state}`, { headers: { Cookie: `sc_oidc_tx=${state}` } });

    const response = await callbackVoidId(request, { ...environment, DB } as any);

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/login?oidc_binding=1");
    const headers = new Headers(tokenRequest?.headers);
    const authorization = headers.get("authorization") || "";
    expect(authorization.startsWith("Basic ")).toBe(true);
    const decoded = atob(authorization.slice("Basic ".length));
    const separator = decoded.indexOf(":");
    const decodeForm = (value: string) => new URLSearchParams(`value=${value}`).get("value");
    expect(decodeForm(decoded.slice(0, separator))).toBe(environment.VOIDID_CLIENT_ID);
    expect(decodeForm(decoded.slice(separator + 1))).toBe(environment.VOIDID_CLIENT_SECRET);
    const formBody = String(tokenRequest?.body);
    expect(formBody).toContain("grant_type=authorization_code");
    expect(formBody).toContain("code_verifier=pkce-verifier");
    expect(formBody).not.toContain("client_id");
    expect(formBody).not.toContain("client_secret");
    expect(formBody).not.toContain(environment.VOIDID_CLIENT_SECRET);
  });

  it("requires userinfo to return the same immutable subject as the ID token", () => {
    expect(verifyUserInfoSubject({ sub: "void-subject", email: "person@example.test" }, "void-subject")).toMatchObject({ sub: "void-subject" });
    expect(() => verifyUserInfoSubject({ sub: "different-subject" }, "void-subject")).toThrow("subject");
    expect(() => verifyUserInfoSubject({ email: "person@example.test" }, "void-subject")).toThrow("subject");
  });
});

describe("VoidID availability gate", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("does not probe the provider when required configuration is incomplete", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await voidIdAvailable({ ...env(), VOIDID_CLIENT_SECRET: "" })).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("requires healthy service status and complete same-origin discovery metadata", async () => {
    const metadata = { issuer: "https://account.boomdee.dpdns.org/api/auth", authorization_endpoint: "https://account.boomdee.dpdns.org/api/auth/authorize", token_endpoint: "https://account.boomdee.dpdns.org/api/auth/token", userinfo_endpoint: "https://account.boomdee.dpdns.org/api/auth/userinfo", jwks_uri: "https://account.boomdee.dpdns.org/api/auth/jwks" };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => String(input).endsWith("/api/health")
      ? new Response(JSON.stringify({ ok: true, service: "VoidNexus" }), { headers: { "content-type": "application/json" } })
      : new Response(JSON.stringify(metadata), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await voidIdAvailable(env())).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain("https://account.boomdee.dpdns.org/api/health");
    expect(fetchMock.mock.calls.every(([, init]) => init?.signal instanceof AbortSignal)).toBe(true);
    expect(fetchMock.mock.calls.every(([, init]) => init?.redirect === "error")).toBe(true);
  });
  it("fails closed when health or discovery fails or advertises another origin", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/api/health")
      ? new Response(JSON.stringify({ ok: true, service: "VoidNexus" }), { headers: { "content-type": "application/json" } })
      : new Response(JSON.stringify({ issuer: "https://account.boomdee.dpdns.org/api/auth", authorization_endpoint: "https://evil.example/authorize", token_endpoint: "https://account.boomdee.dpdns.org/api/auth/token", userinfo_endpoint: "https://account.boomdee.dpdns.org/api/auth/userinfo", jwks_uri: "https://account.boomdee.dpdns.org/api/auth/jwks" }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await voidIdAvailable(env())).toBe(false);
  });
});

describe("VoidID session compatibility", () => {
  it("keeps an existing session cookie and does not create a replacement session", async () => {
    const existing = { id: "existing-user", session_id: "existing-session" };
    const first = vi.fn().mockResolvedValue(existing);
    const DB = { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first, run: vi.fn() })) })) };
    const headers = new Headers({ location: "/dashboard" });
    await appendSessionCookieIfNeeded(new Request("https://call.example/api/auth/voidid/callback", { headers: { Cookie: "sc_session=old-session-token" } }), { DB } as any, "oidc-user", headers);
    expect(headers.get("set-cookie")).toBeNull();
    expect(DB.prepare).toHaveBeenCalledTimes(1);
  });

  it("creates a session only when the OIDC flow started without one", async () => {
    const run = vi.fn(async () => ({ success: true, meta: { changes: 1 } }));
    const first = vi.fn().mockResolvedValue(null);
    const DB = { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first, run })) })) };
    const headers = new Headers({ location: "/dashboard" });
    await appendSessionCookieIfNeeded(new Request("https://call.example/api/auth/voidid/callback"), { DB, SESSION_TTL_SECONDS: "300" } as any, "oidc-user", headers);
    expect(headers.get("set-cookie")).toMatch(/^sc_session=.+; Max-Age=300; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("VoidID account binding", () => {
  const pending = {
    id: "pending-1",
    issuer: "https://account.boomdee.dpdns.org/api/auth",
    subject: "void-subject",
    user_id: null,
    status: "pending",
    reauth_expires_at: null,
  };

  it("requires fresh permanent-account re-authentication before binding", async () => {
    const pendingLookup = vi.fn().mockResolvedValue(pending);
    const userLookup = vi.fn().mockResolvedValue({ id: "spark-user", username: "old-account", display_name: "Old account", is_temporary: 0, password_hash: await (await import("./auth")).hashPassword("old-password") });
    const run = vi.fn().mockResolvedValue({ success: true, meta: { changes: 1 } });
    const statements: string[] = [];
    const DB = { prepare: vi.fn((query: string) => { statements.push(query); return { bind: vi.fn(() => ({ first: query.includes("FROM oidc_pending_bindings") ? pendingLookup : query.includes("FROM login_attempts") ? vi.fn().mockResolvedValue({ attempts: 1 }) : userLookup, run })) }; }) };
    const response = await reauthenticateVoidIdBinding(new Request("https://call.boomdee.dpdns.org/api/auth/voidid/binding/reauth", { method: "POST", headers: { Cookie: "sc_oidc_pending=pending-token; sc_oidc_tx=browser-token", "content-type": "application/json" }, body: JSON.stringify({ username: "old-account", password: "old-password" }) }), { DB } as any);
    expect(response.status).toBe(200);
    expect(run).toHaveBeenCalledTimes(3);
    expect(statements.some((query) => query.includes("username=?1 COLLATE NOCASE") && query.includes("is_temporary=0"))).toBe(true);
    expect(statements.every((query) => !query.includes("email"))).toBe(true);
  });

  it("rate-limits repeated binding password attempts before checking credentials", async () => {
    const DB = { prepare: vi.fn((query: string) => ({ bind: vi.fn(() => ({
      first: vi.fn(async () => query.includes("FROM oidc_pending_bindings") ? pending : { attempts: 100 }),
      run: vi.fn().mockResolvedValue({ success: true, meta: { changes: 1 } }),
    })) })) };
    const request = new Request("https://call.boomdee.dpdns.org/api/auth/voidid/binding/reauth", { method: "POST", headers: { Cookie: "sc_oidc_pending=pending-token; sc_oidc_tx=browser-token", "content-type": "application/json" }, body: JSON.stringify({ username: "old-account", password: "guess" }) });
    await expect(reauthenticateVoidIdBinding(request, { DB } as any)).rejects.toMatchObject({ status: 429 });
    expect(DB.prepare.mock.calls.every(([query]) => !query.includes("FROM users"))).toBe(true);
  });

  it("rejects binding confirmation until the fresh re-auth step is complete", async () => {
    const pendingLookup = vi.fn().mockResolvedValue(pending);
    const DB = { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first: pendingLookup })) })) };
    await expect(confirmVoidIdBinding(new Request("https://call.boomdee.dpdns.org/api/auth/voidid/binding/confirm", { method: "POST", headers: { Cookie: "sc_oidc_pending=pending-token; sc_oidc_tx=browser-token" }, body: "{}" }), { DB } as any)).rejects.toMatchObject({ status: 401 });
    expect(DB.prepare).toHaveBeenCalledTimes(1);
  });

  it("does not allow a completed re-authentication to be replaced by another account", async () => {
    const alreadyReauthenticated = { ...pending, user_id: "first-user", status: "reauthenticated" };
    const pendingLookup = vi.fn().mockResolvedValue(alreadyReauthenticated);
    const DB = { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first: pendingLookup })) })) };
    const request = new Request("https://call.boomdee.dpdns.org/api/auth/voidid/binding/reauth", { method: "POST", headers: { Cookie: "sc_oidc_pending=pending-token; sc_oidc_tx=browser-token", "content-type": "application/json" }, body: JSON.stringify({ username: "other-account", password: "other-password" }) });
    await expect(reauthenticateVoidIdBinding(request, { DB } as any)).rejects.toMatchObject({ status: 409 });
    expect(DB.prepare).toHaveBeenCalledTimes(1);
  });

  it("rejects confirming a binding while a different SparkCall account session is active", async () => {
    const confirmedPending = { ...pending, user_id: "reauth-user", status: "reauthenticated", reauth_expires_at: "2099-01-01 00:00:00" };
    const DB = {
      prepare: vi.fn((query: string) => ({ bind: vi.fn(() => ({ first: vi.fn(async () => query.includes("FROM oidc_pending_bindings") ? confirmedPending : { id: "active-session-user" }) })) })),
      batch: vi.fn(),
    };
    const request = new Request("https://call.boomdee.dpdns.org/api/auth/voidid/binding/confirm", { method: "POST", headers: { Cookie: "sc_session=active; sc_oidc_pending=pending-token; sc_oidc_tx=browser-token" }, body: "{}" });
    await expect(confirmVoidIdBinding(request, { DB } as any)).rejects.toMatchObject({ status: 409 });
    expect(DB.batch).not.toHaveBeenCalled();
  });

  it("fails closed if the atomic binding attempt did not create or find the expected identity", async () => {
    const confirmedPending = { ...pending, user_id: "reauth-user", status: "reauthenticated", reauth_expires_at: "2099-01-01 00:00:00" };
    const DB = {
      prepare: vi.fn((query: string) => ({ bind: vi.fn(() => ({ first: vi.fn(async () => query.includes("FROM oidc_pending_bindings") ? confirmedPending : null) })) })),
      batch: vi.fn().mockResolvedValue([{ meta: { changes: 1 } }, { meta: { changes: 0 } }]),
    };
    const request = new Request("https://call.boomdee.dpdns.org/api/auth/voidid/binding/confirm", { method: "POST", headers: { Cookie: "sc_oidc_pending=pending-token; sc_oidc_tx=browser-token" }, body: "{}" });
    await expect(confirmVoidIdBinding(request, { DB } as any)).rejects.toMatchObject({ status: 409 });
  });
});
