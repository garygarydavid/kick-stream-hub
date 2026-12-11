/** Pure helpers for predictions (parsing, payout math, chat text, overlay shape). Unit tested. */

export const MIN_OUTCOMES = 2;
export const MAX_OUTCOMES = 6;
export const MIN_WINDOW = 30;
export const MAX_WINDOW = 15 * 60;
export const MAX_QUESTION = 200;
export const MAX_OUTCOME_TEXT = 60;
/** How long the result stays on the overlay / home card after it ends. */
export const RESULT_SECONDS = 20;

export type PredStatus = "open" | "locked" | "resolved" | "cancelled";

export interface OutcomeRow {
  n: number;
  title: string;
  total: number;
  bettors: number;
}

export interface PredictionRow {
  id: number;
  question: string;
  status: PredStatus;
  created_at: string;
  ends_at: string;
  locked_at: string | null;
  ended_at: string | null;
  window_seconds: number;
  winning_outcome: number | null;
  result: {
    total: number;
    winners: number;
    refunded_all: boolean;
    refunded?: number;
    biggest: { username: string; profit: number; payout: number } | null;
  } | null;
  total: number;
  bettors: number;
  outcomes: OutcomeRow[];
  top: { username: string; payout: number; profit: number }[];
}

export interface OutcomeView extends OutcomeRow {
  /** Percent of the whole pool, 0-100 (whole number). */
  pct: number;
  /** Payout ratio like "1:2.4" (what 1 point returns if it wins), "-" if nobody bet on it. */
  ratio: string;
}

export interface PredictionView {
  id: number;
  question: string;
  status: PredStatus;
  ends_at: string;
  ended_at: string | null;
  total: number;
  bettors: number;
  outcomes: OutcomeView[];
  winner: number | null;
  winners: number;
  refunded_all: boolean;
  top: { username: string; payout: number; profit: number }[];
}

export type BetAmount = number | "all" | "half";
export type ParsedBet = { ok: true; outcome: number; amount: BetAmount } | { ok: false };

