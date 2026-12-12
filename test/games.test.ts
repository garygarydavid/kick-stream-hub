import { describe, expect, it } from "vitest";
import {
  cleanTarget,
  gambleReply,
  parseAmount,
  parseAnswerList,
  parseBet,
  parseTargetAmount,
  validateSettingsPatch,
} from "../src/features/games-logic";
import {
  TRIVIA_BANK,
  WORD_BANK,
  normalizeAnswer,
  numberWordsToDigits,
  pickRandom,
  scramble,
  triviaMatches,
  wordMatches,
} from "../src/features/games-trivia";
import { buildOverlayState, games, roundMatches } from "../src/features/games";

describe("amount parsing", () => {
  it("parses numbers, commas and k", () => {
    expect(parseAmount("100")).toBe(100);
    expect(parseAmount("1,000")).toBe(1000);
    expect(parseAmount("2k")).toBe(2000);
    expect(parseAmount("1.5K")).toBe(1500);
    expect(parseAmount("0")).toBeNull();
    expect(parseAmount("-5")).toBeNull();
    expect(parseAmount("abc")).toBeNull();
    expect(parseAmount(undefined)).toBeNull();
    expect(parseAmount("99999999999999999")).toBeNull();
  });
  it("parses bets", () => {
    expect(parseBet("all")).toEqual({ mode: "all", amount: 0 });
    expect(parseBet("HALF")).toEqual({ mode: "half", amount: 0 });
    expect(parseBet("50")).toEqual({ mode: "num", amount: 50 });
    expect(parseBet("")).toBeNull();
    expect(parseBet("lots")).toBeNull();
  });
  it("parses target and amount in either order", () => {
    expect(parseTargetAmount(["@Bob", "100"])).toEqual({ target: "Bob", amount: 100 });
    expect(parseTargetAmount(["bob", "1k"])).toEqual({ target: "bob", amount: 1000 });
    expect(parseTargetAmount(["100", "@bob"])).toEqual({ target: "bob", amount: 100 });
    expect(parseTargetAmount(["@bob"])).toBeNull();
    expect(parseTargetAmount(["@bob", "lots"])).toBeNull();
    expect(parseTargetAmount(["@b%b", "5"])).toBeNull();
    expect(cleanTarget("@@x_y")).toBe("x_y");
  });
});

describe("settings validation", () => {
  it("accepts good values and converts types", () => {
    const r = validateSettingsPatch({ gamble_enabled: false, gamble_win_chance: "45", give_min: 1, junk: 5 });
    expect(r).toEqual({ patch: { gamble_enabled: false, gamble_win_chance: 45, give_min: 1 } });
  });
  it("rejects bad values with plain messages", () => {
    expect(validateSettingsPatch({ gamble_win_chance: 100 })).toHaveProperty("error");
    expect(validateSettingsPatch({ gamble_min_bet: "" })).toHaveProperty("error");
    expect(validateSettingsPatch({ trivia_seconds: 2.5 })).toHaveProperty("error");
    expect(validateSettingsPatch({ gamble_min_bet: 100, gamble_max_bet: 50 })).toHaveProperty("error");
    expect(validateSettingsPatch({ gamble_min_bet: 100, gamble_max_bet: 0 })).toHaveProperty("patch");
  });
  it("splits answer lists", () => {
    expect(parseAnswerList("Paris, paris ; City of Light\nParee")).toEqual(["Paris", "City of Light", "Paree"]);
    expect(parseAnswerList(["a", " b "])).toEqual(["a", "b"]);
    expect(parseAnswerList("")).toEqual([]);
  });
});

