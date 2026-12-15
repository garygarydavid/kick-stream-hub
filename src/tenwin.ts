import type { Env } from "./env";
import { db, getSettings } from "./db";
import { sendChat } from "./kick";
import { formatPoints } from "./commands";
import { json } from "./http";

/**
 * POST /api/ten/win: the game TEN (ten-arena Worker) reports that a player signed in with Kick
 * won a match against at least one other real player (TEN src/server/hubwin.js).
 *
 *   body:  JSON {kickId, name, matchId, mode, map, kills, at}
 *   X-Ten-Ts:  ms timestamp, within 5 minutes of now
 *   X-Ten-Sig: hex HMAC-SHA256(TEN_LINK_SECRET, ts + "." + raw body)
 *
 * Pays settings.ten_win_points (default 500) through adjust_points (ledger reason "TEN win"),
 * at most once per matchId and at most MAX_WINS_PER_HOUR paid wins per viewer per hour
 * (supabase/migrations/016_ten_wins.sql), then the bot congratulates them in chat.
 */

export const TEN_SKEW_MS = 5 * 60_000;
export const MAX_WINS_PER_HOUR = 20;
const MAX_BODY = 2048;

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function tenSig(secret: string, ts: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${body}`)));
}

/** Constant-time compare of two strings (time depends only on the expected length). */
export function safeEqual(given: string, expected: string): boolean {
  let diff = given.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ (given.charCodeAt(i) | 0);
  return diff === 0;
}

function mapName(id: string): string {
  const clean = id.replace(/[^a-z0-9_-]/gi, "").slice(0, 30);
  return clean.replace(/[_-]+/g, " ").toUpperCase() || "THE ARENA";
}

export function winMessage(username: string, map: string, mode: string, points: number): string {
  const m = mode === "overdrive" ? "OVERDRIVE" : "CLASSIC";
  const pts = points > 0 ? ` +${formatPoints(points)} points` : "";
  return `🏆 @${username} just won a TEN match on ${mapName(map)} (${m})!${pts}`;
}

interface WinBody {
  kickId: number;
  name: string;
  matchId: string;
  mode: string;
  map: string;
}

function parseWin(raw: string): WinBody | null {
  let b: any;
  try {
    b = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!b || typeof b !== "object") return null;
  const id = Number(b.kickId);
  const name = typeof b.name === "string" ? b.name.replace(/^@/, "").replace(/[^\w.-]/g, "").slice(0, 40) : "";
  const matchId = typeof b.matchId === "string" ? b.matchId : "";
  if (!Number.isSafeInteger(id) || id <= 0 || !name || !/^[\w:.-]{1,100}$/.test(matchId)) return null;
  return {
    kickId: id,
    name,
    matchId,
    mode: b.mode === "overdrive" ? "overdrive" : "classic",
    map: typeof b.map === "string" ? b.map.slice(0, 40) : "",
  };
}

export async function handleTenWin(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ error: "method" }, 405);
  if (!env.TEN_LINK_SECRET) return json({ error: "TEN_LINK_SECRET is not set on the hub" }, 503);
  if (Number(req.headers.get("Content-Length") || 0) > MAX_BODY) return json({ error: "too large" }, 413);
  const raw = await req.text();
  if (raw.length > MAX_BODY) return json({ error: "too large" }, 413);

  const ts = req.headers.get("X-Ten-Ts") || "";
  const sig = (req.headers.get("X-Ten-Sig") || "").toLowerCase();
  if (!/^\d{1,16}$/.test(ts) || !safeEqual(sig, await tenSig(env.TEN_LINK_SECRET, ts, raw))) {
    return json({ error: "bad signature" }, 401);
  }
  if (Math.abs(Date.now() - Number(ts)) > TEN_SKEW_MS) return json({ error: "stale" }, 401);

  const win = parseWin(raw);
  if (!win) return json({ error: "bad body" }, 400);

  const sb = db(env);
  const { data, error } = await sb.rpc("ten_win_award", {
    p_match_id: win.matchId,
    p_user_id: win.kickId,
    p_username: win.name,
    p_max_per_hour: MAX_WINS_PER_HOUR,
  });
  if (error) {
    console.error("ten_win_award failed:", error.message);
    return json({ error: "database" }, 500); // TEN retries once with the same matchId
  }
  if (data?.duplicate) return json({ ok: true, awarded: false, duplicate: true });

  const awarded = Boolean(data?.awarded);
  const reason: string | null = data?.reason ?? null;
  console.log(`TEN win ${win.matchId}: ${win.name} (${win.kickId}) awarded=${awarded}${reason ? ` (${reason})` : ""}`);

  // Chat: only when the bot is on; never for blocked / ignored accounts or someone past the hourly cap.
  let posted = false;
  if (awarded || reason === "points_disabled" || reason === "zero") {
    try {
      const settings = await getSettings(sb);
      if (settings.bot_enabled) {
        await sendChat(sb, env, winMessage(data?.username || win.name, win.map, win.mode, awarded ? Number(data?.points) || 0 : 0));
        posted = true;
      }
    } catch (e) {
      console.error("TEN win chat failed:", (e as Error).message);
    }
  }
  return json({ ok: true, awarded, reason, points: awarded ? Number(data?.points) || 0 : 0, posted });
}
