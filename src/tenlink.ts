import type { Env } from "./env";
import { db } from "./db";
import { authorizeUrl, exchangeCode, getMe, pkceChallenge, randomString } from "./kick";

/**
 * "Sign in with Kick" for the game TEN (ten-arena Worker), using this hub's Kick app so the
 * Kick client secret stays here and the registered redirect URI (/auth/kick/callback) is reused.
 *
 *   TEN  -> GET /auth/ten/start?ret=<TEN page>  -> Kick login (scope user:read only)
 *   Kick -> GET /auth/kick/callback (verifier marked TEN~<n>~) -> handleTenCallback -> <TEN origin>/#kick=<ticket>
 *
 * The Kick token is only used to read who logged in, then dropped (never stored).
 * Ticket: base64url(JSON {id, name, exp, n}) + "." + base64url(HMAC-SHA256(TEN_LINK_SECRET, first part)),
 * valid 5 minutes. TEN checks it with the same secret (ten-arena src/server/kickauth.js).
 */

// The state Kick sees looks exactly like the channel-connect one (32 random base64url chars).
// A TEN login is marked in the stored PKCE verifier instead: "TEN~<origin index>~<random>"
// ("~" is allowed in a verifier and never appears in randomString output).
const TEN_VERIFIER = /^TEN~(\d+)~/;
export function tenOriginIndex(verifier: string | null | undefined): number {
  const m = TEN_VERIFIER.exec(verifier || "");
  return m ? Number(m[1]) : -1;
}
/** Is this callback state a TEN login? (one lookup in oauth_states) */
export async function isTenLogin(env: Env, state: string): Promise<boolean> {
  if (!state) return false;
  const { data } = await db(env).from("oauth_states").select("code_verifier").eq("state", state).maybeSingle();
  return tenOriginIndex(data?.code_verifier) >= 0;
}
const DEFAULT_TEN_ORIGINS = "https://ten-arena.ggary.workers.dev,http://localhost:8130";
const TICKET_MS = 5 * 60_000;

/** Origins TEN may run on (env TEN_ORIGINS, comma separated). */
export function tenOrigins(env: Pick<Env, "TEN_ORIGINS">): string[] {
  return (env.TEN_ORIGINS || DEFAULT_TEN_ORIGINS)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      try {
        return new URL(s).origin;
      } catch {
        return "";
      }
    });
}

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The signed ticket TEN trades for its own session. */
export async function tenTicket(secret: string, user: { user_id: number | string; name: string }, now = Date.now()) {
  const payload = b64url(
    new TextEncoder().encode(JSON.stringify({ id: user.user_id, name: user.name, exp: now + TICKET_MS, n: randomString(12) })),
  );
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return `${payload}.${b64url(new Uint8Array(sig))}`;
}

function page(status: number, msg: string): Response {
  const esc = msg.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>Sign in with Kick</title><body style="font-family:sans-serif;background:#111;color:#eee;padding:2em"><h1>Sign in with Kick</h1><p>${esc}</p></body>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}

/** GET /auth/ten/start?ret=<url> */
export async function handleTenStart(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  let origin = "";
  try {
    origin = new URL(url.searchParams.get("ret") || "").origin;
  } catch {
    /* not a URL */
  }
  const idx = origin ? tenOrigins(env).indexOf(origin) : -1;
  if (idx < 0) return page(400, "This site is not allowed to use Sign in with Kick.");
  if (!env.KICK_CLIENT_ID || !env.KICK_CLIENT_SECRET) return page(503, "Kick login is not set up on the hub yet.");
  if (!env.TEN_LINK_SECRET) return page(503, "TEN_LINK_SECRET is not set on the hub yet.");

  // Which allowed origin to send the player back to rides in the state (no schema change).
  const state = randomString(24);
  const verifier = `TEN~${idx}~${randomString(48)}`;
  const sb = db(env);
  const { error } = await sb.from("oauth_states").insert({ state, code_verifier: verifier });
  if (error) return page(500, "Could not start the Kick login. Try again.");
  const redirect = `${url.origin}/auth/kick/callback`; // the redirect URI already registered with Kick
  // ?scopes=full asks for the same scopes as the channel connect (troubleshooting only).
  const scopes = url.searchParams.get("scopes") === "full" ? undefined : ["user:read"];
  return Response.redirect(authorizeUrl(env.KICK_CLIENT_ID, redirect, state, await pkceChallenge(verifier), scopes), 302);
}

/** /auth/kick/callback for a TEN login (its stored verifier is marked TEN~<origin index>~) */
export async function handleTenCallback(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const state = url.searchParams.get("state") || "";
  const sb = db(env);
  const { data: row } = await sb.from("oauth_states").select("*").eq("state", state).maybeSingle();
  const origin = row ? tenOrigins(env)[tenOriginIndex(row.code_verifier)] : undefined;
  if (!origin) return page(400, "Login link expired or unknown game. Start Sign in with Kick from the game again.");
  const ret = `${origin}/`;
  const fail = (msg: string) => Response.redirect(`${ret}#kick_error=${encodeURIComponent(msg)}`, 302);

  if (!env.TEN_LINK_SECRET) return page(503, "TEN_LINK_SECRET is not set on the hub yet.");
  if (url.searchParams.get("error")) return fail("KICK LOGIN CANCELLED");
  const code = url.searchParams.get("code");
  if (!code) return fail("KICK LOGIN FAILED");

  await sb.from("oauth_states").delete().eq("state", state);

  try {
    const tokens = await exchangeCode(env, code, `${url.origin}/auth/kick/callback`, row.code_verifier);
    const me = await getMe(tokens.access_token); // the token is not stored anywhere
    return Response.redirect(`${ret}#kick=${await tenTicket(env.TEN_LINK_SECRET, me)}`, 302);
  } catch (e) {
    console.error("TEN Kick login failed:", (e as Error).message);
    return fail("KICK LOGIN FAILED");
  }
}
