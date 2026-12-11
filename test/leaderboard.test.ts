import { describe, expect, it, vi } from "vitest";
import {
  boardLine,
  errorText,
  parseBoard,
  parseSettings,
  parseTiers,
  prizesMessage,
  rankReply,
  rankupMessage,
  rankupsMessage,
  type BoardRow,
} from "../src/features/leaderboard-logic";
import { leaderboard } from "../src/features/leaderboard";
import { HttpError } from "../src/http";

const row = (rank: number, username: string, points: number, messages = 0): BoardRow => ({
  rank, kick_user_id: rank, username, points, messages, tier: "Gold", emoji: "🥇",
});

describe("parseBoard", () => {
  it("accepts known boards", () => {
    expect(parseBoard("WEEK")).toBe("week");
    expect(parseBoard(" all ")).toBe("all");
    expect(parseBoard("last_week")).toBe("last_week");
  });
  it("rejects others", () => {
    expect(() => parseBoard("year")).toThrow(HttpError);
    expect(() => parseBoard("last_week", ["week", "month"])).toThrow(HttpError);
    expect(() => parseBoard(undefined)).toThrow(HttpError);
  });
});

describe("parseTiers", () => {
  it("cleans and sorts", () => {
    expect(parseTiers([
      { name: " Gold  Star ", emoji: "🥇", min_points: "15000" },
      { name: "Rookie", emoji: "", min_points: 0 },
    ])).toEqual([
      { name: "Rookie", emoji: "", min_points: 0 },
      { name: "Gold Star", emoji: "🥇", min_points: 15000 },
    ]);
  });
  it("needs a 0 tier, unique points and names, sane values", () => {
    expect(() => parseTiers([])).toThrow(/at least one/);
    expect(() => parseTiers("x")).toThrow(HttpError);
    expect(() => parseTiers([{ name: "A", min_points: 5 }])).toThrow(/start at 0/);
    expect(() => parseTiers([{ name: "A", min_points: 0 }, { name: "B", min_points: 0 }])).toThrow(/different/);
    expect(() => parseTiers([{ name: "A", min_points: 0 }, { name: "a", min_points: 9 }])).toThrow(/same name/);
    expect(() => parseTiers([{ name: "", min_points: 0 }])).toThrow(/needs a name/);
    expect(() => parseTiers([{ name: "A", min_points: -1 }])).toThrow(/whole number/);
    expect(() => parseTiers([{ name: "A", min_points: 1.5 }])).toThrow(/whole number/);
    expect(() => parseTiers([{ name: "A", min_points: "" }])).toThrow(/missing/);
    expect(() => parseTiers([{ name: "x".repeat(31), min_points: 0 }])).toThrow(/too long/);
    expect(() => parseTiers(Array.from({ length: 21 }, (_, i) => ({ name: `T${i}`, min_points: i })))).toThrow(/too many/);
  });
});

describe("parseSettings", () => {
  it("keeps only known fields and converts form values", () => {
    expect(parseSettings({ prizes_enabled: "on", prize_1: "7000", auto_show_minutes: "0", auto_show_board: "month", junk: 1 }))
      .toEqual({ prizes_enabled: true, prize_1: 7000, auto_show_minutes: 0, auto_show_board: "month" });
    expect(parseSettings({ announce_rankups: false })).toEqual({ announce_rankups: false });
    expect(parseSettings(null)).toEqual({});
  });
  it("rejects bad values", () => {
    expect(() => parseSettings({ show_seconds: 2 })).toThrow(HttpError);
    expect(() => parseSettings({ auto_show_minutes: 999 })).toThrow(HttpError);
    expect(() => parseSettings({ prize_2: -5 })).toThrow(HttpError);
    expect(() => parseSettings({ auto_show_board: "last_week" })).toThrow(HttpError);
  });
});

describe("chat text", () => {
  const info = {
    username: "x", lifetime_points: 13760, tier: "Gold", emoji: "🥇", next_tier: "Platinum", next_emoji: "💠",
    to_next: 1240, week_points: 500, week_rank: 12,
  };
  it("!rank", () => {
    expect(rankReply("x", info)).toBe("@x Gold 🥇 #12 this week, 1,240 points to Platinum");
    expect(rankReply("x", { ...info, week_rank: null })).toBe("@x Gold 🥇 not on this week's board yet, 1,240 points to Platinum");
    expect(rankReply("x", { ...info, next_tier: null, to_next: null })).toContain("top rank reached!");
    expect(rankReply("x", null)).toContain("haven't seen you");
  });
  it("!leaderboard", () => {
    expect(boardLine("week", [row(1, "a", 1200), row(2, "b", 900)])).toBe("Top this week: 1. a (1,200) | 2. b (900)");
    expect(boardLine("messages", [row(1, "a", 5, 30)])).toBe("Most messages this week: 1. a (30 msgs)");
    expect(boardLine("week", [])).toContain("Nobody");
    const many = Array.from({ length: 9 }, (_, i) => row(i + 1, `u${i}`, 10));
    expect(boardLine("week", many).split("|")).toHaveLength(5);
  });
  it("rank-ups", () => {
    expect(rankupMessage({ username: "x", tier: "Gold", emoji: "" })).toBe("🏆 @x just ranked up to Gold!");
    expect(rankupsMessage([])).toBeNull();
    expect(rankupsMessage([{ username: "a", tier: "Gold", emoji: "🥇" }])).toBe("🏆 @a just ranked up to Gold 🥇!");
    expect(rankupsMessage([{ username: "a", tier: "Gold", emoji: "" }, { username: "b", tier: "Silver", emoji: "" }]))
      .toBe("🏆 Rank ups! @a → Gold, @b → Silver");
    const lots = Array.from({ length: 100 }, (_, i) => ({ username: `user${i}`, tier: "Bronze", emoji: "🥉" }));
    expect(rankupsMessage(lots)!.length).toBeLessThanOrEqual(480);
  });
  it("prizes", () => {
    const m = prizesMessage([
      { place: 1, username: "a", prize: 5000, week_points: 1 },
      { place: 2, username: "b", prize: 0, week_points: 1 },
      { place: 3, username: "c", prize: 1000, week_points: 1 },
    ]);
    expect(m).toContain("🥇 @a +5,000");
    expect(m).not.toContain("@b");
    expect(m).toContain("🥉 @c +1,000");
    expect(prizesMessage([])).toContain("final");
  });
  it("errors", () => {
    expect(errorText("already_paid")).toContain("already");
    expect(errorText("weird")).toContain("went wrong");
  });
});

