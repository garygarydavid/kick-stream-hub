import type { Env } from "./env";
import { db, getSettings } from "./db";
import { json } from "./http";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendChat } from "./kick";
import { claimNext, fishSpeak, type TtsRequest } from "./tts";
import { allOverlayStates, runTicks } from "./features/core";

/** Routes used by the OBS overlay. They are protected by the secret key in the overlay link. */
export async function handleOverlay(req: Request, env: Env, path: string): Promise<Response> {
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
    });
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