describe("gamble replies", () => {
  it("always says the result and new balance", () => {
    expect(gambleReply("bob", { ok: true, won: true, bet: 100, roll: 12, points: 1100 })).toBe(
      "@bob rolled 12 and WON 100! You now have 1,100 points.",
    );
    expect(gambleReply("bob", { ok: true, won: false, bet: 100, roll: 90, points: 900 })).toContain("lost 100");
    expect(gambleReply("bob", { ok: false, error: "cooldown", wait: 12 })).toContain("12s");
    expect(gambleReply("bob", { ok: false, error: "funds", points: 5, min: 10 })).toContain("5 points");
    expect(gambleReply("bob", { ok: false, error: "blocked" })).toBeNull();
  });
});

describe("trivia matching", () => {
  it("ignores case, spaces, punctuation and accents", () => {
    expect(triviaMatches("  PARIS!!! ", ["Paris"])).toBe(true);
    expect(triviaMatches("leonardo da-vinci", ["Leonardo da Vinci"])).toBe(true);
    expect(triviaMatches("LeonardoDaVinci", ["Leonardo da Vinci"])).toBe(true);
    expect(triviaMatches("Pokémon", ["pokemon"])).toBe(true);
    expect(triviaMatches("the nile", ["Nile"])).toBe(true);
    expect(triviaMatches("london", ["Paris"])).toBe(false);
    expect(triviaMatches("is it paris", ["Paris"])).toBe(false);
    expect(triviaMatches("", ["Paris"])).toBe(false);
  });
  it("accepts numbers as digits or words", () => {
    expect(triviaMatches("eight", ["8"])).toBe(true);
    expect(triviaMatches("8", ["eight"])).toBe(true);
    expect(triviaMatches("two hundred and six", ["206"])).toBe(true);
    expect(triviaMatches("one hundred forty four", ["144"])).toBe(true);
    expect(triviaMatches("1,000,000", ["one million"])).toBe(true);
    expect(triviaMatches("zero", ["0"])).toBe(true);
    expect(triviaMatches("7", ["8"])).toBe(false);
  });
  it("accepts simple plurals for longer words", () => {
    expect(triviaMatches("diamonds", ["Diamond"])).toBe(true);
    expect(triviaMatches("avocado", ["Avocados"])).toBe(true);
  });
  it("number words convert correctly", () => {
    expect(numberWordsToDigits("twenty five")).toBe("25");
    expect(numberWordsToDigits("one thousand two hundred")).toBe("1200");
    expect(numberWordsToDigits("and one")).toBe("and 1");
    expect(normalizeAnswer("The Sun")).toBe("sun");
  });
  it("the built-in bank is big enough and every answer matches itself", () => {
    expect(TRIVIA_BANK.length).toBeGreaterThanOrEqual(60);
    expect(new Set(TRIVIA_BANK.map((q) => q.q)).size).toBe(TRIVIA_BANK.length);
    for (const q of TRIVIA_BANK) {
      expect(q.a.length).toBeGreaterThan(0);
      for (const a of q.a) expect(triviaMatches(a, q.a)).toBe(true);
    }
  });
});

describe("word race", () => {
  it("needs the exact word, ignoring case and extra spaces", () => {
    expect(wordMatches("BANANA", "banana")).toBe(true);
    expect(wordMatches(" ice   cream ", "Ice Cream")).toBe(true);
    expect(wordMatches("banan", "banana")).toBe(false);
    expect(wordMatches("bananas", "banana")).toBe(false);
  });
  it("scrambles letters but keeps them", () => {
    for (const w of ["banana", "ice cream", "keyboard"]) {
      const s = scramble(w);
      expect(s).not.toBe(w.toUpperCase());
      expect([...s].sort().join("")).toBe([...w.toUpperCase()].sort().join(""));
      expect(s.split(" ").length).toBe(w.split(" ").length);
    }
    expect(scramble("aaa")).toBe("AAA");
  });
  it("has at least 50 unique words", () => {
    expect(WORD_BANK.length).toBeGreaterThanOrEqual(50);
    expect(new Set(WORD_BANK).size).toBe(WORD_BANK.length);
  });
  it("roundMatches picks the right matcher", () => {
    expect(roundMatches({ kind: "word", answers: ["banana"] }, "Banana")).toBe(true);
    expect(roundMatches({ kind: "word", answers: ["8"] }, "eight")).toBe(false);
    expect(roundMatches({ kind: "trivia", answers: ["8"] }, "eight")).toBe(true);
  });
  it("pickRandom avoids recent items when it can", () => {
    expect(pickRandom([1, 2, 3], (x) => x !== 2)).toBe(2);
    expect([1, 2]).toContain(pickRandom([1, 2], () => true));
  });
});

