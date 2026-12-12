import { describe, expect, it, vi } from "vitest";
import {
  claimErrorReply,
  claimReply,
  isDailyCommand,
  nextMilestone,
  nudgeText,
  optionalInt,
  parseMilestones,
  rewardFor,
  shieldReply,
  streakReply,
  validateSettingsPatch,
  type StreakStatus,
} from "../src/features/daily-logic";
import { daily } from "../src/features/daily";

const M = [
  { day: 7, bonus: 250 },
  { day: 30, bonus: 1000 },
  { day: 100, bonus: 5000 },
];
const S = { base_reward: 50, streak_bonus: 10, streak_cap: 30, milestones: M };

describe("reward math", () => {
  it("base + per-day bonus, capped, plus exact-day milestones", () => {
    expect(rewardFor(S, 1).total).toBe(60);
    expect(rewardFor(S, 6).total).toBe(110);
    expect(rewardFor(S, 7)).toEqual({ base: 50, bonus: 70, milestone: 250, total: 370 });
    expect(rewardFor(S, 31).total).toBe(350);
    expect(rewardFor(S, 100).total).toBe(50 + 300 + 5000);
    expect(rewardFor({ ...S, milestones: [] }, 7).total).toBe(120);
  });

  it("finds the next milestone", () => {
    expect(nextMilestone(M, 0)).toEqual({ day: 7, bonus: 250, in: 7 });
    expect(nextMilestone(M, 7)).toEqual({ day: 30, bonus: 1000, in: 23 });
    expect(nextMilestone(M, 100)).toBeNull();
    expect(nextMilestone([], 3)).toBeNull();
  });
});

describe("chat texts", () => {
  it("normal claim", () => {
    expect(claimReply("x", { ok: true, streak: 6, reward: 110 }, M)).toBe("@x +110 points! 🔥 6-day streak. 1 day to the next milestone.");
  });
  it("milestone claim is a shout-out", () => {
    const t = claimReply("x", { ok: true, streak: 7, reward: 370, milestone_bonus: 250, celebrate: "milestone" }, M);
    expect(t).toContain("MILESTONE");
    expect(t).toContain("+370 points (incl. 250 bonus)");
    expect(t).toContain("23 days to the next milestone.");
  });
  it("shield, reset, new best and the end of milestones", () => {
    expect(claimReply("x", { ok: true, streak: 9, reward: 140, shield_used: true }, M)).toContain("shield saved");
    expect(claimReply("x", { ok: true, streak: 1, reward: 60, previous_streak: 12 }, M)).toContain("12-day streak ended");
    expect(claimReply("x", { ok: true, streak: 1, reward: 60, previous_streak: 1 }, M)).not.toContain("ended");
    expect(claimReply("x", { ok: true, streak: 15, reward: 200, celebrate: "best" }, M)).toContain("personal best");
    expect(claimReply("x", { ok: true, streak: 120, reward: 350 }, M)).toContain("legend");
    expect(claimReply("x", { ok: true, streak: 120, reward: 350, milestone_bonus: 0 }, M).length).toBeLessThan(500);
  });
  it("errors", () => {
    expect(claimErrorReply("x", { ok: false, error: "claimed", streak: 4 })).toContain("already claimed");
    expect(claimErrorReply("x", { ok: false, error: "messages", have: 1, need: 3 })).toContain("2 more");
    expect(claimErrorReply("x", { ok: false, error: "offline" })).toContain("live");
    expect(claimErrorReply("x", { ok: false, error: "broadcaster" })).toContain("streamer");
    expect(claimErrorReply("x", { ok: false, error: "blocked" })).toBeNull();
    expect(claimErrorReply("x", { ok: false, error: "off" })).toBeNull();
  });
  it("shield replies", () => {
    expect(shieldReply("x", { ok: true, price: 500, shields: 1, max: 1 })).toContain("for 500 points");
    expect(shieldReply("x", { ok: true, price: 0, shields: 1, max: 2 })).toContain("for free");
    expect(shieldReply("x", { ok: false, error: "funds", price: 500, points: 320 })).toBe("@x a streak shield costs 500 points, you have 320.");
    expect(shieldReply("x", { ok: false, error: "full", shields: 1, max: 1 })).toContain("max 1");
    expect(shieldReply("x", { ok: false, error: "blocked" })).toBeNull();
  });
  it("!streak", () => {
    const base: StreakStatus = {
      username: "x", streak: 12, active_streak: 12, fate: "ok", best: 20, shields: 1, shield_max: 1,
      shield_price: 500, shield_enabled: true, claimed_today: false,
    };
    expect(streakReply("x", null)).toContain("no streak yet");
    expect(streakReply("x", base)).toBe("@x 🔥 12-day streak (best 20) · 🛡️ shield 1/1 · today: not claimed yet, type !daily");
    expect(streakReply("x", { ...base, claimed_today: true, shields: 0 })).toContain("claimed ✅");
    expect(streakReply("x", { ...base, claimed_today: true, shields: 0 })).toContain("!shield, 500 pts");
    expect(streakReply("x", { ...base, fate: "shield" })).toContain("shield will save it");
    expect(streakReply("x", { ...base, fate: "lost" })).toContain("no active streak (best: 20 days)");
  });
  it("nudge", () => {
    expect(nudgeText("x", 12)).toBe("@x don't lose your 12-day streak! Type !daily");
    expect(isDailyCommand("!daily")).toBe(true);
    expect(isDailyCommand("  !CLAIM now")).toBe(true);
    expect(isDailyCommand("!streak")).toBe(true);
    expect(isDailyCommand("!points")).toBe(false);
    expect(isDailyCommand("daily")).toBe(false);
  });
});

