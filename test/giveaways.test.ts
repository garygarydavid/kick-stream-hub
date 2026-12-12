import { describe, expect, it, vi } from "vitest";
import {
  claimMessage,
  closeMessage,
  durationText,
  joinReply,
  likePattern,
  noShowMessage,
  parseCreateInput,
  startMessage,
  winnersMessage,
} from "../src/features/giveaways-logic";
import { giveaways } from "../src/features/giveaways";
import { HttpError } from "../src/http";

describe("parseCreateInput", () => {
  it("applies defaults", () => {
    expect(parseCreateInput({ prize: "  Steam   key " })).toEqual({
      prize: "Steam key",
      prize_points: 0,
      entry_cost: 0,
      subs_only: false,
      duration_seconds: 0,
      num_winners: 1,
      claim_seconds: 60,
    });
  });
  it("reads form strings and minutes", () => {
    const r = parseCreateInput({
      prize: "Hoodie",
      prize_points: "1,000",
      entry_cost: "50",
      subs_only: true,
      duration_minutes: "2.5",
      num_winners: "3",
      claim_seconds: "0",
    });
    expect(r).toMatchObject({ prize_points: 1000, entry_cost: 50, subs_only: true, duration_seconds: 150, num_winners: 3, claim_seconds: 0 });
  });
  it("rejects bad input", () => {
    expect(() => parseCreateInput({})).toThrow(HttpError);
    expect(() => parseCreateInput({ prize: "x".repeat(201) })).toThrow(/too long/);
    expect(() => parseCreateInput({ prize: "x", num_winners: 11 })).toThrow(/between 1 and 10/);
    expect(() => parseCreateInput({ prize: "x", num_winners: 0 })).toThrow(HttpError);
    expect(() => parseCreateInput({ prize: "x", entry_cost: -1 })).toThrow(HttpError);
    expect(() => parseCreateInput({ prize: "x", entry_cost: 1.5 })).toThrow(/whole number/);
    expect(() => parseCreateInput({ prize: "x", entry_cost: "abc" })).toThrow(/number/);
    expect(() => parseCreateInput({ prize: "x", duration_seconds: 5 })).toThrow(/at least 10/);
    expect(() => parseCreateInput({ prize: "x", claim_seconds: 99999 })).toThrow(HttpError);
  });
});

