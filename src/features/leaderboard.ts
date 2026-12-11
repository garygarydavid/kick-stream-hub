import type { ApiCtx, BaseCtx, ChatCtx, Feature } from "./types";
import { HttpError, json } from "../http";
import {
  BOARD_TITLES,
  boardLine,
  errorText,
  parseBoard,
  parseSettings,
  parseTiers,
  prizesMessage,
  rankReply,
  rankupMessage,
  rankupsMessage,
  type Board,
  type BoardRow,
  type PrizeWinner,
  type RankInfo,
  type Rankup,
} from "./leaderboard-logic";

/**
 * Leaderboards and ranks. Ranks (tiers) come from lifetime points; weekly/monthly boards come from
 * points_daily (chatting + bonuses, never gambling). All the heavy lifting is in SQL
 * (supabase/migrations/010_leaderboard.sql), one query per board.
 */

/** How long rank-up cards stay in the overlay state (the overlay shows each one ~8 s, in turn). */
const RANKUP_SECONDS = 25;

async function rpc<T = any>(ctx: BaseCtx, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await ctx.sb.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

async function overlayState(ctx: BaseCtx): Promise<unknown> {
  const s = await rpc(ctx, "lb_overlay_state", { p_rankup_seconds: RANKUP_SECONDS });
  if (!s) return null;
  if (s.board) s.board.title = BOARD_TITLES[s.board.board as Board] ?? "Leaderboard";
  return s;
}

async function push(ctx: BaseCtx) {
  await ctx.pushOverlay(await overlayState(ctx));
}

async function board(ctx: BaseCtx, b: Board, limit: number): Promise<{ rows: BoardRow[]; from?: string; to?: string }> {
  return await rpc(ctx, "lb_board", { p_board: b, p_limit: limit });
}

async function loadSettings(ctx: BaseCtx) {
  const { data, error } = await ctx.sb.from("lb_settings").select("*").eq("id", 1).single();
  if (error) throw new Error(`lb_settings: ${error.message}`);
  return data;
}

async function loadTiers(ctx: BaseCtx) {
  const { data, error } = await ctx.sb.from("lb_tiers").select("name, emoji, min_points").order("min_points");
  if (error) throw new Error(`lb_tiers: ${error.message}`);
  return data ?? [];
}

function showing(s: any) {
  return s.show_board && s.show_until && new Date(s.show_until).getTime() > Date.now()
    ? { board: s.show_board, until: s.show_until }
    : null;
}

async function handleApi(ctx: ApiCtx, method: string, subpath: string): Promise<Response | null> {
  const path = subpath.replace(/\/+$/, "");
  const b = ctx.body ?? {};

  if (method === "GET") {
    if (path === "" || path === "state") {
      const [settings, tiers, lastWeek, payout] = await Promise.all([
        loadSettings(ctx),
        loadTiers(ctx),
        board(ctx, "last_week", 3),
        ctx.sb.from("lb_prize_payouts").select("week_start, paid_at, winners").order("week_start", { ascending: false }).limit(1),
      ]);
      if (payout.error) throw new Error(payout.error.message);
      const last = payout.data?.[0] ?? null;
      return json({
        settings,
        tiers,
        showing: showing(settings),
        last_week: { from: lastWeek.from, to: lastWeek.to, top: lastWeek.rows, paid: last && last.week_start === lastWeek.from ? last : null },
        last_payout: last,
      });
    }
    if (path === "board") {
      const which = parseBoard(ctx.url.searchParams.get("board") ?? "week");
      const limit = Math.min(100, Math.max(1, Number(ctx.url.searchParams.get("limit")) || 25));
      const r = await board(ctx, which, limit);
      return json({ board: which, title: BOARD_TITLES[which], ...r });
    }
    if (path === "home") {
      const [r, settings] = await Promise.all([board(ctx, "week", 3), loadSettings(ctx)]);
      return json({ top: r.rows, showing: showing(settings), show_seconds: settings.show_seconds });
    }
    return null;
  }

  if (method !== "POST" && method !== "PUT") return null;

  switch (path) {
    case "show": {
      const which = parseBoard(b.board ?? "week");
      let seconds = b.seconds;
      if (seconds === undefined || seconds === null || seconds === "") seconds = (await loadSettings(ctx)).show_seconds;
      const n = Number(seconds);
      if (!Number.isInteger(n) || n < 5 || n > 300) throw new HttpError(400, "Show time must be 5 to 300 seconds.");
      const until = await rpc<string>(ctx, "lb_show", { p_board: which, p_seconds: n });
      await push(ctx);
      return json({ ok: true, until });
    }
    case "hide": {
      const { error } = await ctx.sb.from("lb_settings").update({ show_until: null }).eq("id", 1);
      if (error) throw new Error(error.message);
      await push(ctx);
      return json({ ok: true });
    }
    case "settings": {
      const patch = parseSettings(b);
      if (!Object.keys(patch).length) throw new HttpError(400, "Nothing to save.");
      const { data, error } = await ctx.sb
        .from("lb_settings")
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq("id", 1)
        .select("*")
        .single();
      if (error) throw new Error(error.message);
      return json({ ok: true, settings: data });
    }
    case "tiers": {
      const tiers = parseTiers(b.tiers);
      const r = await rpc(ctx, "lb_set_tiers", { p_tiers: tiers });
      if (!r?.ok) throw new HttpError(400, errorText(r?.error));
      return json({ ok: true, tiers: await loadTiers(ctx) });
    }
    case "pay-prizes": {
      const r = await rpc(ctx, "lb_pay_weekly_prizes");
      if (!r?.ok) throw new HttpError(400, errorText(r?.error));
      const winners = (r.winners ?? []) as PrizeWinner[];
      await ctx.say(prizesMessage(winners));
      return json({ ok: true, week_start: r.week_start, winners });
    }
    default:
      return null;
  }
}

async function announce(ctx: BaseCtx, list: Rankup[]) {
  const loud = list.filter((r) => r.announce);
  if (!loud.length) return;
  const msg = rankupsMessage(loud);
  if (msg) await ctx.say(msg);
  await push(ctx);
}

export const leaderboard: Feature = {
  name: "leaderboard",

  commands: [
    {
      name: "rank",
      help: "!rank",
      cooldown: true,
      async run(ctx: ChatCtx) {
        const r = await rpc<RankInfo | null>(ctx, "lb_viewer_rank", { p_user_id: ctx.userId });
        return rankReply(ctx.username, r);
      },
    },
    {
      name: "leaderboard",
      aliases: ["lb"],
      help: "!leaderboard",
      cooldown: true,
      async run(ctx: ChatCtx) {
        const r = await board(ctx, "week", 5);
        return boardLine("week", r.rows ?? []);
      },
    },
  ],

  /** One small RPC per message; it writes nothing unless the viewer actually reached a new rank. */
  async onAnyMessage(ctx: ChatCtx) {
    const r = await rpc<Rankup | null>(ctx, "lb_check_rankup", { p_user_id: ctx.userId });
    if (r?.announce) {
      await ctx.say(rankupMessage(r));
      await push(ctx);
    }
  },

  api: handleApi,

  overlayState,

  async tick(ctx: BaseCtx) {
    // Rank-ups from points that didn't come from chatting (prizes, gifts, dashboard changes).
    const ups = (await rpc<Rankup[]>(ctx, "lb_catch_up", { p_minutes: 15, p_limit: 100 })) ?? [];
    await announce(ctx, ups);
    // Optional auto-show while live.
    if (await rpc<boolean>(ctx, "lb_auto_show", { p_is_live: Boolean(ctx.settings.is_live) })) await push(ctx);
    await rpc(ctx, "lb_cleanup");
  },
};

