import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "./env";
import type { Settings } from "./db";
import { formatPoints } from "./commands";

export interface Voice {
  id: number;
  name: string;
  command: string;
  fish_voice_id: string;
  enabled: boolean;
  cost: number | null;
  speed: number;
}

export interface TtsRequest {
  id: number;
  kick_user_id: number | null;
  username: string;
  voice_name: string;
  fish_voice_id: string;
  speed: number;
  text: string;
  cost: number;
  status: string;
  refunded: boolean;
  created_at: string;
  started_at: string | null;
}

/** Turns a chat message into speakable text: drops emotes and links, trims spaces, cuts to length. */
export function cleanTtsText(raw: string, maxChars: number): string {
  let t = raw
    .replace(/\[emote:\d+:[^\]]*\]/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\bwww\.\S+/gi, " ")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length > maxChars) t = t.slice(0, maxChars).trim();
  return t;
}

/** Returns the first blocked word found in the text, or null. Matches whole words, ignoring case. */
export function findBlockedWord(text: string, blocked: string[]): string | null {
  const lower = text.toLowerCase();
  // Also catch spaced-out tricks like "b a d w o r d" by joining runs of single letters.
  const words: string[] = [];
  let lastWasSingle = false;
  for (const tok of lower.split(/[^a-z0-9]+/).filter(Boolean)) {
    if (tok.length === 1 && lastWasSingle) words[words.length - 1] += tok;
    else words.push(tok);
    lastWasSingle = tok.length === 1;
  }
  const joined = words.join(" ");
  for (const w of blocked) {
    const word = w.trim().toLowerCase();
    if (!word) continue;
    const re = new RegExp(`(^|[^a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`, "i");
    if (re.test(lower) || re.test(joined)) return word;
  }
  return null;
}

export async function listVoices(sb: SupabaseClient, enabledOnly = true): Promise<Voice[]> {
  let q = sb.from("tts_voices").select("*").order("name");
  if (enabledOnly) q = q.eq("enabled", true);
  const { data } = await q;
  return (data as Voice[]) ?? [];
}

/** Handles "!<voice> message". Returns the chat reply. */
export async function handleVoiceCommand(
  env: Env,
  sb: SupabaseClient,
  settings: Settings,
  voice: Voice,
  rawText: string,
  who: { userId: number; username: string; isBroadcaster: boolean },
): Promise<string | null> {
  const price = who.isBroadcaster ? 0 : voice.cost ?? settings.tts_cost;
  if (!settings.tts_enabled) return `@${who.username} TTS is turned off right now.`;
  const text = cleanTtsText(rawText, settings.tts_max_chars);
  if (!text) return `@${who.username} type a message after the command, like !${voice.command} hello chat (costs ${formatPoints(price)} points).`;
  if (findBlockedWord(text, settings.tts_blocked_words)) {
    return `@${who.username} that message has a word that isn't allowed in TTS. No points were taken.`;
  }

  const { data, error } = await sb.rpc("request_tts", {
    p_user_id: who.userId,
    p_username: who.username,
    p_voice_id: voice.id,
    p_text: text,
    p_is_broadcaster: who.isBroadcaster,
  });
  if (error) throw new Error(`request_tts: ${error.message}`);
  if (!data.ok) {
    switch (data.error) {
      case "funds":
        return `@${who.username} you need ${formatPoints(data.price)} points for TTS and have ${formatPoints(data.points)}. Keep chatting!`;
      case "cooldown":
        return `@${who.username} wait ${data.wait}s before your next TTS.`;
      case "queue_full":
        return `@${who.username} the TTS line is full, try again in a minute.`;
      case "daily_cap":
        return `@${who.username} TTS is done for today. Back tomorrow!`;
      case "blocked":
        return null;
      case "disabled":
        return `@${who.username} TTS is turned off right now.`;
      default:
        return null;
    }
  }
  await notifyOverlay(env, settings.overlay_key, "queue");
  const where = data.position > 1 ? ` (#${data.position} in line)` : "";
  const left = price > 0 ? ` ${formatPoints(data.points)} points left.` : "";
  return `@${who.username} ${voice.name} TTS queued${where}.${left}`;
}

/** Asks Fish Audio for the audio. Returns the streaming response. */
export async function fishSpeak(env: Env, settings: Settings, req: TtsRequest): Promise<Response> {
  if (!env.FISH_API_KEY) throw new Error("FISH_API_KEY is not set in Cloudflare");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${env.FISH_API_KEY}`,
    "Content-Type": "application/json",
  };
  if (settings.fish_model) headers.model = settings.fish_model;
  const res = await fetch("https://api.fish.audio/v1/tts", {
    method: "POST",
    headers,
    body: JSON.stringify({
      text: req.text,
      reference_id: req.fish_voice_id,
      format: "mp3",
      mp3_bitrate: 128,
      latency: "balanced",
      prosody: { speed: Number(req.speed) || 1, volume: 0 },
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Fish Audio error ${res.status}: ${body.slice(0, 200)}`);
  }
  return res;
}

/**
 * Pokes the OBS overlay through Supabase Realtime so it reacts instantly.
 * Events: "queue" (something new to play), "skip", "settings".
 */
export async function notifyOverlay(env: Env, overlayKey: string, event: string, payload: Record<string, unknown> = {}) {
  try {
    const headers: Record<string, string> = { apikey: env.SUPABASE_SECRET_KEY, "Content-Type": "application/json" };
    if (env.SUPABASE_SECRET_KEY.startsWith("eyJ")) headers.Authorization = `Bearer ${env.SUPABASE_SECRET_KEY}`;
    const res = await fetch(`${env.SUPABASE_URL.replace(/\/+$/, "")}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers,
      body: JSON.stringify({ messages: [{ topic: `overlay-${overlayKey}`, event, payload, private: false }] }),
    });
    if (!res.ok) console.error(`overlay notify failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  } catch (e) {
    console.error("overlay notify error:", (e as Error).message);
  }
}

/** Marks stuck "playing" items as done (e.g. OBS was closed mid-message). */
export async function clearStale(sb: SupabaseClient) {
  await sb
    .from("tts_requests")
    .update({ status: "done", finished_at: new Date().toISOString(), error: "timed out" })
    .eq("status", "playing")
    .lt("started_at", new Date(Date.now() - 3 * 60 * 1000).toISOString());
}

/** Takes the next message off the queue for the overlay, or null if nothing should play. */
export async function claimNext(sb: SupabaseClient, settings: Settings): Promise<TtsRequest | null> {
  await clearStale(sb);
  if (settings.tts_paused) return null;
  const { data: playing } = await sb.from("tts_requests").select("id").eq("status", "playing").limit(1);
  if (playing?.length) return null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: next } = await sb
      .from("tts_requests")
      .select("id")
      .eq("status", "queued")
      .order("id", { ascending: true })
      .limit(1);
    if (!next?.length) return null;
    const { data: claimed } = await sb
      .from("tts_requests")
      .update({ status: "playing", started_at: new Date().toISOString() })
      .eq("id", next[0].id)
      .eq("status", "queued")
      .select("*");
    if (claimed?.length) return claimed[0] as TtsRequest;
  }
  return null;
}