describe("overlay state", () => {
  const now = Date.parse("2026-01-01T00:00:30Z");
  const round = {
    id: 1, kind: "trivia" as const, mode: "random", prompt: "Q?", answer: "Paris", answers: ["paris"], reward: 100,
    status: "open" as const, winner_id: null, winner_name: null, started_at: "2026-01-01T00:00:00Z",
    ends_at: "2026-01-01T00:00:40Z", ended_at: null,
  };
  it("hides the answer while open and shows it after", () => {
    const open = buildOverlayState(round, [], now)!;
    expect(open.round!.answer).toBeNull();
    const won = buildOverlayState({ ...round, status: "won", winner_name: "bob", ended_at: "2026-01-01T00:00:25Z" }, [], now)!;
    expect(won.round!.answer).toBe("Paris");
    expect(won.round!.winner).toBe("bob");
  });
  it("drops old results and returns null when nothing is happening", () => {
    expect(buildOverlayState({ ...round, status: "timeout", ended_at: "2026-01-01T00:00:10Z" }, [], now)).toBeNull();
    const ev = { id: 5, kind: "duel", username: "a", other_username: "b", amount: 50, created_at: "2026-01-01T00:00:25Z" };
    const old = { ...ev, id: 4, created_at: "2026-01-01T00:00:01Z" };
    const s = buildOverlayState(null, [ev, old], now)!;
    expect(s.round).toBeNull();
    expect(s.events).toEqual([{ id: 5, kind: "duel", user: "a", other: "b", amount: 50, at: ev.created_at }]);
  });
});

describe("commands", () => {
  it("don't clash with other features or built-ins", () => {
    const taken = ["points", "top", "commands", "voices", "tts", "vote", "v", "poll", "endpoll", "bet", "predict", "bets", "join", "enter"];
    const mine = (games.commands ?? []).flatMap((c) => [c.name, ...(c.aliases ?? [])]);
    expect(mine).toEqual(expect.arrayContaining(["gamble", "roll", "duel", "accept", "decline", "give"]));
    for (const n of mine) expect(taken).not.toContain(n);
  });
});

// ---------- command flow with a fake database ----------
function fakeCtx(opts: { rpc: Record<string, (args: any) => any>; tables?: Record<string, any[]>; content?: string; broadcaster?: boolean }) {
  const calls: { rpc: [string, any][]; said: string[]; replies: string[]; pushed: unknown[] } = { rpc: [], said: [], replies: [], pushed: [] };
  const builder = (rows: any[]) => {
    const b: any = {
      select: () => b, eq: () => b, order: () => b, limit: () => b, gte: () => b,
      maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      single: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      then: (res: any, rej: any) => Promise.resolve({ data: rows, error: null }).then(res, rej),
    };
    return b;
  };
  const sb: any = {
    rpc: async (fn: string, args: any) => {
      calls.rpc.push([fn, args]);
      return { data: opts.rpc[fn] ? opts.rpc[fn](args) : null, error: null };
    },
    from: (t: string) => builder(opts.tables?.[t] ?? []),
  };
  const ctx: any = {
    env: {}, sb, settings: { tts_timezone: "UTC" },
    say: async (t: string) => void calls.said.push(t),
    reply: async (t: string) => void calls.replies.push(t),
    pushOverlay: async (s: unknown) => void calls.pushed.push(s),
    userId: 7, username: "bob", isBroadcaster: !!opts.broadcaster, isMod: false, isSubscriber: false,
    messageId: "m1", content: opts.content ?? "",
  };
  return { ctx, calls };
}
const cmd = (name: string) => games.commands!.find((c) => c.name === name || c.aliases?.includes(name))!;

