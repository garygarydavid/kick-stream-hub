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
}

export async function getSettings(sb: SupabaseClient): Promise<Settings> {
  const { data, error } = await sb.from("settings").select("*").eq("id", 1).single();
  if (error) throw new Error(`settings: ${error.message}`);
  return data as Settings;
}
