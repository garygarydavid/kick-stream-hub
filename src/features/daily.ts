import type { SupabaseClient } from "@supabase/supabase-js";
import type { ApiCtx, BaseCtx, ChatCtx, Feature } from "./types";
import { HttpError, json } from "../http";
import {
  claimErrorReply,
  claimReply,
  isDailyCommand,
  nudgeText,
  optionalInt,
  shieldReply,
  streakReply,
  validateSettingsPatch,
  type ClaimResult,
  type DailySettings,
  type ShieldResult,
  type StreakStatus,
} from "./daily-logic";

/**
 * Daily claims and streaks: !daily (!claim) once per channel-day, !streak, !shield.
 * All points and streak changes happen atomically in SQL (supabase/migrations/009_daily.sql).
 */

/** How far back the overlay looks for celebration cards (the widget shows each ~8 s, one after another). */
const EVENT_WINDOW_SECONDS = 60;

async function rpc<T = any>(sb: SupabaseClient, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

async function loadSettings(sb: SupabaseClient): Promise<DailySettings> {
  const { data, error } = await sb.from("daily_settings").select("*").eq("id", 1).single();
  if (error) throw new Error(`daily_settings: ${error.message}`);
  return data as DailySettings;
}

async function overlayState(ctx: BaseCtx): Promise<unknown> {
  return (await rpc(ctx.sb, "daily_overlay_state", { p_seconds: EVENT_WINDOW_SECONDS })) ?? null;
}

async function push(ctx: BaseCtx) {
  try {
    await ctx.pushOverlay(await overlayState(ctx));
  } catch (e) {
    console.error("[daily] push failed:", (e as Error).message);
  }
}

/** Shared command cooldown, used only to keep repeated "already claimed" replies quiet. */
async function cooldownOk(ctx: ChatCtx): Promise<boolean> {
  if (ctx.isBroadcaster) return true;
  const { data } = await ctx.sb.rpc("try_use_command", { p_user_id: ctx.userId, p_username: ctx.username });
  return Boolean(data);
}

/** True if this viewer was drawn in a giveaway and still has to claim it by typing in chat. */
async function hasPendingGiveawayWin(ctx: ChatCtx): Promise<boolean> {
  const { data, error } = await ctx.sb
    .from("giveaway_winners")
    .select("id")
    .eq("kick_user_id", ctx.userId)
    .eq("status", "pending")
    .gt("claim_ends_at", new Date().toISOString())
    .limit(1);
  return !error && Boolean(data?.length);
}

async function claim(ctx: ChatCtx): Promise<string | null> {
  const r = await rpc<ClaimResult>(ctx.sb, "daily_claim", {
    p_user_id: ctx.userId,
    p_username: ctx.username,
    p_is_broadcaster: ctx.isBroadcaster,
  });
  if (!r.ok) {
    // A giveaway winner typing "!claim" is claiming their prize (the giveaway announces that),
    // not asking about the daily bonus: don't answer with "you already claimed today".
    if (/^\s*!claim\b/i.test(ctx.content) && (await hasPendingGiveawayWin(ctx))) return null;
    // Every refusal goes through the shared cooldown so repeated !daily can't flood chat.
    if (!(await cooldownOk(ctx))) return null;
    return claimErrorReply(ctx.username, r);
  }
  const settings = await loadSettings(ctx.sb);
  await push(ctx);
  return claimReply(ctx.username, r, settings.milestones ?? []);
}

function escapeLike(s: string): string {
  return s.replace(/[%_\\]/g, "\\$&");
}

async function findViewer(sb: SupabaseClient, name: string): Promise<number | null> {
  const clean = name.trim().replace(/^@/, "").slice(0, 50);
  if (!clean) return null;
  const { data, error } = await sb
    .from("viewers")
    .select("kick_user_id")
    .ilike("username", escapeLike(clean))
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .limit(1);
  if (error) throw new Error(error.message);
  return data?.[0]?.kick_user_id ?? null;
}

async function api(ctx: ApiCtx, method: string, subpath: string): Promise<Response | null> {
  const sb = ctx.sb;
  const path = subpath.replace(/\/+$/, "");
  const body = (ctx.body ?? {}) as Record<string, unknown>;

  if (method === "GET" && (path === "" || path === "state")) {
    const [settings, stats] = await Promise.all([loadSettings(sb), rpc(sb, "daily_stats", { p_limit: 10 })]);
    return json({ settings, stats, is_live: Boolean(ctx.settings.is_live) });
  }

  if ((method === "PUT" || method === "POST") && path === "settings") {
    const v = validateSettingsPatch(body);
    if ("error" in v) throw new HttpError(400, v.error);
    const { data, error } = await sb
      .from("daily_settings")
      .update({ ...v.patch, updated_at: new Date().toISOString() })
      .eq("id", 1)
      .select("*")
      .single();
    if (error) throw new HttpError(400, `Could not save: ${error.message}`);
    await push(ctx);
    return json({ settings: data });
  }

  if (method === "GET" && path === "lookup") {
    const name = ctx.url.searchParams.get("name") ?? "";
    if (!name.trim()) throw new HttpError(400, "Type a viewer's name.");
    const id = await findViewer(sb, name);
    if (!id) throw new HttpError(404, `No viewer called "${name.trim().replace(/^@/, "").slice(0, 50)}" has chatted yet.`);
    return json({ viewer: await rpc(sb, "daily_status", { p_user_id: id }) });
  }

  if (method === "POST" && path === "fix") {
    const userId = Number(body.user_id);
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new HttpError(400, "Pick a viewer first.");
    const streak = optionalInt(body.streak, 0, 100000, "Streak");
    if (streak && typeof streak === "object") throw new HttpError(400, streak.error);
    const shields = optionalInt(body.shields, 0, 10, "Shields");
    if (shields && typeof shields === "object") throw new HttpError(400, shields.error);
    if (streak === null && shields === null) throw new HttpError(400, "Nothing to change.");
    const viewer = await rpc(sb, "daily_admin_set", { p_user_id: userId, p_streak: streak, p_shields: shields });
    if (!viewer) throw new HttpError(404, "Viewer not found.");
    await push(ctx);
    return json({ viewer });
  }

  return null;
}

export const daily: Feature = {
  name: "daily",

  commands: [
    {
      name: "daily",
      aliases: ["claim"],
      help: "!daily (free points every stream, keep your streak!)",
      run: (ctx) => claim(ctx),
    },
    {
      name: "streak",
      help: "!streak",
      cooldown: true,
      async run(ctx) {
        const s = await rpc<StreakStatus | null>(ctx.sb, "daily_status", { p_user_id: ctx.userId });
        return streakReply(ctx.username, s);
      },
    },
    {
      name: "shield",
      help: "!shield (protects your streak for one missed day)",
      async run(ctx) {
        const r = await rpc<ShieldResult>(ctx.sb, "daily_buy_shield", {
          p_user_id: ctx.userId,
          p_username: ctx.username,
          p_is_broadcaster: ctx.isBroadcaster,
        });
        return shieldReply(ctx.username, r);
      },
    },
  ],

  async onAnyMessage(ctx) {
    // Once a day: remind a viewer with a streak who's chatting but hasn't claimed yet.
    if (ctx.isBroadcaster || isDailyCommand(ctx.content)) return;
    const streak = await rpc<number | null>(ctx.sb, "daily_nudge", { p_user_id: ctx.userId });
    if (streak) await ctx.reply(nudgeText(ctx.username, streak));
  },

  api,
  overlayState,
};
