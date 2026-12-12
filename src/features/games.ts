import type { SupabaseClient } from "@supabase/supabase-js";
import { HttpError, json } from "../http";
import { formatPoints } from "../commands";
import type { ApiCtx, BaseCtx, ChatCtx, Feature } from "./types";
import {
  gambleReply,
  parseAnswerList,
  parseBet,
  parseTargetAmount,
  validateSettingsPatch,
  type GambleResult,
  type GamesSettings,
} from "./games-logic";
import { TRIVIA_BANK, WORD_BANK, normalizeWord, pickRandom, scramble, triviaMatches, wordMatches } from "./games-trivia";

/**
 * Chat games: !gamble, !duel / !accept / !decline, !give, plus trivia and word race rounds
 * started from the dashboard. All points changes happen in SQL (supabase/migrations/007_games.sql).
 */

/** How long a finished round's result stays on the overlay. */
const ROUND_RESULT_MS = 10_000;
/** How long a big-win / duel card stays on the overlay. */
const EVENT_MS = 8_000;

const p = (n: number | string) => formatPoints(n);
const clip = (s: string, n = 490) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

interface RoundRow {
  id: number;
  kind: "trivia" | "word";
  mode: string;
  prompt: string;
  answer: string;
  answers: string[];
  reward: number;
  status: "open" | "won" | "timeout" | "ended";
  winner_id: number | null;
  winner_name: string | null;
  started_at: string;
  ends_at: string;
  ended_at: string | null;
}

export interface GamesOverlayState {
  round: {
    id: number;
    kind: "trivia" | "word";
    mode: string;
    prompt: string;
    reward: number;
    status: string;
    started_at: string;
    ends_at: string;
    ended_at: string | null;
    winner: string | null;
    /** Only after the round is over. */
    answer: string | null;
  } | null;
  events: { id: number; kind: string; user: string; other: string | null; amount: number; at: string }[];
}

