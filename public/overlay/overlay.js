// OBS overlay: plays TTS messages one at a time and shows who sent them.
const KEY = new URLSearchParams(location.search).get("key") || "";
const $ = (id) => document.getElementById(id);
const audio = $("audio");
const CALL_TIMEOUT_MS = 15000; // a request after the PC wakes up can hang forever; never wait longer than this
const START_TIMEOUT_MS = 45000; // a message whose audio never starts is marked failed (the server refunds it)
const STALL_TIMEOUT_MS = 30000; // audio that started but stopped moving is treated as finished
const MAX_PLAY_MS = 120000; // never get stuck: give up on one message after 2 minutes
let current = null;
let busy = false;
let volume = 0.8;
let safety = null;
let watchdog = null;
// Regular browsers block sound until you click the page once. OBS doesn't.
let soundLocked = false;
// Server time minus local time (ms), from the Date header of our API responses. OBS PCs' clocks drift.
let serverOffset = 0;

function showUnlock() {
  soundLocked = true;
  $("unlock").style.display = "flex";
}
$("unlock").addEventListener("click", () => {
  soundLocked = false;
  $("unlock").style.display = "none";
  // Play a silent moment so the browser remembers sound is allowed.
  audio.src = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
  audio.play().catch(() => {}).finally(() => {
    if (!current) audio.removeAttribute("src");
    setTimeout(tryNext, 300);
  });
});

function status(msg) {
  $("status").textContent = msg;
  $("status").style.display = msg ? "block" : "none";
}

function learnServerClock(res, sentAt) {
  const date = Date.parse(res.headers.get("Date") || "");
  if (!Number.isFinite(date)) return;
  // The header has 1 s resolution: the server's time is somewhere in [date, date + 1 s) at the midpoint of the request.
  const est = date + 500 - (sentAt + Date.now()) / 2;
  // Ignore small differences (header rounding), so countdowns don't jitter.
  if (Math.abs(est - serverOffset) > 1500) serverOffset = est;
}

