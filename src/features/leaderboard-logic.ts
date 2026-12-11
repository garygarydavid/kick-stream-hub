import { HttpError } from "../http";

/** Pure helpers for the leaderboard feature (parsing, formatting). Unit tested. */

export const BOARDS = ["week", "month", "all", "messages", "last_week"] as const;
export type Board = (typeof BOARDS)[number];
/** Boards the overlay can auto-show. */
export const AUTO_BOARDS = ["week", "month", "all", "messages"] as const;

export const BOARD_TITLES: Record<Board, string> = {
  week: "Top this week",
  month: "Top this month",
  all: "Top points (all time)",
  messages: "Most messages this week",
  last_week: "Top last week",
};

export interface BoardRow {
  rank: number;
  kick_user_id: number;
  username: string;
  points: number;
  messages: number;
  tier: string | null;
  emoji: string | null;
}

export interface Tier {
  name: string;
  emoji: string;
  min_points: number;
}

export interface RankInfo {
  username: string;
  lifetime_points: number;
  tier: string | null;
  emoji: string | null;
  next_tier: string | null;
  next_emoji: string | null;
  to_next: number | null;
  week_points: number;
  week_rank: number | null;
}

export interface Rankup {
  kick_user_id: number;
  username: string;
  tier: string;
  emoji: string;
  min_points: number;
  announce: boolean;
}

export interface PrizeWinner {
  place: number;
  username: string;
  prize: number;
  week_points: number;
}

export const fmt = (n: number | string | null | undefined) => Number(n || 0).toLocaleString("en-US");

export function parseBoard(v: unknown, allowed: readonly string[] = BOARDS): Board {
  const s = String(v ?? "").trim().toLowerCase();
  if (!allowed.includes(s)) throw new HttpError(400, "Pick a board: this week, this month or all time.");
  return s as Board;
}

function int(v: unknown, label: string, min: number, max: number): number {
  if (v === "" || v === null || v === undefined) throw new HttpError(400, `${label} is missing.`);
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new HttpError(400, `${label} must be a whole number from ${fmt(min)} to ${fmt(max)}.`);
  }
  return n;
}

function bool(v: unknown): boolean {
  return v === true || v === "true" || v === "on" || v === 1 || v === "1";
}

/** Validates the rank list from the dashboard. Returns it sorted from lowest to highest. */
export function parseTiers(input: unknown): Tier[] {
  if (!Array.isArray(input) || input.length === 0) throw new HttpError(400, "Add at least one rank.");
  if (input.length > 20) throw new HttpError(400, "That's too many ranks (20 at most).");
  const tiers: Tier[] = input.map((t: any, i: number) => {
    const name = String(t?.name ?? "").replace(/\s+/g, " ").trim();
    if (!name) throw new HttpError(400, `Rank ${i + 1} needs a name.`);
    if (name.length > 30) throw new HttpError(400, `Rank name "${name.slice(0, 30)}..." is too long (30 letters max).`);
    const emoji = String(t?.emoji ?? "").trim();
    if (emoji.length > 16) throw new HttpError(400, `The emoji for ${name} is too long.`);
    const min_points = int(t?.min_points, `Points for ${name}`, 0, 1_000_000_000_000);
    return { name, emoji, min_points };
  });
  tiers.sort((a, b) => a.min_points - b.min_points);
  if (tiers[0].min_points !== 0) throw new HttpError(400, "The first rank must start at 0 points.");
  for (let i = 1; i < tiers.length; i++) {
    if (tiers[i].min_points === tiers[i - 1].min_points) {
      throw new HttpError(400, `Two ranks need ${fmt(tiers[i].min_points)} points. Each rank needs a different amount.`);
    }
  }
  const names = new Set(tiers.map((t) => t.name.toLowerCase()));
  if (names.size !== tiers.length) throw new HttpError(400, "Two ranks have the same name.");
  return tiers;
}

export interface LbSettings {
  announce_rankups: boolean;
  show_seconds: number;
  auto_show_minutes: number;
  auto_show_board: string;
  prizes_enabled: boolean;
  prize_1: number;
  prize_2: number;
  prize_3: number;
}

