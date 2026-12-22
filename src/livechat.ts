/**
 * Kick's live chat feed (a Centrifugo WebSocket, the one kick.com uses since October 2026).
 * It refuses pages on other sites, so the overlay connects to us and we pass the socket through untouched.
 * It is public and needs no login, but it is not part of Kick's official API and may change.
 */
const REALTIME = "https://web.kick.com/api/v1/realtime";
const FALLBACK_SOCKET = "wss://realtime.us-east-1.platform.kick.com/connection/websocket";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isClientId(id: string): boolean {
  return UUID.test(id);
}

async function post(path: string, body: unknown): Promise<any> {
  const res = await fetch(`${REALTIME}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Kick realtime${path} answered ${res.status}`);
  return res.json();
}

/** Finds the socket address in Kick's answer. Only Kick's own hosts are accepted. */
export function findSocketUrl(data: unknown): string | null {
  if (typeof data === "string") {
    if (!data.startsWith("wss://")) return null;
    try {
      return new URL(data).hostname.endsWith(".kick.com") ? data : null;
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== "object") return null;
  for (const v of Object.values(data)) {
    const found = findSocketUrl(v);
    if (found) return found;
  }
  return null;
}

/** A guest token for the feed (lasts about 45 minutes). */
export async function liveChatToken(clientId: string): Promise<string> {
  const r = await post("/auth/connection", { client_id: clientId });
  const token = r?.data?.token;
  if (typeof token !== "string" || !token) throw new Error("Kick realtime gave no token");
  return token;
}

/** Opens the feed and hands the socket to the overlay. */
export async function openLiveChat(clientId: string): Promise<Response> {
  let url = FALLBACK_SOCKET;
  try {
    const r = await post("/connection", {
      client: { id: clientId, type: "web" },
      capabilities: { accepted_providers: [{ provider: "centrifugo" }] },
    });
    url = findSocketUrl(r) ?? url;
  } catch (e) {
    console.error("live chat address:", (e as Error).message);
  }
  const up = await fetch(url.replace(/^wss:/, "https:"), { headers: { Upgrade: "websocket" } });
  if (!up.webSocket) throw new Error(`Kick live chat refused the connection (${up.status})`);
  return new Response(null, { status: 101, webSocket: up.webSocket });
}
