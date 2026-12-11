import { describe, expect, it } from "vitest";
import {
  ConfigError,
  boostLabel,
  boostStartMessage,
  clockText,
  commandWord,
  endMessage,
  hypeOverlayState,
  hypeStatusReply,
  levelUpMessage,
  parseBoost,
  parseConfigPatch,
  type HypeStatus,
} from "../src/features/hype-logic";

const NOW = "2026-12-11T20:00:00.000Z";
const nowMs = Date.parse(NOW);
const plus = (sec: number) => new Date(nowMs + sec * 1000).toISOString();

function status(over: Partial<HypeStatus> = {}): HypeStatus {
  return {
    enabled: true,
    only_live: false,
    is_live: false,
    active: false,
    session_id: null,
    started_at: null,
    max_ends_at: null,
    peak_level: null,
    total_hype: null,
    points_paid: null,
    hype: 0,
    level: 0,
    max_level: 5,
    goal: 100,
    within: 0,
    pct: 0,
    pct_int: 0,
    start_threshold: 20,
    decay_starts_at: null,
    decay_pct_per_sec: 0.2,
    cooldown_until: null,
    boost: null,
    last_levelup: null,
    last_session: null,
    now: NOW,
    ...over,
  };
}

const running = (over: Partial<HypeStatus> = {}) =>
  status({ active: true, session_id: 7, started_at: plus(-60), max_ends_at: plus(840), level: 2, pct: 45.5, pct_int: 45, goal: 500, ...over });

describe("boostLabel / clockText", () => {
  it("names boosts", () => {
    expect(boostLabel(2)).toBe("DOUBLE POINTS");
    expect(boostLabel(3)).toBe("TRIPLE POINTS");
    expect(boostLabel(1.5)).toBe("1.5x POINTS");
    expect(boostLabel(5)).toBe("5x POINTS");
  });
  it("formats clocks", () => {
    expect(clockText(272)).toBe("4:32");
    expect(clockText(-3)).toBe("0:00");
  });
});

describe("hypeOverlayState", () => {
  it("is null when off and nothing running", () => {
    expect(hypeOverlayState(status({ enabled: false }))).toBeNull();
    expect(hypeOverlayState(null)).toBeNull();
  });
  it("is idle when nothing is happening", () => {
    expect(hypeOverlayState(status({ pct: 12 }))).toMatchObject({ mode: "idle", pct: 12, cooldown_until: null });
    expect(hypeOverlayState(status({ cooldown_until: plus(30), pct: 12 }))).toMatchObject({ mode: "idle", pct: 0, cooldown_until: plus(30) });
    expect(hypeOverlayState(status({ only_live: true }))).toMatchObject({ waiting_for_live: true });
  });
  it("shows the meter while a session runs", () => {
    const st = hypeOverlayState(running({ boost: { multiplier: 2, until: plus(300), reason: "x" } }));
    expect(st).toMatchObject({ mode: "meter", session_id: 7, level: 2, pct: 45.5, boost: { multiplier: 2 } });
  });
  it("drops an expired boost", () => {
    const st = hypeOverlayState(running({ boost: { multiplier: 2, until: plus(-1), reason: null } }));
    expect(st).toMatchObject({ mode: "meter", boost: null });
  });
  it("passes the last level-up for the celebration", () => {
    const st = hypeOverlayState(
      running({ last_levelup: { level: 3, at: plus(-2), points_each: 100, viewers: 4, boost_multiplier: 2, boost_minutes: 5, boost_applied: true } }),
    );
    expect(st).toMatchObject({ levelup: { level: 3, viewers: 4, boost_applied: true } });
  });
  it("shows the ended card briefly, only if a level was reached", () => {
    const last = { id: 7, started_at: plus(-300), ended_at: plus(-5), end_reason: "drained", peak_level: 3, points_paid: 900 };
    expect(hypeOverlayState(status({ last_session: last }))).toMatchObject({ mode: "ended", peak_level: 3, points_paid: 900 });
    expect(hypeOverlayState(status({ last_session: { ...last, ended_at: plus(-30) } }))).toMatchObject({ mode: "idle" });
    expect(hypeOverlayState(status({ last_session: { ...last, peak_level: 0 } }))).toMatchObject({ mode: "idle" });
  });
  it("shows a boost-only badge", () => {
    expect(hypeOverlayState(status({ enabled: false, boost: { multiplier: 3, until: plus(60), reason: null } }))).toMatchObject({ mode: "boost" });
  });
});

