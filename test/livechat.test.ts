import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ seen: new Set<string>(), tts: [] as any[], notes: [] as any[] }));

vi.mock("../src/kick", async (orig) => ({
  ...(await orig<typeof import("../src/kick")>()),
  verifyKickWebhook: async () => true,
  getConnection: async () => ({ broadcaster_user_id: 100, access_token: "t" }),
  sendChat: vi.fn(async () => ({})),
}));

vi.mock("../src/db", () => {
  const settings = { bot_enabled: true, ignored_usernames: ["garybot"], tts_enabled: true, tts_max_chars: 200, tts_blocked_words: [], tts_cost: 100, overlay_key: "k" };
  const voice = { id: 2, name: "Gary", command: "gary", cost: null, enabled: true };
  const from = (name: string) => {
    const q: any = {
      select: () => q,
      eq: () => q,
      maybeSingle: async () => ({ data: name === "tts_voices" ? voice : null, error: null }),
      upsert: async (row: any) => (state.notes.push(row), { error: null }),
      then: (ok: any) => Promise.resolve({ data: [], error: null }).then(ok),
    };
    return q;
  };
  const rpc = async (fn: string, args: any) => {
    if (fn === "handle_chat_message") {
      const duplicate = state.seen.has(args.p_event_id);
      state.seen.add(args.p_event_id);
      return { data: { duplicate, awarded: !duplicate }, error: null };
    }
    if (fn === "request_tts") {
      state.tts.push(args);
      return { data: { ok: true, points: 1, position: 1 }, error: null };
    }
    return { data: null, error: null };
  };
  return { db: () => ({ from, rpc }), getSettings: async () => settings };
});

import { fromLiveChat } from "../src/chat";
import { handleOverlay } from "../src/overlay";
import { findSocketUrl } from "../src/livechat";
import { handleWebhook } from "../src/index";

const env = { KICK_CHATROOM_ID: "72124", SUPABASE_URL: "https://x", SUPABASE_SECRET_KEY: "s" } as any;
const ID = "0c4f1a52-7d1b-4c0e-9a57-0d2f6b1f9a11";
const live = (over: any = {}) => ({
  id: ID,
  chatroom_id: 72124,
  content: "!gary hello chat",
  type: "message",
  created_at: new Date().toISOString(),
  sender: { id: 5, username: "viewer", slug: "viewer", identity: { badges: [] } },
  ...over,
});

async function overlay(body: any, key = "k", e = env) {
  const jobs: Promise<unknown>[] = [];
  const req = new Request(`https://x/api/overlay/chat?key=${key}`, { method: "POST", body: JSON.stringify(body) });
  const res = await handleOverlay(req, e, "/api/overlay/chat", { waitUntil: (p: any) => jobs.push(p) } as any);
  await Promise.all(jobs);
  return res;
}
async function webhook(messageId: string) {
  const jobs: Promise<unknown>[] = [];
  const body = { message_id: messageId, broadcaster: { user_id: 100 }, sender: { user_id: 5, username: "viewer" }, content: "!gary hello chat", created_at: new Date(Date.now() - 1200_000).toISOString() };
  const req = new Request("https://x/webhooks/kick", { method: "POST", body: JSON.stringify(body), headers: { "Kick-Event-Type": "chat.message.sent", "Kick-Event-Message-Id": "01MAFMB1GY0BFD9BK53KPECTB3" } });
  const res = await handleWebhook(req, env, { waitUntil: (p: any) => jobs.push(p) } as any);
  await Promise.all(jobs);
  return res;
}

beforeEach(() => {
  state.seen.clear();
  state.tts = [];
  state.notes = [];
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 202 })));
});

describe("live chat through the overlay", () => {
  it("queues a TTS command", async () => {
    expect((await overlay(live())).status).toBe(200);
    expect(state.tts).toMatchObject([{ p_user_id: 5, p_text: "hello chat", p_is_broadcaster: false }]);
  });
  it("runs a message once when Kick's late webhook copy follows", async () => {
    await overlay(live());
    expect((await webhook(ID)).status).toBe(200);
    expect(state.tts).toHaveLength(1);
    expect(state.notes.at(-1).message_id).toBe("debug:last-duplicate");
  });
  it("runs a message once when the webhook copy comes first", async () => {
    await webhook(ID);
    expect(await (await overlay(live())).json()).toMatchObject({ ignored: "duplicate" });
    expect(state.tts).toHaveLength(1);
  });
  it("knows the streamer by id", async () => {
    await overlay(live({ sender: { id: 100, username: "garydavid" } }));
    expect(state.tts[0].p_is_broadcaster).toBe(true);
  });
  it("refuses a wrong key, other rooms, bad messages and a switched-off feed", async () => {
    expect((await overlay(live(), "nope")).status).toBe(403);
    expect(await (await overlay(live({ chatroom_id: 1 }))).json()).toMatchObject({ ignored: "other channel" });
    expect((await overlay(live({ id: 7 }))).status).toBe(400);
    expect((await overlay(live(), "k", { ...env, KICK_CHATROOM_ID: undefined })).status).toBe(404);
    expect(state.tts).toHaveLength(0);
  });
  it("rejects messages without a usable sender", () => {
    expect(fromLiveChat(live({ sender: { id: "x", username: "a" } }), 100)).toBeNull();
    expect(fromLiveChat(null, 100)).toBeNull();
  });
});

describe("live chat connection", () => {
  const CLIENT = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
  const get = (what: string, init: RequestInit = {}, client = CLIENT, key = "k") =>
    handleOverlay(new Request(`https://x/api/overlay/live-chat/${what}?client=${client}&key=${key}`, init), env, `/api/overlay/live-chat/${what}`, {} as any);

  it("gets a guest token from Kick", async () => {
    const f = vi.fn(async (_u: any, _i?: any) => Response.json({ data: { token: "jwt" } }));
    vi.stubGlobal("fetch", f);
    expect(await (await get("token", { method: "POST" })).json()).toEqual({ token: "jwt" });
    expect(f.mock.calls[0][0]).toBe("https://web.kick.com/api/v1/realtime/auth/connection");
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ client_id: CLIENT });
  });
  it("answers 502 and notes why when Kick refuses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 403 })));
    expect((await get("token", { method: "POST" })).status).toBe(502);
    expect(state.notes.at(-1)).toMatchObject({ message_id: "debug:live-chat", event_type: "Kick realtime/auth/connection answered 403" });
  });
  it("needs the overlay key and a proper client id", async () => {
    expect((await get("token", { method: "POST" }, CLIENT, "nope")).status).toBe(403);
    expect((await get("token", { method: "POST" }, "../x")).status).toBe(400);
  });
  it("only accepts socket addresses on Kick's hosts", () => {
    const at = (u: string) => findSocketUrl({ data: { connections: [{ provider: "centrifugo", credentials: { x: 1, url: u } }] } });
    expect(at("wss://realtime.us-west-2.platform.kick.com/connection/websocket")).toContain("us-west-2");
    expect(at("wss://evil.com/?a=.kick.com")).toBeNull();
    expect(at("https://web.kick.com")).toBeNull();
    expect(findSocketUrl(null)).toBeNull();
  });
});
