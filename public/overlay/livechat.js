// Reads Kick's live chat (the feed kick.com itself uses) and passes each message to the hub.
// Why: Kick's webhooks can deliver chat many minutes late. The hub ignores whichever copy comes second.
// The hub passes the connection through (src/livechat.ts), because Kick refuses other sites' pages.
// This feed is not part of Kick's official API. If it ever changes, webhooks still work as before.
window.HubLiveChat = {
  start({ chatroomId, key, call }) {
    const post = (path, body) => call(path, { method: "POST", body: JSON.stringify(body || {}) });
    const channel = `chatrooms.${chatroomId}.v2`;
    let ws = null;
    let heardAt = 0;
    let quietMs = 40000; // Kick pings every 25 s; longer silence than this means the connection is gone
    let refreshAt = Infinity;
    let retryMs = 1000;
    let lastStatus = "";

    const report = (status) => {
      if (status === lastStatus) return;
      lastStatus = status;
      post("/api/overlay/live-chat/status", { status }).catch(() => {});
    };

    const retry = (why) => {
      const old = ws;
      ws = null;
      if (old) old.close();
      report(`disconnected: ${why}`);
      setTimeout(open, retryMs);
      retryMs = Math.min(retryMs * 2, 30000);
    };

    async function open() {
      const client = crypto.randomUUID();
      const getToken = async () => {
        const r = await post(`/api/overlay/live-chat/token?client=${client}`);
        if (!r.token) throw new Error(r.error || "no token");
        return r.token;
      };
      let token;
      try {
        token = await getToken();
      } catch (e) {
        return retry(`token: ${e.message}`);
      }
      const url = new URL(`/api/overlay/live-chat/socket?client=${client}&key=${encodeURIComponent(key)}`, location.href);
      url.protocol = url.protocol.replace("http", "ws");
      const sock = new WebSocket(url);
      ws = sock;
      heardAt = Date.now();
      refreshAt = Infinity;
      let nextId = 3;
      const say = (frame) => sock.readyState === 1 && sock.send(JSON.stringify(frame));

      const onFrame = (m) => {
        if (!Object.keys(m).length) return say({}); // ping
        if (m.error) return retry(`Kick error ${m.error.code}: ${m.error.message}`);
        if (m.connect) {
          if (m.connect.ping) quietMs = (m.connect.ping + 15) * 1000;
          if (m.connect.ttl) refreshAt = Date.now() + Math.max(30, m.connect.ttl - 300) * 1000;
          return say({ id: 2, subscribe: { channel } });
        }
        if (m.refresh) {
          if (m.refresh.ttl) refreshAt = Date.now() + Math.max(30, m.refresh.ttl - 300) * 1000;
          return;
        }
        if (m.id === 2) {
          retryMs = 1000;
          return report("connected");
        }
        const pub = m.push?.pub?.data;
        if (pub?.event !== "App\\Events\\ChatMessageEvent") return;
        const msg = typeof pub.data === "string" ? JSON.parse(pub.data) : pub.data;
        // If this fails, Kick's webhook copy still gets there (later).
        post("/api/overlay/chat", { ...msg, chatroom_id: msg.chatroom_id ?? chatroomId }).catch((e) => console.error("live chat:", e));
      };

      sock.onopen = () => say({ id: 1, connect: { token, name: "js" } });
      sock.onmessage = (e) => {
        if (sock !== ws) return;
        heardAt = Date.now();
        // One WebSocket message can hold several frames, one per line.
        for (const line of String(e.data).split("\n")) {
          if (!line.trim() || sock !== ws) continue;
          try {
            onFrame(JSON.parse(line));
          } catch (err) {
            console.error("live chat:", err);
          }
        }
      };
      sock.onclose = (e) => sock === ws && retry(`closed ${e.code} ${e.reason}`.trim());
      sock.refresh = async () => {
        refreshAt = Infinity;
        try {
          const fresh = await getToken();
          say({ id: nextId++, refresh: { token: fresh } });
        } catch {
          if (sock === ws) refreshAt = Date.now() + 30000;
        }
      };
    }

    setInterval(() => {
      if (!ws) return;
      if (Date.now() - heardAt > quietMs) retry("no answer");
      else if (Date.now() > refreshAt) ws.refresh();
    }, 5000);
    open();
  },
};
