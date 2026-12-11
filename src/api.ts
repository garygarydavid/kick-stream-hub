import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "./env";
import { db, getSettings } from "./db";
import { HttpError, json } from "./http";
import {
  authorizeUrl,
  deleteSubscriptions,
  getAccessToken,
  getConnection,
  listSubscriptions,
  ensureSubscriptions,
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

const SETTING_FIELDS: Record<string, "bool" | "int" | "list"> = {
  points_enabled: "bool",
  points_per_message: "int",
  message_cooldown_seconds: "int",
  tts_cost: "int",
  bot_enabled: "bool",
  award_broadcaster: "bool",
  ignored_usernames: "list",
  command_cooldown_seconds: "int",
};

function cleanSettings(body: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, type] of Object.entries(SETTING_FIELDS)) {
    if (!(k in body)) continue;
    const v = body[k];
    if (type === "bool") out[k] = Boolean(v);
    else if (type === "int") {
      const n = Math.floor(Number(v));
      if (!Number.isFinite(n) || n < 0 || n > 1_000_000) throw new HttpError(400, `${k} must be a number from 0 to 1,000,000`);
      out[k] = n;
    } else {
      const arr = Array.isArray(v) ? v : String(v).split(/[\s,]+/);
      out[k] = [...new Set(arr.map((s: string) => String(s).replace(/^@/, "").trim().toLowerCase()).filter(Boolean))];
    }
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
        sb.from("kick_events").select("received_at").neq("event_type", "rejected").order("received_at", { ascending: false }).limit(1),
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
      return json({ settings: data });
    }

    if (path === "/api/viewers" && method === "GET") {
      const search = (url.searchParams.get("search") || "").trim();
      const limit = Math.min(200, Number(url.searchParams.get("limit")) || 50);
      const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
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
      return json({ subscriptions: await ensureSubscriptions(token) });
    }

    if (path === "/api/kick/disconnect" && method === "POST") {
      const token = await getAccessToken(sb, env).catch(() => null);
      if (token) await deleteSubscriptions(token).catch(() => {});
      await sb.from("kick_connection").delete().eq("id", 1);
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
