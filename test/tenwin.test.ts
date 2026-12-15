import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// In-memory stand-in for ten_win_award (supabase/migrations/016_ten_wins.sql) and the settings row.
const st = vi.hoisted(() => ({
  matches: new Set<string>(),
  paid: [] as { user: number; pts: number }[],
  settings: { points_enabled: true, bot_enabled: true, ten_win_points: 500 } as any,
  usernames: new Map<number, string>(),
  rpcCalls: [] as any[],
  rpcError: null as null | { message: string },
  chats: [] as string[],
}));

vi.mock("../src/db", () => ({
  db: () => ({
    rpc: async (fn: string, args: any) => {
      st.rpcCalls.push({ fn, args });
      if (st.rpcError) return { data: null, error: st.rpcError };
      if (fn !== "ten_win_award") return { data: null, error: { message: "unknown fn" } };
      if (st.matches.has(args.p_match_id)) return { data: { duplicate: true }, error: null };
      st.matches.add(args.p_match_id);
      if (!st.usernames.has(args.p_user_id)) st.usernames.set(args.p_user_id, args.p_username);
      const recent = st.paid.filter((p) => p.user === args.p_user_id).length;
      const pts = st.settings.ten_win_points ?? 500;
      const why = !st.settings.points_enabled ? "points_disabled" : pts <= 0 ? "zero" : recent >= args.p_max_per_hour ? "capped" : null;
      if (!why) st.paid.push({ user: args.p_user_id, pts });
      return {
        data: { duplicate: false, awarded: !why, reason: why, points: why ? 0 : pts, balance: why ? null : 1000, username: st.usernames.get(args.p_user_id) },
        error: null,
      };
    },
  }),
  getSettings: async () => st.settings,
}));

vi.mock("../src/kick", async (orig) => ({
  ...(await orig<typeof import("../src/kick")>()),
  sendChat: async (_sb: unknown, _c: unknown, content: string) => {
    st.chats.push(content);
    return {};
  },
}));

import worker from "../src/index";
import { MAX_WINS_PER_HOUR, winMessage } from "../src/tenwin";

const SECRET = "ten-link-secret-0123456789abcdef";
const env: any = { TEN_LINK_SECRET: SECRET, KICK_CLIENT_ID: "cid", KICK_CLIENT_SECRET: "cs" };

let n = 0;
function body(extra: Record<string, unknown> = {}) {
  return JSON.stringify({ kickId: 4242, name: "GaryGaryDavid", matchId: `main:${Date.now()}:m${++n}`, mode: "classic", map: "foundry", kills: 10, at: Date.now(), ...extra });
}
function sign(raw: string, ts = String(Date.now()), secret = SECRET) {
  return { ts, sig: createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex") };
}
async function call(raw: string, h: { ts?: string; sig?: string } = sign(raw), e = env) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (h.ts !== undefined) headers["X-Ten-Ts"] = h.ts;
  if (h.sig !== undefined) headers["X-Ten-Sig"] = h.sig;
  const r = await worker.fetch(new Request("https://hub.example/api/ten/win", { method: "POST", headers, body: raw }), e, {} as any);
  return { status: r.status, data: (await r.json()) as any };
}

beforeEach(() => {
  st.matches.clear();
  st.paid = [];
  st.settings = { points_enabled: true, bot_enabled: true, ten_win_points: 500 };
  st.usernames.clear();
  st.rpcCalls = [];
  st.rpcError = null;
  st.chats = [];
});

