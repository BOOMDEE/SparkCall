import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { startVoidId } from "./oidc";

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
