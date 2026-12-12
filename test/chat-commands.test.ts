import { describe, expect, it } from "vitest";
import { runCommand } from "../src/chat";

const voices = [
  { id: 1, name: "Disney", command: "disney", fish_voice_id: "a", enabled: true, cost: null, speed: 1 },
  { id: 2, name: "Gary", command: "gary", fish_voice_id: "b", enabled: true, cost: 250, speed: 1 },
];
function fakeSb(list: unknown[]) {
  const q: any = { select: () => q, order: () => q, eq: () => q, then: (r: any) => r({ data: list }) };
  return { from: () => q } as any;
}
const who = { userId: 1, username: "viewer", isBroadcaster: false };
const settings = { tts_enabled: true, tts_paused: false, tts_max_chars: 200 };

describe("!voices and !tts", () => {
  it("!voices lists every voice and marks a different price", async () => {
    const r = await runCommand(fakeSb(voices), "voices", [], who, 100, settings);
    expect(r).toContain("!disney");
    expect(r).toContain("!gary (250 pts)");
    expect(r).not.toContain("!disney (");
  });
  it("!tts explains the cost and points to !voices", async () => {
    const r = await runCommand(fakeSb(voices), "tts", [], who, 100, settings);
    expect(r).toContain("costs 100 points");
    expect(r).toContain("!voices");
    expect(r).toContain("Max 200 characters");
  });
  it("!tts says when TTS is off or paused", async () => {
    expect(await runCommand(fakeSb(voices), "tts", [], who, 100, { ...settings, tts_enabled: false })).toBe("TTS is turned off right now.");
    expect(await runCommand(fakeSb(voices), "tts", [], who, 100, { ...settings, tts_paused: true })).toContain("paused");
  });
  it("both handle no voices", async () => {
    expect(await runCommand(fakeSb([]), "voices", [], who, 100, settings)).toBe("No TTS voices are set up yet.");
  });
});

describe("!points @name", () => {
  it("finds a name shared by two accounts (newest one) instead of saying 'not seen'", async () => {
    const rows = [
      { username: "Bob", points: 5, last_message_at: "2026-01-01" },
      { username: "bob", points: 70, last_message_at: "2026-06-01" },
    ];
    let limited = false;
    const q: any = {
      select: () => q,
      ilike: () => q,
      order: () => q,
      limit: (n: number) => ((limited = n === 1), q),
      maybeSingle: async () =>
        limited ? { data: rows[1], error: null } : { data: null, error: { message: "multiple rows" } },
    };
    const r = await runCommand({ from: () => q } as any, "points", ["@bob"], who, 100, settings);
    expect(r).toBe("@viewer bob has 70 points.");
  });
});