/** Minimal fake ctx: rpc answers come from a map. */
function fakeCtx(answers: Record<string, any>) {
  const calls: { fn: string; args: any }[] = [];
  const said: string[] = [];
  const pushed: unknown[] = [];
  const ctx: any = {
    settings: { is_live: true },
    sb: {
      rpc: vi.fn(async (fn: string, args: any) => {
        calls.push({ fn, args });
        const a = answers[fn];
        return { data: typeof a === "function" ? a(args) : a ?? null, error: null };
      }),
    },
    say: async (t: string) => void said.push(t),
    pushOverlay: async (s: unknown) => void pushed.push(s),
    userId: 7,
    username: "x",
  };
  return { ctx, calls, said, pushed };
}

describe("feature wiring", () => {
  it("registers !rank and !leaderboard/!lb with cooldowns", () => {
    const names = leaderboard.commands!.map((c) => [c.name, ...(c.aliases ?? [])]).flat();
    expect(names).toEqual(["rank", "leaderboard", "lb"]);
    expect(leaderboard.commands!.every((c) => c.cooldown && !c.modOnly)).toBe(true);
  });

  it("onAnyMessage stays quiet when nothing changed", async () => {
    const { ctx, said, pushed, calls } = fakeCtx({ lb_check_rankup: null });
    await leaderboard.onAnyMessage!(ctx);
    expect(calls.map((c) => c.fn)).toEqual(["lb_check_rankup"]);
    expect(said).toEqual([]);
    expect(pushed).toEqual([]);
  });

  it("onAnyMessage announces a rank-up and pushes the overlay", async () => {
    const { ctx, said, pushed } = fakeCtx({
      lb_check_rankup: { username: "x", tier: "Gold", emoji: "🥇", announce: true },
      lb_overlay_state: { now: "t", board: null, rankups: [{ id: 1 }] },
    });
    await leaderboard.onAnyMessage!(ctx);
    expect(said).toEqual(["🏆 @x just ranked up to Gold 🥇!"]);
    expect(pushed).toEqual([{ now: "t", board: null, rankups: [{ id: 1 }] }]);
  });

  it("tick combines catch-up rank-ups and auto-shows", async () => {
    const { ctx, said, pushed } = fakeCtx({
      lb_catch_up: [
        { username: "a", tier: "Gold", emoji: "", announce: true },
        { username: "b", tier: "Bronze", emoji: "", announce: false },
      ],
      lb_auto_show: true,
      lb_overlay_state: { now: "t", board: { board: "week", rows: [] }, rankups: [] },
    });
    await leaderboard.tick!(ctx);
    expect(said).toEqual(["🏆 @a just ranked up to Gold!"]);
    expect(pushed).toHaveLength(2);
    expect((pushed[1] as any).board.title).toBe("Top this week");
  });

  it("!rank replies with the formatted rank", async () => {
    const { ctx } = fakeCtx({
      lb_viewer_rank: { username: "x", tier: "Gold", emoji: "🥇", next_tier: "Platinum", to_next: 1240, week_rank: 12, week_points: 3, lifetime_points: 1 },
    });
    const rank = leaderboard.commands!.find((c) => c.name === "rank")!;
    expect(await rank.run(ctx, [], "")).toBe("@x Gold 🥇 #12 this week, 1,240 points to Platinum");
  });

  it("pay-prizes reports errors in plain words", async () => {
    const { ctx, said } = fakeCtx({ lb_pay_weekly_prizes: { ok: false, error: "already_paid" } });
    ctx.body = {};
    await expect(leaderboard.api!(ctx, "POST", "pay-prizes")).rejects.toThrow(/already paid/);
    expect(said).toEqual([]);
  });

  it("show validates the board and seconds", async () => {
    const { ctx } = fakeCtx({ lb_show: "2030-01-01T00:00:00Z" });
    ctx.body = { board: "nope", seconds: 30 };
    await expect(leaderboard.api!(ctx, "POST", "show")).rejects.toThrow(HttpError);
    ctx.body = { board: "week", seconds: 3 };
    await expect(leaderboard.api!(ctx, "POST", "show")).rejects.toThrow(/5 to 300/);
  });
});
