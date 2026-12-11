import type { BaseCtx, Feature } from "./types";
import { HttpError, json } from "../http";
import {
  ConfigError,
  boostStartMessage,
  commandWord,
  endMessage,
  hypeOverlayState,
  hypeStatusReply,
  levelUpMessage,
  parseBoost,
  parseConfigPatch,
  startMessage,
  type HypeAddResult,
  type HypeStatus,
} from "./hype-logic";

/**
 * Hype meter ("hype train"): chat, follows, subs, gifts and kicks fill a 5-level meter that drains when chat
 * goes quiet. Each level pays bonus points to active chatters and can start a timed points boost.
 * All meter changes and rewards happen atomically in SQL (supabase/migrations/011_hype.sql).
 */

async function rpc<T = any>(ctx: BaseCtx, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await ctx.sb.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

async function status(ctx: BaseCtx): Promise<HypeStatus> {
  return rpc<HypeStatus>(ctx, "hype_status");
}

async function pushNow(ctx: BaseCtx, s?: HypeStatus) {
  try {
    await ctx.pushOverlay(hypeOverlayState(s ?? (await status(ctx))));
  } catch (e) {
    console.error("[hype] push failed:", (e as Error).message);
  }
}

/** Announces whatever happened (end, start, level-ups) and pushes the overlay if SQL says it changed. */
async function handleResult(ctx: BaseCtx, r: HypeAddResult | null | undefined) {
  if (!r) return;
  if (r.ended) {
    const msg = endMessage(r.ended);
    if (msg) await ctx.say(msg);
  }
  if (r.started && r.announce_start) await ctx.say(startMessage());
  for (const lu of r.levelups ?? []) {
    if (lu.announce !== false) await ctx.say(levelUpMessage(lu));
  }
  if (r.push && r.state) await pushNow(ctx, r.state);
}

async function addHype(
  ctx: BaseCtx,
  source: string,
  opts: { userId?: number | null; username?: string | null; amount?: number; isBroadcaster?: boolean; command?: string | null } = {},
) {
  const r = await rpc<HypeAddResult>(ctx, "hype_add", {
    p_source: source,
    p_user_id: opts.userId ?? null,
    p_username: opts.username ?? null,
    p_amount: opts.amount ?? 1,
    p_is_broadcaster: Boolean(opts.isBroadcaster),
    p_command: opts.command ?? null,
  });
  await handleResult(ctx, r);
  return r;
}

async function tickNow(ctx: BaseCtx, endReason: string | null = null) {
  const r = await rpc<HypeAddResult>(ctx, "hype_tick", { p_end_reason: endReason });
  await handleResult(ctx, r);
  return r;
}

/** Runs an input check, turning its plain-language error into a 400. */
function check<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ConfigError) throw new HttpError(400, e.message);
    throw e;
  }
}

export const hype: Feature = {
  name: "hype",

  commands: [
    {
      name: "hype",
      help: "!hype",
      cooldown: true,
      async run(ctx) {
        return hypeStatusReply(await status(ctx), ctx.username);
      },
    },
  ],

  async onAnyMessage(ctx) {
    await addHype(ctx, "message", {
      userId: ctx.userId,
      username: ctx.username,
      isBroadcaster: ctx.isBroadcaster,
      command: commandWord(ctx.content),
    });
  },

  async onEvent(ctx, ev) {
    switch (ev.type) {
      case "follow":
      case "sub":
      case "resub":
        await addHype(ctx, ev.type, { userId: ev.userId, username: ev.username });
        break;
      case "gift_subs":
        await addHype(ctx, "gift_subs", { userId: ev.userId, username: ev.username, amount: Math.max(1, ev.amount || 1) });
        break;
      case "kicks":
        await addHype(ctx, "kicks", { userId: ev.userId, username: ev.username, amount: Math.max(0, ev.amount || 0) });
        break;
      case "live":
      case "offline":
        // With "only while live" on, going offline ends the hype train.
        await tickNow(ctx);
        break;
    }
  },

  async api(ctx, method, subpath) {
    const path = subpath.replace(/\/+$/, "");
    if (method === "GET" && (path === "" || path === "state")) {
      const [s, cfg, history] = await Promise.all([
        status(ctx),
        ctx.sb.from("hype_config").select("*").eq("id", 1).single(),
        rpc(ctx, "hype_history", { p_limit: 15 }),
      ]);
      if (cfg.error) throw new Error(cfg.error.message);
      return json({ status: s, overlay: hypeOverlayState(s), config: cfg.data, history: history ?? [] });
    }
    if (method === "POST" && path === "config") {
      const patch = check(() => parseConfigPatch(ctx.body));
      const { error } = await ctx.sb
        .from("hype_config")
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq("id", 1);
      if (error) throw new HttpError(400, `Couldn't save: ${error.message}`);
      // Turning it off (or "only while live" while offline) ends a running hype train.
      await tickNow(ctx);
      await pushNow(ctx);
      return json({ ok: true });
    }
    if (method === "POST" && path === "boost") {
      const b = check(() => parseBoost(ctx.body));
      const r = await rpc<{ applied: boolean; error?: string }>(ctx, "hype_apply_boost", {
        p_mult: b.multiplier,
        p_minutes: b.minutes,
        p_reason: "Started by the streamer",
        p_force: true,
      });
      if (!r?.applied) throw new HttpError(400, "Couldn't start the boost.");
      await ctx.say(boostStartMessage(b.multiplier, b.minutes));
      await pushNow(ctx);
      return json({ ok: true, boost: r });
    }
    if (method === "POST" && path === "end-boost") {
      const ended = await rpc<boolean>(ctx, "hype_end_boost");
      if (!ended) throw new HttpError(400, "There's no boost running.");
      await pushNow(ctx);
      return json({ ok: true });
    }
    if (method === "POST" && path === "end") {
      const r = await tickNow(ctx, "ended by streamer");
      if (!r?.ended) throw new HttpError(400, "There's no hype train running.");
      return json({ ok: true, ended: r.ended });
    }
    if (method === "POST" && path === "add") {
      const amount = Number(ctx.body?.amount);
      if (!Number.isInteger(amount) || amount < 1 || amount > 10000) throw new HttpError(400, "Add 1 to 10,000 hype.");
      const r = await addHype(ctx, "manual", { amount });
      if (r?.reason === "off") throw new HttpError(400, "The hype meter is turned off.");
      if (r?.reason === "offline") throw new HttpError(400, "The hype meter only runs while you're live.");
      if (r?.reason === "cooldown") throw new HttpError(400, "The hype train is cooling down. Try again in a moment.");
      return json({ ok: true, added: r?.added ?? 0 });
    }
    return null;
  },

  async overlayState(ctx) {
    return hypeOverlayState(await status(ctx));
  },

  async tick(ctx) {
    await tickNow(ctx);
  },
};
