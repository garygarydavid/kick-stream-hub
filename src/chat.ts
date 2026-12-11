import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "./env";
import { getSettings } from "./db";
import { sendChat } from "./kick";
import { cleanUsername, formatPoints, parseCommand } from "./commands";

export interface KickUser {
  user_id: number | null;
  username: string | null;
  is_anonymous?: boolean;
}

export interface ChatMessageEvent {
  message_id: string;
  broadcaster: KickUser;
  sender: KickUser;
  content: string;
  created_at: string;
}

/**
 * Handles one chat message from Kick: gives points, then runs any command.
 * Returns a short description for logs.
 */
export async function handleChatMessage(
  env: Env,
  sb: SupabaseClient,
  eventId: string,
  ev: ChatMessageEvent,
): Promise<string> {
  const userId = ev.sender?.user_id;
  const username = ev.sender?.username;
  if (!userId || !username) return "skipped: anonymous sender";

  const isBroadcaster = ev.broadcaster?.user_id === userId;
  const { data, error } = await sb.rpc("handle_chat_message", {
    p_event_id: eventId,
    p_user_id: userId,
    p_username: username,
    p_is_broadcaster: isBroadcaster,
  });
  if (error) throw new Error(`handle_chat_message: ${error.message}`);
  if (data?.duplicate) return "duplicate";

  const cmd = parseCommand(ev.content || "");
  if (!cmd) return data?.awarded ? "awarded" : "no award";

  const settings = await getSettings(sb);
  if (!settings.bot_enabled) return "bot disabled";
  if (settings.ignored_usernames.includes(username.toLowerCase())) return "ignored user";

  const reply = await runCommand(sb, cmd.name, cmd.args, { userId, username, isBroadcaster }, settings.tts_cost);
  if (!reply) return `unknown command !${cmd.name}`;

  // The broadcaster is never rate limited.
  if (!isBroadcaster) {
    const { data: allowed } = await sb.rpc("try_use_command", { p_user_id: userId, p_username: username });
    if (!allowed) return "command cooldown";
  }
  await sendChat(sb, env, reply, ev.message_id);
  return `command !${cmd.name}`;
}

async function runCommand(
  sb: SupabaseClient,
  name: string,
  args: string[],
  who: { userId: number; username: string; isBroadcaster: boolean },
  ttsCost: number,
): Promise<string | null> {
  switch (name) {
    case "points": {
      if (args[0]) {
        const target = cleanUsername(args[0]);
        const { data } = await sb
          .from("viewers")
          .select("username, points")
          .ilike("username", target.replace(/[%_\\]/g, "\\$&"))
          .maybeSingle();
        if (!data) return `@${who.username} I haven't seen ${target} in chat yet.`;
        return `@${who.username} ${data.username} has ${formatPoints(data.points)} points.`;
      }
      const { data } = await sb.from("viewers").select("points").eq("kick_user_id", who.userId).single();
      const pts = data?.points ?? 0;
      const tts = ttsCost > 0 ? ` (TTS costs ${formatPoints(ttsCost)})` : "";
      return `@${who.username} you have ${formatPoints(pts)} points${tts}.`;
    }
    case "top": {
      const { data } = await sb
        .from("viewers")
        .select("username, points")
        .eq("is_blocked", false)
        .gt("points", 0)
        .order("points", { ascending: false })
        .limit(5);
      if (!data?.length) return "Nobody has points yet. Start chatting!";
      return "Top points: " + data.map((v, i) => `${i + 1}. ${v.username} (${formatPoints(v.points)})`).join(" | ");
    }
    case "commands":
      return "Commands: !points, !points @name, !top";
    default:
      return null;
  }
}