/** Validates a (partial) settings update. Only known fields are kept. */
export function parseSettings(b: any): Partial<LbSettings> {
  const out: Partial<LbSettings> = {};
  if (!b || typeof b !== "object") return out;
  if ("announce_rankups" in b) out.announce_rankups = bool(b.announce_rankups);
  if ("prizes_enabled" in b) out.prizes_enabled = bool(b.prizes_enabled);
  if ("show_seconds" in b) out.show_seconds = int(b.show_seconds, "Show time", 5, 300);
  if ("auto_show_minutes" in b) out.auto_show_minutes = int(b.auto_show_minutes, "Auto-show minutes", 0, 240);
  if ("auto_show_board" in b) out.auto_show_board = parseBoard(b.auto_show_board, AUTO_BOARDS);
  for (const k of ["prize_1", "prize_2", "prize_3"] as const) {
    if (k in b) out[k] = int(b[k], `Prize ${k.slice(-1)}`, 0, 10_000_000);
  }
  return out;
}

/** "@x Gold 🥇 #12 this week, 1,240 points to Platinum" */
export function rankReply(username: string, r: RankInfo | null): string {
  if (!r) return `@${username} I haven't seen you in chat yet. Keep chatting to rank up!`;
  const tier = r.tier ? `${r.tier}${r.emoji ? " " + r.emoji : ""}` : "Unranked";
  const week = r.week_rank ? `#${fmt(r.week_rank)} this week` : "not on this week's board yet";
  const next =
    r.next_tier && r.to_next !== null
      ? `${fmt(r.to_next)} points to ${r.next_tier}`
      : "top rank reached!";
  return `@${username} ${tier} ${week}, ${next}`;
}

/** One-line top list for chat: "Top this week: 1. a (1,200) | 2. b (900)" */
export function boardLine(board: Board, rows: BoardRow[], max = 5): string {
  if (!rows.length) {
    return board === "all" ? "Nobody has points yet. Start chatting!" : "Nobody is on the board this week yet. Start chatting!";
  }
  const value = (r: BoardRow) => (board === "messages" ? `${fmt(r.messages)} msgs` : fmt(r.points));
  const line = `${BOARD_TITLES[board]}: ` + rows.slice(0, max).map((r) => `${r.rank}. ${r.username} (${value(r)})`).join(" | ");
  return line.slice(0, 480);
}

export function rankupMessage(r: Pick<Rankup, "username" | "tier" | "emoji">): string {
  return `🏆 @${r.username} just ranked up to ${r.tier}${r.emoji ? " " + r.emoji : ""}!`;
}

/** Several rank-ups at once (timer catch-up) go into one message to avoid spam. */
export function rankupsMessage(list: Pick<Rankup, "username" | "tier" | "emoji">[]): string | null {
  if (!list.length) return null;
  if (list.length === 1) return rankupMessage(list[0]);
  const parts = list.map((r) => `@${r.username} → ${r.tier}${r.emoji ? " " + r.emoji : ""}`);
  return `🏆 Rank ups! ${parts.join(", ")}`.slice(0, 480);
}

export function prizesMessage(winners: PrizeWinner[]): string {
  const paid = winners.filter((w) => w.prize > 0);
  if (!paid.length) return "🏆 Last week's leaderboard is final! New week, new race!";
  const medal = ["🥇", "🥈", "🥉"];
  const list = paid.map((w) => `${medal[w.place - 1] ?? `#${w.place}`} @${w.username} +${fmt(w.prize)}`).join(" | ");
  return `🏆 Weekly leaderboard prizes: ${list} points! New week, new race. Type !rank to see where you stand.`.slice(0, 480);
}

export const ERRORS: Record<string, string> = {
  disabled: "Weekly prizes are turned off. Turn them on in the prize settings first.",
  already_paid: "Last week's prizes were already paid.",
  nobody: "Nobody earned points last week, so there's nobody to pay.",
  empty: "Add at least one rank.",
  no_zero: "The first rank must start at 0 points.",
};

export function errorText(code: string | undefined): string {
  return (code && ERRORS[code]) || "Something went wrong. Please try again.";
}
