import { describe, expect, it } from "vitest";
import {
  parseBareVote,
  parseDuration,
  parsePollCommand,
  parseVoteArg,
  pollOverlayState,
  pollPercents,
  pollResultMessage,
  pollStartMessage,
  pollWinners,
  validatePoll,
  type PollJson,
} from "../src/features/polls-logic";
import { readPollBody } from "../src/features/polls";

describe("parseDuration", () => {
  it("understands common formats", () => {
    expect(parseDuration("60s")).toBe(60);
    expect(parseDuration("90")).toBe(90);
    expect(parseDuration("2m")).toBe(120);
    expect(parseDuration("5 min")).toBe(300);
    expect(parseDuration("1m30s")).toBe(90);
    expect(parseDuration("1:30")).toBe(90);
    expect(parseDuration("abc")).toBeNull();
    expect(parseDuration("")).toBeNull();
  });
});

describe("parsePollCommand", () => {
  it("parses question, options and timer", () => {
    expect(parsePollCommand("Best map? | Dust | Mirage | 60s")).toEqual({
      question: "Best map?",
      options: ["Dust", "Mirage"],
      durationSeconds: 60,
    });
  });
  it("keeps bare numbers as options", () => {
    expect(parsePollCommand("Pick | 1 | 2 | 3")).toEqual({ question: "Pick", options: ["1", "2", "3"], durationSeconds: null });
  });
  it("treats a last part with a unit as the timer", () => {
    expect(parsePollCommand("Q | a | b | 2m")).toMatchObject({ options: ["a", "b"], durationSeconds: 120 });
    // with only two parts after the question, both are options
    expect(parsePollCommand("Q | a | 30s")).toMatchObject({ options: ["a", "30s"], durationSeconds: null });
  });
  it("rejects bad input", () => {
    expect(parsePollCommand("")).toMatch(/Usage/);
    expect(parsePollCommand("Q | only")).toMatch(/Usage/);
    expect(parsePollCommand(" | a | b")).toMatch(/Usage/);
    expect(parsePollCommand("Q | a | a")).toMatch(/same/);
    expect(parsePollCommand("Q | a | b | c | d | e | f | g")).toMatch(/at most 6/);
    expect(parsePollCommand("Q | a | b | 5s")).toMatch(/timer/);
  });
});

describe("vote parsing", () => {
  it("bare numbers", () => {
    expect(parseBareVote("2")).toBe(2);
    expect(parseBareVote("  3 ")).toBe(3);
    expect(parseBareVote("2 please")).toBeNull();
    expect(parseBareVote("lol 2")).toBeNull();
    expect(parseBareVote("")).toBeNull();
  });
  it("!vote args", () => {
    expect(parseVoteArg("2")).toBe(2);
    expect(parseVoteArg("#4")).toBe(4);
    expect(parseVoteArg("two")).toBeNull();
    expect(parseVoteArg(undefined)).toBeNull();
  });
});

describe("winners and percents", () => {
  it("finds the winner, ties and no votes", () => {
    expect(pollWinners([1, 5, 2])).toEqual([2]);
    expect(pollWinners([3, 3, 1])).toEqual([1, 2]);
    expect(pollWinners([0, 0])).toEqual([]);
    expect(pollPercents([1, 3])).toEqual([25, 75]);
    expect(pollPercents([0, 0])).toEqual([0, 0]);
  });
});

describe("chat messages", () => {
  it("start message", () => {
    const m = pollStartMessage({ question: "Best?", options: ["A", "B", "C"], duration_seconds: 60 });
    expect(m).toBe("Poll: Best? 1) A 2) B 3) C | Vote with !vote 1-3 or type the number (1 min)");
    const long = pollStartMessage({ question: "x".repeat(200), options: Array(6).fill("y".repeat(80)), duration_seconds: null });
    expect(long.length).toBeLessThanOrEqual(500);
    expect(long).toMatch(/Vote with !vote 1-6 or type the number$/);
  });
  it("result messages", () => {
    expect(pollResultMessage({ question: "Q?", options: ["A", "B"], counts: [1, 3] })).toBe(
      "Poll ended: Q? Winner: 2) B with 3 votes (75%). 4 votes total.",
    );
    expect(pollResultMessage({ question: "Q?", options: ["A", "B", "C"], counts: [2, 2, 2] })).toBe(
      "Poll ended: Q? It's a tie between 1) A, 2) B and 3) C (2 votes each). 6 votes total.",
    );
    expect(pollResultMessage({ question: "Q?", options: ["A", "B"], counts: [0, 0] })).toBe("Poll ended: Q? No votes were cast.");
  });
});

