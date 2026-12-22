import type { Env } from "./env";
import { db, getSettings } from "./db";
import { json } from "./http";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getConnection, sendChat } from "./kick";
import { fromLiveChat, noteLastChat, recordChatMessage, respondToChat } from "./chat";
import { isClientId, liveChatToken, openLiveChat } from "./livechat";
import { claimNext, fishSpeak, type TtsRequest } from "./tts";
import { allOverlayStates, runTicks } from "./features/core";

/** Routes used by the OBS overlay. They are protected by the secret key in the overlay link. */
export async function handleOverlay(req: Request, env: Env, path: string, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const key = url.searchParams.get("key") || "";
  const sb = db(env);
  const settings = await getSettings(sb);
  if (!key || key !== settings.overlay_key) return json({ error: "bad overlay key" }, 403);

  if (path === "/api/overlay/config") {
    return json({
      supabaseUrl: env.SUPABASE_URL,
      supabaseKey: env.SUPABASE_PUBLISHABLE_KEY,
      channel: `overlay-${settings.overlay_key}`,
      volume: settings.tts_volume,
      paused: settings.tts_paused,
      chatroomId: env.KICK_CHATROOM_ID || null,
    });
  }

  // The overlay's connection to Kick's live chat: a guest token, the socket itself, and how it is going.
  if (path.startsWith("/api/overlay/live-chat/")) {
    if (!env.KICK_CHATROOM_ID) return json({ error: "live chat is off" }, 404);
    if (path.endsWith("/status") && req.method === "POST") {
      const body: any = await req.json().catch(() => ({}));
      await noteLiveChat(sb, String(body.status ?? ""));
      return json({ ok: true });
    }
    const client = url.searchParams.get("client") || "";
    if (!isClientId(client)) return json({ error: "bad client id" }, 400);
    try {
      if (path.endsWith("/token") && req.method === "POST") return json({ token: await liveChatToken(client) });
      if (path.endsWith("/socket") && req.headers.get("Upgrade")?.toLowerCase() === "websocket") return await openLiveChat(client);
    } catch (e) {
      const msg = (e as Error).message;
      console.error("live chat:", msg);
      await noteLiveChat(sb, msg);
      return json({ error: msg }, 502);
    }
  }

  /**
   * A chat message the overlay read from Kick's live chat. Kick's webhooks can run many minutes late;
   * whichever copy arrives first is handled, the other one is a duplicate.
   */
  if (path === "/api/overlay/chat" && req.method === "POST") {
    if (!env.KICK_CHATROOM_ID) return json({ error: "live chat is off" }, 404);
    const raw: any = await req.json().catch(() => null);
    if (String(raw?.chatroom_id) !== env.KICK_CHATROOM_ID) return json({ ok: true, ignored: "other channel" });
    const conn = await getConnection(sb);
    if (!conn?.broadcaster_user_id) return json({ ok: true, ignored: "Kick not connected" });
    const ev = fromLiveChat(raw, Number(conn.broadcaster_user_id));
    if (!ev) return json({ error: "bad message" }, 400);
    const rec = await recordChatMessage(sb, ev.message_id, ev);
    if (rec.done) return json({ ok: true, ignored: rec.reason });
    ctx.waitUntil(
      respondToChat(env, sb, ev, rec, settings).then(
        (r) => noteLastChat(sb, ev, `live: ${r}`),
        (e) => {
          console.error("live chat handling failed:", (e as Error).message);
          return noteLastChat(sb, ev, `live error: ${(e as Error).message}`);
        },
      ),
    );
    return json({ ok: true });
  }

  /** Current state of every stage 3 widget (polls, predictions...). */
  if (path === "/api/overlay/state") {
    return json({ features: await allOverlayStates(env, sb, settings) });
  }

  /** The overlay calls this when a countdown reaches zero, so results show right away. */
  if (path === "/api/overlay/tick" && req.method === "POST") {
    await runTicks(env, sb, settings);
    return json({ ok: true });
  }

  if (path === "/api/overlay/next" && req.method === "POST") {
    const item = await claimNext(sb, settings);
    if (!item) return json({ item: null, volume: settings.tts_volume, paused: settings.tts_paused });
    return json({
      item: { id: item.id, username: item.username, voice: item.voice_name, text: item.text },
      volume: settings.tts_volume,
    });
  }

  let m = path.match(/^\/api\/overlay\/audio\/(\d+)$/);
  if (m && req.method === "GET") {
    const { data } = await sb.from("tts_requests").select("*").eq("id", Number(m[1])).maybeSingle();
    const item = data as TtsRequest | null;
    if (!item || item.status !== "playing") return json({ error: "not playing" }, 404);
    try {
      const fish = await fishSpeak(env, settings, item);
      return new Response(fish.body, {
        headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" },
      });
    } catch (e) {
      const msg = (e as Error).message;
      console.error(`TTS ${item.id} failed:`, msg);
      await failAndRefund(env, item, msg, sb);
      return json({ error: msg }, 502);
    }
  }

  // The browser blocked sound (no click yet). Put the message back in line, no refund needed.
  if (path === "/api/overlay/requeue" && req.method === "POST") {
    const body: any = await req.json().catch(() => ({}));
    await sb
      .from("tts_requests")
      .update({ status: "queued", started_at: null })
      .eq("id", Number(body.id))
      .eq("status", "playing");
    return json({ ok: true });
  }

  if (path === "/api/overlay/done" && req.method === "POST") {
    const body: any = await req.json().catch(() => ({}));
    const id = Number(body.id);
    if (!id) return json({ error: "missing id" }, 400);
    if (body.status === "failed") {
      const { data } = await sb.from("tts_requests").select("*").eq("id", id).maybeSingle();
      if (data && data.status === "playing") await failAndRefund(env, data as TtsRequest, String(body.error || "playback failed"), sb);
    } else {
      await sb
        .from("tts_requests")
        .update({ status: "done", finished_at: new Date().toISOString() })
        .eq("id", id)
        .eq("status", "playing");
    }
    return json({ ok: true });
  }

  return json({ error: "Not found" }, 404);
}

/** Keeps the state of the overlay's live chat connection in one kick_events row, for troubleshooting. */
async function noteLiveChat(sb: SupabaseClient, status: string) {
  await sb
    .from("kick_events")
    .upsert({ message_id: "debug:live-chat", event_type: status.slice(0, 200), received_at: new Date().toISOString() })
    .then(() => {}, () => {});
}

/** Marks a playing message failed and gives the points back. Does nothing if it already stopped playing. */
export async function failAndRefund(env: Env, item: TtsRequest, error: string, sb: SupabaseClient = db(env)) {
  const { data: changed } = await sb
    .from("tts_requests")
    .update({ status: "failed", finished_at: new Date().toISOString(), error: error.slice(0, 500) })
    .eq("id", item.id)
    .eq("status", "playing")
    .select("id");
  // Skipped or finished meanwhile (the dashboard decides about refunds for skips).
  if (!changed?.length) return;
  const { data: refunded, error: refundErr } = await sb.rpc("refund_tts", { p_request_id: item.id, p_reason: "TTS failed, refunded" });
  if (refundErr) console.error(`TTS ${item.id} refund failed:`, refundErr.message);
  if (item.kick_user_id && refunded !== null && refunded !== undefined) {
    // sendChat throws when Kick isn't connected; that's fine here.
    await sendChat(sb, env, `@${item.username} sorry, your TTS didn't work. Your ${item.cost} points were refunded.`).catch(() => {});
  }
}
