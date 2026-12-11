/** Pure helpers for the hype meter (no I/O). Unit tested in test/hype.test.ts. */

export interface HypeBoost {
  multiplier: number;
  until: string;
  reason: string | null;
}

export interface HypeLevelUp {
  level: number;
  points_each: number;
  viewers: number;
  boost_multiplier: number;
  boost_minutes: number;
  boost_applied: boolean;
  boost_until?: string | null;
  announce?: boolean;
  is_max?: boolean;
  at?: string;
}

export interface HypeSessionSummary {
  id: number;
  started_at: string;
  ended_at: string | null;
  end_reason: string | null;
  peak_level: number;
  points_paid: number;
  total_hype?: number;
}

/** What public.hype_status() returns. */
export interface HypeStatus {
  enabled: boolean;
  only_live: boolean;
  is_live: boolean;
  active: boolean;
  session_id: number | null;
  started_at: string | null;
  max_ends_at: string | null;
  peak_level: number | null;
  total_hype: number | null;
  points_paid: number | null;
  hype: number;
  level: number;
  max_level: number;
  goal: number;
  within: number;
  pct: number;
  pct_int: number;
  start_threshold: number;
  decay_starts_at: string | null;
  decay_pct_per_sec: number;
  cooldown_until: string | null;
  boost: HypeBoost | null;
  last_levelup: HypeLevelUp | null;
  last_session: HypeSessionSummary | null;
  now: string;
}

/** What public.hype_add() / hype_tick() return. */
export interface HypeAddResult {
  ok?: boolean;
  added?: number;
  reason?: string;
  started?: boolean;
  announce_start?: boolean;
  levelups?: HypeLevelUp[];
  ended?: HypeSessionSummary | null;
  push?: boolean;
  state?: HypeStatus;
}

/** Overlay widget state (small JSON). null = hidden. */
export type HypeOverlayState =
  | {
      mode: "meter";
      session_id: number;
      level: number;
      max_level: number;
      pct: number;
      goal: number;
      decay_starts_at: string | null;
      decay_pct_per_sec: number;
      max_ends_at: string | null;
      boost: HypeBoost | null;
      levelup: { level: number; at: string; points_each: number; viewers: number; boost_multiplier: number; boost_minutes: number; boost_applied: boolean } | null;
      now: string;
    }
  | { mode: "ended"; peak_level: number; points_paid: number; ended_at: string; boost: HypeBoost | null; now: string }
  | { mode: "boost"; boost: HypeBoost; now: string }
  /** No hype train: the overlay draws nothing, the dashboard Home card still shows the quick boost button. */
  | { mode: "idle"; pct: number; cooldown_until: string | null; waiting_for_live: boolean; now: string };

/** How long the "hype over" card stays on the overlay. */
export const ENDED_VISIBLE_SECONDS = 12;

const ms = (iso: string | null | undefined): number => (iso ? new Date(iso).getTime() : NaN);

export function fmtNum(n: number | null | undefined): string {
  return Math.round(Number(n) || 0).toLocaleString("en-US");
}