describe("settings validation", () => {
  it("accepts good values and ignores unknown fields", () => {
    const v = validateSettingsPatch({ base_reward: "75", live_only: true, foo: 1, shield_price: "1,000" });
    expect(v).toEqual({ patch: { base_reward: 75, shield_price: 1000, live_only: true } });
  });
  it("rejects bad values", () => {
    expect("error" in validateSettingsPatch({ base_reward: -1 })).toBe(true);
    expect("error" in validateSettingsPatch({ base_reward: "" })).toBe(true);
    expect("error" in validateSettingsPatch({ shield_max: 0 })).toBe(true);
    expect("error" in validateSettingsPatch({ min_messages: 2.5 })).toBe(true);
    expect("error" in validateSettingsPatch({ enabled: "yes" })).toBe(true);
  });
  it("milestones", () => {
    expect(parseMilestones([{ day: "30", bonus: "1000" }, { day: "", bonus: "" }, { day: 7, bonus: 250 }])).toEqual([
      { day: 7, bonus: 250 },
      { day: 30, bonus: 1000 },
    ]);
    expect("error" in (parseMilestones([{ day: 7, bonus: 1 }, { day: 7, bonus: 2 }]) as any)).toBe(true);
    expect("error" in (parseMilestones([{ day: 0, bonus: 1 }]) as any)).toBe(true);
    expect("error" in (parseMilestones("7:250") as any)).toBe(true);
    expect(parseMilestones([])).toEqual([]);
  });
  it("optionalInt", () => {
    expect(optionalInt("", 0, 10, "x")).toBeNull();
    expect(optionalInt("3", 0, 10, "x")).toBe(3);
    expect(optionalInt(11, 0, 10, "x")).toEqual({ error: "x must be a whole number from 0 to 10." });
  });
});

