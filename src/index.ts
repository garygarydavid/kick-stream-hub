import type { Env } from "./env";
import { db, getSettings } from "./db";
import { runOnEvent, runTicks } from "./features/core";
import type { KickEvent } from "./features/types";
import { json } from "./http";
import { handleApi, redirectUri } from "./api";
import { handleOverlay } from "./overlay";
import { isTenLogin, handleTenCallback, handleTenStart } from "./tenlink";
import { handleTenWin } from "./tenwin";
import { recordChatMessage, respondToChat, type ChatMessageEvent } from "./chat";
import {
  deleteSubscriptions,
  ensureSubscriptions,
  exchangeCode,
  getAccessToken,
  getConnection,
  getMe,
  kickApi,
  saveTokens,
  verifyKickWebhook,
} from "./kick";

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
    if (path === "/auth/ten/start") return handleTenStart(req, env);
    if (path === "/api/ten/win") return handleTenWin(req, env); // a TEN match won by a Kick viewer (tenwin.ts)
    if (path === "/auth/kick/callback") {
      // "Sign in with Kick" for the TEN game shares this redirect URI (see tenlink.ts).
      if (await isTenLogin(env, url.searchParams.get("state") || "")) return handleTenCallback(req, env);
      return handleKickCallback(req, env);
    }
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
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    await Promise.all([
      sb.from("kick_events").delete().lt("received_at", ago(3 * 86400_000)),
      sb.from("tts_requests").delete().lt("created_at", ago(30 * 86400_000)),
      sb.from("oauth_states").delete().lt("created_at", ago(3600_000)),
    ]).catch((e) => console.error("cleanup failed:", (e as Error).message));
    // Keep the Kick token fresh and make sure chat events are still subscribed.
    try {
      // Refresh well before it expires (the next check is 15 minutes away), so chat replies
      // almost never have to refresh it themselves.
      const token = await getAccessToken(sb, env, false, 20 * 60_000);
      if (token) {
        await ensureSubscriptions(token);
        await syncLiveStatus(sb, token);
        await healChatDelivery(sb, token);
      }
    } catch (e) {
      console.error("scheduled Kick check failed:", (e as Error).message);
    }
  },
} satisfies ExportedHandler<Env>;

/** Kick's duplicate check keeps message ids 3 days; anything signed longer ago than this is a replay. */
export const MAX_WEBHOOK_AGE_MS = 2 * 86400_000;

export function isTooOld(timestamp: string | null, now = Date.now()): boolean {
  const t = timestamp ? Date.parse(timestamp) : NaN;
  return Number.isFinite(t) && now - t > MAX_WEBHOOK_AGE_MS;
}

export async function handleWebhook(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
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
    // One row, updated each time, so junk requests can't fill the table.
    await db(env)
      .from("kick_events")
      .upsert({ message_id: "rejected:last", event_type: "rejected", received_at: new Date().toISOString() })
      .then(() => {}, () => {});
    return json({ error: "bad signature" }, 401);
  }

  const eventId = req.headers.get("Kick-Event-Message-Id")!;
  if (isTooOld(req.headers.get("Kick-Event-Message-Timestamp"))) {
    console.error(`webhook ${eventId} ignored: too old (replay?)`);
    return json({ ok: true, ignored: "too old" });
  }
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "bad json" }, 400);
  }

  const isChat = type === "chat.message.sent";
  const ev = isChat ? null : toKickEvent(type, body);
  if (!isChat && !ev) return json({ ok: true });

  // Record the event (duplicate check + points) BEFORE answering Kick. If the database fails we
  // answer 500 and Kick sends it again; once it's recorded, a resend is skipped as a duplicate.
  // Only the replies and feature work run after the answer.
  const sb = db(env);
  try {
    const [conn, settings] = await Promise.all([getConnection(sb), isChat ? getSettings(sb) : null]);
    // Only count events from the connected channel.
    if (conn?.broadcaster_user_id && Number(body?.broadcaster?.user_id) !== Number(conn.broadcaster_user_id)) {
      console.log(`ignored ${type} from other channel ${body?.broadcaster?.user_id}`);
      return json({ ok: true, ignored: "other channel" });
    }
    if (isChat) {
      const rec = await recordChatMessage(sb, eventId, body as ChatMessageEvent);
      if (rec.done) {
        console.log(`chat ${body?.sender?.username}: ${rec.reason}`);
        return json({ ok: true });
      }
      ctx.waitUntil(
        respondToChat(env, sb, body as ChatMessageEvent, rec, settings!)
          .then((r) => {
            console.log(`chat ${body?.sender?.username}: ${r}`);
            return noteLastChat(sb, body, r);
          })
          .catch((e) => {
            console.error("chat handling failed:", (e as Error).message);
            return noteLastChat(sb, body, `error: ${(e as Error).message}`);
          }),
      );
    } else if (await recordKickEvent(sb, eventId, ev!)) {
      ctx.waitUntil(
        getSettings(sb)
          .then((settings) => runOnEvent(env, sb, settings, ev!))
          .catch((e) => console.error(`${type} failed:`, (e as Error).message)),
      );
    }
  } catch (e) {
    console.error(`${type} not recorded, Kick will retry:`, (e as Error).message);
    return json({ error: "temporary error, please retry" }, 500);
  }
  return json({ ok: true });
}

