import type { ApiCtx, BaseCtx, ChatCtx, Feature } from "./types";
import { HttpError, json } from "../http";
import {
  cancelMessage,
  claimMessage,
  closeMessage,
  errorText,
  joinReply,
  likePattern,
  noShowMessage,
  parseCreateInput,
  startMessage,
  winnersMessage,
  type JoinResult,
} from "./giveaways-logic";

/**
 * Giveaways: one at a time. Viewers type !join (or !enter), the streamer draws random winners
 * on the dashboard. All state changes happen in SQL functions (supabase/migrations/006_giveaways.sql).
 */

/** How long a finished giveaway stays on the overlay. */
const LINGER_SECONDS = 20;

interface DrawResult {
  ok: boolean;
  error?: string;
  id?: number;
  winners?: { id: number; username: string; status: string; claim_ends_at: string | null }[];
  replaced?: string[];
  ended?: boolean;
  closed_now?: boolean;
  entries?: number;
  prize?: string;
  prize_points?: number;
  claim_seconds?: number;
}

async function rpc<T = any>(ctx: BaseCtx, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await ctx.sb.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

async function state(ctx: BaseCtx, linger = LINGER_SECONDS): Promise<any> {
  return (await rpc(ctx, "giveaway_state", { p_linger_seconds: linger })) ?? null;
}

async function push(ctx: BaseCtx) {
  await ctx.pushOverlay(await state(ctx));
}

function optionalId(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError(400, "Bad id.");
  return n;
}

/** Posts the "entries closed" + winner messages for a draw/reroll result. */
async function announceDraw(ctx: BaseCtx, r: DrawResult, reroll: boolean) {
  if (r.closed_now) await ctx.say(closeMessage(r.prize ?? "the giveaway", r.entries ?? 0));
  const names = (r.winners ?? []).map((w) => w.username);
  if (names.length) {
    await ctx.say(
      winnersMessage(names, { prize: r.prize ?? "", prize_points: r.prize_points ?? 0, claim_seconds: r.claim_seconds ?? 0 }, reroll),
    );
  }
}

async function tryClaim(ctx: ChatCtx): Promise<boolean> {
  const r = await rpc<{ username: string; prize: string; prize_points: number; ended: boolean } | null>(ctx, "giveaway_claim", {
    p_user_id: ctx.userId,
  });
  if (!r) return false;
  await ctx.say(claimMessage(r.username, r.prize, Number(r.prize_points) || 0));
  await push(ctx);
  return true;
}

/** Refusals go through the shared command cooldown, so a crowd of late !join can't flood chat. */
async function cooldownOk(ctx: ChatCtx): Promise<boolean> {
  if (ctx.isBroadcaster) return true;
  const { data } = await ctx.sb.rpc("try_use_command", { p_user_id: ctx.userId, p_username: ctx.username });
  return Boolean(data);
}

/**
 * Timer job: closes giveaways whose entry timer ran out and marks winners who didn't claim in time.
 * A timed giveaway that closes with nobody in it is ended right away, so it doesn't sit on the overlay
 * (and block the next giveaway) until the streamer notices.
 */
async function runTick(ctx: BaseCtx) {
  const r = await rpc<{ closed: { id: number; prize: string; entries: number }[]; no_shows: { username: string }[] }>(
    ctx,
    "giveaway_tick",
  );
  for (const c of r?.closed ?? []) {
    await ctx.say(closeMessage(c.prize, Number(c.entries) || 0));
    if (!Number(c.entries)) await rpc(ctx, "giveaway_end", { p_id: c.id });
  }
  const missed = (r?.no_shows ?? []).map((n) => n.username);
  if (missed.length) await ctx.say(noShowMessage(missed));
  if ((r?.closed ?? []).length || missed.length) await push(ctx);
}

async function handleApi(ctx: ApiCtx, method: string, subpath: string): Promise<Response | null> {
  const path = subpath.replace(/\/+$/, "");
  const b = ctx.body ?? {};

  if (method === "GET" && (path === "" || path === "state")) {
    const current = await state(ctx, 0);
    const { data: history, error } = await ctx.sb
      .from("giveaways")
      .select("id, prize, prize_points, entry_cost, subs_only, num_winners, status, created_at, ended_at, giveaway_entries(count), giveaway_winners(id, username, status)")
      .in("status", ["ended", "cancelled"])
      .order("id", { ascending: false })
      .limit(10);
    if (error) throw new Error(error.message);
    return json({
      current,
      history: (history ?? []).map((h: any) => ({
        ...h,
        entries: h.giveaway_entries?.[0]?.count ?? 0,
        giveaway_entries: undefined,
        winners: (h.giveaway_winners ?? []).filter((w: any) => w.status !== "rerolled" && w.status !== "void"),
        giveaway_winners: undefined,
      })),
    });
  }

  if (method === "GET" && path === "entries") {
    let id = optionalId(ctx.url.searchParams.get("id"));
    if (!id) {
      const cur = await state(ctx, 0);
      if (!cur) return json({ entries: [], total: 0 });
      id = Number(cur.id);
    }
    const search = (ctx.url.searchParams.get("search") ?? "").trim().slice(0, 50);
    let q = ctx.sb
      .from("giveaway_entries")
      .select("kick_user_id, username, cost, refunded, created_at", { count: "exact" })
      .eq("giveaway_id", id)
      .order("created_at", { ascending: false })
      .limit(200);
    if (search) q = q.ilike("username", likePattern(search));
    const { data, count, error } = await q;
    if (error) throw new Error(error.message);
    return json({ entries: data ?? [], total: count ?? 0 });
  }

  if (method !== "POST") return null;

  switch (path) {
    case "create": {
      const input = parseCreateInput(b);
      const r = await rpc(ctx, "giveaway_create", {
        p_prize: input.prize,
        p_prize_points: input.prize_points,
        p_entry_cost: input.entry_cost,
        p_subs_only: input.subs_only,
        p_duration_seconds: input.duration_seconds || null,
        p_num_winners: input.num_winners,
        p_claim_seconds: input.claim_seconds,
      });
      if (!r.ok) throw new HttpError(400, errorText(r.error));
      await ctx.say(startMessage(input));
      await push(ctx);
      return json({ ok: true, id: r.id });
    }
    case "close": {
      const r = await rpc(ctx, "giveaway_close", { p_id: optionalId(b.id) });
      if (r.closed) {
        await ctx.say(closeMessage(r.prize, Number(r.entries) || 0));
        await push(ctx);
      }
      return json({ ok: true, closed: Boolean(r.closed) });
    }
    case "draw": {
      const r = await rpc<DrawResult>(ctx, "giveaway_draw", { p_id: optionalId(b.id) });
      await announceDraw(ctx, r, false);
      if (r.ok || r.closed_now) await push(ctx);
      if (!r.ok) throw new HttpError(400, errorText(r.error));
      return json(r);
    }
    case "reroll": {
      const r = await rpc<DrawResult>(ctx, "giveaway_reroll", { p_id: optionalId(b.id), p_winner_id: optionalId(b.winner_id) });
      if (!r.ok) throw new HttpError(400, errorText(r.error));
      await announceDraw(ctx, r, true);
      await push(ctx);
      return json(r);
    }
    case "end": {
      const r = await rpc(ctx, "giveaway_end", { p_id: optionalId(b.id) });
      if (!r.ok) throw new HttpError(400, errorText(r.error));
      await push(ctx);
      return json(r);
    }
    case "cancel": {
      const r = await rpc(ctx, "giveaway_cancel", { p_id: optionalId(b.id) });
      if (!r.ok) throw new HttpError(400, errorText(r.error));
      if (!r.already) await ctx.say(cancelMessage(r.prize, Number(r.refunded) || 0));
      await push(ctx);
      return json(r);
    }
    default:
      return null;
  }
}

export const giveaways: Feature = {
  name: "giveaways",

  commands: [
    {
      name: "join",
      aliases: ["enter"],
      help: "!join (giveaways)",
      async run(ctx) {
        const r = await rpc<JoinResult>(ctx, "giveaway_join", {
          p_user_id: ctx.userId,
          p_username: ctx.username,
          p_is_subscriber: ctx.isSubscriber,
          p_is_broadcaster: ctx.isBroadcaster,
        });
        // A winner typing !join still counts as "typing in chat" for their claim.
        if (!r.ok && (r.error === "closed" || r.error === "none") && (await tryClaim(ctx))) return null;
        if (r.ok) {
          await push(ctx);
          return joinReply(ctx.username, r);
        }
        // The entry timer ran out but the timer job hasn't closed it yet: close and announce it now.
        if (r.error === "closed") await runTick(ctx);
        const msg = joinReply(ctx.username, r);
        return msg && (await cooldownOk(ctx)) ? msg : null;
      },
    },
  ],

  async onAnyMessage(ctx) {
    // Any chat message from a drawn winner (commands too) claims the prize.
    await tryClaim(ctx);
  },

  api: handleApi,

  async overlayState(ctx) {
    return state(ctx);
  },

  async tick(ctx) {
    await runTick(ctx);
  },
};