describe("overlay state", () => {
  const base: PollJson = {
    id: 1, question: "Q", options: ["A", "B"], counts: [1, 2], total: 3, status: "open", duration_seconds: null,
    created_by: "dashboard", created_at: "2026-01-01T00:00:00Z", ends_at: null, ended_at: null, winners: [],
  };
  it("shows open polls, recent results, hides canceled and old", () => {
    expect(pollOverlayState(null, 0)).toBeNull();
    expect(pollOverlayState(base, 0)?.status).toBe("open");
    const ended = { ...base, status: "ended" as const, ended_at: "2026-01-01T00:01:00Z", winners: [2] };
    const t = new Date("2026-01-01T00:01:05Z").getTime();
    expect(pollOverlayState(ended, t)).toMatchObject({ winners: [2], hide_at: "2026-01-01T00:01:15.000Z" });
    expect(pollOverlayState(ended, t + 20000)).toBeNull();
    expect(pollOverlayState({ ...ended, status: "canceled" }, t)).toBeNull();
  });
});

describe("validatePoll / readPollBody", () => {
  it("validates dashboard input", () => {
    expect(validatePoll({ question: "Q", options: ["a", "b"], durationSeconds: 30 })).toBeNull();
    expect(validatePoll({ question: "Q", options: ["a", "b"], durationSeconds: 4000 })).toMatch(/timer/);
    expect(readPollBody({ question: "Q", options: ["a", " b ", ""], duration_seconds: "60" })).toEqual({
      question: "Q", options: ["a", "b"], durationSeconds: 60,
    });
    expect(readPollBody({ question: "Q", options: ["a", "b"], duration_seconds: null }).durationSeconds).toBeNull();
    expect(() => readPollBody({ question: "Q", options: "a,b" })).toThrow(/list/);
    expect(() => readPollBody({ question: "", options: ["a", "b"] })).toThrow(/question/);
    expect(() => readPollBody({ question: "Q", options: ["a", "b"], duration_seconds: 1.5 })).toThrow(/whole/);
  });
});

