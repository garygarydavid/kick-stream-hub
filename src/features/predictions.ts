import type { ApiCtx, BaseCtx, ChatCtx, Feature } from "./types";
import { HttpError, json } from "../http";
import {
  betErrorMessage,
  cancelMessage,
  estimatePayout,
  fmtPts,
  isVisible,
  lockedMessage,
  openMessage,
  parseBetArgs,
  resultMessage,
  RESULT_SECONDS,
  toView,
  validateCreate,
  validateSettings,
  type PredictionRow,
  type PredictionView,
} from "./predictions-logic";

/**
 * Predictions: viewers bet points on what happens next (parimutuel, like Twitch predictions).
 * All points moves happen in SQL (supabase/migrations/005_predictions.sql).
 */

async function rpc<T = any>(ctx: BaseCtx, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await ctx.sb.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

async function loadState(ctx: BaseCtx, id: number): Promise<PredictionRow | null> {
  return (await rpc<PredictionRow | null>(ctx, "prediction_state", { p_id: id })) ?? null;
}

/** The newest prediction (any status), or null. */
async function latest(ctx: BaseCtx): Promise<{ id: number; status: PredictionRow["status"]; ended_at: string | null } | null> {
  const { data, error } = await ctx.sb
    .from("predictions")
    .select("id, status, ended_at")
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`predictions: ${error.message}`);
  return data;
}

/** Active prediction, or a finished one still in its result window. */
async function currentView(ctx: BaseCtx): Promise<PredictionView | null> {
  const p = await latest(ctx);
  if (!p || !isVisible(p)) return null;
  const s = await loadState(ctx, p.id);
  return s ? toView(s) : null;
}

async function push(ctx: BaseCtx) {
  try {
    await ctx.pushOverlay(await currentView(ctx));
  } catch (e) {
    console.error("[predictions] push failed:", (e as Error).message);
  }
}

async function announceLocked(ctx: BaseCtx, id: number) {
  const s = await loadState(ctx, id);
  if (s) await ctx.say(lockedMessage(s));
}

/** Locks the open prediction if its betting time ran out. Conditional UPDATE in SQL: only one caller announces. */
async function lockExpired(ctx: BaseCtx) {
  const id = await rpc<number | null>(ctx, "lock_prediction", { p_only_expired: true });
  if (id == null) return;
  await announceLocked(ctx, id);
  await push(ctx);
}

/** Refusals go through the shared command cooldown, so repeated !bet attempts can't flood chat. */
async function cooldownOk(ctx: ChatCtx): Promise<boolean> {
  if (ctx.isBroadcaster) return true;
  const { data } = await ctx.sb.rpc("try_use_command", { p_user_id: ctx.userId, p_username: ctx.username });
  return Boolean(data);
}

async function placeBet(ctx: ChatCtx, args: string[]): Promise<string | null> {
  const parsed = parseBetArgs(args);
  if (!parsed.ok) {
    if (!(await cooldownOk(ctx))) return null;
    return `@${ctx.username} bet like this: !bet <outcome number> <points>, e.g. !bet 1 100 (or !bet 1 all / !bet 1 half).`;
  }
  const kind = typeof parsed.amount === "number" ? "amount" : parsed.amount;
  const r = await rpc(ctx, "place_prediction_bet", {
    p_user_id: ctx.userId,
    p_username: ctx.username,
    p_outcome: parsed.outcome,
    p_kind: kind,
    p_amount: typeof parsed.amount === "number" ? parsed.amount : null,
  });
  if (!r?.ok) {
    // Time ran out but the timer hasn't locked it yet: lock and announce it now.
    if (r?.error === "closed") await lockExpired(ctx);
    const msg = betErrorMessage(ctx.username, r);
    return msg && (await cooldownOk(ctx)) ? msg : null;
  }
  // Quiet on success: the overlay shows the new pools.
  await push(ctx);
  return null;
}

async function myBet(ctx: ChatCtx): Promise<string> {
  const at = `@${ctx.username}`;
  const { data: p } = await ctx.sb
    .from("predictions")
    .select("id")
    .in("status", ["open", "locked"])
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!p) return `${at} there's no prediction running right now.`;
  const { data: bet } = await ctx.sb
    .from("prediction_bets")
    .select("outcome, amount")
    .eq("prediction_id", p.id)
    .eq("kick_user_id", ctx.userId)
    .maybeSingle();
  const s = await loadState(ctx, p.id);
  if (!bet || !s) {
    return s?.status === "open" ? `${at} you haven't bet yet. Try !bet 1 100` : `${at} you didn't bet on this one.`;
  }
  const o = s.outcomes.find((x) => x.n === bet.outcome);
  const est = o ? estimatePayout(Number(bet.amount), Number(o.total), Number(s.total)) : Number(bet.amount);
  return `${at} you have ${fmtPts(bet.amount)} points on ${bet.outcome}) ${o?.title ?? "?"}. If it wins you'd get about ${fmtPts(est)} back right now.`;
}