describe("chat commands (fake db)", () => {
  it("!gamble replies with the result and pushes the overlay only for big wins", async () => {
    const { ctx, calls } = fakeCtx({ rpc: { games_gamble: () => ({ ok: true, won: true, bet: 5000, roll: 3, points: 9000, big: true }) } });
    const reply = await cmd("roll").run(ctx, ["all"], "all");
    expect(reply).toContain("WON 5,000");
    expect(calls.rpc[0]).toEqual(["games_gamble", { p_user_id: 7, p_username: "bob", p_mode: "all", p_amount: 0, p_is_broadcaster: false }]);
    expect(calls.pushed.length).toBe(1);
    const small = fakeCtx({ rpc: { games_gamble: () => ({ ok: true, won: false, bet: 10, roll: 80, points: 0, big: false }), try_use_command: () => true } });
    await cmd("gamble").run(small.ctx, ["10"], "10");
    expect(small.calls.pushed.length).toBe(0);
    expect(await cmd("gamble").run(small.ctx, [], "")).toContain("!gamble <amount>");
  });
  it("!duel, !accept and !decline", async () => {
    const { ctx, calls } = fakeCtx({
      rpc: {
        games_duel_challenge: () => ({ ok: true, target: "Alice", amount: 100, seconds: 60 }),
        games_duel_respond: (a: any) => (a.p_accept
          ? { ok: true, accepted: true, winner: "bob", loser: "Alice", amount: 100 }
          : { ok: false, error: "none" }),
        try_use_command: () => true,
      },
    });
    expect(await cmd("duel").run(ctx, ["@alice", "100"], "")).toContain("!accept");
    expect(calls.rpc[0][1]).toMatchObject({ p_target: "alice", p_amount: 100 });
    expect(await cmd("accept").run(ctx, [], "")).toBeNull();
    expect(calls.said[0]).toContain("bob beat Alice");
    expect(calls.pushed.length).toBe(1);
    expect(await cmd("decline").run(ctx, [], "")).toContain("don't have a duel");
    expect(await cmd("duel").run(ctx, ["alice"], "")).toContain("!duel @name");
  });
  it("!give reports errors", async () => {
    const { ctx } = fakeCtx({ rpc: { games_give: () => ({ ok: false, error: "self" }), try_use_command: () => true } });
    expect(await cmd("give").run(ctx, ["@bob", "5"], "")).toContain("yourself");
  });
  it("spamming a refused game command stays quiet during the command cooldown", async () => {
    const rpc = {
      games_gamble: () => ({ ok: false, error: "cooldown", wait: 12 }),
      games_give: () => ({ ok: true, amount: 5, target: "amy", points: 10 }),
      games_duel_respond: () => ({ ok: false, error: "challenger_funds", challenger: "amy", amount: 50 }),
      try_use_command: () => false,
    };
    const { ctx, calls } = fakeCtx({ rpc });
    expect(await cmd("gamble").run(ctx, ["100"], "100")).toBeNull();
    expect(calls.rpc.map((c) => c[0])).toEqual(["games_gamble", "try_use_command"]);
    // Things that worked (or ended a duel) always get their reply.
    expect(await cmd("give").run(ctx, ["@amy", "5"], "")).toContain("gave 5 points to amy");
    expect(await cmd("accept").run(ctx, [], "")).toContain("The duel is off");
    expect(calls.rpc.filter((c) => c[0] === "try_use_command")).toHaveLength(1);
  });
});

