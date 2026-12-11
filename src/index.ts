import type { Env } from "./env";
import { db, getSettings } from "./db";
import { runOnEvent, runTicks } from "./features/core";
import type { KickEvent } from "./features/types";
import { json } from "./http";
import { handleApi, redirectUri } from "./api";
import { handleOverlay } from "./overlay";
import { handleChatMessage, type ChatMessageEvent } from "./chat";
import { ensureSubscriptions, exchangeCode, getAccessToken, getConnection, getMe, kickApi, saveTokens, verifyKickWebhook } from "./kick";

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/config.js") {
      // Public values the dashboard needs to log in. The secret key is never sent.
      const cfg = { supabaseUrl: env.SUPABASE_URL, supabaseKey: env.SUPABASE_PUBLISHABLE_KEY };
      return new Response(`window.HUB_CONFIG = ${JSON.stringify(cfg)};`, {
        headers: { "Content-Type": "application/javascript", "Cache-Control": "no-store" },
      });
    }

    if (path === "/webhooks/kick" && req.method === "POST") return handleWebhook(req, env, ctx);
    if (path === "/auth/kick/callback") return handleKickCallback(req, env);
    if (path.startsWith("/api/overlay/")) {
      try {
        return await handleOverlay(req, env, path);
      } catch (e) {
        console.error(e);
        return json({ error: (e as Error).message }, 500);
      }
    }
    if (path.startsWith("/api/")) return handleApi(req, env, path);

    return env.ASSETS.fetch(req);
  },

  async scheduled(event: ScheduledController, env: Env, _ctx: ExecutionContext) {
    const sb = db(env);
    // Every minute: let polls/predictions/giveaways/games close anything whose timer ran out.
    try {
      await runTicks(env, sb, await getSettings(sb));
    } catch (e) {
      console.error("feature ticks failed:", (e as Error).message);
    }
    // The rest only every 15 minutes.
    if (new Date(event.scheduledTime).getUTCMinutes() % 15 !== 0) return;
    // Clean up old duplicate-check rows and stale login attempts.
    await sb.from("kick_events").delete().lt("received_at", new Date(Date.now() - 3 * 86400_000).toISOString());
    await sb.from("tts_requests").delete().lt("created_at", new Date(Date.now() - 30 * 86400_000).toISOString());
    await sb.from("oauth_states").delete().lt("created_at", new Date(Date.now() - 3600_000).toISOString());
    // Keep the Kick token fresh and make sure chat events are still subscribed.
    try {
      const token = await getAccessToken(sb, env);
      if (token) {
        await ensureSubscriptions(token);
        await syncLiveStatus(sb, token);
      }
    } catch (e) {
      console.error("scheduled Kick check failed:", (e as Error).message);
    }
  },
} satisfies ExportedHandler<Env>;

async function handleWebhook(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const raw = await req.text();
  const type = req.headers.get("Kick-Event-Type");
  console.log(`webhook received: ${type}`);
  let ok = false;
  try {
    ok = await verifyKickWebhook(req, raw);
  } catch (e) {
    console.error("signature check error:", (e as Error).message);
    return json({ error: "could not verify" }, 500); // Kick will retry
  }
  if (!ok) {
    console.error("webhook rejected: signature did not match");
    // Record it so the dashboard can show that something arrived but failed the check.
    const id = req.headers.get("Kick-Event-Message-Id") || crypto.randomUUID();
    await db(env).from("kick_events").upsert({ message_id: `rejected:${id}`, event_type: "rejected" }).then(() => {}, () => {});
    return json({ error: "bad signature" }, 401);
  }

  const eventId = req.headers.get("Kick-Event-Message-Id")!;
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "bad json" }, 400);
  }

  if (type === "chat.message.sent") {
    const sb = db(env);
    const conn = await getConnection(sb);
    // Only count chat from the connected channel.
    if (conn?.broadcaster_user_id && Number(body?.broadcaster?.user_id) !== Number(conn.broadcaster_user_id)) {
      console.log(`ignored chat from other channel ${body?.broadcaster?.user_id}`);
      return json({ ok: true, ignored: "other channel" });
    }
    // Answer Kick fast; finish the work in the background.
    ctx.waitUntil(
      handleChatMessage(env, sb, eventId, body as ChatMessageEvent)
        .then((r) => console.log(`chat ${body?.sender?.username}: ${r}`))
        .catch((e) => console.error("chat handling failed:", (e as Error).message)),
    );
  }
  const ev = toKickEvent(type, body);
  if (ev) {
    const sb = db(env);
    const conn = await getConnection(sb);
    if (conn?.broadcaster_user_id && Number(body?.broadcaster?.user_id) !== Number(conn.broadcaster_user_id)) {
      return json({ ok: true, ignored: "other channel" });
    }
    ctx.waitUntil(handleKickEvent(env, eventId, ev).catch((e) => console.error(`${type} failed:`, (e as Error).message)));
  }
  return json({ ok: true });
}