describe("messages", () => {
  const g = { prize: "Steam key", prize_points: 0, entry_cost: 0, subs_only: false, num_winners: 1, claim_seconds: 60 };
  it("start", () => {
    expect(startMessage(g)).toBe("GIVEAWAY: Steam key! Type !join to enter.");
    expect(startMessage({ ...g, prize_points: 500, entry_cost: 100, subs_only: true, num_winners: 2, duration_seconds: 120 })).toBe(
      "GIVEAWAY: Steam key (+500 points)! Type !join to enter (costs 100 points), subscribers only. 2 winners. Entries close in 2 minutes.",
    );
  });
  it("close", () => {
    expect(closeMessage("Steam key", 0)).toMatch(/Nobody entered/);
    expect(closeMessage("Steam key", 1)).toMatch(/1 entry for/);
    expect(closeMessage("Steam key", 1234)).toMatch(/1,234 entries/);
  });
  it("winners and claims", () => {
    expect(winnersMessage(["bob"], g)).toBe("@bob won Steam key! Type anything in chat within 60s to claim.");
    expect(winnersMessage(["a", "b"], { ...g, claim_seconds: 0 }, true)).toBe("Reroll! @a, @b won Steam key!");
    expect(winnersMessage([], g)).toBe("");
    expect(claimMessage("bob", "Steam key", 0)).toBe("@bob claimed Steam key! GG");
    expect(claimMessage("bob", "Steam key", 100)).toBe("@bob claimed Steam key! +100 points added. GG");
    expect(noShowMessage(["bob"])).toMatch(/@bob didn't claim/);
    expect(startMessage({ ...g, prize: "x".repeat(600) }).length).toBeLessThanOrEqual(500);
  });
  it("durations", () => {
    expect(durationText(45)).toBe("45 seconds");
    expect(durationText(60)).toBe("1 minute");
    expect(durationText(90)).toBe("1 minute 30 seconds");
    expect(durationText(1800)).toBe("30 minutes");
  });
  it("join replies", () => {
    expect(joinReply("bob", { ok: true, cost: 0, points: 10 })).toBeNull();
    expect(joinReply("bob", { ok: true, cost: 100, points: 50 })).toMatch(/you're in! 100 points spent, 50 left/);
    expect(joinReply("bob", { ok: false, error: "funds", need: 150, price: 200, points: 50 })).toBe(
      "@bob you need 150 more points to enter (entry costs 200, you have 50).",
    );
    expect(joinReply("bob", { ok: false, error: "closed" })).toMatch(/closed/);
    expect(joinReply("bob", { ok: false, error: "subs_only" })).toMatch(/subscribers/);
    expect(joinReply("bob", { ok: false, error: "already" })).toBeNull();
    expect(joinReply("bob", { ok: false, error: "none" })).toBeNull();
  });
  it("like pattern escapes wildcards", () => {
    expect(likePattern("a_b%")).toBe("%a\\_b\\%%");
  });
});

function fakeCtx(rpcResults: Record<string, unknown>) {
  const calls: string[] = [];
  const said: string[] = [];
  const pushed: unknown[] = [];
  const ctx: any = {
    sb: {
      rpc: vi.fn(async (fn: string) => {
        calls.push(fn);
        return { data: rpcResults[fn] ?? null, error: null };
      }),
    },
    say: async (t: string) => void said.push(t),
    reply: async (t: string) => void said.push(t),
    pushOverlay: async (s: unknown) => void pushed.push(s),
    userId: 1,
    username: "bob",
    isBroadcaster: false,
    isMod: false,
    isSubscriber: false,
    messageId: "m1",
    content: "hi",
  };
  return { ctx, calls, said, pushed };
}

describe("feature wiring", () => {
  it("onAnyMessage claims (for every message, commands too)", async () => {
    expect(giveaways.onChat).toBeUndefined();
    const f = fakeCtx({ giveaway_claim: { username: "bob", prize: "Key", prize_points: 0, ended: true }, giveaway_state: { id: 1 } });
    await giveaways.onAnyMessage!(f.ctx);
    expect(f.said).toEqual(["@bob claimed Key! GG"]);
    expect(f.pushed).toEqual([{ id: 1 }]);

    const quiet = fakeCtx({});
    await giveaways.onAnyMessage!(quiet.ctx);
    expect(quiet.said).toEqual([]);
    expect(quiet.pushed).toEqual([]);
  });

  it("!join replies only when needed", async () => {
    const join = giveaways.commands!.find((c) => c.name === "join")!;
    expect(join.aliases).toContain("enter");
    const ok = fakeCtx({ giveaway_join: { ok: true, cost: 0, points: 5 }, giveaway_state: { entries: 1 } });
    expect(await join.run(ok.ctx, [], "")).toBeNull();
    expect(ok.pushed).toEqual([{ entries: 1 }]);
    const poor = fakeCtx({ giveaway_join: { ok: false, error: "funds", need: 10, price: 20, points: 10 }, try_use_command: true });
    expect(await join.run(poor.ctx, [], "")).toMatch(/need 10 more points/);
    expect(poor.pushed).toEqual([]);
  });

  it("a crowd of late !join gets one reply each per cooldown, and an expired timer is closed right away", async () => {
    const join = giveaways.commands!.find((c) => c.name === "join")!;
    const late = fakeCtx({
      giveaway_join: { ok: false, error: "closed" },
      giveaway_tick: { closed: [{ id: 4, prize: "Key", entries: 2 }], no_shows: [] },
      giveaway_state: { id: 4 },
      try_use_command: false,
    });
    expect(await join.run(late.ctx, [], "")).toBeNull();
    expect(late.calls).toEqual(["giveaway_join", "giveaway_claim", "giveaway_tick", "giveaway_state", "try_use_command"]);
    expect(late.said).toEqual(["Giveaway entries are closed! 2 entries for Key. Drawing soon..."]);
    const first = fakeCtx({ giveaway_join: { ok: false, error: "closed" }, giveaway_tick: { closed: [], no_shows: [] }, try_use_command: true });
    expect(await join.run(first.ctx, [], "")).toMatch(/entries are closed/);
  });

  it("a timed giveaway that closes with nobody in it is ended, not left hanging", async () => {
    const f = fakeCtx({ giveaway_tick: { closed: [{ id: 9, prize: "Key", entries: 0 }], no_shows: [] }, giveaway_end: { ok: true, id: 9 } });
    await giveaways.tick!(f.ctx);
    expect(f.calls).toEqual(["giveaway_tick", "giveaway_end", "giveaway_state"]);
    expect(f.said).toEqual(["Giveaway entries are closed for Key. Nobody entered."]);
    expect((f.ctx.sb.rpc as any).mock.calls[1]).toEqual(["giveaway_end", { p_id: 9 }]);
    const some = fakeCtx({ giveaway_tick: { closed: [{ id: 9, prize: "Key", entries: 1 }], no_shows: [] } });
    await giveaways.tick!(some.ctx);
    expect(some.calls).not.toContain("giveaway_end");
  });

  it("tick announces closes and no-shows once", async () => {
    const f = fakeCtx({
      giveaway_tick: { closed: [{ id: 1, prize: "Key", entries: 3 }], no_shows: [{ username: "amy" }] },
      giveaway_state: { id: 1 },
    });
    await giveaways.tick!(f.ctx);
    expect(f.said).toHaveLength(2);
    expect(f.pushed).toHaveLength(1);
    const idle = fakeCtx({ giveaway_tick: { closed: [], no_shows: [] } });
    await giveaways.tick!(idle.ctx);
    expect(idle.said).toEqual([]);
    expect(idle.pushed).toEqual([]);
  });
});
