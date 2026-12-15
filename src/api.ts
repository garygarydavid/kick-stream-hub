import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "./env";
import { db, getSettings } from "./db";
import { BUILTIN_COMMANDS } from "./commands";
import { cleanTtsText, notifyOverlay } from "./tts";
import { allOverlayStates, featureCommandNames, handleFeatureApi, runTicks } from "./features/core";
import { HttpError, json } from "./http";
import {
  authorizeUrl,
  deleteSubscriptions,
  getAccessToken,
  getConnection,
  listSubscriptions,
  ensureSubscriptions,
  forgetToken,
  pkceChallenge,
  randomString,
  sendChat,
} from "./kick";

/** Only the streamer (ADMIN_EMAIL) can use the dashboard API. */
async function requireAdmin(req: Request, env: Env, sb: SupabaseClient) {
  const auth = req.headers.get("Authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token) throw new HttpError(401, "Please log in");
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, "Please log in again");
  const email = (data.user.email || "").toLowerCase();
  if (!env.ADMIN_EMAIL || email !== env.ADMIN_EMAIL.toLowerCase().trim()) {
    throw new HttpError(403, "This account is not allowed to use the dashboard");
  }
  return data.user;
}

export function redirectUri(req: Request): string {
  return `${new URL(req.url).origin}/auth/kick/callback`;
}

const SETTING_FIELDS: Record<string, "bool" | "int" | "list" | "text"> = {
  points_enabled: "bool",
  points_per_message: "int",
  message_cooldown_seconds: "int",
  tts_cost: "int",
  bot_enabled: "bool",
  award_broadcaster: "bool",
  ignored_usernames: "list",
  command_cooldown_seconds: "int",
  tts_enabled: "bool",
  tts_paused: "bool",
  tts_max_chars: "int",
  tts_user_cooldown_seconds: "int",
  tts_daily_cap: "int",
  tts_max_queue: "int",
  tts_blocked_words: "list",
  tts_volume: "int",
  fish_model: "text",
  ten_win_points: "int", // 016_ten_wins.sql: points per TEN win
};

export function cleanSettings(body: any): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Send the settings as an object");
  const out: Record<string, unknown> = {};
  for (const [k, type] of Object.entries(SETTING_FIELDS)) {
    if (!(k in body)) continue;
    const v = body[k];
    if (type === "bool") out[k] = Boolean(v);
    else if (type === "text") out[k] = String(v ?? "").trim().slice(0, 100);
    else if (type === "int") {
      const n = Math.floor(Number(v));
      if (!Number.isFinite(n) || n < 0 || n > 1_000_000) throw new HttpError(400, `${k} must be a number from 0 to 1,000,000`);
      out[k] = n;
    } else {
      const arr = Array.isArray(v) ? v : String(v).split(/[\s,]+/);
      out[k] = [...new Set(arr.map((s: string) => String(s).replace(/^@/, "").trim().toLowerCase()).filter(Boolean))];
    }
  }
  if ("tts_volume" in out && Number(out.tts_volume) > 100) throw new HttpError(400, "Volume goes from 0 to 100");
  if ("tts_max_chars" in out && (Number(out.tts_max_chars) < 1 || Number(out.tts_max_chars) > 1000)) {
    throw new HttpError(400, "TTS character limit must be 1 to 1000");
  }
  if ("tts_max_queue" in out && Number(out.tts_max_queue) < 1) throw new HttpError(400, "Queue size must be at least 1");
  return out;
}

function cleanVoice(body: any, partial: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!partial || "name" in body) {
    const name = String(body.name || "").trim().slice(0, 40);
    if (!name) throw new HttpError(400, "Give the voice a name");
    out.name = name;
  }
  if (!partial || "command" in body) {
    const command = String(body.command || "").trim().replace(/^!/, "").toLowerCase();
    if (!/^[a-z0-9_]{1,25}$/.test(command)) throw new HttpError(400, "Command can only use letters, numbers and _ (no spaces)");
    if (BUILTIN_COMMANDS.includes(command) || featureCommandNames().includes(command)) {
      throw new HttpError(400, `!${command} is already used by another command`);
    }
    out.command = command;
  }
  if (!partial || "fish_voice_id" in body) {
    const id = String(body.fish_voice_id || "").trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) throw new HttpError(400, "Paste the Fish Audio voice ID (letters and numbers)");
    out.fish_voice_id = id;
  }
  if ("enabled" in body) out.enabled = Boolean(body.enabled);
  if ("cost" in body) {
    if (body.cost === "" || body.cost === null || body.cost === undefined) out.cost = null;
    else {
      const n = Math.floor(Number(body.cost));
      if (!Number.isFinite(n) || n < 0) throw new HttpError(400, "Cost must be 0 or more (or empty for the normal price)");
      out.cost = n;
    }
  }
  if ("speed" in body) {
    const sp = Number(body.speed);
    if (!(sp >= 0.5 && sp <= 2)) throw new HttpError(400, "Speed must be between 0.5 and 2");
    out.speed = sp;
  }
  return out;
}

