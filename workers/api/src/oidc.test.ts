import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { appendSessionCookieIfNeeded, startVoidId } from "./oidc";

function db() {
  const run = vi.fn(async () => ({ success: true, meta: { changes: 1 } }));
  const bind = vi.fn(() => ({ run }));
  return { DB: { prepare: vi.fn(() => ({ bind })) } } as any;
}
const env = () => ({ ...db(), VOIDID_ENABLED: "true", VOIDID_CLIENT_ID: "client-test", VOIDID_CLIENT_SECRET: "server-only-secret", VOIDID_REDIRECT_URI: "https://call.example/api/auth/voidid/callback" });

describe("VoidID OIDC authorization-code + PKCE", () => {
  beforeEach(() => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ issuer: "https://account.boomdee.dpdns.org/api/auth", authorization_endpoint: "https://account.boomdee.dpdns.org/api/auth/authorize", token_endpoint: "https://account.boomdee.dpdns.org/api/auth/token", jwks_uri: "https://account.boomdee.dpdns.org/api/auth/jwks" }), { headers: { "content-type": "application/json" } }))));
  afterEach(() => vi.unstubAllGlobals());
  it("discovers the issuer and sends state, nonce, and S256 PKCE without exposing the secret", async () => {
    const response = await startVoidId(new Request("https://call.example/api/auth/voidid/start"), env());
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location")!);
    expect(location.origin).toBe("https://account.boomdee.dpdns.org");
    expect(location.searchParams.get("client_id")).toBe("client-test");
    expect(location.searchParams.get("redirect_uri")).toBe("https://call.example/api/auth/voidid/callback");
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