describe("polls feature wiring (mocked database)", async () => {
  const { polls } = await import("../src/features/polls");
  function fakeCtx(rpcResults: Record<string, unknown>, content = "") {
    const calls: { fn: string; args: unknown }[] = [];
    const said: string[] = [];
    const replies: string[] = [];
    const pushed: unknown[] = [];
    const ctx: any = {
      env: {}, settings: {}, userId: 7, username: "bob", isBroadcaster: false, isMod: false, isSubscriber: false,
      messageId: "m1", content,
      sb: { rpc: async (fn: string, args: unknown) => (calls.push({ fn, args }), { data: rpcResults[fn] ?? null, error: null }) },
      say: async (t: string) => void said.push(t),
      reply: async (t: string) => void replies.push(t),
      pushOverlay: async (s: unknown) => void pushed.push(s),
    };
    return { ctx, calls, said, replies, pushed };
  }
  const open: PollJson = {
    id: 3, question: "Q?", options: ["A", "B"], counts: [0, 1], total: 1, status: "open", duration_seconds: null,
    created_by: "dashboard", created_at: "2026-01-01T00:00:00Z", ends_at: null, ended_at: null, winners: [],
  };

  it("a bare number votes quietly and is consumed", async () => {
    const f = fakeCtx({ poll_vote: { ok: true, poll_id: 3, changed: true }, poll_current: open }, " 2 ");
    expect(await polls.onChat!(f.ctx)).toBe(true);
    expect(f.calls[0]).toEqual({ fn: "poll_vote", args: { p_user_id: 7, p_username: "bob", p_option: 2 } });
    expect(f.pushed.length).toBe(1);
    expect(f.said).toEqual([]);
  });
  it("a bare number that isn't an option is left alone", async () => {
    const f = fakeCtx({ poll_vote: { ok: false, error: "bad_option", options: 2 } }, "9");
    expect(await polls.onChat!(f.ctx)).toBe(false);
    expect((await polls.onChat!(fakeCtx({}, "gg 2").ctx))).toBe(false);
  });
  it("!vote replies only on errors", async () => {
    const vote = polls.commands!.find((c) => c.name === "vote")!;
    expect(vote.aliases).toContain("v");
    const ok = fakeCtx({ poll_vote: { ok: true, poll_id: 3, changed: false } });
    expect(await vote.run(ok.ctx, ["1"], "1")).toBeNull();
    const bad = fakeCtx({ poll_vote: { ok: false, error: "bad_option", options: 2 }, try_use_command: true });
    expect(await vote.run(bad.ctx, ["5"], "5")).toMatch(/1 to 2/);
    const none = fakeCtx({ poll_vote: { ok: false, error: "no_poll" }, try_use_command: true });
    expect(await vote.run(none.ctx, ["1"], "1")).toMatch(/no poll/);
  });
  it("repeated !vote refusals stay quiet during the command cooldown (no chat flood)", async () => {
    const vote = polls.commands!.find((c) => c.name === "vote")!;
    const spam = fakeCtx({ poll_vote: { ok: false, error: "no_poll" }, try_use_command: false });
    expect(await vote.run(spam.ctx, ["1"], "1")).toBeNull();
    expect(spam.calls.map((c) => c.fn)).toEqual(["poll_vote", "try_use_command"]);
    const noArg = fakeCtx({ poll_current: null, try_use_command: false });
    expect(await vote.run(noArg.ctx, [], "")).toBeNull();
    // A good vote never touches the cooldown.
    const ok = fakeCtx({ poll_vote: { ok: true, poll_id: 3, changed: true }, poll_current: open });
    await vote.run(ok.ctx, ["1"], "1");
    expect(ok.calls.some((c) => c.fn === "try_use_command")).toBe(false);
  });
  it("!endpoll announces the winner once", async () => {
    const endpoll = polls.commands!.find((c) => c.name === "endpoll")!;
    expect(endpoll.modOnly).toBe(true);
    const ended = { ...open, status: "ended", counts: [1, 3], total: 4, winners: [2], ended_at: "2026-01-01T00:01:00Z" };
    const f = fakeCtx({ poll_end: ended, poll_current: ended });
    expect(await endpoll.run(f.ctx, [], "")).toBeNull();
    expect(f.said).toEqual(["Poll ended: Q? Winner: 2) B with 3 votes (75%). 4 votes total."]);
    const none = fakeCtx({ poll_end: null });
    expect(await endpoll.run(none.ctx, [], "")).toMatch(/no poll/);
    expect(none.said).toEqual([]);
  });
  it("!poll starts and announces", async () => {
    const poll = polls.commands!.find((c) => c.name === "poll")!;
    const f = fakeCtx({ poll_start: { ok: true, poll: { ...open, duration_seconds: 60 } }, poll_current: open });
    expect(await poll.run(f.ctx, [], "Q? | A | B | 60s")).toBeNull();
    expect(f.calls.find((c) => c.fn === "poll_start")?.args).toEqual({
      p_question: "Q?", p_options: ["A", "B"], p_duration_seconds: 60, p_created_by: "bob",
    });
    expect(f.said[0]).toMatch(/^Poll: Q\? 1\) A 2\) B \| Vote with !vote 1-2 or type the number \(1 min\)$/);
    const busy = fakeCtx({ poll_start: { ok: false, error: "already_open" } });
    expect(await poll.run(busy.ctx, [], "Q? | A | B")).toMatch(/!endpoll/);
  });
});