function num(v: unknown, what: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, `Missing or bad ${what}.`);
  return n;
}

async function api(ctx: ApiCtx, method: string, subpath: string): Promise<Response | null> {
  const path = subpath.replace(/\/+$/, "");

  if (method === "GET" && (path === "" || path === "state")) {
    const [current, settings, history] = await Promise.all([
      currentView(ctx),
      ctx.sb.from("prediction_settings").select("min_bet, max_bet").eq("id", 1).maybeSingle(),
      ctx.sb
        .from("predictions")
        .select("id, question, outcomes, status, winning_outcome, result, created_at, ended_at")
        .in("status", ["resolved", "cancelled"])
        .order("id", { ascending: false })
        .limit(10),
    ]);
    if (settings.error) throw new HttpError(500, settings.error.message);
    if (history.error) throw new HttpError(500, history.error.message);
    return json({
      current,
      settings: settings.data ?? { min_bet: 10, max_bet: 0 },
      history: history.data ?? [],
      result_seconds: RESULT_SECONDS,
    });
  }

  if (method === "POST" && path === "create") {
    const v = validateCreate(ctx.body);
    if (!v.ok) throw new HttpError(400, v.error);
    const r = await rpc(ctx, "create_prediction", {
      p_question: v.value.question,
      p_outcomes: v.value.outcomes,
      p_seconds: v.value.seconds,
    });
    if (!r?.ok) {
      throw new HttpError(400, r?.error === "active" ? "A prediction is already running. Finish or cancel it first." : "Check the question and outcomes.");
    }
    await ctx.say(openMessage(v.value.question, v.value.outcomes, v.value.seconds));
    await push(ctx);
    return json({ ok: true, id: r.id, current: await currentView(ctx) });
  }

  if (method === "POST" && path === "lock") {
    const id = await rpc<number | null>(ctx, "lock_prediction", { p_only_expired: false });
    if (id == null) throw new HttpError(400, "There's no open prediction to lock.");
    await announceLocked(ctx, id);
    await push(ctx);
    return json({ ok: true, current: await currentView(ctx) });
  }

  if (method === "POST" && path === "resolve") {
    const id = num(ctx.body?.id, "prediction");
    const outcome = num(ctx.body?.outcome, "winning outcome");
    const r = await rpc(ctx, "resolve_prediction", { p_id: id, p_outcome: outcome });
    if (!r?.ok) {
      const msg =
        r?.error === "not_active"
          ? `This prediction is already ${r.status === "cancelled" ? "cancelled" : "finished"}.`
          : r?.error === "outcome"
            ? "That outcome doesn't exist."
            : "Prediction not found.";
      throw new HttpError(400, msg);
    }
    const s = await loadState(ctx, id);
    if (s) await ctx.say(resultMessage(s));
    await push(ctx);
    return json({ ok: true, result: r, current: await currentView(ctx) });
  }

  if (method === "POST" && path === "cancel") {
    const id = num(ctx.body?.id, "prediction");
    const r = await rpc(ctx, "cancel_prediction", { p_id: id });
    if (!r?.ok) {
      throw new HttpError(400, r?.error === "not_active" ? "This prediction has already ended." : "Prediction not found.");
    }
    await ctx.say(cancelMessage(Number(r.refunded)));
    await push(ctx);
    return json({ ok: true, refunded: r.refunded, total: r.total, current: await currentView(ctx) });
  }

  if ((method === "PUT" || method === "POST") && path === "settings") {
    const v = validateSettings(ctx.body);
    if (!v.ok) throw new HttpError(400, v.error);
    const { data, error } = await ctx.sb
      .from("prediction_settings")
      .upsert({ id: 1, ...v.value, updated_at: new Date().toISOString() })
      .select("min_bet, max_bet")
      .single();
    if (error) throw new HttpError(500, error.message);
    return json({ ok: true, settings: data });
  }

  return null;
}

export const predictions: Feature = {
  name: "predictions",
  commands: [
    {
      name: "bet",
      aliases: ["predict"],
      help: "!bet <number> <points|all|half>",
      run: (ctx, args) => placeBet(ctx, args),
    },
    {
      name: "bets",
      cooldown: true,
      help: "!bets",
      run: (ctx) => myBet(ctx),
    },
  ],
  api,
  async overlayState(ctx) {
    return currentView(ctx);
  },
  async tick(ctx) {
    await lockExpired(ctx);
  },
};