describe("POST /api/ten/win", () => {
  it("success: awards once and posts once in chat", async () => {
    const r = await call(body());
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ ok: true, awarded: true, points: 500, posted: true });
    expect(st.paid).toEqual([{ user: 4242, pts: 500 }]);
    expect(st.rpcCalls[0].args).toMatchObject({ p_user_id: 4242, p_username: "GaryGaryDavid", p_max_per_hour: MAX_WINS_PER_HOUR });
    expect(st.chats).toEqual(["🏆 @GaryGaryDavid just won a TEN match on FOUNDRY (CLASSIC)! +500 points"]);
  });

  it("tags the viewer's known chat username", async () => {
    st.usernames.set(4242, "garygarydavid");
    await call(body({ mode: "overdrive", map: "neon_yard" }));
    expect(st.chats).toEqual(["🏆 @garygarydavid just won a TEN match on NEON YARD (OVERDRIVE)! +500 points"]);
  });

  it("uses the ten_win_points setting", async () => {
    st.settings.ten_win_points = 1234;
    const r = await call(body());
    expect(r.data.points).toBe(1234);
    expect(st.chats[0]).toContain("+1,234 points");
  });

  it("bad signature: 401, nothing awarded", async () => {
    const raw = body();
    const wrongKey = await call(raw, sign(raw, String(Date.now()), "another-secret-0123456789abcdef"));
    const tampered = await call(raw.replace("GaryGaryDavid", "SomeoneElse"), sign(raw));
    const missing = await call(raw, {});
    for (const r of [wrongKey, tampered, missing]) expect(r.status).toBe(401);
    expect(st.rpcCalls).toHaveLength(0);
    expect(st.chats).toHaveLength(0);
  });

  it("stale or future timestamp: 401", async () => {
    const raw = body();
    expect((await call(raw, sign(raw, String(Date.now() - 6 * 60_000)))).status).toBe(401);
    expect((await call(raw, sign(raw, String(Date.now() + 6 * 60_000)))).status).toBe(401);
    expect(st.rpcCalls).toHaveLength(0);
  });

  it("duplicate matchId: paid and posted once", async () => {
    const raw = body();
    const a = await call(raw);
    const b = await call(raw, sign(raw)); // TEN's retry: same body, new timestamp
    expect(a.data.awarded).toBe(true);
    expect(b.status).toBe(200);
    expect(b.data).toMatchObject({ ok: true, awarded: false, duplicate: true });
    expect(st.paid).toHaveLength(1);
    expect(st.chats).toHaveLength(1);
  });

  it("points disabled: no points, bot still congratulates without a points line", async () => {
    st.settings.points_enabled = false;
    const r = await call(body());
    expect(r.data).toMatchObject({ awarded: false, reason: "points_disabled", points: 0, posted: true });
    expect(st.paid).toHaveLength(0);
    expect(st.chats).toEqual(["🏆 @GaryGaryDavid just won a TEN match on FOUNDRY (CLASSIC)!"]);
  });

  it("bot disabled: points paid, nothing posted", async () => {
    st.settings.bot_enabled = false;
    const r = await call(body());
    expect(r.data).toMatchObject({ awarded: true, posted: false });
    expect(st.paid).toHaveLength(1);
    expect(st.chats).toHaveLength(0);
  });

  it("hourly cap: no points and no chat spam past the cap", async () => {
    for (let i = 0; i < MAX_WINS_PER_HOUR; i++) await call(body());
    st.chats = [];
    const r = await call(body());
    expect(r.data).toMatchObject({ awarded: false, reason: "capped", posted: false });
    expect(st.paid).toHaveLength(MAX_WINS_PER_HOUR);
    expect(st.chats).toHaveLength(0);
  });

  it("bad body: 400", async () => {
    for (const raw of ["not json", body({ kickId: "abc" }), body({ kickId: -1 }), body({ name: "" }), body({ matchId: "has space" }), body({ matchId: "x".repeat(101) })]) {
      expect((await call(raw)).status).toBe(400);
    }
    expect(st.rpcCalls).toHaveLength(0);
  });

  it("no secret on the hub: 503; GET: 405; database error: 500 (TEN retries)", async () => {
    const raw = body();
    expect((await call(raw, sign(raw), { ...env, TEN_LINK_SECRET: "" })).status).toBe(503);
    const g = await worker.fetch(new Request("https://hub.example/api/ten/win"), env, {} as any);
    expect(g.status).toBe(405);
    st.rpcError = { message: "relation ten_wins does not exist" };
    expect((await call(raw)).status).toBe(500);
    expect(st.chats).toHaveLength(0);
  });

  it("message text stays short", () => {
    expect(winMessage("a".repeat(40), "x".repeat(40), "classic", 1_000_000).length).toBeLessThan(200);
  });
});
