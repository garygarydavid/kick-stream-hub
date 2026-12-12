import { describe, expect, it } from "vitest";
import { predictions } from "../src/features/predictions";
import {
  betErrorMessage,
  computePayouts,
  estimatePayout,
  isVisible,
  lockedMessage,
  openMessage,
  parseBetArgs,
  payoutRatio,
  percent,
  resultMessage,
  toView,
  validateCreate,
  validateSettings,
  type PredictionRow,
} from "../src/features/predictions-logic";

describe("parseBetArgs", () => {
  it("parses numbers, all and half", () => {
    expect(parseBetArgs(["1", "100"])).toEqual({ ok: true, outcome: 1, amount: 100 });
    expect(parseBetArgs(["#2", "1,000"])).toEqual({ ok: true, outcome: 2, amount: 1000 });
    expect(parseBetArgs(["3", "ALL"])).toEqual({ ok: true, outcome: 3, amount: "all" });
    expect(parseBetArgs(["3", "half"])).toEqual({ ok: true, outcome: 3, amount: "half" });
  });
  it("rejects junk", () => {
    expect(parseBetArgs([]).ok).toBe(false);
    expect(parseBetArgs(["1"]).ok).toBe(false);
    expect(parseBetArgs(["yes", "100"]).ok).toBe(false);
    expect(parseBetArgs(["1", "-5"]).ok).toBe(false);
    expect(parseBetArgs(["1", "0"]).ok).toBe(false);
    expect(parseBetArgs(["1", "1.5"]).ok).toBe(false);
    expect(parseBetArgs(["1", "lots"]).ok).toBe(false);
  });
});

describe("payout math", () => {
  it("matches the SQL example (leftover to biggest winner)", () => {
    const bets = [
      { id: "alice", outcome: 1, amount: 450 },
      { id: "bob", outcome: 2, amount: 250 },
      { id: "carol", outcome: 2, amount: 301 },
      { id: "erin", outcome: 1, amount: 33 },
    ];
    const p = computePayouts(bets, 1);
    expect(p.get("alice")).toBe(964);
    expect(p.get("erin")).toBe(70);
    expect(p.get("bob")).toBe(0);
    expect([...p.values()].reduce((a, b) => a + b, 0)).toBe(1034);
  });
  it("never pays out more or less than the pool", () => {
    for (let t = 0; t < 200; t++) {
      const bets = Array.from({ length: 1 + (t % 9) }, (_, i) => ({ id: String(i), outcome: 1 + ((i * 7 + t) % 3), amount: 1 + ((i * 37 + t * 11) % 997) }));
      const total = bets.reduce((s, b) => s + b.amount, 0);
      for (const w of [1, 2, 3]) {
        const paid = [...computePayouts(bets, w).values()].reduce((a, b) => a + b, 0);
        expect(paid).toBe(total);
      }
    }
  });
  it("refunds everyone when nobody backed the winner", () => {
    const p = computePayouts([{ id: "a", outcome: 1, amount: 10 }, { id: "b", outcome: 2, amount: 20 }], 3);
    expect(p.get("a")).toBe(10);
    expect(p.get("b")).toBe(20);
  });
  it("ratio, percent and estimate", () => {
    expect(payoutRatio(500, 1200)).toBe("1:2.4");
    expect(payoutRatio(500, 1000)).toBe("1:2");
    expect(payoutRatio(300, 1000)).toBe("1:3.33");
    expect(payoutRatio(0, 1000)).toBe("-");
    expect(payoutRatio(1, 1000)).toBe("1:1000");
    expect(percent(1, 3)).toBe(33);
    expect(percent(0, 0)).toBe(0);
    expect(estimatePayout(100, 400, 1000)).toBe(250);
    expect(estimatePayout(100, 0, 0)).toBe(100);
  });
});

describe("validation", () => {
  it("validates the create form", () => {
    expect(validateCreate({ question: " Win? ", outcomes: ["Yes", " No ", ""], seconds: "120" })).toEqual({
      ok: true,
      value: { question: "Win?", outcomes: ["Yes", "No"], seconds: 120 },
    });
    expect(validateCreate({ question: "", outcomes: ["a", "b"], seconds: 60 }).ok).toBe(false);
    expect(validateCreate({ question: "q", outcomes: ["a"], seconds: 60 }).ok).toBe(false);
    expect(validateCreate({ question: "q", outcomes: ["a", "b", "c", "d", "e", "f", "g"], seconds: 60 }).ok).toBe(false);
    expect(validateCreate({ question: "q", outcomes: ["a", "A"], seconds: 60 }).ok).toBe(false);
    expect(validateCreate({ question: "q", outcomes: ["a", "b"], seconds: 10 }).ok).toBe(false);
    expect(validateCreate({ question: "q", outcomes: ["a", "b"], seconds: 901 }).ok).toBe(false);
    expect(validateCreate({ question: "q", outcomes: "a,b", seconds: 60 }).ok).toBe(false);
  });
  it("validates settings", () => {
    expect(validateSettings({ min_bet: "10", max_bet: "0" })).toEqual({ ok: true, value: { min_bet: 10, max_bet: 0 } });
    expect(validateSettings({ min_bet: 0, max_bet: 0 }).ok).toBe(false);
    expect(validateSettings({ min_bet: 100, max_bet: 50 }).ok).toBe(false);
    expect(validateSettings({ min_bet: 1.5, max_bet: 0 }).ok).toBe(false);
  });
});

