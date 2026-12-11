/**
 * Pure helpers for the daily claims feature (chat texts, milestone math, settings validation).
 * Everything that touches the database is in daily.ts / supabase/migrations/009_daily.sql.
 */

export interface Milestone {
  day: number;
  bonus: number;
}

export interface DailySettings {
  enabled: boolean;
  base_reward: number;
  streak_bonus: number;
  streak_cap: number;
  milestones: Milestone[];
  min_messages: number;
  live_only: boolean;
  skip_empty_days: boolean;
  shield_enabled: boolean;
  shield_price: number;
  shield_max: number;
  nudge_enabled: boolean;
  nudge_min_streak: number;
  best_card_min: number;
  overlay_pill: boolean;
}

/** What daily_claim() returns. */
export interface ClaimResult {
  ok: boolean;
  error?: "off" | "broadcaster" | "blocked" | "offline" | "claimed" | "messages";
  username?: string;
  streak?: number;
  previous_streak?: number;
  best?: number;
  new_best?: boolean;
  reward?: number;
  milestone_bonus?: number;
  shield_used?: boolean;
  shields?: number;
  celebrate?: "milestone" | "best" | null;
  have?: number;
  need?: number;
}

/** What daily_buy_shield() returns. */
export interface ShieldResult {
  ok: boolean;
  error?: "off" | "broadcaster" | "blocked" | "full" | "funds";
  shields?: number;
  max?: number;
  price?: number;
  points?: number;
}

/** What daily_status() returns (null if the viewer was never seen). */
export interface StreakStatus {
  username: string;
  streak: number;
  active_streak: number;
  fate: "ok" | "shield" | "lost";
  best: number;
  shields: number;
  shield_max: number;
  shield_price: number;
  shield_enabled: boolean;
  claimed_today: boolean;
}

/** Commands of this feature (the chat nudge ignores them). */
export const DAILY_COMMANDS = ["daily", "claim", "streak", "shield"];

const n = (v: unknown) => Number(v) || 0;
const fmt = (v: number) => Math.round(v).toLocaleString("en-US");
const days = (d: number) => `${d} day${d === 1 ? "" : "s"}`;

/** The next milestone strictly after this streak, or null if there is none. */
export function nextMilestone(milestones: Milestone[], streak: number): (Milestone & { in: number }) | null {
  const next = [...(milestones ?? [])].filter((m) => m.day > streak).sort((a, b) => a.day - b.day)[0];
  return next ? { ...next, in: next.day - streak } : null;
}

/** Reward for a streak day, same math as daily_claim() in SQL. */
export function rewardFor(s: Pick<DailySettings, "base_reward" | "streak_bonus" | "streak_cap" | "milestones">, streak: number) {
  const base = n(s.base_reward);
  const bonus = n(s.streak_bonus) * Math.min(streak, n(s.streak_cap));
  const milestone = Math.max(0, ...(s.milestones ?? []).filter((m) => m.day === streak).map((m) => n(m.bonus)));
  return { base, bonus, milestone, total: base + bonus + milestone };
}

function nextText(milestones: Milestone[], streak: number): string {
  const next = nextMilestone(milestones, streak);
  if (!next) return "Every milestone done, legend! Keep it going!";
  return `${days(next.in)} to the next milestone.`;
}

/** Chat reply for a successful !daily. */
export function claimReply(user: string, r: ClaimResult, milestones: Milestone[]): string {
  const streak = n(r.streak);
  const reward = fmt(n(r.reward));
  const extras: string[] = [];
  if (r.shield_used) extras.push("🛡️ Your shield saved your streak!");
  if (streak === 1 && n(r.previous_streak) >= 2) extras.push(`(Your ${n(r.previous_streak)}-day streak ended, new one started.)`);
  if (r.celebrate === "best") extras.push("New personal best! 🏆");
  const extra = extras.length ? " " + extras.join(" ") : "";
  if (n(r.milestone_bonus) > 0) {
    return `🎉 MILESTONE! @${user} hit a ${streak}-day streak: +${reward} points (incl. ${fmt(n(r.milestone_bonus))} bonus)!${extra} ${nextText(milestones, streak)}`;
  }
  return `@${user} +${reward} points! 🔥 ${streak}-day streak.${extra} ${nextText(milestones, streak)}`;
}

/** Chat reply when !daily didn't pay (null = stay quiet). */
export function claimErrorReply(user: string, r: ClaimResult): string | null {
  switch (r.error) {
    case "claimed":
      return `@${user} you already claimed today ✅ 🔥 ${n(r.streak)}-day streak. Come back next stream!`;
    case "messages": {
      const left = Math.max(1, n(r.need) - n(r.have));
      return `@${user} chat a bit first! !daily unlocks after ${n(r.need)} messages today (${left} more to go).`;
    }
    case "offline":
      return `@${user} !daily only works while the stream is live.`;
    case "broadcaster":
      return `@${user} you're the streamer, the daily points are for your viewers 😄`;
    default:
      return null; // off, blocked
  }
}

/** Chat reply for !shield. */
export function shieldReply(user: string, r: ShieldResult): string | null {
  if (r.ok) {
    const price = n(r.price) > 0 ? `for ${fmt(n(r.price))} points` : "for free";
    return `@${user} 🛡️ streak shield bought ${price}! It saves your streak if you miss one day (${n(r.shields)}/${n(r.max)}).`;
  }
  switch (r.error) {
    case "full":
      return `@${user} you already have ${n(r.shields)} streak shield${n(r.shields) === 1 ? "" : "s"} (max ${n(r.max)}).`;
    case "funds":
      return `@${user} a streak shield costs ${fmt(n(r.price))} points, you have ${fmt(n(r.points))}.`;
    case "off":
      return `@${user} streak shields are turned off right now.`;
    case "broadcaster":
      return `@${user} you're the streamer, no shield needed 😄`;
    default:
      return null;
  }
}

