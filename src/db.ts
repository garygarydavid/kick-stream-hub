import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "./env";

export function db(env: Env): SupabaseClient {
  return createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export interface Settings {
  points_enabled: boolean;
  points_per_message: number;
  message_cooldown_seconds: number;
  tts_cost: number;
  bot_enabled: boolean;
  award_broadcaster: boolean;
  ignored_usernames: string[];
  command_cooldown_seconds: number;
  // stage 2 (TTS)
  tts_enabled: boolean;
  tts_paused: boolean;
  tts_max_chars: number;
  tts_user_cooldown_seconds: number;
  tts_daily_cap: number;
  tts_max_queue: number;
  tts_blocked_words: string[];
  tts_volume: number;
  tts_timezone: string;
  fish_model: string;
  overlay_key: string;
  // stage 4
  points_multiplier: number;
  multiplier_until: string | null;
  multiplier_reason: string | null;
  is_live: boolean;
  live_since: string | null;
  // 016 (TEN wins): points per TEN match won (missing before the migration)
  ten_win_points?: number;
}

export async function getSettings(sb: SupabaseClient): Promise<Settings> {
  const { data, error } = await sb.from("settings").select("*").eq("id", 1).single();
  if (error) throw new Error(`settings: ${error.message}`);
  return data as Settings;
}
