/** Pure helpers for the games feature (parsing, validation, chat text). Unit tested. */
import { formatPoints } from "../commands";

export type Bet = { mode: "num"; amount: number } | { mode: "all" | "half"; amount: 0 };

/** Parses "100", "1,000", "2k", "all", "half". Returns null for anything else. */
export function parseAmount(raw: string | undefined): number | null {
  if (!raw) return null;
  const t = raw.toLowerCase().replace(/,/g, "").trim();
  const m = t.match(/^(\d+(?:\.\d+)?)(k|m)?$/);
  if (!m) return null;
  const n = Math.floor(Number(m[1]) * (m[2] === "k" ? 1000 : m[2] === "m" ? 1000000 : 1));
  if (!Number.isSafeInteger(n) || n <= 0 || n > 1e12) return null;
  return n;
}

export function parseBet(raw: string | undefined): Bet | null {
  const t = (raw ?? "").toLowerCase().trim();
  if (t === "all" || t === "allin" || t === "max") return { mode: "all", amount: 0 };
  if (t === "half") return { mode: "half", amount: 0 };
  const n = parseAmount(t);
  return n ? { mode: "num", amount: n } : null;
}

/** Valid Kick-style username (after removing @). */
export function cleanTarget(raw: string | undefined): string | null {
  const t = (raw ?? "").replace(/^@+/, "").trim();
  return /^[A-Za-z0-9_.-]{1,30}$/.test(t) ? t : null;
}

/** "@bob 100" or "100 @bob" -> { target: "bob", amount: 100 }. */
export function parseTargetAmount(args: string[]): { target: string; amount: number } | null {
  if (args.length < 2) return null;
  const [a, b] = args;
  const [who, howMuch] = !a.startsWith("@") && b.startsWith("@") ? [b, a] : [a, b];
  const target = cleanTarget(who);
  const amount = parseAmount(howMuch);
  return target && amount ? { target, amount } : null;
}

// ---------- settings ----------

export interface GamesSettings {
  gamble_enabled: boolean;
  gamble_win_chance: number;
  gamble_min_bet: number;
  gamble_max_bet: number;
  gamble_cooldown_seconds: number;
  gamble_big_win: number;
  duel_enabled: boolean;
  duel_min_bet: number;
  duel_max_bet: number;
  duel_seconds: number;
  give_enabled: boolean;
  give_min: number;
  give_cooldown_seconds: number;
  trivia_reward: number;
  trivia_seconds: number;
  word_reward: number;
  word_seconds: number;
}

const BOOL_FIELDS = ["gamble_enabled", "duel_enabled", "give_enabled"] as const;
/** [min, max, plain-language label] for each number setting. */
const NUM_FIELDS: Record<string, [number, number, string]> = {
  gamble_win_chance: [1, 99, "Gamble win chance"],
  gamble_min_bet: [1, 1e12, "Smallest gamble"],
  gamble_max_bet: [0, 1e12, "Biggest gamble"],
  gamble_cooldown_seconds: [0, 86400, "Gamble wait time"],
  gamble_big_win: [0, 1e12, "Big win amount"],
  duel_min_bet: [1, 1e12, "Smallest duel"],
  duel_max_bet: [0, 1e12, "Biggest duel"],
  duel_seconds: [10, 600, "Time to accept a duel"],
  give_min: [1, 1e12, "Smallest gift"],
  give_cooldown_seconds: [0, 86400, "Give wait time"],
  trivia_reward: [0, 1e9, "Trivia prize"],
  trivia_seconds: [5, 600, "Trivia time"],
  word_reward: [0, 1e9, "Word race prize"],
  word_seconds: [5, 600, "Word race time"],
};

/** Checks a settings update from the dashboard. Returns the clean patch or an error message. */
export function validateSettingsPatch(body: Record<string, unknown>): { patch: Partial<GamesSettings> } | { error: string } {
  const patch: Record<string, unknown> = {};
  for (const f of BOOL_FIELDS) {
    if (f in body) patch[f] = body[f] === true || body[f] === "true" || body[f] === "on";
  }
  for (const [f, [min, max, label]] of Object.entries(NUM_FIELDS)) {
    if (!(f in body)) continue;
    const raw = body[f];
    const n = typeof raw === "number" ? raw : Number(String(raw ?? "").replace(/,/g, "").trim());
    if (raw === "" || raw === null || !Number.isFinite(n) || !Number.isInteger(n)) {
      return { error: `${label} must be a whole number.` };
    }
    if (n < min || n > max) return { error: `${label} must be between ${min} and ${formatPoints(max)}.` };
    patch[f] = n;
  }
  const p = patch as Partial<GamesSettings>;
  if (p.gamble_max_bet && p.gamble_min_bet && p.gamble_max_bet < p.gamble_min_bet) {
    return { error: "Biggest gamble must be 0 (no limit) or at least the smallest gamble." };
  }
  if (p.duel_max_bet && p.duel_min_bet && p.duel_max_bet < p.duel_min_bet) {
    return { error: "Biggest duel must be 0 (no limit) or at least the smallest duel." };
  }
  return { patch: p };
}

/** Accepted answers typed on the dashboard: "Paris, paris france" or one per line. */
export function parseAnswerList(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw.map(String) : String(raw ?? "").split(/[\n,;|]+/);
  const out: string[] = [];
  for (const a of list) {
    const t = a.replace(/\s+/g, " ").trim().slice(0, 100);
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.slice(0, 20);
}

// ---------- chat text ----------

const p = (n: number | string) => formatPoints(n);

export interface GambleResult {
  ok: boolean;
  error?: string;
  won?: boolean;
  bet?: number;
  roll?: number;
  points?: number;
  big?: boolean;
  wait?: number;
  min?: number;
  max?: number;
}

export function gambleReply(user: string, r: GambleResult): string | null {
  if (r.ok) {
    return r.won
      ? `@${user} rolled ${r.roll} and WON ${p(r.bet!)}! You now have ${p(r.points!)} points.`
      : `@${user} rolled ${r.roll} and lost ${p(r.bet!)}. You now have ${p(r.points!)} points.`;
  }
  switch (r.error) {
    case "disabled":
      return `@${user} gambling is turned off right now.`;
    case "cooldown":
      return `@${user} wait ${r.wait}s before gambling again.`;
    case "min":
      return `@${user} the smallest bet is ${p(r.min!)} points.`;
    case "max":
      return `@${user} the biggest bet is ${p(r.max!)} points.`;
    case "funds":
      return `@${user} you have ${p(r.points ?? 0)} points (smallest bet is ${p(r.min ?? 0)}).`;
    default:
      return null;
  }
}