async function rpc<T = any>(sb: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

async function loadSettings(sb: SupabaseClient): Promise<GamesSettings> {
  const { data, error } = await sb.from("games_settings").select("*").eq("id", 1).single();
  if (error) throw new Error(`games_settings: ${error.message}`);
  return data as GamesSettings;
}

/** Builds the overlay state (also shown on the dashboard home). */
export function buildOverlayState(
  round: RoundRow | null,
  events: { id: number; kind: string; username: string | null; other_username: string | null; amount: number; created_at: string }[],
  now = Date.now(),
): GamesOverlayState | null {
  let r: GamesOverlayState["round"] = null;
  if (round && (round.status === "open" || (round.ended_at && new Date(round.ended_at).getTime() > now - ROUND_RESULT_MS))) {
    r = {
      id: round.id,
      kind: round.kind,
      mode: round.mode,
      prompt: round.prompt,
      reward: Number(round.reward),
      status: round.status,
      started_at: round.started_at,
      ends_at: round.ends_at,
      ended_at: round.ended_at,
      winner: round.winner_name,
      answer: round.status === "open" ? null : round.answer,
    };
  }
  const ev = events
    .filter((e) => new Date(e.created_at).getTime() > now - EVENT_MS)
    .map((e) => ({ id: e.id, kind: e.kind, user: e.username ?? "", other: e.other_username, amount: Number(e.amount), at: e.created_at }));
  if (!r && !ev.length) return null;
  return { round: r, events: ev };
}

async function overlayState(ctx: BaseCtx): Promise<GamesOverlayState | null> {
  const since = new Date(Date.now() - Math.max(ROUND_RESULT_MS, EVENT_MS)).toISOString();
  const [rounds, events] = await Promise.all([
    ctx.sb.from("game_rounds").select("*").order("id", { ascending: false }).limit(1),
    ctx.sb
      .from("game_log")
      .select("id, kind, username, other_username, amount, created_at")
      .eq("overlay", true)
      .gte("created_at", since)
      .order("id", { ascending: false })
      .limit(3),
  ]);
  return buildOverlayState((rounds.data?.[0] as RoundRow) ?? null, (events.data as any[]) ?? []);
}

async function push(ctx: BaseCtx) {
  try {
    await ctx.pushOverlay(await overlayState(ctx));
  } catch (e) {
    console.error("[games] push failed:", (e as Error).message);
  }
}

/** Closes a round whose time ran out. Only the caller that actually closes it announces. */
async function closeExpired(ctx: BaseCtx): Promise<boolean> {
  const closed = await rpc<RoundRow | null>(ctx.sb, "games_round_close", { p_reason: "timeout" });
  if (!closed) return false;
  await ctx.say(clip(`Time's up! Nobody got it. The answer was: ${closed.answer}`));
  await push(ctx);
  return true;
}

// ---------- chat commands ----------

/** Refusals go through the shared command cooldown, so spamming a game command can't flood chat. */
async function cooldownOk(ctx: ChatCtx): Promise<boolean> {
  if (ctx.isBroadcaster) return true;
  const { data } = await ctx.sb.rpc("try_use_command", { p_user_id: ctx.userId, p_username: ctx.username });
  return Boolean(data);
}

/** Runs a command; its reply is sent as is when it worked, and only outside the cooldown when it was refused. */
async function quietRefusals(ctx: ChatCtx, run: () => Promise<{ ok: boolean; text: string | null }>): Promise<string | null> {
  const r = await run();
  if (!r.text) return null;
  return r.ok || (await cooldownOk(ctx)) ? r.text : null;
}

type Reply = { ok: boolean; text: string | null };
const refused = (text: string | null): Reply => ({ ok: false, text });

async function gamble(ctx: ChatCtx, args: string[]): Promise<Reply> {
  const bet = parseBet(args[0]);
  if (!bet) return refused(`@${ctx.username} use !gamble <amount>, !gamble half or !gamble all`);
  const r = await rpc<GambleResult>(ctx.sb, "games_gamble", {
    p_user_id: ctx.userId,
    p_username: ctx.username,
    p_mode: bet.mode,
    p_amount: bet.amount,
    p_is_broadcaster: ctx.isBroadcaster,
  });
  if (r.ok && r.big) await push(ctx);
  return { ok: Boolean(r.ok), text: gambleReply(ctx.username, r) };
}

async function duel(ctx: ChatCtx, args: string[]): Promise<Reply> {
  const u = ctx.username;
  const parsed = parseTargetAmount(args);
  if (!parsed) return refused(`@${u} use !duel @name <amount>`);
  const r = await rpc<any>(ctx.sb, "games_duel_challenge", {
    p_user_id: ctx.userId,
    p_username: u,
    p_target: parsed.target,
    p_amount: parsed.amount,
  });
  if (r.ok) {
    return { ok: true, text: `@${r.target} ${u} challenges you to a duel for ${p(r.amount)} points! Type !accept or !decline (${r.seconds}s).` };
  }
  return refused(duelError(u, parsed.target, r));
}

function duelError(u: string, target: string, r: any): string | null {
  switch (r.error) {
    case "disabled":
      return `@${u} duels are turned off right now.`;
    case "no_target":
      return `@${u} I haven't seen ${target} in chat yet.`;
    case "self":
      return `@${u} you can't duel yourself.`;
    case "min":
      return `@${u} the smallest duel is ${p(r.min)} points.`;
    case "max":
      return `@${u} the biggest duel is ${p(r.max)} points.`;
    case "funds":
      return `@${u} you only have ${p(r.points)} points.`;
    case "target_funds":
      return `@${u} ${r.target} doesn't have enough points for that duel.`;
    case "busy":
      return `@${u} you already have a duel waiting. Type !decline to cancel it.`;
    case "target_busy":
      return `@${u} ${r.target} already has a duel waiting.`;
    default:
      return null;
  }
}

async function respond(ctx: ChatCtx, accept: boolean): Promise<Reply> {
  const u = ctx.username;
  const r = await rpc<any>(ctx.sb, "games_duel_respond", { p_user_id: ctx.userId, p_accept: accept });
  if (r.ok && r.accepted) {
    await push(ctx);
    await ctx.say(`Duel! ${r.winner} beat ${r.loser} and won ${p(r.amount)} points.`);
    return { ok: true, text: null };
  }
  if (r.ok) {
    return { ok: true, text: r.by_target ? `@${u} declined ${r.challenger}'s duel.` : `@${u} cancelled the duel with ${r.target}.` };
  }
  // A failed accept (someone ran short) also ends the duel, so both players must hear it.
  if (r.error === "funds" || r.error === "challenger_funds") return { ok: true, text: respondError(u, r) };
  return refused(respondError(u, r));
}

function respondError(u: string, r: any): string | null {
  switch (r.error) {
    case "none":
      return `@${u} you don't have a duel waiting.`;
    case "funds":
      return `@${u} you need ${p(r.amount)} points to accept (you have ${p(r.points)}). The duel is off.`;
    case "challenger_funds":
      return `@${u} ${r.challenger} doesn't have ${p(r.amount)} points anymore. The duel is off.`;
    default:
      return null;
  }
}

async function give(ctx: ChatCtx, args: string[]): Promise<Reply> {
  const u = ctx.username;
  const parsed = parseTargetAmount(args);
  if (!parsed) return refused(`@${u} use !give @name <amount>`);
  const r = await rpc<any>(ctx.sb, "games_give", {
    p_user_id: ctx.userId,
    p_username: u,
    p_target: parsed.target,
    p_amount: parsed.amount,
    p_is_broadcaster: ctx.isBroadcaster,
  });
  if (r.ok) return { ok: true, text: `@${u} gave ${p(r.amount)} points to ${r.target}. You have ${p(r.points)} left.` };
  return refused(giveError(u, parsed.target, r));
}

function giveError(u: string, target: string, r: any): string | null {
  switch (r.error) {
    case "disabled":
      return `@${u} giving points is turned off right now.`;
    case "no_target":
      return `@${u} I haven't seen ${target} in chat yet.`;
    case "self":
      return `@${u} you can't give points to yourself.`;
    case "min":
      return `@${u} the smallest gift is ${p(r.min)} points.`;
    case "cooldown":
      return `@${u} wait ${r.wait}s before giving again.`;
    case "funds":
      return `@${u} you only have ${p(r.points)} points.`;
    default:
      return null;
  }
}

// ---------- rounds ----------

/** Does this chat message answer the round? */
export function roundMatches(round: Pick<RoundRow, "kind" | "answers">, message: string): boolean {
  if (round.kind === "trivia") return triviaMatches(message, round.answers);
  return round.answers.some((w) => wordMatches(message, w));
}

async function onChat(ctx: ChatCtx): Promise<boolean> {
  const text = ctx.content.trim();
  if (!text || text.length > 200 || text.startsWith("!") || ctx.isBroadcaster) return false;
  const { data } = await ctx.sb
    .from("game_rounds")
    .select("id, kind, answers, answer, ends_at")
    .eq("status", "open")
    .maybeSingle();
  const round = data as Pick<RoundRow, "id" | "kind" | "answers" | "answer" | "ends_at"> | null;
  if (!round) return false;
  if (new Date(round.ends_at).getTime() <= Date.now()) {
    await closeExpired(ctx);
    return false;
  }
  if (!roundMatches(round, text)) return false;
  const r = await rpc<any>(ctx.sb, "games_round_win", {
    p_round_id: round.id,
    p_user_id: ctx.userId,
    p_username: ctx.username,
  });
  if (!r.ok) return false;
  await push(ctx);
  const prize = Number(r.reward) > 0 ? ` +${p(r.reward)} points (now ${p(r.points)}).` : "";
  await ctx.say(clip(`@${ctx.username} got it! The answer was: ${round.answer}.${prize}`));
  return true;
}

function intIn(raw: unknown, def: number, min: number, max: number, label: string): number {
  if (raw === undefined || raw === null || raw === "") return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${label} must be a whole number from ${min} to ${formatPoints(max)}.`);
  return n;
}

async function startRound(
  ctx: ApiCtx,
  r: { kind: "trivia" | "word"; mode: string; prompt: string; answer: string; answers: string[]; reward: number; seconds: number },
  announce: string,
) {
  await closeExpired(ctx);
  const res = await rpc<any>(ctx.sb, "games_round_start", {
    p_kind: r.kind,
    p_mode: r.mode,
    p_prompt: r.prompt,
    p_answer: r.answer,
    p_answers: r.answers,
    p_reward: r.reward,
    p_seconds: r.seconds,
  });
  if (!res.ok) throw new HttpError(409, "A round is already running. End it first.");
  await push(ctx);
  await ctx.say(clip(announce));
  return json({ ok: true, round: res.round });
}

async function api(ctx: ApiCtx, method: string, subpath: string): Promise<Response | null> {
  const sb = ctx.sb;
  const path = subpath.replace(/\/+$/, "");
  const body = (ctx.body ?? {}) as Record<string, unknown>;

  if (method === "GET" && (path === "" || path === "state")) {
    await closeExpired(ctx).catch(() => false);
    const [settings, rounds, log, stats] = await Promise.all([
      loadSettings(sb),
      sb.from("game_rounds").select("*").order("id", { ascending: false }).limit(1),
      sb.from("game_log").select("*").order("id", { ascending: false }).limit(30),
      rpc(sb, "games_stats", { p_timezone: ctx.settings.tts_timezone || "America/New_York" }),
      sb.rpc("games_expire_duels"),
    ]);
    const { data: duels } = await sb.from("game_duels").select("*").eq("status", "pending").order("id");
    return json({
      settings,
      round: rounds.data?.[0] ?? null,
      log: log.data ?? [],
      stats,
      duels: duels ?? [],
      bank: { trivia: TRIVIA_BANK.length, words: WORD_BANK.length },
    });
  }

  if ((method === "PUT" || method === "POST") && path === "settings") {
    const v = validateSettingsPatch(body);
    if ("error" in v) throw new HttpError(400, v.error);
    const current = await loadSettings(sb);
    const merged = { ...current, ...v.patch };
    if (merged.gamble_max_bet > 0 && merged.gamble_max_bet < merged.gamble_min_bet) {
      throw new HttpError(400, "Biggest gamble must be 0 (no limit) or at least the smallest gamble.");
    }
    if (merged.duel_max_bet > 0 && merged.duel_max_bet < merged.duel_min_bet) {
      throw new HttpError(400, "Biggest duel must be 0 (no limit) or at least the smallest duel.");
    }
    const { data, error } = await sb
      .from("games_settings")
      .update({ ...v.patch, updated_at: new Date().toISOString() })
      .eq("id", 1)
      .select("*")
      .single();
    if (error) throw new HttpError(400, `Could not save: ${error.message}`);
    return json({ settings: data });
  }

  if (method === "POST" && path === "trivia") {
    const s = await loadSettings(sb);
    const reward = intIn(body.reward, s.trivia_reward, 0, 1e9, "Prize");
    const seconds = intIn(body.seconds, s.trivia_seconds, 5, 600, "Time");
    let question: string;
    let answers: string[];
    let mode: string;
    if (body.mode === "custom") {
      question = String(body.question ?? "").replace(/\s+/g, " ").trim();
      answers = parseAnswerList(body.answers);
      if (question.length < 3) throw new HttpError(400, "Type a question.");
      if (question.length > 200) throw new HttpError(400, "Keep the question under 200 characters.");
      if (!answers.length) throw new HttpError(400, "Type at least one accepted answer.");
      mode = "custom";
    } else {
      const { data: recent } = await sb
        .from("game_rounds")
        .select("prompt")
        .eq("kind", "trivia")
        .order("id", { ascending: false })
        .limit(Math.floor(TRIVIA_BANK.length / 2));
      const used = new Set((recent ?? []).map((r: { prompt: string }) => r.prompt));
      const q = pickRandom(TRIVIA_BANK, (x) => used.has(x.q));
      question = q.q;
      answers = q.a;
      mode = "random";
    }
    const prize = reward > 0 ? ` for ${p(reward)} points` : "";
    return startRound(
      ctx,
      { kind: "trivia", mode, prompt: question, answer: answers[0], answers, reward, seconds },
      `TRIVIA${prize} (${seconds}s): ${question} First right answer in chat wins!`,
    );
  }

  if (method === "POST" && path === "word") {
    const s = await loadSettings(sb);
    const reward = intIn(body.reward, s.word_reward, 0, 1e9, "Prize");
    const seconds = intIn(body.seconds, s.word_seconds, 5, 600, "Time");
    const doScramble = body.scramble === true || body.scramble === "true" || body.mode === "scramble";
    let word: string;
    if (body.word === undefined || body.word === null || String(body.word).trim() === "") {
      const { data: recent } = await sb
        .from("game_rounds")
        .select("answer")
        .eq("kind", "word")
        .order("id", { ascending: false })
        .limit(20);
      const used = new Set((recent ?? []).map((r: { answer: string }) => r.answer));
      word = pickRandom(WORD_BANK, (w) => used.has(w));
    } else {
      word = String(body.word).replace(/\s+/g, " ").trim();
      if (word.length > 40) throw new HttpError(400, "Keep the word or phrase under 40 characters.");
      if (!/[a-z0-9]/i.test(word)) throw new HttpError(400, "Type a word or phrase with letters or numbers.");
      if (word.startsWith("!")) throw new HttpError(400, "The word can't start with !");
    }
    if (doScramble && normalizeWord(word).replace(/ /g, "").length < 3) {
      throw new HttpError(400, "Scramble needs a word with at least 3 letters.");
    }
    const prompt = doScramble ? scramble(word) : word;
    const prize = reward > 0 ? ` for ${p(reward)} points` : "";
    const announce = doScramble
      ? `SCRAMBLE${prize} (${seconds}s): unscramble ${prompt} and type it in chat!`
      : `WORD RACE${prize} (${seconds}s): first to type "${word}" wins!`;
    return startRound(
      ctx,
      { kind: "word", mode: doScramble ? "scramble" : "show", prompt, answer: word, answers: [word], reward, seconds },
      announce,
    );
  }

  if (method === "POST" && path === "end") {
    const closed = await rpc<RoundRow | null>(sb, "games_round_close", { p_reason: "ended" });
    if (closed) {
      await ctx.say(clip(`Round over! The answer was: ${closed.answer}`));
      await push(ctx);
    }
    return json({ ok: true, ended: Boolean(closed) });
  }

  return null;
}

export const games: Feature = {
  name: "games",
  commands: [
    { name: "gamble", aliases: ["roll"], help: "!gamble <amount|half|all>", run: (ctx, args) => quietRefusals(ctx, () => gamble(ctx, args)) },
    { name: "duel", help: "!duel @name <amount>", run: (ctx, args) => quietRefusals(ctx, () => duel(ctx, args)) },
    { name: "accept", run: (ctx) => quietRefusals(ctx, () => respond(ctx, true)) },
    { name: "decline", run: (ctx) => quietRefusals(ctx, () => respond(ctx, false)) },
    { name: "give", help: "!give @name <amount>", run: (ctx, args) => quietRefusals(ctx, () => give(ctx, args)) },
  ],
  onChat,
  api,
  overlayState,
  async tick(ctx) {
    await Promise.all([closeExpired(ctx), rpc(ctx.sb, "games_expire_duels", {})]);
  },
};
