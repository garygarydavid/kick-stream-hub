// Reads Kick's live chat directly (the same feed kick.com uses) and passes each message to the hub.
// Why: Kick's webhooks can deliver chat many minutes late. The hub ignores whichever copy comes second.
// This feed is not part of Kick's official API. If it ever changes, webhooks still work as before.
window.HubLiveChat = {
  start(chatroomId, send) {
    const URL = "wss://ws-us2.pusher.com/app/32cbd69e4b950bf97679?protocol=7&client=js&version=8.4.0&flash=false";
    const QUIET_MS = 60000; // nothing heard for this long: ask the server if it is still there
    const DEAD_MS = 90000; // still nothing: reconnect
    let ws = null;
    let heardAt = 0;
    let retryMs = 1000;
    let retryTimer = null;

    const open = () => {
      clearTimeout(retryTimer);
      heardAt = Date.now();
      const sock = new WebSocket(URL);
      ws = sock;
      const say = (event, data) => sock.readyState === 1 && sock.send(JSON.stringify({ event, data }));
      sock.onmessage = (e) => {
        if (sock !== ws) return;
        heardAt = Date.now();
        try {
          const m = JSON.parse(e.data);
          if (m.event === "pusher:connection_established") say("pusher:subscribe", { auth: "", channel: `chatrooms.${chatroomId}.v2` });
          else if (m.event === "pusher_internal:subscription_succeeded") retryMs = 1000;
          else if (m.event === "pusher:ping") say("pusher:pong", {});
          else if (m.event === "App\\Events\\ChatMessageEvent") {
            const msg = typeof m.data === "string" ? JSON.parse(m.data) : m.data;
            // If this fails, Kick's webhook copy still gets there (later).
            send({ ...msg, chatroom_id: msg.chatroom_id ?? chatroomId }).catch((err) => console.error("live chat:", err));
          }
        } catch (err) {
          console.error("live chat:", err);
        }
      };
      sock.onclose = () => sock === ws && retry();
    };

    const retry = () => {
      const old = ws;
      ws = null;
      if (old) old.close();
      clearTimeout(retryTimer);
      retryTimer = setTimeout(open, retryMs);
      retryMs = Math.min(retryMs * 2, 30000);
    };

    setInterval(() => {
      if (!ws) return;
      const quiet = Date.now() - heardAt;
      if (quiet > DEAD_MS) retry();
      else if (quiet > QUIET_MS && ws.readyState === 1) ws.send(JSON.stringify({ event: "pusher:ping", data: {} }));
    }, 10000);
    open();
  },
};
