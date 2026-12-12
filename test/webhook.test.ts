import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rpcError: null as null | { message: string },
  duplicate: false,
  connError: false,
  rpcCalls: 0,
  inserted: [] as any[],
  deleted: [] as any[],
  activityError: null as null | { message: string },
}));

vi.mock("../src/kick", async (orig) => ({
  ...(await orig<typeof import("../src/kick")>()),
  verifyKickWebhook: async () => true,
  getConnection: async () => {
    if (state.connError) throw new Error("kick_connection: down");
    return { broadcaster_user_id: 100, access_token: "t" };
  },
  sendChat: vi.fn(async () => ({})),
}));

vi.mock("../src/db", () => {
  const settings = { bot_enabled: true, ignored_usernames: ["garybot"], tts_cost: 100, overlay_key: "k" };
  const table = (name: string) => {
    const q: any = {
      insert: (row: any) => {
        state.inserted.push({ name, row });
        return Promise.resolve({ error: name === "kick_activity" ? state.activityError : null });
      },
      delete: () => ({ eq: (_k: string, v: any) => (state.deleted.push({ name, v }), Promise.resolve({ error: null })) }),
      upsert: () => Promise.resolve({ error: null }),
    };
    return q;
  };
  return {
    db: () => ({
      from: table,
      rpc: async (fn: string) => {
        if (fn !== "handle_chat_message") return { data: true, error: null };
        state.rpcCalls++;
        if (state.rpcError) return { data: null, error: state.rpcError };
        return { data: { duplicate: state.duplicate, awarded: true }, error: null };
      },
    }),
    getSettings: async () => settings,
  };
});

import { handleWebhook, isTooOld, shouldResubscribe } from "../src/index";
import { isBotSender } from "../src/chat";

function webhook(type: string, body: unknown, id = "m1", ts = new Date().toISOString()) {
  return new Request("https://x/webhooks/kick", {
    method: "POST",
    headers: {
      "Kick-Event-Type": type,
      "Kick-Event-Message-Id": id,
      "Kick-Event-Message-Timestamp": ts,
      "Kick-Event-Signature": "sig",
    },
    body: JSON.stringify(body),
  });
}
const chat = (over: Record<string, any> = {}) => ({
  message_id: "c1",
  broadcaster: { user_id: 100 },
  sender: { user_id: 5, username: "viewer" },
  content: "hello",
  ...over,
});
function ctx() {
  const jobs: Promise<unknown>[] = [];
  return { jobs, waitUntil: (p: Promise<unknown>) => jobs.push(p), passThroughOnException() {} } as any;
}
const env = {} as any;

beforeEach(() => {
  state.rpcError = null;
  state.duplicate = false;
  state.connError = false;
  state.rpcCalls = 0;
  state.inserted = [];
  state.deleted = [];
  state.activityError = null;
});

describe("chat webhook", () => {
  it("records the message before answering Kick, then replies in the background", async () => {
    const c = ctx();
    const res = await handleWebhook(webhook("chat.message.sent", chat()), env, c);
    expect(res.status).toBe(200);
    expect(state.rpcCalls).toBe(1);
    expect(c.jobs).toHaveLength(1);
    await Promise.all(c.jobs);
  });

  it("answers 500 when the database fails, so Kick resends instead of the message being lost", async () => {
    state.rpcError = { message: "connection refused" };
    const c = ctx();
    const res = await handleWebhook(webhook("chat.message.sent", chat()), env, c);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("connection refused");
    expect(c.jobs).toHaveLength(0);
  });

  it("answers 500 when the connection can't be read (no silent skip of the channel check)", async () => {
    state.connError = true;
    const res = await handleWebhook(webhook("chat.message.sent", chat()), env, ctx());
    expect(res.status).toBe(500);
    expect(state.rpcCalls).toBe(0);
  });

  it("does nothing more for a duplicate", async () => {
    state.duplicate = true;
    const c = ctx();
    expect((await handleWebhook(webhook("chat.message.sent", chat()), env, c)).status).toBe(200);
    expect(c.jobs).toHaveLength(0);
  });

  it("ignores other channels without recording", async () => {
    const res = await handleWebhook(webhook("chat.message.sent", chat({ broadcaster: { user_id: 999 } })), env, ctx());
    expect(await res.json()).toMatchObject({ ignored: "other channel" });
    expect(state.rpcCalls).toBe(0);
  });

  it("ignores replays signed long ago", async () => {
    const old = new Date(Date.now() - 3 * 86400_000).toISOString();
    const res = await handleWebhook(webhook("chat.message.sent", chat(), "m1", old), env, ctx());
    expect(await res.json()).toMatchObject({ ignored: "too old" });
    expect(state.rpcCalls).toBe(0);
    expect(isTooOld("not a date")).toBe(false);
    expect(isTooOld(null)).toBe(false);
  });
});

describe("other Kick events", () => {
  const follow = { broadcaster: { user_id: 100 }, follower: { user_id: 7, username: "fan" } };
  it("saves the event before answering and runs features in the background", async () => {
    const c = ctx();
    const res = await handleWebhook(webhook("channel.followed", follow, "f1"), env, c);
    expect(res.status).toBe(200);
    expect(state.inserted.map((i) => i.name)).toEqual(["kick_events", "kick_activity"]);
    expect(c.jobs).toHaveLength(1);
    await Promise.all(c.jobs);
  });
  it("answers 500 and frees the duplicate check when saving fails, so Kick's retry works", async () => {
    state.activityError = { message: "boom" };
    const c = ctx();
    const res = await handleWebhook(webhook("channel.followed", follow, "f2"), env, c);
    expect(res.status).toBe(500);
    expect(state.deleted).toEqual([{ name: "kick_events", v: "f2" }]);
    expect(c.jobs).toHaveLength(0);
  });
});

describe("bot senders", () => {
  it("treats Kick bot accounts (@name) as bots", () => {
    expect(isBotSender(chat({ sender: { user_id: 1, username: "@garybot" } }) as any)).toBe(true);
    expect(isBotSender(chat() as any)).toBe(false);
  });
  it("never answers a bot's command", async () => {
    const { sendChat } = await import("../src/kick");
    (sendChat as any).mockClear();
    const c = ctx();
    await handleWebhook(webhook("chat.message.sent", chat({ sender: { user_id: 9, username: "@otherbot" }, content: "!points" })), env, c);
    expect(await c.jobs[0]).toBeUndefined();
    expect(sendChat).not.toHaveBeenCalled();
  });
});

describe("shouldResubscribe (cron self-heal)", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();
  const base = { isLive: true, liveSince: ago(60), lastChatAt: ago(30), lastHealAt: null, now };
  it("resubscribes when live a while with no chat events at all", () => {
    expect(shouldResubscribe(base)).toBe(true);
    expect(shouldResubscribe({ ...base, lastChatAt: null })).toBe(true);
  });
  it("leaves it alone otherwise", () => {
    expect(shouldResubscribe({ ...base, isLive: false })).toBe(false);
    expect(shouldResubscribe({ ...base, liveSince: ago(5) })).toBe(false);
    expect(shouldResubscribe({ ...base, lastChatAt: ago(5) })).toBe(false);
    expect(shouldResubscribe({ ...base, lastHealAt: ago(30) })).toBe(false);
    expect(shouldResubscribe({ ...base, lastHealAt: ago(61) })).toBe(true);
  });
});
