import { HttpError } from "../http";
import { formatPoints } from "../commands";

/** Pure helpers for giveaways (input checks and chat messages). Unit tested in test/giveaways.test.ts. */

export interface CreateInput {
  prize: string;
  prize_points: number;
  entry_cost: number;
  subs_only: boolean;
  /** Entry timer in seconds, 0 = no timer. */
  duration_seconds: number;
  num_winners: number;
  claim_seconds: number;
}

export interface GiveawayInfo {
  prize: string;
  prize_points: number;
  entry_cost: number;
  subs_only: boolean;
  num_winners: number;
  claim_seconds: number;
  /** Entry timer in seconds (0 = none). */
  duration_seconds?: number;
}

export interface JoinResult {
  ok: boolean;
  error?: "none" | "closed" | "subs_only" | "already" | "broadcaster" | "funds";
  cost?: number;
  points?: number;
  price?: number;
  need?: number;
}

const MAX_POINTS = 1_000_000_000;

function num(value: unknown, label: string, min: number, max: number, fallback: number, integer = true): number {
  if (value === undefined || value === null || value === "") return fallback;
  const n = typeof value === "number" ? value : Number(String(value).replace(/,/g, "").trim());
  if (!Number.isFinite(n)) throw new HttpError(400, `${label} must be a number.`);
  if (integer && !Number.isInteger(n)) throw new HttpError(400, `${label} must be a whole number.`);
  if (n < min || n > max) throw new HttpError(400, `${label} must be between ${formatPoints(min)} and ${formatPoints(max)}.`);
  return n;
}

/** Checks the dashboard's "Start a giveaway" form. Timer comes as minutes (duration_minutes) or seconds. */
export function parseCreateInput(body: any): CreateInput {
  const b = body && typeof body === "object" ? body : {};
  const prize = String(b.prize ?? "").replace(/\s+/g, " ").trim();
  if (!prize) throw new HttpError(400, "Type what the prize is.");
  if (prize.length > 200) throw new HttpError(400, "The prize text is too long (200 characters max).");
  let duration: number;
  if (b.duration_minutes !== undefined && b.duration_minutes !== null && b.duration_minutes !== "") {
    duration = Math.round(num(b.duration_minutes, "Entry timer", 0, 24 * 60, 0, false) * 60);
  } else {
    duration = num(b.duration_seconds, "Entry timer", 0, 24 * 3600, 0);
  }
  if (duration > 0 && duration < 10) throw new HttpError(400, "The entry timer must be at least 10 seconds.");
  return {
    prize,
    prize_points: num(b.prize_points, "Prize points", 0, MAX_POINTS, 0),
    entry_cost: num(b.entry_cost, "Entry cost", 0, MAX_POINTS, 0),
    subs_only: b.subs_only === true || b.subs_only === "true" || b.subs_only === "on",
    duration_seconds: duration,
    num_winners: num(b.num_winners, "Number of winners", 1, 10, 1),
    claim_seconds: num(b.claim_seconds, "Claim time", 0, 3600, 60),
  };
}

/** "90 seconds", "1 minute", "2 minutes 30 seconds". */
export function durationText(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  const part = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (m === 0) return part(r, "second");
  if (m < 10 && r) return `${part(m, "minute")} ${part(r, "second")}`;
  return part(Math.round(s / 60), "minute");
}

function prizeText(g: Pick<GiveawayInfo, "prize" | "prize_points">): string {
  return g.prize_points > 0 ? `${g.prize} (+${formatPoints(g.prize_points)} points)` : g.prize;
}

function cut(s: string): string {
  return s.length > 500 ? s.slice(0, 497) + "..." : s;
}

export function startMessage(g: GiveawayInfo): string {
  const parts = [`GIVEAWAY: ${prizeText(g)}!`];
  let how = "Type !join to enter";
  if (g.entry_cost > 0) how += ` (costs ${formatPoints(g.entry_cost)} points)`;
  if (g.subs_only) how += ", subscribers only";
  parts.push(how + ".");
  if (g.num_winners > 1) parts.push(`${g.num_winners} winners.`);
  if (g.duration_seconds && g.duration_seconds > 0) parts.push(`Entries close in ${durationText(g.duration_seconds)}.`);
  return cut(parts.join(" "));
}

export function closeMessage(prize: string, entries: number): string {
  if (entries === 0) return cut(`Giveaway entries are closed for ${prize}. Nobody entered.`);
  return cut(`Giveaway entries are closed! ${formatPoints(entries)} ${entries === 1 ? "entry" : "entries"} for ${prize}. Drawing soon...`);
}

/** One message for everyone drawn at once: "@a won X! Type in chat within 60s to claim". */
export function winnersMessage(names: string[], g: Pick<GiveawayInfo, "prize" | "prize_points" | "claim_seconds">, reroll = false): string {
  if (!names.length) return "";
  const who = names.map((n) => `@${n}`).join(", ");
  const prefix = reroll ? "Reroll! " : "";
  const claim = g.claim_seconds > 0
    ? ` Type anything in chat within ${g.claim_seconds}s to claim.`
    : "";
  return cut(`${prefix}${who} won ${prizeText(g)}!${claim}`);
}

export function claimMessage(username: string, prize: string, prizePoints: number): string {
  const pts = prizePoints > 0 ? ` +${formatPoints(prizePoints)} points added.` : "";
  return cut(`@${username} claimed ${prize}!${pts} GG`);
}

export function noShowMessage(names: string[]): string {
  if (!names.length) return "";
  const who = names.map((n) => `@${n}`).join(", ");
  return cut(`${who} didn't claim in time. The streamer can reroll.`);
}

export function cancelMessage(prize: string, refunded: number): string {
  return cut(`The giveaway for ${prize} was cancelled.${refunded > 0 ? " Everyone who paid to enter got their points back." : ""}`);
}

/** What the bot says after !join (null = stay quiet). */
export function joinReply(username: string, r: JoinResult): string | null {
  if (r.ok) {
    if (r.cost && r.cost > 0) return `@${username} you're in! ${formatPoints(r.cost)} points spent, ${formatPoints(r.points ?? 0)} left.`;
    return null;
  }
  switch (r.error) {
    case "closed":
      return `@${username} sorry, entries are closed.`;
    case "subs_only":
      return `@${username} this giveaway is for subscribers only.`;
    case "funds":
      return `@${username} you need ${formatPoints(r.need ?? 0)} more points to enter (entry costs ${formatPoints(r.price ?? 0)}, you have ${formatPoints(r.points ?? 0)}).`;
    default:
      // none, already, broadcaster: stay quiet to avoid spam
      return null;
  }
}

/** Plain-language messages for SQL error codes shown on the dashboard. */
export function errorText(code: string | undefined): string {
  switch (code) {
    case "active":
      return "A giveaway is already running. Finish or cancel it first.";
    case "none":
      return "There's no giveaway running.";
    case "finished":
      return "That giveaway is already over.";
    case "full":
      return "All winners are already picked. Use Reroll to replace someone.";
    case "no_entries":
      return "Nobody entered, so there's no one to draw.";
    case "no_one_left":
      return "Everyone who entered has already been picked.";
    case "not_drawn":
      return "Draw a winner first.";
    case "nothing_to_reroll":
      return "There's nobody to reroll (no one missed their claim).";
    default:
      return "Something went wrong. Try again.";
  }
}

/** Escapes a search string for a PostgREST ilike pattern. */
export function likePattern(search: string): string {
  return `%${search.replace(/[%_\\]/g, "\\$&")}%`;
}
