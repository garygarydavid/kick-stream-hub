import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "./env";
import { getSettings, type Settings } from "./db";
import { sendChat } from "./kick";
import { BUILTIN_COMMANDS, cleanUsername, formatPoints, parseCommand } from "./commands";
import { handleVoiceCommand, listVoices } from "./tts";
import { featureHelp, findCommand, makeChatCtx, runOnAnyMessage, runOnChat, type ChatInfo } from "./features/core";

export interface KickUser {
  user_id: number | null;
  username: string | null;
  is_anonymous?: boolean;
  identity?: { badges?: { type?: string; text?: string }[] } | null;
}

export interface ChatMessageEvent {
  message_id: string;
  broadcaster: KickUser;
  sender: KickUser;
  content: string;
  created_at: string;
}

/** Result of recording a chat message: either nothing more to do, or a new message to answer. */
export type ChatRecord =
  | { done: true; reason: string }
  | { done: false; userId: number; username: string; isBroadcaster: boolean; data: any };

/**
 * Step 1 (before answering Kick): de-duplicates the message and gives points, in one database call.
 * Throws if the database fails, so the webhook can answer 500 and Kick sends the message again.
 */
export async function recordChatMessage(sb: SupabaseClient, eventId: string, ev: ChatMessageEvent): Promise<ChatRecord> {
  const userId = ev.sender?.user_id;
  // Kick bot accounts arrive as "@name"; store every name without the @ so ignore lists match.
  const username = ev.sender?.username ? cleanUsername(ev.sender.username) : null;
  if (!userId || !username) return { done: true, reason: "skipped: anonymous sender" };

  const isBroadcaster = ev.broadcaster?.user_id === userId;
  const { data, error } = await sb.rpc("handle_chat_message", {
    p_event_id: eventId,
    p_user_id: userId,
    p_username: username,
    p_is_broadcaster: isBroadcaster,
  });
  if (error) throw new Error(`handle_chat_message: ${error.message}`);
  if (data?.duplicate) return { done: true, reason: "duplicate" };
  return { done: false, userId, username, isBroadcaster, data };
}

/** Kick bot accounts (ours included) arrive as "@name". Bots never run commands, so bots can't loop. */
export function isBotSender(ev: ChatMessageEvent): boolean {
  return String(ev.sender?.username ?? "").trim().startsWith("@");
}

/**
 * Step 2 (in the background): runs commands and features for a recorded message.
 * Returns a short description for logs.
 */
export async function respondToChat(
  env: Env,
  sb: SupabaseClient,
  ev: ChatMessageEvent,
  rec: Extract<ChatRecord, { done: false }>,
  settings?: Settings,
): Promise<string> {
  const { userId, username, isBroadcaster, data } = rec;
  settings ??= await getSettings(sb);
  if (!settings.bot_enabled) return data?.awarded ? "awarded (bot disabled)" : "bot disabled";
  if (settings.ignored_usernames.includes(username.toLowerCase())) return "ignored user";
  // The streamer is never treated as a bot, whatever form Kick sends the name in.
  if (!isBroadcaster && isBotSender(ev)) return "ignored bot";

  const badges = (ev.sender?.identity?.badges ?? []).map((b) => String(b.type || "").toLowerCase());
  const info: ChatInfo = {
    userId,
    username,
    isBroadcaster,
    isMod: isBroadcaster || badges.includes("moderator") || badges.includes("broadcaster"),
    isSubscriber: badges.includes("subscriber") || badges.includes("founder") || badges.includes("og"),
    messageId: ev.message_id,
    content: ev.content || "",
  };
  const who = { userId, username, isBroadcaster };

  // Commands answer first; then features that watch every message (giveaway claims, hype,
  // rank-ups, streak reminders) run, so they never slow down a reply.
  try {
    return await routeMessage(env, sb, settings, info, who, ev, data);
  } finally {
    await runOnAnyMessage(env, sb, settings, info);
  }
}

/** Keeps the outcome of the latest chat message in one kick_events row, for troubleshooting. */
export async function noteLastChat(sb: SupabaseClient, body: any, result: string, id = "debug:last-chat"): Promise<void> {
  const who = String(body?.sender?.username ?? "?").slice(0, 40);
  const what = String(body?.content ?? "").slice(0, 40);
  const age = Math.round((Date.now() - Date.parse(body?.created_at ?? "")) / 1000);
  const late = Number.isFinite(age) ? ` | ${age}s after it was sent` : "";
  try {
    await sb
      .from("kick_events")
      .upsert({ message_id: id, event_type: `${who} | ${what} | ${result.slice(0, 80)}${late}`.slice(0, 200), received_at: new Date().toISOString() });
  } catch {
    // Troubleshooting only.
  }
}

/** Kick's live chat (what kick.com itself uses) has its own message shape; this turns it into the webhook's. */
export function fromLiveChat(raw: any, broadcasterId: number): ChatMessageEvent | null {
  const id = raw?.id;
  const userId = Number(raw?.sender?.id);
  const username = raw?.sender?.username;
  if (typeof id !== "string" || !/^[\w-]{8,64}$/.test(id) || !Number.isSafeInteger(userId) || userId <= 0) return null;
  if (typeof username !== "string" || !username || typeof raw.content !== "string") return null;
  const badges = Array.isArray(raw.sender.identity?.badges) ? raw.sender.identity.badges : [];
  return {
    message_id: id,
    broadcaster: { user_id: broadcasterId, username: null },
    sender: { user_id: userId, username: username.slice(0, 60), identity: { badges } },
    content: raw.content.slice(0, 1000),
    created_at: String(raw.created_at ?? ""),
  };
}

