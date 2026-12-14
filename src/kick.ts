import type { SupabaseClient } from "@supabase/supabase-js";

export const KICK_API = "https://api.kick.com/public/v1";
export const KICK_ID = "https://id.kick.com";
export const KICK_SCOPES = ["user:read", "channel:read", "chat:write", "events:subscribe"];
export const WEBHOOK_EVENTS = [
  { name: "chat.message.sent", version: 1 },
  { name: "livestream.status.updated", version: 1 },
  { name: "channel.followed", version: 1 },
  { name: "channel.subscription.new", version: 1 },
  { name: "channel.subscription.renewal", version: 1 },
  { name: "channel.subscription.gifts", version: 1 },
  { name: "kicks.gifted", version: 1 },
];

export interface KickCreds {
  KICK_CLIENT_ID: string;
  KICK_CLIENT_SECRET: string;
}

// ---------- PKCE / OAuth ----------

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of arr) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomString(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return b64url(hash);
}

export function authorizeUrl(clientId: string, redirectUri: string, state: string, challenge: string, scopes: string[] = KICK_SCOPES): string {
  const p = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: scopes.join(" "),
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  });
  return `${KICK_ID}/oauth/authorize?${p}`;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number | string;
  scope?: string;
}

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(`${KICK_ID}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Kick token request failed (${res.status}): ${text.slice(0, 300)}`);
  return JSON.parse(text) as TokenResponse;
}

export function exchangeCode(c: KickCreds, code: string, redirectUri: string, verifier: string) {
  return tokenRequest({
    grant_type: "authorization_code",
    client_id: c.KICK_CLIENT_ID,
    client_secret: c.KICK_CLIENT_SECRET,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    code,
  });
}

function expiresAt(t: TokenResponse): string {
  return new Date(Date.now() + Number(t.expires_in || 3600) * 1000).toISOString();
}

export async function saveTokens(sb: SupabaseClient, t: TokenResponse, extra: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id: 1,
    access_token: t.access_token,
    expires_at: expiresAt(t),
    scope: t.scope ?? null,
    updated_at: new Date().toISOString(),
    ...extra,
  };
  if (t.refresh_token) row.refresh_token = t.refresh_token;
  const { error } = await sb.from("kick_connection").upsert(row);
  if (error) throw new Error(`save tokens: ${error.message}`);
  remember({ access_token: t.access_token, expires_at: row.expires_at as string });
}

export interface Connection {
  broadcaster_user_id: number | null;
  broadcaster_name: string | null;
  access_token: string | null;
  refresh_token: string | null;
  expires_at: string | null;
  scope: string | null;
  updated_at?: string | null;
}

// The last token this isolate read, so a chat reply doesn't need its own database round trip.
const TOKEN_CACHE_MS = 30_000;
let tokenCache: { token: string; expiresAt: number; at: number } | null = null;
// One refresh at a time inside this isolate.
let refreshing: Promise<string | null> | null = null;

function remember(conn: Pick<Connection, "access_token" | "expires_at"> | null) {
  tokenCache = conn?.access_token
    ? { token: conn.access_token, expiresAt: conn.expires_at ? Date.parse(conn.expires_at) : 0, at: Date.now() }
    : null;
}

/** Forget the cached token (after disconnecting). */
export function forgetToken() {
  tokenCache = null;
}

export async function getConnection(sb: SupabaseClient): Promise<Connection | null> {
  const { data, error } = await sb.from("kick_connection").select("*").eq("id", 1).maybeSingle();
  // A database error must not look like "not connected" (that would skip the channel check).
  if (error) throw new Error(`kick_connection: ${error.message}`);
  remember(data as Connection | null);
  return (data as Connection) ?? null;
}

export const REFRESH_WITHIN_MS = 5 * 60 * 1000;
/** A refresh that started less than this long ago is still running somewhere else. */
const REFRESH_CLAIM_MS = 15_000;
export const refreshWait = { ms: 400, tries: 10 };

function msLeft(conn: Pick<Connection, "expires_at"> | null): number {
  return (conn?.expires_at ? Date.parse(conn.expires_at) : 0) - Date.now();
}