/** "1:05" style. */
export function clockText(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "DOUBLE POINTS", "TRIPLE POINTS", "1.5x POINTS". */
export function boostLabel(mult: number): string {
  const m = Number(mult);
  if (m === 2) return "DOUBLE POINTS";
  if (m === 3) return "TRIPLE POINTS";
  if (m === 4) return "QUADRUPLE POINTS";
  return `${Number.isInteger(m) ? m : m.toFixed(1).replace(/\.0$/, "")}x POINTS`;
}

/** Active boost (or null if it has run out by nowMs). */
export function activeBoost(b: HypeBoost | null | undefined, nowMs: number): HypeBoost | null {
  if (!b || !(Number(b.multiplier) > 1)) return null;
  return ms(b.until) > nowMs ? b : null;
}

/** Server time of a status (falls back to the local clock). */
export function serverNow(s: { now?: string } | null | undefined): number {
  const n = ms(s?.now);
  return Number.isFinite(n) ? n : Date.now();
}

/** Builds the overlay state from hype_status(). null only when the meter is off and no boost is running. */
export function hypeOverlayState(s: HypeStatus | null | undefined, nowMs = serverNow(s)): HypeOverlayState | null {
  if (!s) return null;
  const boost = activeBoost(s.boost, nowMs);
  if (s.active && s.session_id != null) {
    const lu = s.last_levelup;
    return {
      mode: "meter",
      session_id: s.session_id,
      level: s.level,
      max_level: s.max_level || 5,
      pct: Math.max(0, Math.min(100, Number(s.pct) || 0)),
      goal: s.goal,
      decay_starts_at: s.decay_starts_at,
      decay_pct_per_sec: Number(s.decay_pct_per_sec) || 0,
      max_ends_at: s.max_ends_at,
      boost,
      levelup: lu && lu.at
        ? {
            level: lu.level,
            at: lu.at,
            points_each: lu.points_each,
            viewers: lu.viewers,
            boost_multiplier: Number(lu.boost_multiplier),
            boost_minutes: lu.boost_minutes,
            boost_applied: lu.boost_applied,
          }
        : null,
      now: s.now,
    };
  }
  const last = s.last_session;
  if (last && last.ended_at && last.peak_level >= 1 && nowMs - ms(last.ended_at) < ENDED_VISIBLE_SECONDS * 1000) {
    return { mode: "ended", peak_level: last.peak_level, points_paid: Number(last.points_paid) || 0, ended_at: last.ended_at, boost, now: s.now };
  }
  if (boost) return { mode: "boost", boost, now: s.now };
  if (!s.enabled) return null;
  const cd = s.cooldown_until && ms(s.cooldown_until) > nowMs ? s.cooldown_until : null;
  return {
    mode: "idle",
    pct: cd ? 0 : Math.max(0, Math.min(100, Number(s.pct) || 0)),
    cooldown_until: cd,
    waiting_for_live: Boolean(s.only_live && !s.is_live),
    now: s.now,
  };
}

// ---------- chat text ----------

export function startMessage(): string {
  return "🔥 A HYPE TRAIN is starting! Chat, follow, sub and gift to fill the meter. Every level pays points to active chatters. Type !hype to check it.";
}

export function levelUpMessage(lu: HypeLevelUp): string {
  const head = lu.is_max || lu.level >= 5 ? `🔥🔥 MAX HYPE! Level ${lu.level} reached!` : `🔥 HYPE LEVEL ${lu.level}!`;
  const parts: string[] = [head];
  if (lu.points_each > 0 && lu.viewers > 0) {
    parts.push(`+${fmtNum(lu.points_each)} points to ${fmtNum(lu.viewers)} active chatter${lu.viewers === 1 ? "" : "s"}.`);
  }
  if (lu.boost_applied && Number(lu.boost_multiplier) > 1 && lu.boost_minutes > 0) {
    parts.push(`${boostLabel(Number(lu.boost_multiplier))} for ${lu.boost_minutes} min!`);
  }
  if (!(lu.is_max || lu.level >= 5)) parts.push("Keep it going!");
  return parts.join(" ").slice(0, 500);
}

/** Chat message when a session ends, or null to stay quiet (nothing reached). */
export function endMessage(e: HypeSessionSummary): string | null {
  if (!e || !(e.peak_level >= 1)) return null;
  const paid = Number(e.points_paid) > 0 ? ` ${fmtNum(e.points_paid)} points paid out.` : "";
  return `The hype train is over! Peak: level ${e.peak_level}.${paid} Thanks chat! 💚`;
}

/** Reply to !hype. */
export function hypeStatusReply(s: HypeStatus, user: string, nowMs = serverNow(s)): string {
  const boost = activeBoost(s.boost, nowMs);
  const boostText = boost ? ` ${boostLabel(Number(boost.multiplier))} active (${clockText((ms(boost.until) - nowMs) / 1000)} left)!` : "";
  let main: string;
  if (!s.enabled) {
    main = "the hype meter is off right now.";
  } else if (s.active) {
    if (s.level >= (s.max_level || 5)) main = `🔥 MAX HYPE: level ${s.level}!`;
    else main = `🔥 hype level ${s.level}/${s.max_level || 5}: ${Math.floor(Number(s.pct) || 0)}% to level ${s.level + 1}.`;
  } else if (s.cooldown_until && ms(s.cooldown_until) > nowMs) {
    main = `the hype train is cooling down. Next one can start in ${clockText((ms(s.cooldown_until) - nowMs) / 1000)}.`;
  } else if (s.only_live && !s.is_live) {
    main = "the hype meter only runs while the stream is live.";
  } else {
    main = "no hype train right now. Chat, follow, sub or gift to start one!";
  }
  return `@${user} ${main}${boostText}`.slice(0, 500);
}

/** The "!word" a message starts with (lowercase, without "!"), or null. */
export function commandWord(content: string): string | null {
  const m = /^!([a-z0-9_]{1,30})\b/i.exec((content || "").trim());
  return m ? m[1].toLowerCase() : null;
}

// ---------- dashboard input ----------

export interface HypeConfig {
  enabled: boolean;
  only_live: boolean;
  announce_start: boolean;
  pts_message: number;
  message_cooldown_seconds: number;
  pts_command: number;
  pts_follow: number;
  pts_sub: number;
  pts_gift: number;
  kicks_per_point: number;
  start_threshold: number;
  decay_delay_seconds: number;
  decay_percent: number;
  decay_interval_seconds: number;
  goals: number[];
  reward_points: number[];
  boost_multiplier: number[];
  boost_minutes: number[];
  announce_levels: boolean[];
  reward_window_seconds: number;
  min_messages: number;
  max_session_seconds: number;
  cooldown_seconds: number;
}

type NumRule = { min: number; max: number; int: boolean; label: string };

const NUMS: Record<string, NumRule> = {
  pts_message: { min: 0, max: 1000, int: true, label: "Hype per chat message" },
  message_cooldown_seconds: { min: 0, max: 3600, int: true, label: "Seconds between counted messages" },
  pts_command: { min: 0, max: 1000, int: true, label: "Hype per !bet or TTS command" },
  pts_follow: { min: 0, max: 10000, int: true, label: "Hype per follow" },
  pts_sub: { min: 0, max: 10000, int: true, label: "Hype per sub" },
  pts_gift: { min: 0, max: 10000, int: true, label: "Hype per gifted sub" },
  kicks_per_point: { min: 1, max: 100000, int: true, label: "Kicks per hype point" },
  start_threshold: { min: 0, max: 100000, int: true, label: "Hype needed to start" },
  decay_delay_seconds: { min: 0, max: 3600, int: true, label: "Quiet seconds before draining" },
  decay_percent: { min: 0, max: 100, int: false, label: "Drain %" },
  decay_interval_seconds: { min: 1, max: 3600, int: true, label: "Drain every (seconds)" },
  reward_window_seconds: { min: 30, max: 3600, int: true, label: "Active chatter window (seconds)" },
  min_messages: { min: 1, max: 5, int: true, label: "Messages needed for rewards" },
  max_session_seconds: { min: 60, max: 14400, int: true, label: "Longest hype train (seconds)" },
  cooldown_seconds: { min: 0, max: 86400, int: true, label: "Cooldown (seconds)" },
};

const ARRS: Record<string, NumRule> = {
  goals: { min: 1, max: 1000000, int: true, label: "Level goals" },
  reward_points: { min: 0, max: 100000, int: true, label: "Level reward points" },
  boost_multiplier: { min: 1, max: 10, int: false, label: "Level boost multiplier" },
  boost_minutes: { min: 0, max: 240, int: true, label: "Level boost minutes" },
};

const BOOLS = ["enabled", "only_live", "announce_start"] as const;

export class ConfigError extends Error {}

function toNum(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "") return Number(v.trim());
  return NaN;
}