/** Keeps the outcome of the latest chat message in one kick_events row, for troubleshooting. */
function noteLastChat(sb: ReturnType<typeof db>, body: any, result: string) {
  const who = String(body?.sender?.username ?? "?").slice(0, 40);
  const what = String(body?.content ?? "").slice(0, 40);
  return sb
    .from("kick_events")
    .upsert({ message_id: "debug:last-chat", event_type: `${who} | ${what} | ${result}`.slice(0, 200), received_at: new Date().toISOString() })
    .then(() => {}, () => {});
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

/** Saves a follow/sub/live event once. Returns false for a duplicate. Throws (so Kick retries) on a database error. */
export async function recordKickEvent(sb: ReturnType<typeof db>, eventId: string, ev: KickEvent): Promise<boolean> {
  // Kick can resend the same event; only handle it once.
  const { error: dupErr } = await sb.from("kick_events").insert({ message_id: eventId, event_type: ev.type });
  if (dupErr) {
    if (dupErr.code === "23505") return false;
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
  return true;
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

const QUIET_MS = 20 * 60_000;
const HEAL_EVERY_MS = 60 * 60_000;

/**
 * Should the cron delete and recreate the Kick subscriptions? Only when the stream has been live a while,
 * no chat event at all arrived for 20 minutes (the bot's own messages count too), and it hasn't tried
 * in the last hour. Kick has kept listing a subscription that stopped delivering before.
 */
export function shouldResubscribe(p: {
  isLive: boolean;
  liveSince: string | null;
  lastChatAt: string | null;
  lastHealAt: string | null;
  now?: number;
}): boolean {
  const now = p.now ?? Date.now();
  const since = (t: string | null) => (t ? now - Date.parse(t) : Infinity);
  if (!p.isLive || !p.liveSince || since(p.liveSince) < QUIET_MS) return false;
  if (since(p.lastChatAt) < QUIET_MS) return false;
  return since(p.lastHealAt) >= HEAL_EVERY_MS;
}

async function healChatDelivery(sb: ReturnType<typeof db>, token: string) {
  const latest = (eventType: string) =>
    sb.from("kick_events").select("received_at").eq("event_type", eventType).order("received_at", { ascending: false }).limit(1);
  const [s, chat, heal] = await Promise.all([
    sb.from("settings").select("is_live, live_since").eq("id", 1).single(),
    latest("chat.message.sent"),
    latest("auto_resubscribe"),
  ]);
  if (s.error || chat.error || heal.error) return;
  const go = shouldResubscribe({
    isLive: Boolean(s.data?.is_live),
    liveSince: s.data?.live_since ?? null,
    lastChatAt: chat.data?.[0]?.received_at ?? null,
    lastHealAt: heal.data?.[0]?.received_at ?? null,
  });
  if (!go) return;
  console.error("live but no chat events for 20+ minutes: recreating Kick subscriptions");
  // Note the attempt first, so a failure can't make it retry every 15 minutes.
  const { error } = await sb
    .from("kick_events")
    .insert({ message_id: `auto_resubscribe:${new Date().toISOString()}`, event_type: "auto_resubscribe" });
  if (error) return;
  await deleteSubscriptions(token).catch((e) => console.error("delete subscriptions failed:", (e as Error).message));
  await ensureSubscriptions(token);
}