async function call(path, opts = {}) {
  const sep = path.includes("?") ? "&" : "?";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CALL_TIMEOUT_MS);
  const sentAt = Date.now();
  try {
    const res = await fetch(`${path}${sep}key=${encodeURIComponent(KEY)}`, {
      ...opts,
      headers: opts.body ? { "Content-Type": "application/json" } : {},
      signal: ctrl.signal,
      cache: "no-store",
    });
    if (res.status === 403) {
      status("Overlay link is out of date. Copy the new one from the dashboard.");
      throw new Error("bad key");
    }
    learnServerClock(res, sentAt);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function show(item) {
  $("tts-user").textContent = item.username;
  $("tts-voice").textContent = item.voice;
  $("tts-text").textContent = item.text;
  // Presentation only: smaller font for long messages so they still fit.
  const len = String(item.text || "").length;
  $("tts").classList.toggle("tts-long", len > 150 && len <= 300);
  $("tts").classList.toggle("tts-xl", len > 300);
  $("tts").classList.add("show");
}
function hide() {
  $("tts").classList.remove("show");
}

/** Stops whatever is playing and forgets it. Returns the item that was playing (or null). */
function stopCurrent() {
  clearTimeout(safety);
  clearInterval(watchdog);
  safety = null;
  watchdog = null;
  const item = current;
  current = null;
  audio.pause();
  audio.removeAttribute("src");
  audio.load(); // really drop the old stream (removing src alone keeps the connection open)
  hide();
  return item;
}

/** Ends `item` (only if it is still the one playing), reports it, then moves on. */
async function finish(item, status, error) {
  if (!item || current !== item) return;
  stopCurrent();
  // If this report is lost the server keeps the item "playing" for 3 minutes and the queue waits: retry once.
  const body = JSON.stringify({ id: item.id, status, error });
  for (let i = 0; i < 2; i++) {
    try {
      await call("/api/overlay/done", { method: "POST", body });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  busy = false;
  setTimeout(tryNext, 1200);
}

/** Watches the playing message: fails it if it never starts, ends it if it stalls. */
function watch(item) {
  const startedAt = Date.now();
  let lastTime = -1;
  let movedAt = startedAt;
  watchdog = setInterval(() => {
    if (current !== item) return clearInterval(watchdog);
    const t = audio.currentTime || 0;
    if (t !== lastTime) {
      lastTime = t;
      movedAt = Date.now();
      return;
    }
    if (t === 0 && !audio.ended) {
      if (Date.now() - startedAt > START_TIMEOUT_MS) finish(item, "failed", "audio did not start");
    } else if (Date.now() - movedAt > STALL_TIMEOUT_MS) {
      finish(item, "done");
    }
  }, 2000);
}

async function tryNext() {
  if (busy || soundLocked) return;
  busy = true;
  let item = null;
  try {
    const r = await call("/api/overlay/next", { method: "POST" });
    if (typeof r.volume === "number") volume = r.volume / 100;
    if (!r.item) {
      busy = false;
      return;
    }
    item = r.item;
    current = item;
    show(item);
    audio.volume = volume;
    audio.src = `/api/overlay/audio/${item.id}?key=${encodeURIComponent(KEY)}`;
    safety = setTimeout(() => finish(item, "done"), MAX_PLAY_MS);
    watch(item);
    await audio.play();
  } catch (e) {
    // The message may have been skipped or finished while play() was still loading: then this is old news.
    if (item && current !== item) return;
    if (e && e.name === "NotAllowedError" && item) {
      // Sound blocked by the browser: hand the message back and ask for a click.
      stopCurrent();
      await call("/api/overlay/requeue", { method: "POST", body: JSON.stringify({ id: item.id }) }).catch(() => {});
      busy = false;
      showUnlock();
      return;
    }
    if (item) finish(item, "failed", String(e && e.message ? e.message : e));
    else busy = false;
  }
}

audio.addEventListener("ended", () => current && finish(current, "done"));
audio.addEventListener("error", () => current && !soundLocked && audio.getAttribute("src") && finish(current, "failed", "audio could not play"));

// ---------- Stage 3 widgets ----------
/**
 * window.HubOverlay.register(name, { zone, render(el, state, helpers) })
 *  - name: same as the feature's name on the server ("polls", ...)
 *  - zone: "left" | "right" | "center" | "top"
 *  - render: draw `state` into `el` (state is null when there is nothing to show; the core hides el).
 *    Called on load, every time the server pushes a new state and on every backup refresh (~20 s), so clear
 *    your own timers at the top of render. Keep them in el.dataset/el._x or closures.
 *  helpers: { esc, fmt, now(), secondsLeft(iso), clock(sec), tick() }
 *    now() is server time in ms (the OBS PC's clock may be off): compare server timestamps with it, not Date.now().
 */
const widgets = {};
let tickPending = false;
let tickAgain = false;
const helpers = {
  esc: (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]),
  fmt: (n) => Number(n || 0).toLocaleString("en-US"),
  now: () => Date.now() + serverOffset,
  secondsLeft: (iso) => Math.max(0, Math.round((new Date(iso).getTime() - helpers.now()) / 1000)),
  clock: (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`,
  /** Call when one of your countdowns hits zero: the server closes it and pushes the result. */
  tick() {
    // If a tick is already running, remember to run one more right after it (never drop a request).
    if (tickPending) {
      tickAgain = true;
      return;
    }
    tickPending = true;
    call("/api/overlay/tick", { method: "POST" })
      .catch(() => {})
      .finally(() =>
        setTimeout(() => {
          tickPending = false;
          if (tickAgain) {
            tickAgain = false;
            helpers.tick();
          }
        }, 1500),
      );
  },
};
function renderWidget(name, state) {
  const w = widgets[name];
  if (!w) return;
  try {
    w.render(w.el, state ?? null, helpers);
    w.el.classList.toggle("visible", state !== null && state !== undefined);
  } catch (e) {
    console.error(`widget ${name} failed`, e);
  }
}
let statesLoading = false;
async function loadWidgetStates() {
  if (statesLoading) return; // one at a time (a slow request must not pile up behind the 20 s timer)
  statesLoading = true;
  try {
    const r = await call("/api/overlay/state");
    for (const [name, state] of Object.entries(r.features || {})) renderWidget(name, state);
  } catch (e) {
    console.error(e);
  } finally {
    statesLoading = false;
  }
}
window.HubOverlay = {
  register(name, def) {
    const el = document.createElement("div");
    el.className = `widget widget-${name}`;
    el.id = `w-${name}`;
    (document.getElementById(`zone-${def.zone || "right"}`) || document.body).appendChild(el);
    widgets[name] = { ...def, el };
  },
  start: () => start().catch((e) => status(String(e.message || e))),
};

// ---------- Live updates (Supabase realtime) ----------
// Broadcasts sent while the socket is down (Wi-Fi drop, PC asleep, OBS source hidden) are lost for good,
// so every time we get (re)connected or wake up we reload everything from the server.
let lastResync = 0;
function resync(force) {
  if (!force && Date.now() - lastResync < 3000) return; // several triggers often fire together
  lastResync = Date.now();
  loadWidgetStates();
  tryNext();
}

function onSkip({ payload }) {
  if (!current || (payload && payload.ids && !payload.ids.includes(current.id))) return;
  // Already marked skipped on the server; just stop (also works while the audio is still loading).
  stopCurrent();
  busy = false;
  setTimeout(tryNext, 600);
}

function connect(cfg) {
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);
  let channel = null;
  let joined = false;
  let downSince = Date.now();
  const open = () => {
    joined = false;
    downSince = Date.now();
    const ch = sb
      .channel(cfg.channel)
      .on("broadcast", { event: "queue" }, () => tryNext())
      .on("broadcast", { event: "skip" }, onSkip)
      .on("broadcast", { event: "feature" }, ({ payload }) => renderWidget(payload.name, payload.state))
      .on("broadcast", { event: "settings" }, ({ payload }) => {
        if (payload.reload) return location.reload();
        if (typeof payload.volume === "number") {
          volume = payload.volume / 100;
          audio.volume = volume;
        }
      });
    channel = ch;
    ch.subscribe((s) => {
      if (ch !== channel) return; // an old channel we already replaced
      if (s === "SUBSCRIBED") {
        // First join or a rejoin after a drop: catch up on anything we missed meanwhile.
        if (!joined) resync(true);
        joined = true;
      } else if (joined) {
        // CHANNEL_ERROR / TIMED_OUT / CLOSED: supabase-js retries by itself; the watchdog below is the backup.
        joined = false;
        downSince = Date.now();
      }
    });
  };
  open();
  // If the channel stays down (supabase-js gave up, e.g. after a long sleep), start a fresh one.
  let reopening = false;
  setInterval(async () => {
    if (joined || reopening || Date.now() - downSince < 60000) return;
    reopening = true;
    try {
      // Wait for the old one to be gone: supabase-js hands back the same channel for the same name otherwise.
      if (channel && sb.removeChannel) await Promise.race([sb.removeChannel(channel), new Promise((r) => setTimeout(r, 15000))]);
    } catch (e) {
      console.error(e);
    }
    open();
    reopening = false;
  }, 15000);
}

async function start() {
  if (!KEY) return status("Missing key in overlay link.");
  const cfg = await call("/api/overlay/config");
  volume = cfg.volume / 100;
  connect(cfg);
  tryNext();
  loadWidgetStates();
  lastResync = Date.now();
  // Backup checks in case a live update is missed.
  setInterval(tryNext, 15000);
  setInterval(loadWidgetStates, 20000);
  // Coming back: the page was hidden, the network returned, or the PC slept (timers stop while asleep,
  // so a big gap between two ticks of this 5 s timer means we just woke up).
  let lastBeat = Date.now();
  setInterval(() => {
    const gap = Date.now() - lastBeat;
    lastBeat = Date.now();
    if (gap > 20000) resync();
  }, 5000);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && resync());
  window.addEventListener("online", resync);
}