/** Handles one chat message from Kick: gives points, then runs any command. */
export async function handleChatMessage(
  env: Env,
  sb: SupabaseClient,
  eventId: string,
  ev: ChatMessageEvent,
  settings?: Settings,
): Promise<string> {
  const rec = await recordChatMessage(sb, eventId, ev);
  if (rec.done) return rec.reason;
  return respondToChat(env, sb, ev, rec, settings);
}

async function routeMessage(
  env: Env,
  sb: SupabaseClient,
  settings: Awaited<ReturnType<typeof getSettings>>,
  info: ChatInfo,
  who: { userId: number; username: string; isBroadcaster: boolean },
  ev: ChatMessageEvent,
  data: any,
): Promise<string> {
  const cmd = parseCommand(info.content);
  if (cmd) {
    // 1. Built-in commands (!points, !top, !voices, !commands)
    if (BUILTIN_COMMANDS.includes(cmd.name)) {
      // Check the cooldown first so spamming !top doesn't cost database reads.
      if (!(await cooldownOk(sb, info))) return "command cooldown";
      const reply = await runCommand(sb, cmd.name, cmd.args, who, settings.tts_cost, settings);
      if (!reply) return `unknown command !${cmd.name}`;
      await sendChat(sb, env, reply, ev.message_id);
      return `command !${cmd.name}`;
    }

    // 2. Stage 3 feature commands (!vote, !bet, !join, games...)
    const found = findCommand(cmd.name);
    if (found) {
      const { feature, command } = found;
      if (command.modOnly && !info.isMod) return `!${cmd.name} is mod-only`;
      if (command.cooldown && !(await cooldownOk(sb, info))) return "command cooldown";
      const ctx = makeChatCtx(env, sb, settings, feature.name, info);
      const reply = await command.run(ctx, cmd.args, cmd.rest);
      if (reply) await ctx.reply(reply);
      return `${feature.name} !${cmd.name}`;
    }

    // 3. TTS voice commands like "!gary hello chat" (they have their own TTS cooldown)
    const { data: voice } = await sb.from("tts_voices").select("*").eq("command", cmd.name).eq("enabled", true).maybeSingle();
    if (voice) {
      const ttsReply = await handleVoiceCommand(env, sb, settings, voice, cmd.rest, who);
      if (ttsReply) await sendChat(sb, env, ttsReply, ev.message_id);
      return `tts !${cmd.name}`;
    }
  }

  // 4. Everything else: let features look at it (trivia answers, typing a number to vote...)
  const usedBy = await runOnChat(env, sb, settings, info);
  if (usedBy) return `used by ${usedBy}`;
  return cmd ? `unknown command !${cmd.name}` : data?.awarded ? "awarded" : "no award";
}

/** Shared per-viewer cooldown for info commands. The broadcaster is never limited. */
async function cooldownOk(sb: SupabaseClient, info: ChatInfo): Promise<boolean> {
  if (info.isBroadcaster) return true;
  const { data } = await sb.rpc("try_use_command", { p_user_id: info.userId, p_username: info.username });
  return Boolean(data);
}

export async function runCommand(
  sb: SupabaseClient,
  name: string,
  args: string[],
  who: { userId: number; username: string; isBroadcaster: boolean },
  ttsCost: number,
  settings?: Pick<Settings, "tts_enabled" | "tts_paused" | "tts_max_chars">,
): Promise<string | null> {
  switch (name) {
    case "points": {
      if (args[0]) {
        const target = cleanUsername(args[0]);
        const { data } = await sb
          .from("viewers")
          .select("username, points")
          .ilike("username", target.replace(/[%_\\]/g, "\\$&"))
          // Two accounts can share a name (renames); maybeSingle alone would error and say "not seen".
          .order("last_message_at", { ascending: false, nullsFirst: false })
          .limit(1)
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
    case "voices": {
      const voices = await listVoices(sb);
      if (!voices.length) return "No TTS voices are set up yet.";
      const list = voices
        .map((v) => {
          const cost = v.cost ?? ttsCost;
          return `!${v.command}${cost !== ttsCost ? ` (${formatPoints(cost)} pts)` : ""}`;
        })
        .join("  ");
      return `🎙️ TTS voices: ${list} | Type a voice and your message, e.g. !${voices[0].command} hello chat`.slice(0, 480);
    }
    case "tts": {
      const voices = await listVoices(sb);
      if (!voices.length || settings?.tts_enabled === false) return "TTS is turned off right now.";
      const cost = ttsCost > 0 ? `costs ${formatPoints(ttsCost)} points` : "is free right now";
      const paused = settings?.tts_paused ? " (TTS is paused at the moment.)" : "";
      const max = settings?.tts_max_chars ? ` Max ${settings.tts_max_chars} characters.` : "";
      return `🔊 TTS ${cost}. Type a voice command plus your message, like !${voices[0].command} hello chat.${max} Type !voices to see every voice and !points to check your points.${paused}`.slice(0, 480);
    }
    case "commands": {
      const voices = await listVoices(sb);
      const tts = voices.length ? ` | TTS: ${voices.map((v) => `!${v.command}`).join(" ")} <message>` : "";
      const extra = featureHelp();
      const games = extra.length ? ` | ${extra.join(", ")}` : "";
      return `Commands: !points, !points @name, !top, !tts, !voices${tts}${games}`.slice(0, 480);
    }
    default:
      return null;
  }
}
