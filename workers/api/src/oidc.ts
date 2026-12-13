import type { Env } from "./env";
import { base64url, bytes, id, now, error } from "./database";
import { createSession, sessionCookie, hashToken } from "./auth";

const ISSUER = "https://account.boomdee.dpdns.org/api/auth";
const TX_COOKIE = "sc_oidc_tx";
const TX_TTL = 600;
type Discovery = { authorization_endpoint: string; token_endpoint: string; userinfo_endpoint?: string; jwks_uri?: string; issuer: string };
function configured(env: Env) { return env.VOIDID_ENABLED === "true" && !!env.VOIDID_CLIENT_ID?.trim() && !!env.VOIDID_CLIENT_SECRET?.trim() && !!env.VOIDID_REDIRECT_URI?.trim(); }
function b64(value: ArrayBuffer | Uint8Array) { return base64url(value instanceof Uint8Array ? value : new Uint8Array(value)); }
async function sha(value: string) { return b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))); }
async function discovery(): Promise<Discovery> {
  const response = await fetch(`${ISSUER}/.well-known/openid-configuration`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw error("VoidID discovery is unavailable; use SparkCall login instead", 503, "VOIDID_UNAVAILABLE");
  const value = await response.json() as Partial<Discovery>;
  if (value.issuer !== ISSUER || !value.authorization_endpoint || !value.token_endpoint) throw error("VoidID issuer configuration is invalid", 503, "VOIDID_UNAVAILABLE");
  return value as Discovery;
}
function cookie(value: string, maxAge: number) { return `${TX_COOKIE}=${encodeURIComponent(value)}; Max-Age=${maxAge}; Path=/api/auth/voidid; HttpOnly; Secure; SameSite=Lax`; }
function clearCookie() { return cookie("", 0); }
export async function startVoidId(request: Request, env: Env) {
  if (!configured(env)) throw error("VoidID is not configured; use SparkCall login instead", 503, "VOIDID_UNAVAILABLE");
  const meta = await discovery();
  const state = b64(bytes(32)); const nonce = b64(bytes(32)); const verifier = b64(bytes(32));
  const challenge = await sha(verifier);
  await env.DB.prepare("INSERT INTO oidc_transactions(id,state_hash,nonce,code_verifier,redirect_uri,expires_at,created_at) VALUES(?1,?2,?3,?4,?5,datetime('now','+10 minutes'),?6)")
    .bind(id(), await hashToken(state), nonce, verifier, env.VOIDID_REDIRECT_URI!.trim(), now()).run();
  const url = new URL(meta.authorization_endpoint); url.search = new URLSearchParams({ response_type: "code", client_id: env.VOIDID_CLIENT_ID!.trim(), redirect_uri: env.VOIDID_REDIRECT_URI!.trim(), scope: "openid profile email", state, nonce, code_challenge: challenge, code_challenge_method: "S256" }).toString();
  return new Response(null, { status: 302, headers: { location: url.toString(), "set-cookie": cookie(state, TX_TTL), "cache-control": "no-store" } });
}
function jwtParts(token: string) { const parts = token.split("."); if (parts.length !== 3) throw new Error("malformed JWT"); const decode = (part: string) => JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="))) as Record<string, unknown>; return { header: decode(parts[0]!), claims: decode(parts[1]!), signing: `${parts[0]}.${parts[1]}`, signature: parts[2]! }; }
async function verifyIdToken(token: string, meta: Discovery, env: Env, nonce: string) {
  if (!meta.jwks_uri) throw new Error("jwks unavailable");
  const parsed = jwtParts(token); const jwks = await (await fetch(meta.jwks_uri, { signal: AbortSignal.timeout(5000) })).json() as { keys?: JsonWebKey[] };
  const jwk = jwks.keys?.find((key) => (key as JsonWebKey & { kid?: string }).kid === parsed.header.kid);
  if (!jwk || parsed.header.alg !== "RS256") throw new Error("untrusted JWT key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const signature = Uint8Array.from(atob(parsed.signature.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(parsed.signature.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
  if (!await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, new TextEncoder().encode(parsed.signing))) throw new Error("invalid JWT signature");
  if (parsed.claims.iss !== ISSUER || parsed.claims.aud !== env.VOIDID_CLIENT_ID || parsed.claims.nonce !== nonce || typeof parsed.claims.sub !== "string" || typeof parsed.claims.exp !== "number" || parsed.claims.exp <= Math.floor(Date.now() / 1000)) throw new Error("invalid JWT claims");
  return parsed.claims;
}
export async function callbackVoidId(request: Request, env: Env) {
  const url = new URL(request.url); const state = url.searchParams.get("state") || ""; const code = url.searchParams.get("code") || "";
  const txCookie = request.headers.get("Cookie")?.split(";").map((v) => v.trim()).find((v) => v.startsWith(`${TX_COOKIE}=`));
  let supplied: string; try { supplied = decodeURIComponent(txCookie?.slice(TX_COOKIE.length + 1) || ""); } catch { supplied = ""; }
  if (!state || !supplied || state !== supplied) throw error("VoidID authorization state is invalid; sign in again", 400, "VOIDID_STATE_INVALID");
  if (url.searchParams.get("error")) throw error("VoidID authorization was declined; use SparkCall login instead", 401, "VOIDID_AUTH_DECLINED");
  if (!code) throw error("VoidID authorization code is missing", 400, "VOIDID_CODE_INVALID");
  const tx = await env.DB.prepare("SELECT id,nonce,code_verifier,redirect_uri FROM oidc_transactions WHERE state_hash=?1 AND julianday(expires_at)>julianday('now')").bind(await hashToken(state)).first<{id:string;nonce:string;code_verifier:string;redirect_uri:string}>();
  if (!tx) throw error("VoidID authorization has expired; sign in again", 400, "VOIDID_STATE_INVALID");
  await env.DB.prepare("DELETE FROM oidc_transactions WHERE id=?1").bind(tx.id).run();
  const meta = await discovery(); const tokenResponse = await fetch(meta.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: tx.redirect_uri, client_id: env.VOIDID_CLIENT_ID!.trim(), client_secret: env.VOIDID_CLIENT_SECRET!, code_verifier: tx.code_verifier }).toString(), signal: AbortSignal.timeout(5000) });
  if (!tokenResponse.ok) throw error("VoidID credentials were rejected; use SparkCall login instead", 401, "VOIDID_TOKEN_INVALID");
  const tokens = await tokenResponse.json() as { id_token?: string; access_token?: string; token_type?: string };
  if (!tokens.id_token || !tokens.access_token) throw error("VoidID token response is incomplete", 401, "VOIDID_TOKEN_INVALID");
  const claims = await verifyIdToken(tokens.id_token, meta, env, tx.nonce); let profile = claims;
  if (meta.userinfo_endpoint) { const response = await fetch(meta.userinfo_endpoint, { headers: { authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(5000) }); if (!response.ok) throw error("VoidID user profile could not be verified", 401, "VOIDID_USERINFO_INVALID"); profile = { ...profile, ...await response.json() as Record<string, unknown> }; }
  const sub = typeof profile.sub === "string" ? profile.sub : ""; if (!sub) throw error("VoidID subject is missing", 401, "VOIDID_IDENTITY_INVALID");
  let user = await env.DB.prepare("SELECT u.* FROM oidc_identities i JOIN users u ON u.id=i.user_id WHERE i.issuer=?1 AND i.subject=?2").bind(ISSUER, sub).first<any>();
  if (!user) { const username = `voidid_${(await sha(sub)).slice(0, 20)}`; const displayName = typeof profile.name === "string" && profile.name.trim() ? profile.name.trim().slice(0, 80) : username; const userId = id(); await env.DB.prepare("INSERT INTO users(id,username,password_hash,display_name,is_temporary,created_at,updated_at) VALUES(?1,?2,NULL,?3,0,?4,?4)").bind(userId, username, displayName, now()).run(); await env.DB.prepare("INSERT INTO oidc_identities(issuer,subject,user_id,created_at) VALUES(?1,?2,?3,?4)").bind(ISSUER, sub, userId, now()).run(); user = await env.DB.prepare("SELECT * FROM users WHERE id=?1").bind(userId).first<any>(); }
  const session = await createSession(env, user.id, false); const headers = new Headers({ location: "/dashboard", "cache-control": "no-store" }); headers.append("set-cookie", sessionCookie(session.token, session.ttl)); headers.append("set-cookie", clearCookie()); return new Response(null, { status: 302, headers });
}
export function oidcErrorRedirect(message: string) { return new Response(null, { status: 302, headers: { location: `/login?oidc_error=${encodeURIComponent(message)}`, "cache-control": "no-store" } }); }