function checkNum(v: unknown, r: NumRule, label = r.label): number {
  const n = toNum(v);
  if (!Number.isFinite(n) || (r.int && !Number.isInteger(n)) || n < r.min || n > r.max) {
    throw new ConfigError(`${label} must be ${r.int ? "a whole number" : "a number"} from ${r.min} to ${fmtNum(r.max)}.`);
  }
  return n;
}

/** Validates a (partial) settings update from the dashboard. Throws ConfigError with a plain message. */
export function parseConfigPatch(body: unknown): Partial<HypeConfig> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ConfigError("Missing settings.");
  const b = body as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of BOOLS) {
    if (b[k] === undefined) continue;
    if (typeof b[k] !== "boolean") throw new ConfigError(`${k} must be on or off.`);
    out[k] = b[k];
  }
  for (const [k, r] of Object.entries(NUMS)) {
    if (b[k] === undefined) continue;
    out[k] = checkNum(b[k], r);
  }
  for (const [k, r] of Object.entries(ARRS)) {
    if (b[k] === undefined) continue;
    let arr = b[k];
    if (typeof arr === "string") arr = arr.split(/[,\s]+/).filter(Boolean);
    if (!Array.isArray(arr) || arr.length !== 5) throw new ConfigError(`${r.label}: give exactly 5 values (levels 1 to 5).`);
    out[k] = arr.map((v, i) => checkNum(v, r, `${r.label} (level ${i + 1})`));
  }
  if (b.announce_levels !== undefined) {
    const a = b.announce_levels;
    if (!Array.isArray(a) || a.length !== 5 || a.some((x) => typeof x !== "boolean")) {
      throw new ConfigError("announce_levels must be 5 on/off values.");
    }
    out.announce_levels = a;
  }
  if (Object.keys(out).length === 0) throw new ConfigError("Nothing to save.");
  return out as Partial<HypeConfig>;
}

/** Validates "start a boost now" input. */
export function parseBoost(body: unknown): { multiplier: number; minutes: number } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const multiplier = toNum(b.multiplier);
  const minutes = toNum(b.minutes);
  if (!Number.isFinite(multiplier) || multiplier <= 1 || multiplier > 10) {
    throw new ConfigError("The boost must be more than 1x and at most 10x.");
  }
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 240) {
    throw new ConfigError("The boost must last 1 to 240 minutes.");
  }
  return { multiplier: Math.round(multiplier * 100) / 100, minutes };
}

/** Chat message when the streamer starts a boost from the dashboard. */
export function boostStartMessage(multiplier: number, minutes: number): string {
  return `🔥 ${boostLabel(multiplier)} for the next ${minutes} minute${minutes === 1 ? "" : "s"}! Every chat message earns ${multiplier}x points.`;
}