const row: PredictionRow = {
  id: 1,
  question: "Win?",
  status: "resolved",
  created_at: "2026-01-01T00:00:00Z",
  ends_at: "2026-01-01T00:01:00Z",
  locked_at: "2026-01-01T00:01:00Z",
  ended_at: "2026-01-01T00:02:00Z",
  window_seconds: 60,
  winning_outcome: 1,
  result: { total: 1034, winners: 2, refunded_all: false, biggest: { username: "alice", profit: 514, payout: 964 } },
  total: 1034,
  bettors: 4,
  outcomes: [
    { n: 1, title: "Yes", total: 483, bettors: 2 },
    { n: 2, title: "No", total: 551, bettors: 2 },
  ],
  top: [{ username: "alice", payout: 964, profit: 514 }],
};

describe("messages and view", () => {
  it("builds chat messages under 500 chars", () => {
    const open = openMessage("Q".repeat(200), Array.from({ length: 6 }, () => "o".repeat(60)), 900);
    expect(open.length).toBeLessThanOrEqual(500);
    expect(openMessage("Win?", ["Yes", "No"], 90)).toContain("1) Yes | 2) No");
    expect(lockedMessage(row)).toContain("1,034 points from 4 people");
    expect(resultMessage(row)).toBe("Prediction result: 1) Yes wins! 2 winners share 1,034 points. Biggest win: alice +514!");
    expect(resultMessage({ ...row, result: { ...row.result!, refunded_all: true, winners: 0 } })).toContain("everyone got their points back");
    expect(betErrorMessage("bob", { error: "min", min: 10, points: 5 })).toBe("@bob the minimum bet is 10 points (you have 5).");
    expect(betErrorMessage("bob", { error: "blocked" })).toBeNull();
  });
  it("makes the overlay view and decides visibility", () => {
    const v = toView(row);
    expect(v.outcomes[0]).toMatchObject({ pct: 47, ratio: "1:2.14" });
    expect(v.winners).toBe(2);
    const end = new Date(row.ended_at!).getTime();
    expect(isVisible(row, end + 5000)).toBe(true);
    expect(isVisible(row, end + 25000)).toBe(false);
    expect(isVisible({ status: "locked", ended_at: null })).toBe(true);
  });
});

describe("!bet wiring (fake db)", () => {
  function fakeCtx(rpc: Record<string, unknown>) {
    const calls: string[] = [];
    const said: string[] = [];
    const q: any = { select: () => q, order: () => q, limit: () => q, maybeSingle: async () => ({ data: null, error: null }) };
    const ctx: any = {
      env: {}, settings: {}, userId: 7, username: "bob", isBroadcaster: false, isMod: false, isSubscriber: false,
      messageId: "m1", content: "!bet 1 100",
      sb: { rpc: async (fn: string) => (calls.push(fn), { data: rpc[fn] ?? null, error: null }), from: () => q },
      say: async (t: string) => void said.push(t),
      reply: async () => {},
      pushOverlay: async () => {},
    };
    return { ctx, calls, said };
  }
  const bet = predictions.commands!.find((c) => c.name === "bet")!;

  it("a bet after the timer ran out locks the prediction and announces it right away", async () => {
    const f = fakeCtx({
      place_prediction_bet: { ok: false, error: "closed", prediction_id: 2 },
      lock_prediction: 2,
      prediction_state: { ...row, status: "locked" },
      try_use_command: true,
    });
    expect(await bet.run(f.ctx, ["1", "100"], "1 100")).toMatch(/betting is closed/);
    expect(f.calls.slice(0, 3)).toEqual(["place_prediction_bet", "lock_prediction", "prediction_state"]);
    expect(f.said[0]).toContain("Bets are LOCKED");
  });
  it("repeated refusals stay quiet during the command cooldown", async () => {
    const f = fakeCtx({ place_prediction_bet: { ok: false, error: "none" }, try_use_command: false });
    expect(await bet.run(f.ctx, ["1", "100"], "1 100")).toBeNull();
    expect(await bet.run(f.ctx, ["oops"], "oops")).toBeNull();
    const first = fakeCtx({ place_prediction_bet: { ok: false, error: "none" }, try_use_command: true });
    expect(await bet.run(first.ctx, ["1", "100"], "1 100")).toMatch(/no prediction running/);
  });
});
