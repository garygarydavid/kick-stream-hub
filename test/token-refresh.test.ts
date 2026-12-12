import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** In-memory kick_connection table with just the query shapes kick.ts uses. */
function fakeDb(row: Record<string, any>) {
  const db = { row: { ...row } };
  const sb: any = {
    from() {
      const filters: [string, any][] = [];
      let patch: Record<string, any> | null = null;
      const matches = () => filters.every(([k, v]) => db.row[k] === v);
      const q: any = {
        select: () => q,
        update: (p: Record<string, any>) => ((patch = p), q),
        upsert: async (p: Record<string, any>) => {
          await new Promise((r) => setTimeout(r, 1));
          db.row = { ...db.row, ...p };
          return { error: null };
        },
        eq: (k: string, v: any) => (filters.push([k, v]), q),
        maybeSingle: async () => {
          await new Promise((r) => setTimeout(r, 1));
          return { data: { ...db.row }, error: null };
        },
        then: (res: any, rej: any) =>
          new Promise((r) => setTimeout(r, 1))
            .then(() => {
              if (!patch) return { data: [db.row], error: null };
              if (!matches()) return { data: [], error: null };
              db.row = { ...db.row, ...patch };
              return { data: [{ id: 1 }], error: null };
            })
            .then(res, rej),
      };
      return q;
    },
  };
  return { sb, db };
}

/** Kick's token endpoint: every refresh token works once and is replaced (rotation). */
function fakeKick() {
  let n = 0;
  const valid = new Set(["r0"]);
  const calls: string[] = [];
  const fetchMock = vi.fn(async (_url: string, init: any) => {
    const rt = new URLSearchParams(String(init.body)).get("refresh_token")!;
    calls.push(rt);
    await new Promise((r) => setTimeout(r, 20));
    if (!valid.delete(rt)) return new Response('{"error":"invalid_grant"}', { status: 400 });
    n++;
    valid.add(`r${n}`);
    return new Response(JSON.stringify({ access_token: `a${n}`, refresh_token: `r${n}`, expires_in: 3600 }));
  });
  return { fetchMock, calls, valid };
}

const creds = { KICK_CLIENT_ID: "id", KICK_CLIENT_SECRET: "secret" };
const expiring = () => ({
  id: 1,
  access_token: "a0",
  refresh_token: "r0",
  expires_at: new Date(Date.now() + 60_000).toISOString(),
  updated_at: new Date(Date.now() - 3600_000).toISOString(),
});

describe("Kick token refresh", () => {
  let kick: ReturnType<typeof fakeKick>;
  beforeEach(() => {
    vi.resetModules();
    kick = fakeKick();
    vi.stubGlobal("fetch", kick.fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("refreshes once when many requests in one isolate need a new token", async () => {
    const { getAccessToken } = await import("../src/kick");
    const { sb, db } = fakeDb(expiring());
    const tokens = await Promise.all(Array.from({ length: 5 }, () => getAccessToken(sb, creds)));
    expect(new Set(tokens)).toEqual(new Set(["a1"]));
    expect(kick.calls).toEqual(["r0"]);
    expect(kick.valid.has(db.row.refresh_token)).toBe(true);
  });

  it("refreshes once across two isolates and never saves a dead refresh token", async () => {
    const a = await import("../src/kick");
    vi.resetModules();
    const b = await import("../src/kick");
    expect(a).not.toBe(b);
    b.refreshWait.ms = 10;
    a.refreshWait.ms = 10;
    const { sb, db } = fakeDb(expiring());
    const [ta, tb] = await Promise.all([a.getAccessToken(sb, creds), b.getAccessToken(sb, creds)]);
    expect(kick.calls).toEqual(["r0"]);
    expect(ta).toBe("a1");
    expect(tb).toBe("a1");
    expect(db.row.refresh_token).toBe("r1");
    expect(kick.valid.has(db.row.refresh_token)).toBe(true);
  });

  it("keeps using a still-valid token if the refresh fails", async () => {
    const { getAccessToken } = await import("../src/kick");
    const { sb } = fakeDb({ ...expiring(), refresh_token: "dead" });
    expect(await getAccessToken(sb, creds)).toBe("a0");
  });

  it("throws if the refresh fails and the token is already expired", async () => {
    const { getAccessToken } = await import("../src/kick");
    const { sb } = fakeDb({ ...expiring(), refresh_token: "dead", expires_at: new Date(Date.now() - 1000).toISOString() });
    await expect(getAccessToken(sb, creds)).rejects.toThrow(/token request failed/);
  });

  it("does not refresh or re-read a fresh token", async () => {
    const { getAccessToken } = await import("../src/kick");
    const { sb } = fakeDb({ ...expiring(), expires_at: new Date(Date.now() + 3600_000).toISOString() });
    const from = vi.spyOn(sb, "from");
    expect(await getAccessToken(sb, creds)).toBe("a0");
    expect(await getAccessToken(sb, creds)).toBe("a0");
    expect(from).toHaveBeenCalledTimes(1); // second call uses the cached token
    expect(kick.calls).toEqual([]);
  });

  it("the cron refreshes early when asked to", async () => {
    const { getAccessToken } = await import("../src/kick");
    const { sb } = fakeDb({ ...expiring(), expires_at: new Date(Date.now() + 10 * 60_000).toISOString() });
    expect(await getAccessToken(sb, creds)).toBe("a0");
    expect(await getAccessToken(sb, creds, false, 20 * 60_000)).toBe("a1");
  });

  it("a database error is not mistaken for 'not connected'", async () => {
    const { getConnection } = await import("../src/kick");
    const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: null, error: { message: "down" } }) };
    await expect(getConnection({ from: () => q } as any)).rejects.toThrow(/down/);
  });
});

describe("sendChat", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());
  it("refreshes the token and retries once when Kick says 401", async () => {
    const kick = fakeKick();
    const chatCalls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      if (String(url).endsWith("/oauth/token")) return kick.fetchMock(url, init);
      const auth = init.headers.Authorization;
      chatCalls.push(auth);
      return auth === "Bearer a1" ? new Response('{"data":{"is_sent":true}}') : new Response("unauthorized", { status: 401 });
    });
    const { sendChat } = await import("../src/kick");
    const { sb } = fakeDb({ ...expiring(), expires_at: new Date(Date.now() + 3600_000).toISOString() });
    await sendChat(sb, creds, "hi");
    expect(chatCalls).toEqual(["Bearer a0", "Bearer a1"]);
  });
});
