import type { Env } from "./env";
import { base64url, bytes, id, now, error } from "./database";
import { authenticate, createSession, sessionCookie, hashToken, verifyPassword, newToken, rateLimit } from "./auth";

const ISSUER = "https://account.boomdee.dpdns.org/api/auth";
const HEALTH_URL = "https://account.boomdee.dpdns.org/api/health";
const TX_COOKIE = "sc_oidc_tx";
const PENDING_COOKIE = "sc_oidc_pending";
const TX_TTL = 600;
type Discovery = { authorization_endpoint: string; token_endpoint: string; userinfo_endpoint?: string; jwks_uri?: string; issuer: string };
function configured(env: Env) { return env.VOIDID_ENABLED === "true" && !!env.VOIDID_CLIENT_ID?.trim() && !!env.VOIDID_CLIENT_SECRET?.trim() && !!env.VOIDID_REDIRECT_URI?.trim(); }
function trustedEndpoint(value: unknown) {
  if (typeof value !== "string") return false;
  try {
    const endpoint = new URL(value);
    return endpoint.protocol === "https:" && endpoint.origin === new URL(ISSUER).origin && !endpoint.username && !endpoint.password && !endpoint.hash;
  } catch { return false; }
}
async function serviceHealthy() {
  try {
    const response = await fetch(HEALTH_URL, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(5000) });
    if (!response.ok) return false;
    const health = await response.json() as { ok?: unknown; service?: unknown };
    return health.ok === true && health.service === "VoidNexus";
  } catch { return false; }
}
async function discovery(): Promise<Discovery> {
  const response = await fetch(`${ISSUER}/.well-known/openid-configuration`, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw error("VoidID discovery is unavailable; use SparkCall login instead", 503, "VOIDID_UNAVAILABLE");
  const value = await response.json() as Partial<Discovery>;
  if (value.issuer !== ISSUER || !trustedEndpoint(value.authorization_endpoint) || !trustedEndpoint(value.token_endpoint)
    || !trustedEndpoint(value.userinfo_endpoint) || !trustedEndpoint(value.jwks_uri)) {
    throw error("VoidID issuer configuration is invalid", 503, "VOIDID_UNAVAILABLE");
  }
  return value as Discovery;
}
async function readyDiscovery(env: Env): Promise<Discovery> {
  if (!configured(env)) throw error("VoidID is not configured; use SparkCall login instead", 503, "VOIDID_UNAVAILABLE");
  const [healthy, metadata] = await Promise.all([serviceHealthy(), discovery()]);
  if (!healthy) throw error("VoidID is unavailable; use SparkCall login instead", 503, "VOIDID_UNAVAILABLE");
  return metadata;
}
/** Server-side readiness probe; the browser only calls SparkCall's same-origin /api/config. */
export async function voidIdAvailable(env: Env): Promise<boolean> {
  if (!configured(env)) return false;
  try { await readyDiscovery(env); return true; } catch { return false; }
}
function b64(value: ArrayBuffer | Uint8Array) { return base64url(value instanceof Uint8Array ? value : new Uint8Array(value)); }
async function sha(value: string) { return b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))); }
function basicClientAuthorization(clientId: string, secret: string) {
  const formEncode = (value: string) => new URLSearchParams({ value }).toString().slice("value=".length);
  return `Basic ${btoa(`${formEncode(clientId)}:${formEncode(secret)}`)}`;
}
function cookie(name: string, value: string, maxAge: number) { return `${name}=${encodeURIComponent(value)}; Max-Age=${maxAge}; Path=/api/auth/voidid; HttpOnly; Secure; SameSite=Lax`; }
function clearCookies() { return [cookie(TX_COOKIE, "", 0), cookie(PENDING_COOKIE, "", 0)]; }
function requestCookie(request: Request, name: string) {
  const item = request.headers.get("Cookie")?.split(";").map((v) => v.trim()).find((v) => v.startsWith(`${name}=`));
  try { return decodeURIComponent(item?.slice(name.length + 1) || ""); } catch { return ""; }
}
function pendingHeaders(location: string) {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const value of clearCookies()) headers.append("set-cookie", value);
  return headers;
}
/** Never replace a valid pre-existing SparkCall session during an OIDC flow. */
export async function appendSessionCookieIfNeeded(request: Request, env: Env, userId: string, headers: Headers) {
  if (await authenticate(request, env)) return;
  const session = await createSession(env, userId, false);
  headers.append("set-cookie", sessionCookie(session.token, session.ttl));
}
export async function startVoidId(request: Request, env: Env) {
  const meta = await readyDiscovery(env);
  const state = b64(bytes(32)); const nonce = b64(bytes(32)); const verifier = b64(bytes(32));
  await env.DB.prepare("INSERT INTO oidc_transactions(id,state_hash,nonce,code_verifier,browser_hash,redirect_uri,expires_at,created_at) VALUES(?1,?2,?3,?4,?5,?6,datetime('now','+10 minutes'),?7)")
    .bind(id(), await hashToken(state), nonce, verifier, await hashToken(state), env.VOIDID_REDIRECT_URI!.trim(), now()).run();
  const challenge = await sha(verifier);
  const url = new URL(meta.authorization_endpoint); url.search = new URLSearchParams({ response_type: "code", client_id: env.VOIDID_CLIENT_ID!.trim(), redirect_uri: env.VOIDID_REDIRECT_URI!.trim(), scope: "openid profile email", state, nonce, code_challenge: challenge, code_challenge_method: "S256" }).toString();
  return new Response(null, { status: 302, headers: { location: url.toString(), "set-cookie": cookie(TX_COOKIE, state, TX_TTL), "cache-control": "no-store" } });
}
function jwtParts(token: string) { const parts = token.split("."); if (parts.length !== 3) throw new Error("malformed JWT"); const decode = (part: string) => JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="))) as Record<string, unknown>; return { header: decode(parts[0]!), claims: decode(parts[1]!), signing: `${parts[0]}.${parts[1]}`, signature: parts[2]! }; }
async function verifyIdToken(token: string, meta: Discovery, env: Env, nonce: string) {
  if (!meta.jwks_uri) throw new Error("jwks unavailable");
  const parsed = jwtParts(token);
  if (typeof parsed.header.kid !== "string" || !parsed.header.kid || !["RS256", "EdDSA"].includes(String(parsed.header.alg))) throw new Error("untrusted JWT algorithm");
  const response = await fetch(meta.jwks_uri, { redirect: "error", signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("jwks unavailable");
  const jwks = await response.json() as { keys?: JsonWebKey[] };
  const matching = jwks.keys?.filter((key) => (key as JsonWebKey & { kid?: string }).kid === parsed.header.kid) || [];
  if (matching.length !== 1) throw new Error("untrusted JWT key");
  const jwk = matching[0]!;
  if ((jwk.alg && jwk.alg !== parsed.header.alg) || (jwk.use && jwk.use !== "sig")) throw new Error("untrusted JWT key");
  const algorithm = parsed.header.alg === "RS256" && jwk.kty === "RSA"
    ? { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }
    : parsed.header.alg === "EdDSA" && jwk.kty === "OKP" && jwk.crv === "Ed25519" ? { name: "Ed25519" } : null;
  if (!algorithm) throw new Error("untrusted JWT key");
  const key = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["verify"]);
  const signature = Uint8Array.from(atob(parsed.signature.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(parsed.signature.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
  if (!await crypto.subtle.verify(algorithm.name, key, signature, new TextEncoder().encode(parsed.signing))) throw new Error("invalid JWT signature");
  const audience = parsed.claims.aud;
  const audienceMatches = audience === env.VOIDID_CLIENT_ID || (Array.isArray(audience) && audience.includes(env.VOIDID_CLIENT_ID));
  if (parsed.claims.iss !== ISSUER || !audienceMatches || (Array.isArray(audience) && parsed.claims.azp !== env.VOIDID_CLIENT_ID) || parsed.claims.nonce !== nonce || typeof parsed.claims.sub !== "string" || typeof parsed.claims.exp !== "number" || parsed.claims.exp <= Math.floor(Date.now() / 1000)) throw new Error("invalid JWT claims");
  return parsed.claims;
}

export function verifyUserInfoSubject(value: unknown, expectedSubject: string) {
  if (!value || typeof value !== "object" || Array.isArray(value) || typeof (value as { sub?: unknown }).sub !== "string" || (value as { sub: string }).sub !== expectedSubject) {
    throw new Error("userinfo subject does not match the ID token subject");
  }
  return value as Record<string, unknown>;
}

async function verifyUserInfo(accessToken: string, meta: Discovery, expectedSubject: string) {
  if (!meta.userinfo_endpoint) throw new Error("userinfo unavailable");
  const response = await fetch(meta.userinfo_endpoint, {
    headers: { accept: "application/json", authorization: `Bearer ${accessToken}` },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("userinfo request failed");
  return verifyUserInfoSubject(await response.json(), expectedSubject);
}
export async function callbackVoidId(request: Request, env: Env) {
  const url = new URL(request.url); const state = url.searchParams.get("state") || ""; const code = url.searchParams.get("code") || ""; const supplied = requestCookie(request, TX_COOKIE);
  if (!state || !supplied || state !== supplied) throw error("VoidID authorization state is invalid; sign in again", 400, "VOIDID_STATE_INVALID");
  if (url.searchParams.get("error")) throw error("VoidID authorization was declined; use SparkCall login instead", 401, "VOIDID_AUTH_DECLINED");
  if (!code) throw error("VoidID authorization code is missing", 400, "VOIDID_CODE_INVALID");
  const tx = await env.DB.prepare("SELECT id,nonce,code_verifier,browser_hash,redirect_uri FROM oidc_transactions WHERE state_hash=?1 AND julianday(expires_at)>julianday('now')").bind(await hashToken(state)).first<{id:string;nonce:string;code_verifier:string;browser_hash:string;redirect_uri:string}>();
  if (!tx || tx.browser_hash !== await hashToken(supplied)) throw error("VoidID authorization has expired; sign in again", 400, "VOIDID_STATE_INVALID");
  const meta = await readyDiscovery(env);
  // Consume before exchanging the code: callback replay and concurrent callbacks cannot reuse the transaction.
  const consumed = await env.DB.prepare("DELETE FROM oidc_transactions WHERE id=?1 AND state_hash=?2").bind(tx.id, await hashToken(state)).run();
  if (!consumed.meta?.changes) throw error("VoidID authorization has already been used; sign in again", 400, "VOIDID_REPLAY");
  const tokenResponse = await fetch(meta.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", authorization: basicClientAuthorization(env.VOIDID_CLIENT_ID!.trim(), env.VOIDID_CLIENT_SECRET!) },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: tx.redirect_uri, code_verifier: tx.code_verifier }).toString(),
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!tokenResponse.ok) throw error("VoidID credentials were rejected; use SparkCall login instead", 401, "VOIDID_TOKEN_INVALID");
  const tokens = await tokenResponse.json() as { id_token?: string; access_token?: string };
  if (!tokens.id_token || !tokens.access_token) throw error("VoidID token response is incomplete", 401, "VOIDID_TOKEN_INVALID");
  const claims = await verifyIdToken(tokens.id_token, meta, env, tx.nonce); const sub = typeof claims.sub === "string" ? claims.sub : "";
  if (!sub) throw error("VoidID subject is missing", 401, "VOIDID_IDENTITY_INVALID");
  await verifyUserInfo(tokens.access_token, meta, sub);
  const user = await env.DB.prepare("SELECT u.* FROM oidc_identities i JOIN users u ON u.id=i.user_id WHERE i.issuer=?1 AND i.subject=?2").bind(ISSUER, sub).first<any>();
  if (user) {
    const current = await authenticate(request, env);
    if (current && current.id !== user.id) throw error("Sign out of the current SparkCall account before using this VoidID identity", 409, "VOIDID_SESSION_MISMATCH");
    const headers = pendingHeaders("/dashboard"); await appendSessionCookieIfNeeded(request, env, user.id, headers); return new Response(null, { status: 302, headers });
  }
  const pending = newToken();
  await env.DB.prepare("INSERT INTO oidc_pending_bindings(id,issuer,subject,browser_hash,pending_hash,status,expires_at,created_at) VALUES(?1,?2,?3,?4,?5,'pending',datetime('now','+10 minutes'),?6)")
    .bind(id(), ISSUER, sub, tx.browser_hash, await hashToken(pending), now()).run();
  const headers = new Headers({ location: "/login?oidc_binding=1", "cache-control": "no-store" }); headers.append("set-cookie", cookie(PENDING_COOKIE, pending, TX_TTL)); return new Response(null, { status: 302, headers });
}
async function getPending(request: Request, env: Env) {
  const pending = requestCookie(request, PENDING_COOKIE); const browser = requestCookie(request, TX_COOKIE);
  if (!pending || !browser) throw error("This binding request is no longer valid; start again", 400, "VOIDID_BINDING_EXPIRED");
  const row = await env.DB.prepare("SELECT * FROM oidc_pending_bindings WHERE pending_hash=?1 AND browser_hash=?2 AND status IN ('pending','reauthenticated') AND julianday(expires_at)>julianday('now')").bind(await hashToken(pending), await hashToken(browser)).first<any>();
  if (!row) throw error("This binding request is no longer valid; start again", 400, "VOIDID_BINDING_EXPIRED");
  return row;
}
export async function reauthenticateVoidIdBinding(request: Request, env: Env) {
  const row = await getPending(request, env); const input = await request.json() as Record<string, unknown>; const username = typeof input.username === "string" ? input.username : ""; const password = typeof input.password === "string" ? input.password : "";
  if (row.status !== "pending") throw error("This binding was already re-authenticated; confirm or cancel it", 409, "VOIDID_REAUTH_ALREADY_COMPLETED");
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (!await rateLimit(env, `login-ip:${ip}`, 40, 900) || !await rateLimit(env, `login:${ip}:${username.toLowerCase()}`, 10, 900)) throw error("Too many authentication attempts", 429, "RATE_LIMITED");
  if (username.length > 32 || password.length < 1 || password.length > 200) throw error("Fresh SparkCall authentication failed", 401, "VOIDID_REAUTH_REQUIRED");
  const user = await env.DB.prepare("SELECT * FROM users WHERE username=?1 COLLATE NOCASE AND is_temporary=0").bind(username).first<any>();
  if (!user || !user.password_hash || !(await verifyPassword(password, user.password_hash))) throw error("Fresh SparkCall authentication failed", 401, "VOIDID_REAUTH_REQUIRED");
  const updated = await env.DB.prepare("UPDATE oidc_pending_bindings SET user_id=?1,status='reauthenticated',reauthenticated_at=?2,reauth_expires_at=datetime('now','+5 minutes') WHERE id=?3 AND status='pending'").bind(user.id, now(), row.id).run();
  if (!updated.meta?.changes) throw error("This binding was already re-authenticated; confirm or cancel it", 409, "VOIDID_REAUTH_ALREADY_COMPLETED");
  return new Response(JSON.stringify({ ok: true, user: { username: user.username, displayName: user.display_name } }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
export async function confirmVoidIdBinding(request: Request, env: Env) {
  const row = await getPending(request, env);
  if (row.status !== "reauthenticated" || !row.user_id || !row.reauth_expires_at || Date.parse(row.reauth_expires_at.replace(" ", "T") + "Z") <= Date.now()) throw error("Fresh SparkCall authentication is required before confirming", 401, "VOIDID_REAUTH_REQUIRED");
  const current = await authenticate(request, env);
  if (current && current.id !== row.user_id) throw error("Sign out of the current SparkCall account before confirming this binding", 409, "VOIDID_SESSION_MISMATCH");
  const existing = await env.DB.prepare("SELECT user_id FROM oidc_identities WHERE issuer=?1 AND subject=?2").bind(row.issuer, row.subject).first<{ user_id: string }>();
  if (existing && existing.user_id !== row.user_id) throw error("This VoidID identity is already bound to another account", 409, "VOIDID_IDENTITY_TAKEN");
  try {
    const timestamp = now();
    const results = await env.DB.batch([
      env.DB.prepare("UPDATE oidc_pending_bindings SET status='consumed',consumed_at=?1 WHERE id=?2 AND status='reauthenticated' AND user_id=?3 AND julianday(reauth_expires_at)>julianday('now') AND NOT EXISTS (SELECT 1 FROM oidc_identities WHERE issuer=?4 AND subject=?5 AND user_id<>?3) AND NOT EXISTS (SELECT 1 FROM oidc_identities WHERE issuer=?4 AND user_id=?3 AND subject<>?5)").bind(timestamp, row.id, row.user_id, row.issuer, row.subject),
      env.DB.prepare("INSERT INTO oidc_identities(issuer,subject,user_id,created_at) SELECT ?1,?2,?3,?4 WHERE EXISTS (SELECT 1 FROM oidc_pending_bindings WHERE id=?5 AND status='consumed' AND user_id=?3 AND consumed_at=?4) AND NOT EXISTS (SELECT 1 FROM oidc_identities WHERE issuer=?1 AND user_id=?3 AND subject<>?2) AND NOT EXISTS (SELECT 1 FROM oidc_identities WHERE issuer=?1 AND subject=?2 AND user_id<>?3)").bind(row.issuer, row.subject, row.user_id, timestamp, row.id),
    ]);
    const consumed = results[0] as { meta?: { changes?: number } } | undefined;
    if (!consumed?.meta?.changes) throw error("VoidID binding was already completed or conflicted; nothing was changed", 409, "VOIDID_BINDING_CONFLICT");
  } catch { throw error("VoidID binding conflicted with another account; nothing was changed", 409, "VOIDID_BINDING_CONFLICT"); }
  const bound = await env.DB.prepare("SELECT user_id FROM oidc_identities WHERE issuer=?1 AND subject=?2").bind(row.issuer, row.subject).first<{ user_id: string }>();
  if (!bound || bound.user_id !== row.user_id) throw error("VoidID binding conflicted with another account; nothing was changed", 409, "VOIDID_BINDING_CONFLICT");
  const user = await env.DB.prepare("SELECT * FROM users WHERE id=?1").bind(row.user_id).first<any>();
  if (!user) throw error("SparkCall account no longer exists", 409, "VOIDID_BINDING_CONFLICT");
  const headers = pendingHeaders("/dashboard"); await appendSessionCookieIfNeeded(request, env, user.id, headers); return new Response(null, { status: 302, headers });
}
export async function cancelVoidIdBinding(request: Request, env: Env) { const row = await getPending(request, env); await env.DB.prepare("UPDATE oidc_pending_bindings SET status='cancelled',consumed_at=?1 WHERE id=?2 AND status IN ('pending','reauthenticated')").bind(now(), row.id).run(); const headers = pendingHeaders("/login"); return new Response(null, { status: 302, headers }); }
export function oidcErrorRedirect(message: string) { return new Response(null, { status: 302, headers: { location: `/login?oidc_error=${encodeURIComponent(message)}`, "cache-control": "no-store" } }); }
