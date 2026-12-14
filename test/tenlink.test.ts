import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rows: new Map<string, { state: string; code_verifier: string }>(),
  tables: [] as string[],
}));

vi.mock("../src/db", () => {
  const table = (name: string) => {
    state.tables.push(name);
    const filters: [string, any][] = [];
    const q: any = {
      insert: async (row: any) => {
        if (name === "oauth_states") state.rows.set(row.state, row);
        return { error: null };
      },
      select: () => q,
      eq: (k: string, v: any) => (filters.push([k, v]), q),
      maybeSingle: async () => ({ data: state.rows.get(filters.find(([k]) => k === "state")?.[1]) ?? null, error: null }),
      delete: () => ({
        eq: async (_k: string, v: any) => (state.rows.delete(v), { error: null }),
        lt: async () => ({ error: null }),
      }),
      upsert: async () => ({ error: null }),
    };
    return q;
  };
  return { db: () => ({ from: table }), getSettings: async () => ({}) };
});

import { handleTenStart, tenOrigins } from "../src/tenlink";
import worker from "../src/index";

const SECRET = "test-secret-0123456789abcdef";
const HUB = "https://hub.example";
const env: any = { KICK_CLIENT_ID: "cid", KICK_CLIENT_SECRET: "csecret", TEN_LINK_SECRET: SECRET };
const call = (path: string, e = env) => worker.fetch(new Request(HUB + path), e, {} as any);

function verify(ticket: string) {
  const [p, s] = ticket.split(".");
  const want = createHmac("sha256", SECRET).update(p).digest("base64url");
  return s === want ? JSON.parse(Buffer.from(p, "base64url").toString("utf8")) : null;
}

beforeEach(() => {
  state.rows.clear();
  state.tables = [];
});
afterEach(() => vi.unstubAllGlobals());

describe("TEN sign in with Kick", () => {
  it("allows the default TEN origins", () => {
    expect(tenOrigins({})).toEqual(["https://ten-arena.ggary.workers.dev", "http://localhost:8130"]);
    expect(tenOrigins({ TEN_ORIGINS: "https://a.example/x, http://localhost:9" })).toEqual(["https://a.example", "http://localhost:9"]);
  });

  it("start refuses other sites", async () => {
    for (const ret of ["https://evil.example/", "javascript:alert(1)", "", "https://ten-arena.ggary.workers.dev.evil.example/"]) {
      const r = await call(`/auth/ten/start?ret=${encodeURIComponent(ret)}`);
      expect(r.status).toBe(400);
    }
    expect(state.rows.size).toBe(0);
  });

  it("start without TEN_LINK_SECRET explains itself", async () => {
    const r = await handleTenStart(new Request(`${HUB}/auth/ten/start?ret=http://localhost:8130/`), { ...env, TEN_LINK_SECRET: "" });
    expect(r.status).toBe(503);
    expect(await r.text()).toContain("TEN_LINK_SECRET");
  });

  it("start sends to Kick with user:read only and the registered redirect URI", async () => {
    const r = await call(`/auth/ten/start?ret=${encodeURIComponent("https://ten-arena.ggary.workers.dev/")}`);
    expect(r.status).toBe(302);
    const loc = new URL(r.headers.get("Location")!);
    expect(loc.origin).toBe("https://id.kick.com");
    expect(loc.searchParams.get("scope")).toBe("user:read");
    expect(loc.searchParams.get("redirect_uri")).toBe(`${HUB}/auth/kick/callback`);
    const st = loc.searchParams.get("state")!;
    expect(st.startsWith("ten.0.")).toBe(true);
    expect(state.rows.has(st)).toBe(true);
  });

  it("callback returns a signed ticket to TEN and stores no token", async () => {
    state.rows.set("ten.1.abc", { state: "ten.1.abc", code_verifier: "ver" });
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (input: any, init?: any) => {
      const u = String(input);
      seen.push(u);
      if (u.endsWith("/oauth/token")) {
        const body = new URLSearchParams(init.body);
        expect(body.get("code_verifier")).toBe("ver");
        expect(body.get("redirect_uri")).toBe(`${HUB}/auth/kick/callback`);
        return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }));
      }
      if (u.endsWith("/public/v1/users")) return new Response(JSON.stringify({ data: [{ user_id: 99, name: "SomeViewer" }] }));
      return new Response("no", { status: 404 });
    });
    const r = await call("/auth/kick/callback?code=c&state=ten.1.abc");
    expect(r.status).toBe(302);
    const loc = r.headers.get("Location")!;
    expect(loc.startsWith("http://localhost:8130/#kick=")).toBe(true);
    const t = verify(loc.split("#kick=")[1]);
    expect(t).toMatchObject({ id: 99, name: "SomeViewer" });
    expect(t.exp - Date.now()).toBeGreaterThan(4 * 60_000);
    expect(t.exp - Date.now()).toBeLessThanOrEqual(5 * 60_000);
    expect(typeof t.n).toBe("string");
    expect(state.rows.has("ten.1.abc")).toBe(false);
    expect(state.tables).not.toContain("kick_connection");
    expect(seen.length).toBe(2);
  });

  it("callback: expired state, cancel, missing secret", async () => {
    let r = await call("/auth/kick/callback?code=c&state=ten.0.gone");
    expect(r.headers.get("Location")).toMatch(/^https:\/\/ten-arena\.ggary\.workers\.dev\/#kick_error=/);
    r = await call("/auth/kick/callback?error=access_denied&state=ten.0.x");
    expect(r.headers.get("Location")).toContain("#kick_error=KICK%20LOGIN%20CANCELLED");
    r = await call("/auth/kick/callback?code=c&state=ten.0.x", { ...env, TEN_LINK_SECRET: undefined });
    expect(r.status).toBe(503);
    r = await call("/auth/kick/callback?code=c&state=ten.7.x");
    expect(r.status).toBe(400);
  });

  it("the channel-connect callback is unchanged", async () => {
    const r = await call("/auth/kick/callback?code=c&state=abcdef");
    expect(r.status).toBe(302);
    expect(r.headers.get("Location")).toBe(`${HUB}/dashboard/?kick=${encodeURIComponent("That login link expired. Try Connect again.")}`);
  });
});
