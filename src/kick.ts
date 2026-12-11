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

export function authorizeUrl(clientId: string, redirectUri: string, state: string, challenge: string): string {
  const p = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: KICK_SCOPES.join(" "),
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
}

export interface Connection {
  broadcaster_user_id: number | null;
  broadcaster_name: string | null;
  access_token: string | null;
  refresh_token: string | null;
  expires_at: string | null;
  scope: string | null;
}

export async function getConnection(sb: SupabaseClient): Promise<Connection | null> {
  const { data } = await sb.from("kick_connection").select("*").eq("id", 1).maybeSingle();
  return (data as Connection) ?? null;
}

/** Returns a valid access token, refreshing it first if it is about to expire. */
export async function getAccessToken(sb: SupabaseClient, c: KickCreds, force = false): Promise<string | null> {
  const conn = await getConnection(sb);
  if (!conn?.access_token) return null;
  const exp = conn.expires_at ? Date.parse(conn.expires_at) : 0;
  if (!force && exp - Date.now() > 5 * 60 * 1000) return conn.access_token;
  if (!conn.refresh_token) return conn.access_token;
  const t = await tokenRequest({
    grant_type: "refresh_token",
    client_id: c.KICK_CLIENT_ID,
    client_secret: c.KICK_CLIENT_SECRET,
    refresh_token: conn.refresh_token,
  });
  await saveTokens(sb, t);
  return t.access_token;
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
  if (!res.ok) throw new Error(`Kick API ${init.method || "GET"} ${path} failed (${res.status}): ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : {}) as T;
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
  return kickApi(token, "/chat", { method: "POST", body: JSON.stringify(body) });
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
  if (!fresh) {
    cachedKey = { key: await fetchKickPublicKey(), at: Date.now() };
    return verifySignatureWithKey(cachedKey.key, id, ts, rawBody, sig);
  }
  return false;
}