describe("round answers (fake db)", () => {
  const open = { id: 3, kind: "trivia", answers: ["8"], answer: "8", ends_at: new Date(Date.now() + 20000).toISOString() };
  it("a correct answer wins once and returns true", async () => {
    const { ctx, calls } = fakeCtx({
      content: "Eight!",
      tables: { game_rounds: [open] },
      rpc: { games_round_win: () => ({ ok: true, reward: 100, points: 150 }) },
    });
    expect(await games.onChat!(ctx)).toBe(true);
    expect(calls.said[0]).toContain("@bob got it");
    expect(calls.pushed.length).toBe(1);
  });
  it("wrong answers, losers of the race and the streamer return false", async () => {
    const wrong = fakeCtx({ content: "seven", tables: { game_rounds: [open] }, rpc: {} });
    expect(await games.onChat!(wrong.ctx)).toBe(false);
    expect(wrong.calls.rpc.length).toBe(0);
    const late = fakeCtx({ content: "8", tables: { game_rounds: [open] }, rpc: { games_round_win: () => ({ ok: false, error: "closed" }) } });
    expect(await games.onChat!(late.ctx)).toBe(false);
    expect(late.calls.said.length).toBe(0);
    const streamer = fakeCtx({ content: "8", broadcaster: true, tables: { game_rounds: [open] }, rpc: {} });
    expect(await games.onChat!(streamer.ctx)).toBe(false);
  });
  it("an expired round is closed (announced once) instead of won", async () => {
    const expired = { ...open, ends_at: new Date(Date.now() - 1000).toISOString() };
    const { ctx, calls } = fakeCtx({ content: "8", tables: { game_rounds: [expired] }, rpc: { games_round_close: () => ({ answer: "8" }) } });
    expect(await games.onChat!(ctx)).toBe(false);
    expect(calls.said[0]).toContain("Time's up");
    const again = fakeCtx({ content: "8", tables: { game_rounds: [expired] }, rpc: { games_round_close: () => null } });
    await games.onChat!(again.ctx);
    expect(again.calls.said.length).toBe(0);
  });
});

describe("dashboard api (fake db)", () => {
  const settings = { trivia_reward: 100, trivia_seconds: 30, word_reward: 50, word_seconds: 20 };
  const startRpc = { games_round_close: () => null, games_round_start: (a: any) => ({ ok: true, round: { ...a, answer: a.p_answer } }) };
  it("rejects a custom question without answers", async () => {
    const { ctx } = fakeCtx({ tables: { games_settings: [settings] }, rpc: startRpc });
    ctx.body = { mode: "custom", question: "Who?", answers: " , " };
    await expect(games.api!(ctx, "POST", "trivia")).rejects.toThrow("accepted answer");
  });
  it("starts a scrambled random word race with default prize and time", async () => {
    const { ctx, calls } = fakeCtx({ tables: { games_settings: [settings] }, rpc: startRpc });
    ctx.body = { scramble: true };
    const res = await games.api!(ctx, "POST", "word");
    expect(res!.status).toBe(200);
    const args = calls.rpc.find((c) => c[0] === "games_round_start")![1];
    expect(args).toMatchObject({ p_kind: "word", p_mode: "scramble", p_reward: 50, p_seconds: 20 });
    expect(WORD_BANK).toContain(args.p_answer);
    expect(args.p_prompt).not.toBe(args.p_answer);
    expect(calls.said[0]).toContain("SCRAMBLE for 50 points");
  });
  it("says a round is running when one is open", async () => {
    const { ctx } = fakeCtx({ tables: { games_settings: [settings] }, rpc: { ...startRpc, games_round_start: () => ({ ok: false, error: "busy" }) } });
    ctx.body = { mode: "random" };
    await expect(games.api!(ctx, "POST", "trivia")).rejects.toThrow("already running");
  });
  it("validates settings", async () => {
    const { ctx } = fakeCtx({ tables: { games_settings: [settings] }, rpc: {} });
    ctx.body = { gamble_win_chance: 150 };
    await expect(games.api!(ctx, "PUT", "settings")).rejects.toThrow("between 1 and 99");
  });
});