describe("feature wiring", () => {
  it("registers commands without clashing with reserved names", () => {
    const names = (daily.commands ?? []).flatMap((c) => [c.name, ...(c.aliases ?? [])]);
    expect(names).toEqual(["daily", "claim", "streak", "shield"]);
    const reserved = ["points", "top", "commands", "voices", "tts", "vote", "v", "poll", "endpoll", "bet", "predict", "bets",
      "join", "enter", "gamble", "roll", "duel", "accept", "decline", "give", "rank", "leaderboard", "lb", "hype"];
    expect(names.filter((n) => reserved.includes(n))).toEqual([]);
    expect(daily.commands!.find((c) => c.name === "streak")!.cooldown).toBe(true);
    expect(daily.commands!.find((c) => c.name === "daily")!.cooldown).toBeFalsy();
  });

  function fakeCtx(results: Record<string, any>) {
    const calls: string[] = [];
    const replies: string[] = [];
    const pushes: unknown[] = [];
    const sb: any = {
      rpc: vi.fn(async (fn: string) => {
        calls.push(fn);
        return { data: results[fn] ?? null, error: null };
      }),
      from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { milestones: M }, error: null }) }) }) }),
    };
    const ctx: any = {
      sb, env: {}, settings: {}, userId: 5, username: "x", isBroadcaster: false, isMod: false, isSubscriber: false,
      messageId: "m", content: "hello",
      say: async () => {}, reply: async (t: string) => void replies.push(t), pushOverlay: async (s: unknown) => void pushes.push(s),
    };
    return { ctx, calls, replies, pushes };
  }

  it("!daily pays, pushes the overlay and replies", async () => {
    const { ctx, pushes } = fakeCtx({
      daily_claim: { ok: true, streak: 7, reward: 370, milestone_bonus: 250, celebrate: "milestone" },
      daily_overlay_state: { claims_today: 1, events: [] },
    });
    const text = await daily.commands![0].run(ctx, [], "");
    expect(text).toContain("MILESTONE");
    expect(pushes).toHaveLength(1);
  });

  it("repeated 'already claimed' stays quiet during the cooldown", async () => {
    const { ctx } = fakeCtx({ daily_claim: { ok: false, error: "claimed", streak: 3 }, try_use_command: false });
    expect(await daily.commands![0].run(ctx, [], "")).toBeNull();
    const { ctx: ctx2 } = fakeCtx({ daily_claim: { ok: false, error: "claimed", streak: 3 }, try_use_command: true });
    expect(await daily.commands![0].run(ctx2, [], "")).toContain("already claimed");
  });

  it("a giveaway winner typing !claim isn't told they already claimed their daily", async () => {
    const pendingWin = (rows: unknown[]) => {
      const q: any = { select: () => q, eq: () => q, gt: () => q, limit: async () => ({ data: rows, error: null }) };
      return q;
    };
    const winner = fakeCtx({ daily_claim: { ok: false, error: "claimed", streak: 3 }, try_use_command: true });
    winner.ctx.content = "!claim";
    winner.ctx.sb.from = (t: string) => (expect(t).toBe("giveaway_winners"), pendingWin([{ id: 1 }]));
    expect(await daily.commands![0].run(winner.ctx, [], "")).toBeNull();
    const viewer = fakeCtx({ daily_claim: { ok: false, error: "claimed", streak: 3 }, try_use_command: true });
    viewer.ctx.content = "!claim";
    viewer.ctx.sb.from = () => pendingWin([]);
    expect(await daily.commands![0].run(viewer.ctx, [], "")).toContain("already claimed");
    // !daily never looks at giveaways.
    const d = fakeCtx({ daily_claim: { ok: false, error: "claimed", streak: 3 }, try_use_command: true });
    d.ctx.content = "!daily";
    d.ctx.sb.from = () => { throw new Error("should not query"); };
    expect(await daily.commands![0].run(d.ctx, [], "")).toContain("already claimed");
  });

  it("nudges once when SQL says so, never on its own commands", async () => {
    const a = fakeCtx({ daily_nudge: 12 });
    await daily.onAnyMessage!(a.ctx);
    expect(a.replies).toEqual(["@x don't lose your 12-day streak! Type !daily"]);
    const b = fakeCtx({ daily_nudge: null });
    await daily.onAnyMessage!(b.ctx);
    expect(b.replies).toEqual([]);
    const c = fakeCtx({ daily_nudge: 12 });
    c.ctx.content = "!daily";
    await daily.onAnyMessage!(c.ctx);
    expect(c.calls).toEqual([]);
  });
});
