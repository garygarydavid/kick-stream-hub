import { describe, expect, it } from "vitest";
import { cleanName, fillVariables } from "../src/features/custom";

describe("custom commands", () => {
  it("cleans names", () => {
    expect(cleanName("!Discord")).toBe("discord");
    expect(cleanName("so_cool1")).toBe("so_cool1");
    expect(cleanName("bad name")).toBeNull();
    expect(cleanName("!")).toBeNull();
    expect(cleanName("x".repeat(31))).toBeNull();
  });
  it("fills variables", () => {
    const t = "{user} hugs {touser}! Used {count} times. {user} has {points} pts. [{args}]";
    expect(fillVariables(t, { user: "gary", args: ["@virus", "hi"], count: 1234, points: 5000 }))
      .toBe("gary hugs virus! Used 1,234 times. gary has 5,000 pts. [@virus hi]");
    expect(fillVariables("hi {touser}", { user: "gary", args: [], count: 1 })).toBe("hi gary");
  });
});