export async function handleApi(req: Request, env: Env, path: string): Promise<Response> {
  const sb = db(env);
  try {
    await requireAdmin(req, env, sb);
    const method = req.method;
    const url = new URL(req.url);

    if (path === "/api/status" && method === "GET") {
      const [settings, conn, count, top, lastEvent, lastRejected] = await Promise.all([
        getSettings(sb),
        getConnection(sb),
        sb.from("viewers").select("*", { count: "exact", head: true }),
        sb.from("viewers").select("points").order("points", { ascending: false }).limit(1),
        sb.from("kick_events").select("received_at").eq("event_type", "chat.message.sent").order("received_at", { ascending: false }).limit(1),
        sb.from("kick_events").select("received_at").eq("event_type", "rejected").order("received_at", { ascending: false }).limit(1),
      ]);
      let subscriptions: unknown[] | null = null;
      let kickError: string | null = null;
      if (conn?.access_token) {
        try {
          const token = await getAccessToken(sb, env);
          if (token) subscriptions = await listSubscriptions(token);
        } catch (e) {
          kickError = (e as Error).message;
        }
      }
      return json({
        settings,
        kick: {
          connected: Boolean(conn?.access_token),
          broadcaster_name: conn?.broadcaster_name ?? null,
          broadcaster_user_id: conn?.broadcaster_user_id ?? null,
          scope: conn?.scope ?? null,
          subscriptions,
          error: kickError,
          webhook_url: `${url.origin}/webhooks/kick`,
          last_event_at: lastEvent.data?.[0]?.received_at ?? null,
          last_rejected_at: lastRejected.data?.[0]?.received_at ?? null,
          redirect_uri: redirectUri(req),
        },
        stats: { viewers: count.count ?? 0, top_points: top.data?.[0]?.points ?? 0 },
      });
    }

    if (path === "/api/settings" && method === "PUT") {
      const update = cleanSettings(await req.json());
      const { data, error } = await sb
        .from("settings")
        .update({ ...update, updated_at: new Date().toISOString() })
        .eq("id", 1)
        .select()
        .single();
      if (error) throw new HttpError(400, error.message);
      await notifyOverlay(env, data.overlay_key, "settings", { volume: data.tts_volume, paused: data.tts_paused });
      if (data.tts_paused === false) await notifyOverlay(env, data.overlay_key, "queue");
      return json({ settings: data });
    }

    if (path === "/api/viewers" && method === "GET") {
      const search = (url.searchParams.get("search") || "").trim();
      const limit = Math.max(1, Math.min(200, Math.floor(Number(url.searchParams.get("limit"))) || 50));
      const offset = Math.max(0, Math.floor(Number(url.searchParams.get("offset"))) || 0);
      const sort = url.searchParams.get("sort") === "recent" ? "last_message_at" : "points";
      let q = sb
        .from("viewers")
        .select("kick_user_id, username, points, lifetime_points, message_count, is_blocked, last_message_at", {
          count: "exact",
        })
        .order(sort, { ascending: false, nullsFirst: false })
        .range(offset, offset + limit - 1);
      if (search) q = q.ilike("username", `%${search.replace(/[%_\\]/g, "\\$&")}%`);
      const { data, error, count } = await q;
      if (error) throw new HttpError(400, error.message);
      return json({ viewers: data, total: count });
    }

    let m = path.match(/^\/api\/viewers\/(\d+)\/adjust$/);
    if (m && method === "POST") {
      const body: any = await req.json();
      const delta = Math.trunc(Number(body.delta));
      if (!Number.isFinite(delta) || delta === 0) throw new HttpError(400, "Enter a number of points");
      const reason = String(body.reason || "Dashboard adjustment").slice(0, 200);
      const { data, error } = await sb.rpc("adjust_points", {
        p_user_id: Number(m[1]),
        p_delta: delta,
        p_reason: reason,
        p_require_funds: false,
      });
      if (error) throw new HttpError(400, error.message);
      if (data === null) throw new HttpError(404, "Viewer not found");
      return json({ points: data });
    }

    m = path.match(/^\/api\/viewers\/(\d+)$/);
    if (m && method === "PATCH") {
      const body: any = await req.json();
      const { error } = await sb
        .from("viewers")
        .update({ is_blocked: Boolean(body.is_blocked) })
        .eq("kick_user_id", Number(m[1]));
      if (error) throw new HttpError(400, error.message);
      return json({ ok: true });
    }

    if (path === "/api/ledger" && method === "GET") {
      const { data, error } = await sb
        .from("points_ledger")
        .select("id, delta, balance_after, reason, created_at, viewers(username)")
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw new HttpError(400, error.message);
      return json({ entries: data });
    }

    // ---------- Stage 3 features ----------
    if (path.startsWith("/api/f/")) {
      return await handleFeatureApi(req, env, sb, await getSettings(sb), path);
    }

    /** Everything happening right now, for the dashboard home. */
    if (path === "/api/live" && method === "GET") {
      const settings = await getSettings(sb);
      const [features, queue] = await Promise.all([
        allOverlayStates(env, sb, settings),
        sb.from("tts_requests").select("id, username, voice_name, text, status").in("status", ["queued", "playing"]).order("id"),
      ]);
      return json({
        features,
        tts: {
          enabled: settings.tts_enabled,
          paused: settings.tts_paused,
          playing: (queue.data ?? []).find((q) => q.status === "playing") ?? null,
          waiting: (queue.data ?? []).filter((q) => q.status === "queued").length,
        },
      });
    }

    if (path === "/api/tick" && method === "POST") {
      await runTicks(env, sb, await getSettings(sb));
      return json({ ok: true });
    }

    // ---------- TTS ----------
    if (path === "/api/tts" && method === "GET") {
      const settings = await getSettings(sb);
      const [voices, queue, history] = await Promise.all([
        sb.from("tts_voices").select("*").order("name"),
        sb.from("tts_requests").select("*").in("status", ["queued", "playing"]).order("id"),
        sb.from("tts_requests").select("*").not("status", "in", "(queued,playing)").order("id", { ascending: false }).limit(30),
      ]);
      return json({
        voices: voices.data ?? [],
        queue: queue.data ?? [],
        history: history.data ?? [],
        overlay_url: `${url.origin}/overlay/?key=${settings.overlay_key}`,
        fish_key_set: Boolean(env.FISH_API_KEY),
      });
    }

    if (path === "/api/tts/voices" && method === "POST") {
      const voice = cleanVoice(await req.json(), false);
      const { data, error } = await sb.from("tts_voices").insert(voice).select().single();
      if (error) throw new HttpError(400, error.code === "23505" ? "Another voice already uses that command" : error.message);
      return json({ voice: data });
    }

    m = path.match(/^\/api\/tts\/voices\/(\d+)$/);
    if (m && method === "PATCH") {
      const update = cleanVoice(await req.json(), true);
      const { data, error } = await sb.from("tts_voices").update(update).eq("id", Number(m[1])).select().single();
      if (error) throw new HttpError(400, error.code === "23505" ? "Another voice already uses that command" : error.message);
      return json({ voice: data });
    }
    if (m && method === "DELETE") {
      const { error } = await sb.from("tts_voices").delete().eq("id", Number(m[1]));
      if (error) throw new HttpError(400, error.message);
      return json({ ok: true });
    }

    if (path === "/api/tts/test" && method === "POST") {
      const body: any = await req.json();
      const settings = await getSettings(sb);
      const { data: voice } = await sb.from("tts_voices").select("*").eq("id", Number(body.voice_id)).maybeSingle();
      if (!voice) throw new HttpError(404, "Voice not found");
      const text = cleanTtsText(String(body.text || `Hi chat, this is ${voice.name}.`), settings.tts_max_chars);
      const { error } = await sb.from("tts_requests").insert({
        kick_user_id: null,
        username: "Dashboard test",
        voice_id: voice.id,
        voice_name: voice.name,
        fish_voice_id: voice.fish_voice_id,
        speed: voice.speed,
        text,
        cost: 0,
      });
      if (error) throw new HttpError(400, error.message);
      await notifyOverlay(env, settings.overlay_key, "queue");
      return json({ ok: true });
    }

    if (path === "/api/tts/skip" && method === "POST") {
      const body: any = await req.json().catch(() => ({}));
      const settings = await getSettings(sb);
      let q = sb
        .from("tts_requests")
        .update({ status: "skipped", finished_at: new Date().toISOString() })
        .in("status", ["queued", "playing"]);
      q = body.id ? q.eq("id", Number(body.id)) : q.eq("status", "playing");
      const { data, error } = await q.select("id");
      if (error) throw new HttpError(400, error.message);
      if (body.refund) for (const r of data ?? []) await sb.rpc("refund_tts", { p_request_id: r.id, p_reason: "TTS skipped, refunded" });
      await notifyOverlay(env, settings.overlay_key, "skip", { ids: (data ?? []).map((r) => r.id) });
      await notifyOverlay(env, settings.overlay_key, "queue");
      return json({ skipped: data?.length ?? 0 });
    }

    if (path === "/api/tts/clear" && method === "POST") {
      const body: any = await req.json().catch(() => ({}));
      const settings = await getSettings(sb);
      const { data, error } = await sb
        .from("tts_requests")
        .update({ status: "skipped", finished_at: new Date().toISOString(), error: "queue cleared" })
        .in("status", ["queued", "playing"])
        .select("id");
      if (error) throw new HttpError(400, error.message);
      if (body.refund) for (const r of data ?? []) await sb.rpc("refund_tts", { p_request_id: r.id, p_reason: "TTS queue cleared, refunded" });
      await notifyOverlay(env, settings.overlay_key, "skip", { ids: (data ?? []).map((r) => r.id) });
      return json({ cleared: data?.length ?? 0 });
    }

    if (path === "/api/overlay-key/regenerate" && method === "POST") {
      const key = randomString(18).replace(/[^A-Za-z0-9]/g, "x");
      const old = await getSettings(sb);
      const { error } = await sb.from("settings").update({ overlay_key: key }).eq("id", 1);
      if (error) throw new HttpError(500, error.message);
      await notifyOverlay(env, old.overlay_key, "settings", { reload: true });
      return json({ overlay_url: `${url.origin}/overlay/?key=${key}` });
    }

    if (path === "/api/kick/connect" && method === "POST") {
      if (!env.KICK_CLIENT_ID || !env.KICK_CLIENT_SECRET) {
        throw new HttpError(400, "KICK_CLIENT_ID and KICK_CLIENT_SECRET are not set in Cloudflare yet");
      }
      const state = randomString(24);
      const verifier = randomString(48);
      await sb.from("oauth_states").delete().lt("created_at", new Date(Date.now() - 15 * 60 * 1000).toISOString());
      const { error } = await sb.from("oauth_states").insert({ state, code_verifier: verifier });
      if (error) throw new HttpError(500, error.message);
      return json({ url: authorizeUrl(env.KICK_CLIENT_ID, redirectUri(req), state, await pkceChallenge(verifier)) });
    }

    if (path === "/api/kick/resubscribe" && method === "POST") {
      const token = await getAccessToken(sb, env, true);
      if (!token) throw new HttpError(400, "Connect your Kick account first");
      // Start fresh: Kick can keep listing a subscription that no longer delivers,
      // so drop them all and sign up again.
      await deleteSubscriptions(token).catch((e) => console.error("delete subscriptions failed:", (e as Error).message));
      return json({ subscriptions: await ensureSubscriptions(token) });
    }

    if (path === "/api/kick/disconnect" && method === "POST") {
      const token = await getAccessToken(sb, env).catch(() => null);
      if (token) await deleteSubscriptions(token).catch(() => {});
      const { error } = await sb.from("kick_connection").delete().eq("id", 1);
      forgetToken();
      if (error) throw new HttpError(500, error.message);
      return json({ ok: true });
    }

    if (path === "/api/kick/test-message" && method === "POST") {
      const body: any = await req.json();
      const content = String(body.content || "").trim();
      if (!content) throw new HttpError(400, "Type a message");
      await sendChat(sb, env, content);
      return json({ ok: true });
    }

    throw new HttpError(404, "Not found");
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: (e as Error).message || "Something went wrong" }, 500);
  }
}