describe("chat text", () => {
  it("level up", () => {
    const m = levelUpMessage({ level: 3, points_each: 100, viewers: 12, boost_multiplier: 2, boost_minutes: 5, boost_applied: true });
    expect(m).toContain("HYPE LEVEL 3");
    expect(m).toContain("+100 points to 12 active chatters");
    expect(m).toContain("DOUBLE POINTS for 5 min");
    const one = levelUpMessage({ level: 1, points_each: 25, viewers: 1, boost_multiplier: 1, boost_minutes: 0, boost_applied: false });
    expect(one).toContain("1 active chatter.");
    expect(one).not.toContain("POINTS for");
    const max = levelUpMessage({ level: 5, points_each: 250, viewers: 0, boost_multiplier: 3, boost_minutes: 5, boost_applied: false, is_max: true });
    expect(max).toContain("MAX HYPE");
    expect(max).not.toContain("points to");
    expect(max).not.toContain("TRIPLE");
  });
  it("end", () => {
    expect(endMessage({ id: 1, started_at: NOW, ended_at: NOW, end_reason: "drained", peak_level: 0, points_paid: 0 })).toBeNull();
    expect(endMessage({ id: 1, started_at: NOW, ended_at: NOW, end_reason: "drained", peak_level: 4, points_paid: 1234 })).toContain("level 4. 1,234 points");
  });
  it("!hype reply", () => {
    expect(hypeStatusReply(running(), "bob")).toBe("@bob 🔥 hype level 2/5: 45% to level 3.");
    expect(hypeStatusReply(running({ level: 5, pct: 100 }), "bob")).toContain("MAX HYPE");
    expect(hypeStatusReply(running({ boost: { multiplier: 2, until: plus(272), reason: null } }), "bob")).toContain("DOUBLE POINTS active (4:32 left)");
    expect(hypeStatusReply(status({ enabled: false }), "bob")).toContain("off");
    expect(hypeStatusReply(status({ cooldown_until: plus(65) }), "bob")).toContain("1:05");
    expect(hypeStatusReply(status({ only_live: true }), "bob")).toContain("live");
    expect(hypeStatusReply(status(), "bob")).toContain("no hype train");
  });
  it("boost start", () => {
    expect(boostStartMessage(2, 10)).toContain("DOUBLE POINTS for the next 10 minutes");
  });
});

describe("commandWord", () => {
  it("finds the command", () => {
    expect(commandWord("!Bet 1 500")).toBe("bet");
    expect(commandWord("  !gary hello")).toBe("gary");
    expect(commandWord("hello !bet")).toBeNull();
    expect(commandWord("!")).toBeNull();
  });
});

describe("parseConfigPatch", () => {
  it("accepts valid input (strings too)", () => {
    const p = parseConfigPatch({
      enabled: false,
      pts_message: "2",
      decay_percent: 2.5,
      goals: [100, 250, 500, 900, 1500],
      boost_multiplier: "1, 1, 2, 1, 3",
    });
    expect(p).toEqual({ enabled: false, pts_message: 2, decay_percent: 2.5, goals: [100, 250, 500, 900, 1500], boost_multiplier: [1, 1, 2, 1, 3] });
  });
  it("rejects bad input", () => {
    expect(() => parseConfigPatch(null)).toThrow(ConfigError);
    expect(() => parseConfigPatch({})).toThrow("Nothing to save");
    expect(() => parseConfigPatch({ enabled: "yes" })).toThrow(ConfigError);
    expect(() => parseConfigPatch({ pts_message: 1.5 })).toThrow("whole number");
    expect(() => parseConfigPatch({ pts_message: -1 })).toThrow(ConfigError);
    expect(() => parseConfigPatch({ kicks_per_point: 0 })).toThrow(ConfigError);
    expect(() => parseConfigPatch({ goals: [100, 200] })).toThrow("exactly 5");
    expect(() => parseConfigPatch({ goals: [100, 0, 1, 1, 1] })).toThrow("level 2");
    expect(() => parseConfigPatch({ boost_multiplier: [1, 1, 11, 1, 1] })).toThrow(ConfigError);
    expect(() => parseConfigPatch({ min_messages: 6 })).toThrow(ConfigError);
    expect(() => parseConfigPatch({ announce_levels: [true] })).toThrow(ConfigError);
  });
});

describe("parseBoost", () => {
  it("validates", () => {
    expect(parseBoost({ multiplier: 2, minutes: 10 })).toEqual({ multiplier: 2, minutes: 10 });
    expect(parseBoost({ multiplier: "1.5", minutes: "5" })).toEqual({ multiplier: 1.5, minutes: 5 });
    expect(() => parseBoost({ multiplier: 1, minutes: 10 })).toThrow(ConfigError);
    expect(() => parseBoost({ multiplier: 11, minutes: 10 })).toThrow(ConfigError);
    expect(() => parseBoost({ multiplier: 2, minutes: 0 })).toThrow(ConfigError);
    expect(() => parseBoost({ multiplier: 2, minutes: 2.5 })).toThrow(ConfigError);
    expect(() => parseBoost(null)).toThrow(ConfigError);
  });
});
