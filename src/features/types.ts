import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../env";
import type { Settings } from "../db";

/**
 * Stage 3 plug-in system. Each interactive feature (polls, predictions, giveaways, games)
 * lives in its own file in src/features/ and exports a Feature. The core wires it into
 * chat, the dashboard API, the OBS overlay and the once-a-minute timer.
 */

/** Things every feature can use, wherever it runs. */
export interface BaseCtx {
  env: Env;
  sb: SupabaseClient;
  settings: Settings;
  /** Post a message in Kick chat as the bot (max 500 chars). Never throws. */
  say(text: string): Promise<void>;
  /**
   * Send this feature's new state to the OBS overlay (instant, via Supabase Realtime).
   * Pass the same shape your overlayState() returns, or null to hide the widget.
   */
  pushOverlay(state: unknown): Promise<void>;
}

/** Context for a chat message. */
export interface ChatCtx extends BaseCtx {
  userId: number;
  username: string;
  isBroadcaster: boolean;
  /** Moderator or broadcaster. */
  isMod: boolean;
  isSubscriber: boolean;
  messageId: string;
  /** Full message text. */
  content: string;
  /** Reply to this chat message as the bot. Never throws. */
  reply(text: string): Promise<void>;
}

export interface CommandDef {
  /** Lowercase, without "!". */
  name: string;
  aliases?: string[];
  /** One-line usage shown by !commands, e.g. "!vote <number>". Omit to hide. */
  help?: string;
  /** Only the broadcaster and mods may use it. */
  modOnly?: boolean;
  /**
   * Apply the shared per-viewer command cooldown (settings.command_cooldown_seconds).
   * Use for info commands that only reply (like !points). Leave off for actions like !vote.
   */
  cooldown?: boolean;
  /**
   * Runs the command. args = words after the command, rest = everything after it as one string.
   * Return a string to reply with it, or nothing to stay quiet (prefer quiet: avoid chat spam).
   */
  run(ctx: ChatCtx, args: string[], rest: string): Promise<string | null | void>;
}

/** Context for dashboard API calls (already checked that it's the streamer). */
export interface ApiCtx extends BaseCtx {
  req: Request;
  url: URL;
  /** JSON body (already parsed; {} if none). */
  body: any;
}

/** A non-chat event from Kick (follow, sub, gift, kicks) or a stream going live/offline. */
export interface KickEvent {
  /** "follow" | "sub" | "resub" | "gift_subs" | "kicks" | "live" | "offline" */
  type: "follow" | "sub" | "resub" | "gift_subs" | "kicks" | "live" | "offline";
  userId: number | null;
  username: string | null;
  /** Number of gifted subs, kicks amount, sub months; 1 otherwise. */
  amount: number;
  /** The raw Kick payload. */
  raw: any;
}

export interface Feature {
  /** Short id, lowercase, used in URLs and overlay events, e.g. "polls". */
  name: string;
  commands?: CommandDef[];
  /**
   * Called first for EVERY chat message (commands included), before any routing. Can't consume the
   * message. Use only for cheap checks like "a drawn giveaway winner spoke, so they claimed".
   */
  onAnyMessage?(ctx: ChatCtx): Promise<void>;
  /**
   * Called for every chat message that isn't a command this feature handles (commands of
   * other features included). Use for things like trivia answers or typing a number to vote.
   * Return true if you used the message (stops other features' onChat).
   */
  onChat?(ctx: ChatCtx): Promise<boolean | void>;
  /**
   * Dashboard API under /api/f/<name>/<subpath>. Return null for "not found".
   * Throw HttpError(status, message) for user-facing errors.
   */
  api?(ctx: ApiCtx, method: string, subpath: string): Promise<Response | null>;
  /**
   * Follows, subs, gifted subs, kicks, and the stream going live/offline. Already de-duplicated.
   * Note: a gifted-subs event does NOT also fire one "sub" per recipient.
   */
  onEvent?(ctx: BaseCtx, event: KickEvent): Promise<void>;
  /** What the overlay widget should show right now (null = hide). Also used on the dashboard home. */
  overlayState?(ctx: BaseCtx): Promise<unknown>;
  /**
   * Called about once a minute by the timer, and whenever the overlay or dashboard notices a
   * countdown has hit zero. Use it to close polls, lock predictions, end giveaways, time out games.
   * Must be safe to call many times (idempotent).
   */
  tick?(ctx: BaseCtx): Promise<void>;
}