/** Turns a Kick webhook into the simple event shape features use. */
export function toKickEvent(type: string | null, body: any): KickEvent | null {
  const who = (u: any) => ({ userId: u?.user_id ?? null, username: u?.username ?? null });
  switch (type) {
    case "channel.followed":
      return { type: "follow", ...who(body?.follower), amount: 1, raw: body };
    case "channel.subscription.new":
      return { type: "sub", ...who(body?.subscriber), amount: Number(body?.duration) || 1, raw: body };
    case "channel.subscription.renewal":
      return { type: "resub", ...who(body?.subscriber), amount: Number(body?.duration) || 1, raw: body };
    case "channel.subscription.gifts":
      return {
        type: "gift_subs",
        ...(body?.gifter?.is_anonymous ? { userId: null, username: null } : who(body?.gifter)),
        amount: Array.isArray(body?.giftees) ? body.giftees.length || 1 : 1,
        raw: body,
      };
    case "kicks.gifted":
      return { type: "kicks", ...who(body?.sender), amount: Number(body?.gift?.amount) || 0, raw: body };
    case "livestream.status.updated":
      return { type: body?.is_live ? "live" : "offline", userId: null, username: null, amount: 1, raw: body };
    default:
      return null;
  }
}

async function handleKickEvent(env: Env, eventId: string, ev: KickEvent) {
  const sb = db(env);
  // Kick can resend the same event; only handle it once.
  const { error: dupErr } = await sb.from("kick_events").insert({ message_id: eventId, event_type: ev.type });
  if (dupErr) {
    if (dupErr.code === "23505") return;
    throw new Error(dupErr.message);
  }
  const { error } =
    ev.type === "live" || ev.type === "offline"
      ? await sb
          .from("settings")
          .update({ is_live: ev.type === "live", live_since: ev.type === "live" ? new Date().toISOString() : null })
          .eq("id", 1)
      : await sb.from("kick_activity").insert({
          event_type: ev.type,
          kick_user_id: ev.userId,
          username: ev.username,
          amount: ev.amount,
        });
  if (error) {
    // Let Kick's retry try again.
    await sb.from("kick_events").delete().eq("message_id", eventId);
    throw new Error(error.message);
  }
  console.log(`event ${ev.type} ${ev.username ?? ""} x${ev.amount}`);
  await runOnEvent(env, sb, await getSettings(sb), ev);
}

/** Reads whether the channel is live right now (in case a live/offline webhook was missed). */
async function syncLiveStatus(sb: ReturnType<typeof db>, token: string) {
  const r = await kickApi<{ data: { stream?: { is_live?: boolean; start_time?: string } }[] }>(token, "/channels");
  const stream = r.data?.[0]?.stream;
  if (!stream) return;
  const live = Boolean(stream.is_live);
  const { data: cur } = await sb.from("settings").select("is_live").eq("id", 1).single();
  if (cur && cur.is_live === live) return;
  await sb
    .from("settings")
    .update({ is_live: live, live_since: live ? stream.start_time || new Date().toISOString() : null })
    .eq("id", 1);
}

async function handleKickCallback(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const back = (msg: string) => Response.redirect(`${url.origin}/dashboard/?kick=${encodeURIComponent(msg)}`, 302);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (url.searchParams.get("error")) return back(`Kick said: ${url.searchParams.get("error")}`);
  if (!code || !state) return back("Missing code from Kick");

  const sb = db(env);
  const { data: row } = await sb.from("oauth_states").select("*").eq("state", state).maybeSingle();
  if (!row) return back("That login link expired. Try Connect again.");
  await sb.from("oauth_states").delete().eq("state", state);

  try {
    const tokens = await exchangeCode(env, code, redirectUri(req), row.code_verifier);
    const me = await getMe(tokens.access_token);
    await saveTokens(sb, tokens, { broadcaster_user_id: me.user_id, broadcaster_name: me.name });
    await ensureSubscriptions(tokens.access_token);
    await syncLiveStatus(sb, tokens.access_token).catch(() => {});
    return back("connected");
  } catch (e) {
    console.error(e);
    return back((e as Error).message.slice(0, 200));
  }
}
