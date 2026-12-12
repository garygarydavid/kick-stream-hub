// OBS overlay: plays TTS messages one at a time and shows who sent them.
const KEY = new URLSearchParams(location.search).get("key") || "";
const $ = (id) => document.getElementById(id);
const audio = $("audio");
let current = null;
let busy = false;
let volume = 0.8;
let safety = null;
// Regular browsers block sound until you click the page once. OBS doesn't.
let soundLocked = false;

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
    audio.removeAttribute("src");
    setTimeout(tryNext, 300);
  });
});

function status(msg) {
  $("status").textContent = msg;
  $("status").style.display = msg ? "block" : "none";
}

async function call(path, opts = {}) {
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`${path}${sep}key=${encodeURIComponent(KEY)}`, {
    ...opts,
    headers: opts.body ? { "Content-Type": "application/json" } : {},
  });
  if (res.status === 403) {
    status("Overlay link is out of date. Copy the new one from the dashboard.");
    throw new Error("bad key");
  }
  return res.json();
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

async function finish(status, error) {
  clearTimeout(safety);
  const item = current;
  current = null;
  audio.pause();
  audio.removeAttribute("src");
  hide();
  if (item) await call("/api/overlay/done", { method: "POST", body: JSON.stringify({ id: item.id, status, error }) }).catch(() => {});
  busy = false;
  setTimeout(tryNext, 1200);
}

async function tryNext() {
  if (busy || soundLocked) return;
  busy = true;
  try {
    const r = await call("/api/overlay/next", { method: "POST" });
    if (typeof r.volume === "number") volume = r.volume / 100;
    if (!r.item) {
      busy = false;
      return;
    }
    current = r.item;
    show(current);
    audio.volume = volume;
    audio.src = `/api/overlay/audio/${current.id}?key=${encodeURIComponent(KEY)}`;
    // Never get stuck: give up on one message after 2 minutes.
    safety = setTimeout(() => finish("done"), 120000);
    await audio.play();
  } catch (e) {
    if (e && e.name === "NotAllowedError" && current) {
      // Sound blocked by the browser: hand the message back and ask for a click.
      const item = current;
      clearTimeout(safety);
      current = null;
      audio.pause();
      audio.removeAttribute("src");
      hide();
      await call("/api/overlay/requeue", { method: "POST", body: JSON.stringify({ id: item.id }) }).catch(() => {});
      busy = false;
      showUnlock();
      return;
    }
    if (current) finish("failed", String(e && e.message ? e.message : e));
    else busy = false;
  }
}

audio.addEventListener("ended", () => finish("done"));
audio.addEventListener("error", () => current && !soundLocked && finish("failed", "audio could not play"));

// ---------- Stage 3 widgets ----------
/**
 * window.HubOverlay.register(name, { zone, render(el, state, helpers) })
 *  - name: same as the feature's name on the server ("polls", ...)
 *  - zone: "left" | "right" | "center" | "top"
 *  - render: draw `state` into `el` (state is null when there is nothing to show; the core hides el).
 *    Called on load and every time the server pushes a new state. Keep your own timers in el.dataset or closures.
 *  helpers: { esc, fmt, secondsLeft(iso), clock(sec), tick() }
 */
const widgets = {};
let tickPending = false;
let tickAgain = false;
const helpers = {
  esc: (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]),
  fmt: (n) => Number(n || 0).toLocaleString("en-US"),
  secondsLeft: (iso) => Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 1000)),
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
async function loadWidgetStates() {
  try {
    const r = await call("/api/overlay/state");
    for (const [name, state] of Object.entries(r.features || {})) renderWidget(name, state);
  } catch (e) {
    console.error(e);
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

async function start() {
  if (!KEY) return status("Missing key in overlay link.");
  const cfg = await call("/api/overlay/config");
  volume = cfg.volume / 100;
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);
  sb.channel(cfg.channel)
    .on("broadcast", { event: "queue" }, () => tryNext())
    .on("broadcast", { event: "skip" }, ({ payload }) => {
      if (current && (!payload.ids || payload.ids.includes(current.id))) {
        // Already marked skipped on the server; just stop.
        clearTimeout(safety);
        current = null;
        audio.pause();
        audio.removeAttribute("src");
        hide();
        busy = false;
        setTimeout(tryNext, 600);
      }
    })
    .on("broadcast", { event: "feature" }, ({ payload }) => renderWidget(payload.name, payload.state))
    .on("broadcast", { event: "settings" }, ({ payload }) => {
      if (payload.reload) return location.reload();
      if (typeof payload.volume === "number") {
        volume = payload.volume / 100;
        audio.volume = volume;
      }
    })
    .subscribe((s) => status(s === "SUBSCRIBED" || s === "JOINED" ? "" : ""));
  tryNext();
  loadWidgetStates();
  // Backup checks in case a live update is missed.
  setInterval(tryNext, 15000);
  setInterval(loadWidgetStates, 20000);
}