/**
 * Returns a valid access token, refreshing it first if it expires within refreshWithinMs.
 * Kick rotates refresh tokens, so only one refresh may run at a time across every isolate:
 * a second refresh with the same refresh token could leave an unusable one saved.
 */
export async function getAccessToken(
  sb: SupabaseClient,
  c: KickCreds,
  force = false,
  refreshWithinMs = REFRESH_WITHIN_MS,
): Promise<string | null> {
  if (!force && !refreshing && tokenCache && Date.now() - tokenCache.at < TOKEN_CACHE_MS && tokenCache.expiresAt - Date.now() > refreshWithinMs) {
    return tokenCache.token;
  }
  if (refreshing) return refreshing;
  const conn = await getConnection(sb);
  if (!conn?.access_token) return null;
  if (!force && msLeft(conn) > refreshWithinMs) return conn.access_token;
  if (!conn.refresh_token) return conn.access_token;
  if (!refreshing) {
    refreshing = refreshShared(sb, c, conn, refreshWithinMs).finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

async function refreshShared(sb: SupabaseClient, c: KickCreds, conn: Connection, refreshWithinMs: number): Promise<string | null> {
  const startedAgo = conn.updated_at ? Date.now() - Date.parse(conn.updated_at) : Infinity;
  let claimed = false;
  if (!(startedAgo >= 0 && startedAgo < REFRESH_CLAIM_MS)) {
    // Claim the refresh: only the request that moves updated_at on from what it read may refresh.
    let q = sb
      .from("kick_connection")
      .update({ updated_at: new Date().toISOString() })
      .eq("id", 1)
      .eq("refresh_token", conn.refresh_token!);
    if (conn.updated_at) q = q.eq("updated_at", conn.updated_at);
    const { data, error } = await q.select("id");
    if (error) throw new Error(`kick_connection: ${error.message}`);
    claimed = Boolean(data?.length);
  }
  if (!claimed) {
    // Someone else is refreshing (or just did). Wait for their new token instead of using the old refresh token.
    let latest: Connection | null = conn;
    for (let i = 0; i < refreshWait.tries; i++) {
      latest = await getConnection(sb);
      if (!latest?.access_token) return null;
      if (latest.access_token !== conn.access_token || msLeft(latest) > refreshWithinMs) return latest.access_token;
      await new Promise((r) => setTimeout(r, refreshWait.ms));
    }
    return latest?.access_token ?? null;
  }
  try {
    const t = await tokenRequest({
      grant_type: "refresh_token",
      client_id: c.KICK_CLIENT_ID,
      client_secret: c.KICK_CLIENT_SECRET,
      refresh_token: conn.refresh_token!,
    });
    await saveTokens(sb, t);
    return t.access_token;
  } catch (e) {
    // The old token still works for a bit: keep going with it and try again next time.
    if (msLeft(conn) > 30_000) {
      console.error("Kick token refresh failed, using the current token:", (e as Error).message);
      return conn.access_token;
    }
    throw e;
  }
}

// ---------- API calls ----------

export async function kickApi<T = any>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${KICK_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new KickApiError(res.status, `Kick API ${init.method || "GET"} ${path} failed (${res.status}): ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

export class KickApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function getMe(token: string): Promise<{ user_id: number; name: string }> {
  const r = await kickApi<{ data: { user_id: number; name: string }[] }>(token, "/users");
  if (!r.data?.[0]) throw new Error("Kick did not return your user");
  return r.data[0];
}

/** Sends a chat message as the app's bot into the connected channel. */
export async function sendChat(sb: SupabaseClient, c: KickCreds, content: string, replyTo?: string) {
  const token = await getAccessToken(sb, c);
  if (!token) throw new Error("Kick account not connected");
  const body: Record<string, unknown> = { type: "bot", content: content.slice(0, 500) };
  if (replyTo) body.reply_to_message_id = replyTo;
  const init = { method: "POST", body: JSON.stringify(body) };
  try {
    return await kickApi(token, "/chat", init);
  } catch (e) {
    // Kick stopped accepting the token before its expiry time: get a new one and try once more.
    if (!(e instanceof KickApiError) || e.status !== 401) throw e;
    const fresh = await getAccessToken(sb, c, true);
    if (!fresh || fresh === token) throw e;
    return kickApi(fresh, "/chat", init);
  }
}

export async function listSubscriptions(token: string) {
  const r = await kickApi<{ data: { id: string; event: string; version: number; method: string }[] }>(
    token,
    "/events/subscriptions",
  );
  return r.data ?? [];
}

/** Makes sure Kick sends us the webhook events we need. Returns what is subscribed. */
export async function ensureSubscriptions(token: string) {
  const existing = await listSubscriptions(token);
  const have = new Set(existing.filter((s) => s.method === "webhook" || !s.method).map((s) => s.event));
  const missing = WEBHOOK_EVENTS.filter((e) => !have.has(e.name));
  // One at a time, so an event Kick refuses (e.g. a missing scope) can't block chat.
  for (const ev of missing) {
    try {
      await kickApi(token, "/events/subscriptions", {
        method: "POST",
        body: JSON.stringify({ events: [ev], method: "webhook" }),
      });
    } catch (e) {
      if (ev.name === "chat.message.sent") throw e;
      console.error(`could not subscribe to ${ev.name}:`, (e as Error).message);
    }
  }
  return listSubscriptions(token);
}

export async function deleteSubscriptions(token: string) {
  const subs = await listSubscriptions(token);
  if (!subs.length) return;
  const q = subs.map((s) => `id=${encodeURIComponent(s.id)}`).join("&");
  await kickApi(token, `/events/subscriptions?${q}`, { method: "DELETE" });
}

// ---------- Webhook signature ----------

let cachedKey: { key: CryptoKey; at: number } | null = null;

function pemToDer(pem: string): ArrayBuffer {
  const b64 = pem.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, "").replace(/\s+/g, "");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export async function importPublicKey(pem: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "spki",
    pemToDer(pem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

async function fetchKickPublicKey(): Promise<CryptoKey> {
  const res = await fetch(`${KICK_API}/public-key`);
  const text = await res.text();
  if (!res.ok) throw new Error(`Could not fetch Kick public key (${res.status})`);
  let pem = text.trim();
  if (!pem.startsWith("-----BEGIN")) {
    const j = JSON.parse(text);
    pem = j?.data?.public_key ?? j?.public_key;
  }
  if (!pem) throw new Error("Kick public key missing in response");
  return importPublicKey(pem);
}

export async function verifySignatureWithKey(
  key: CryptoKey,
  messageId: string,
  timestamp: string,
  rawBody: string,
  signatureB64: string,
): Promise<boolean> {
  let sig: Uint8Array;
  try {
    const bin = atob(signatureB64.trim());
    sig = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) sig[i] = bin.charCodeAt(i);
  } catch {
    return false;
  }
  const data = new TextEncoder().encode(`${messageId}.${timestamp}.${rawBody}`);
  return crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, data);
}

/** Checks the webhook really came from Kick. Refetches the key once if it fails (key rotation). */
export async function verifyKickWebhook(req: Request, rawBody: string): Promise<boolean> {
  const id = req.headers.get("Kick-Event-Message-Id");
  const ts = req.headers.get("Kick-Event-Message-Timestamp");
  const sig = req.headers.get("Kick-Event-Signature");
  if (!id || !ts || !sig) return false;
  const fresh = !cachedKey || Date.now() - cachedKey.at > 6 * 60 * 60 * 1000;
  if (fresh) cachedKey = { key: await fetchKickPublicKey(), at: Date.now() };
  if (await verifySignatureWithKey(cachedKey!.key, id, ts, rawBody, sig)) return true;
  // Kick may have rotated its key. Refetch at most once a minute, so bad requests can't make us fetch it every time.
  if (!fresh && Date.now() - cachedKey!.at > 60_000) {
    cachedKey = { key: await fetchKickPublicKey(), at: Date.now() };
    return verifySignatureWithKey(cachedKey.key, id, ts, rawBody, sig);
  }
  return false;
}