/** Parses "!bet <outcome> <amount|all|half>" args. Also accepts "#2" and "1,000". */
export function parseBetArgs(args: string[]): ParsedBet {
  if (args.length < 2) return { ok: false };
  const o = args[0].replace(/^#/, "");
  if (!/^\d{1,2}$/.test(o)) return { ok: false };
  const outcome = Number(o);
  const a = args[1].toLowerCase().replace(/,/g, "");
  if (a === "all" || a === "allin" || a === "max") return { ok: true, outcome, amount: "all" };
  if (a === "half") return { ok: true, outcome, amount: "half" };
  if (!/^\d{1,12}$/.test(a)) return { ok: false };
  const amount = Number(a);
  if (amount <= 0) return { ok: false };
  return { ok: true, outcome, amount };
}

/** "1:2.4" style ratio: total pool / this outcome's pool. */
export function payoutRatio(outcomeTotal: number, poolTotal: number): string {
  if (outcomeTotal <= 0) return "-";
  const r = poolTotal / outcomeTotal;
  const s = r >= 100 ? Math.round(r).toString() : (Math.round(r * 100) / 100).toFixed(2).replace(/0$/, "").replace(/\.0$/, "");
  return `1:${s}`;
}

/** Percent of pool per outcome, whole numbers. */
export function percent(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

/**
 * Same parimutuel math as resolve_prediction() in SQL (that one is what really pays).
 * Winners get stake + floor(stake * losingPool / winningPool). Leftovers from rounding go to
 * the biggest winning bettor (first in the list on ties, i.e. whoever bet first).
 * If nobody backed the winner, everyone gets their stake back.
 */
export function computePayouts(bets: { id: string; outcome: number; amount: number }[], winning: number): Map<string, number> {
  const out = new Map<string, number>();
  const total = bets.reduce((s, b) => s + b.amount, 0);
  const winPool = bets.filter((b) => b.outcome === winning).reduce((s, b) => s + b.amount, 0);
  if (winPool === 0) {
    for (const b of bets) out.set(b.id, b.amount);
    return out;
  }
  const lose = total - winPool;
  let paid = 0;
  let lucky: { id: string; amount: number } | null = null;
  for (const b of bets) {
    if (b.outcome !== winning) {
      out.set(b.id, 0);
      continue;
    }
    const pay = b.amount + Math.floor((b.amount * lose) / winPool);
    out.set(b.id, pay);
    paid += pay;
    if (!lucky || b.amount > lucky.amount) lucky = b;
  }
  if (lucky && total > paid) out.set(lucky.id, out.get(lucky.id)! + total - paid);
  return out;
}

/** What a stake would pay if its outcome wins with the pools as they are now. */
export function estimatePayout(stake: number, outcomeTotal: number, poolTotal: number): number {
  if (outcomeTotal <= 0) return stake;
  return stake + Math.floor((stake * (poolTotal - outcomeTotal)) / outcomeTotal);
}

export interface CreateInput {
  question: string;
  outcomes: string[];
  seconds: number;
}

/** Validates the dashboard's "start a prediction" form. Returns an error message or the clean input. */
export function validateCreate(body: any): { ok: true; value: CreateInput } | { ok: false; error: string } {
  const question = String(body?.question ?? "").replace(/\s+/g, " ").trim();
  if (!question) return { ok: false, error: "Type a question." };
  if (question.length > MAX_QUESTION) return { ok: false, error: `The question is too long (max ${MAX_QUESTION} letters).` };
  const raw: unknown[] = Array.isArray(body?.outcomes) ? body.outcomes : [];
  const outcomes = raw.map((o) => String(o ?? "").replace(/\s+/g, " ").trim()).filter(Boolean);
  if (outcomes.length < MIN_OUTCOMES) return { ok: false, error: "Add at least 2 outcomes." };
  if (outcomes.length > MAX_OUTCOMES) return { ok: false, error: "You can have at most 6 outcomes." };
  if (outcomes.some((o) => o.length > MAX_OUTCOME_TEXT)) return { ok: false, error: `Each outcome must be ${MAX_OUTCOME_TEXT} letters or less.` };
  if (new Set(outcomes.map((o) => o.toLowerCase())).size !== outcomes.length) return { ok: false, error: "Two outcomes have the same name." };
  const seconds = Math.round(Number(body?.seconds));
  if (!Number.isFinite(seconds) || seconds < MIN_WINDOW || seconds > MAX_WINDOW) {
    return { ok: false, error: "Betting time must be between 30 seconds and 15 minutes." };
  }
  return { ok: true, value: { question, outcomes, seconds } };
}

/** Validates prediction settings. */
export function validateSettings(body: any): { ok: true; value: { min_bet: number; max_bet: number } } | { ok: false; error: string } {
  const min = Number(body?.min_bet);
  const max = Number(body?.max_bet ?? 0);
  if (!Number.isInteger(min) || min < 1 || min > 1e12) return { ok: false, error: "Minimum bet must be a whole number of 1 or more." };
  if (!Number.isInteger(max) || max < 0 || max > 1e12) return { ok: false, error: "Maximum bet must be 0 (no limit) or a whole number." };
  if (max > 0 && max < min) return { ok: false, error: "Maximum bet can't be lower than the minimum bet." };
  return { ok: true, value: { min_bet: min, max_bet: max } };
}

export const fmtPts = (n: number | string) => Number(n || 0).toLocaleString("en-US");

export function fmtDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m}m ${s}s` : `${m} min`;
}

function clip(s: string, max = 500): string {
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

export function openMessage(question: string, outcomes: string[], seconds: number): string {
  const list = outcomes.map((o, i) => `${i + 1}) ${o}`).join(" | ");
  return clip(`PREDICTION: ${question} ${list} | Bet with !bet <number> <points> (or all / half), e.g. !bet 1 100 | ${fmtDuration(seconds)} to bet!`);
}

export function lockedMessage(p: Pick<PredictionRow, "question" | "total" | "bettors" | "outcomes">): string {
  if (!p.total) return clip(`Bets are locked for "${p.question}". Nobody bet this time.`);
  const list = p.outcomes.map((o) => `${o.n}) ${o.title}: ${fmtPts(o.total)} (${o.bettors})`).join(" | ");
  return clip(`Bets are LOCKED! ${fmtPts(p.total)} points from ${p.bettors} ${p.bettors === 1 ? "person" : "people"}: ${list}`);
}

export function resultMessage(p: Pick<PredictionRow, "outcomes" | "result" | "winning_outcome" | "total">): string {
  const w = p.outcomes.find((o) => o.n === p.winning_outcome);
  const name = w ? `${w.n}) ${w.title}` : "?";
  const r = p.result;
  if (!r || !r.total) return clip(`Prediction result: ${name} wins! Nobody bet this time.`);
  if (r.refunded_all) return clip(`Prediction result: ${name} wins! Nobody bet on it, so everyone got their points back.`);
  const big = r.biggest && r.biggest.profit > 0 ? ` Biggest win: ${r.biggest.username} +${fmtPts(r.biggest.profit)}!` : "";
  return clip(`Prediction result: ${name} wins! ${r.winners} ${r.winners === 1 ? "winner shares" : "winners share"} ${fmtPts(r.total)} points.${big}`);
}

export function cancelMessage(refunded: number): string {
  return refunded
    ? `Prediction cancelled. ${refunded} ${refunded === 1 ? "person got their" : "people got their"} points back.`
    : "Prediction cancelled.";
}

/** Turns the SQL state into the small object the overlay, home card and dashboard draw from. */
export function toView(p: PredictionRow): PredictionView {
  return {
    id: p.id,
    question: p.question,
    status: p.status,
    ends_at: p.ends_at,
    ended_at: p.ended_at,
    total: Number(p.total),
    bettors: Number(p.bettors),
    outcomes: p.outcomes.map((o) => ({
      n: o.n,
      title: o.title,
      total: Number(o.total),
      bettors: Number(o.bettors),
      pct: percent(Number(o.total), Number(p.total)),
      ratio: payoutRatio(Number(o.total), Number(p.total)),
    })),
    winner: p.winning_outcome,
    winners: p.result?.winners ?? 0,
    refunded_all: Boolean(p.result?.refunded_all),
    top: (p.top ?? []).map((t) => ({ username: t.username, payout: Number(t.payout), profit: Number(t.profit) })),
  };
}

/** Should the overlay show this prediction right now? Active ones always; finished ones for RESULT_SECONDS. */
export function isVisible(p: { status: PredStatus; ended_at: string | null }, now = Date.now()): boolean {
  if (p.status === "open" || p.status === "locked") return true;
  if (!p.ended_at) return false;
  return now - new Date(p.ended_at).getTime() < RESULT_SECONDS * 1000;
}

/** Chat reply for a failed bet (null = say nothing). */
export function betErrorMessage(user: string, r: any, outcomeCount?: number): string | null {
  const at = `@${user}`;
  switch (r?.error) {
    case "none":
      return `${at} there's no prediction running right now.`;
    case "closed":
      return `${at} betting is closed for this prediction.`;
    case "outcome":
      return `${at} pick an outcome from 1 to ${r.count ?? outcomeCount ?? "?"}, like !bet 1 100.`;
    case "other_outcome":
      return `${at} you already bet ${fmtPts(r.stake)} on ${r.outcome}) ${r.title}. You can only add more to that one (!bet ${r.outcome} <points>).`;
    case "min":
      return `${at} the minimum bet is ${fmtPts(r.min)} points (you have ${fmtPts(r.points)}).`;
    case "max":
      return `${at} the maximum bet is ${fmtPts(r.max)} points${r.stake ? ` and you already have ${fmtPts(r.stake)} in` : ""}.`;
    case "funds":
      return `${at} you only have ${fmtPts(r.points)} points. Keep chatting to earn more!`;
    case "amount":
      return `${at} type how many points, like !bet 1 100 (or all / half).`;
    case "blocked":
      return null;
    default:
      return null;
  }
}