/** Chat reply for !streak. */
export function streakReply(user: string, s: StreakStatus | null): string {
  if (!s || (s.streak <= 0 && s.best <= 0)) return `@${user} no streak yet. Type !daily to start one!`;
  let shield = "";
  if (s.shields > 0) shield = ` · 🛡️ shield ${s.shields}/${s.shield_max}`;
  else if (s.shield_enabled) shield = ` · no shield (!shield, ${fmt(s.shield_price)} pts)`;
  if (s.fate === "lost") {
    return `@${user} no active streak (best: ${s.best} days)${shield}. Type !daily to start a new one!`;
  }
  const today = s.claimed_today
    ? "today: claimed ✅"
    : s.fate === "shield"
      ? "today: not claimed, your shield will save it if you !daily now"
      : "today: not claimed yet, type !daily";
  return `@${user} 🔥 ${s.streak}-day streak (best ${s.best})${shield} · ${today}`;
}

/** The once-a-day reminder. */
export function nudgeText(user: string, streak: number): string {
  return `@${user} don't lose your ${streak}-day streak! Type !daily`;
}

/** True if the message is one of this feature's commands (the nudge ignores those). */
export function isDailyCommand(content: string): boolean {
  const m = /^\s*!([a-z0-9_]+)/i.exec(content || "");
  return Boolean(m && DAILY_COMMANDS.includes(m[1].toLowerCase()));
}

const INT_FIELDS: Record<string, [number, number, string]> = {
  base_reward: [0, 1_000_000, "Base reward"],
  streak_bonus: [0, 100_000, "Bonus per streak day"],
  streak_cap: [0, 3650, "Bonus stops growing after"],
  min_messages: [0, 1000, "Messages before claiming"],
  shield_price: [0, 100_000_000, "Shield price"],
  shield_max: [1, 10, "Most shields a viewer can hold"],
  nudge_min_streak: [1, 10000, "Remind from streak"],
  best_card_min: [1, 10000, "New best card from"],
};
const BOOL_FIELDS = ["enabled", "live_only", "skip_empty_days", "shield_enabled", "nudge_enabled", "overlay_pill"];

/** Parses milestones from an array of {day, bonus} (blank rows are skipped). */
export function parseMilestones(v: unknown): Milestone[] | { error: string } {
  if (!Array.isArray(v)) return { error: "Milestones must be a list." };
  const out: Milestone[] = [];
  for (const row of v) {
    if (!row || typeof row !== "object") return { error: "Bad milestone." };
    const dRaw = (row as any).day;
    const bRaw = (row as any).bonus;
    if ((dRaw === "" || dRaw == null) && (bRaw === "" || bRaw == null)) continue;
    if (bRaw === "" || bRaw == null) return { error: "Each milestone needs a bonus amount (use 0 for a shout-out only)." };
    if (dRaw === "" || dRaw == null) return { error: "Each milestone needs a day." };
    const day = Number(dRaw);
    const bonus = Number(bRaw);
    if (!Number.isInteger(day) || day < 1 || day > 10000) return { error: "Milestone days must be whole numbers from 1 to 10000." };
    if (!Number.isInteger(bonus) || bonus < 0 || bonus > 10_000_000) return { error: "Milestone bonus must be a whole number from 0 to 10,000,000." };
    if (out.some((m) => m.day === day)) return { error: `Day ${day} is listed twice in the milestones.` };
    out.push({ day, bonus });
  }
  if (out.length > 10) return { error: "At most 10 milestones." };
  return out.sort((a, b) => a.day - b.day);
}

/** Validates a settings patch from the dashboard. Unknown fields are ignored. */
export function validateSettingsPatch(body: Record<string, unknown>): { patch: Partial<DailySettings> } | { error: string } {
  const patch: Record<string, unknown> = {};
  for (const [key, [min, max, label]] of Object.entries(INT_FIELDS)) {
    if (!(key in body)) continue;
    const raw = body[key];
    const v = typeof raw === "string" ? Number(raw.trim().replace(/,/g, "")) : Number(raw);
    if (raw === "" || raw === null || !Number.isInteger(v) || v < min || v > max) {
      return { error: `${label} must be a whole number from ${min.toLocaleString("en-US")} to ${max.toLocaleString("en-US")}.` };
    }
    patch[key] = v;
  }
  for (const key of BOOL_FIELDS) {
    if (!(key in body)) continue;
    const raw = body[key];
    if (typeof raw !== "boolean") return { error: `${key} must be true or false.` };
    patch[key] = raw;
  }
  if ("milestones" in body) {
    const m = parseMilestones(body.milestones);
    if ("error" in m) return m;
    patch.milestones = m;
  }
  return { patch: patch as Partial<DailySettings> };
}

/** Parses a whole number in a range for the dashboard fix-up form (null/blank = leave as is). */
export function optionalInt(v: unknown, min: number, max: number, label: string): number | null | { error: string } {
  if (v === undefined || v === null || v === "") return null;
  const x = Number(v);
  if (!Number.isInteger(x) || x < min || x > max) return { error: `${label} must be a whole number from ${min} to ${max}.` };
  return x;
}
