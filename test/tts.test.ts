import { describe, expect, it } from "vitest";
import { cleanTtsText, findBlockedWord } from "../src/tts";

describe("cleanTtsText", () => {
  it("removes emotes and links and trims", () => {
    expect(cleanTtsText("hello [emote:37226:KEKW]  chat https://x.com/a www.spam.com !", 200)).toBe("hello chat !");
  });
  it("cuts to the max length", () => {
    expect(cleanTtsText("a".repeat(300), 200)).toHaveLength(200);
  });
});

describe("findBlockedWord", () => {
  it("matches whole words, any case", () => {
    expect(findBlockedWord("you are a Badword", ["badword"])).toBe("badword");
    expect(findBlockedWord("classic", ["ass"])).toBeNull();
  });
  it("catches spaced-out words of 4+ letters", () => {
    expect(findBlockedWord("b a d w o r d", ["badword"])).toBe("badword");
  });
  it("handles regex characters in the list", () => {
    expect(findBlockedWord("a.b test", ["a.b"])).toBe("a.b");
    expect(findBlockedWord("axb test", ["a.b"])).toBeNull();
  });
});

describe("findBlockedWord false positives", () => {
  it("does not flag words that merely contain a blocked word", () => {
    expect(findBlockedWord("I love grapes", ["rape"])).toBeNull();
    expect(findBlockedWord("a grape", ["rape"])).toBeNull();
  });
});

describe("failAndRefund", () => {
  function fakeSb(changedRows: number) {
    const calls: string[] = [];
    const q: any = {
      update: () => q,
      eq: (k: string, v: any) => (calls.push(`eq ${k}=${v}`), q),
      select: async () => ({ data: Array.from({ length: changedRows }, () => ({ id: 1 })), error: null }),
    };
    const sb: any = {
      from: () => q,
      rpc: async (fn: string) => (calls.push(fn), { data: 400, error: null }),
    };
    return { sb, calls };
  }
  const item: any = { id: 1, kick_user_id: 5, username: "v", cost: 100 };
  const env: any = {};

  it("refunds a message that was still playing", async () => {
    const { failAndRefund } = await import("../src/overlay");
    const { sb, calls } = fakeSb(1);
    await failAndRefund(env, item, "Fish Audio error 500", sb);
    expect(calls).toContain("eq status=playing");
    expect(calls).toContain("refund_tts");
  });
  it("leaves a message alone that was skipped meanwhile", async () => {
    const { failAndRefund } = await import("../src/overlay");
    const { sb, calls } = fakeSb(0);
    await failAndRefund(env, item, "Fish Audio error 500", sb);
    expect(calls).not.toContain("refund_tts");
  });
});
