// Stream Hub dashboard. Talks to the site's /api routes with your login token.
const cfg = window.HUB_CONFIG || {};
const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);
const $ = (s) => document.querySelector(s);
const PAGE = 50;
let page = 0;
let session = null;

function toast(msg, isError = false) {
  // While the login screen is up (e.g. the login just expired), failed requests are expected: stay quiet.
  if (isError && !$("#login").classList.contains("hidden")) return;
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast" + (isError ? " error-bg" : "");
  t.setAttribute("role", isError ? "alert" : "status");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add("hidden"), isError ? 6000 : 4000);
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const fmt = (n) => Number(n || 0).toLocaleString();
const when = (d) => (d ? new Date(d).toLocaleString() : "never");

// ---------- requests ----------
// - Always uses a fresh login token (supabase refreshes it when it ran out, e.g. after the phone slept).
// - The same request already on its way is not sent twice: a second tap on a button, or a refresh timer
//   firing while the last refresh is still loading, just waits for the first one.
// - The button you pressed is marked busy until its request is done (taps on it are ignored meanwhile).
// - Login expired: back to the login screen with a clear message, every refresh stops.
const inflight = new Map();
let lastWriteDone = 0;
let pressed = null; // the button tapped in this event, if any
let netDown = false;

function setNetDown(down) {
  if (down === netDown) return;
  netDown = down;
  document.documentElement.style.setProperty("--header-h", `${$("header").offsetHeight}px`);
  $("#net-banner").classList.toggle("hidden", !down);
}

class SessionExpired extends Error {}

async function token() {
  try {
    const { data } = await sb.auth.getSession();
    if (data && data.session) session = data.session;
    else session = null;
  } catch (e) {
    console.error(e);
  }
  return session && session.access_token;
}

async function send(path, opts) {
  const t = await token();
  if (!t) throw new SessionExpired("Please log in again");
  let res;
  try {
    res = await fetch(path, {
      ...opts,
      headers: { Authorization: `Bearer ${t}`, ...(opts.body ? { "Content-Type": "application/json" } : {}) },
    });
  } catch {
    setNetDown(true);
    throw new Error("Can't reach the server. Check your internet and try again.");
  }
  setNetDown(res.status >= 502);
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

async function request(path, opts) {
  let { res, data } = await send(path, opts);
  if (res.status === 401) {
    // The token may have run out a moment ago: get a new one and try once more.
    const { data: r } = await sb.auth.refreshSession().catch(() => ({ data: {} }));
    if (r && r.session) {
      session = r.session;
      ({ res, data } = await send(path, opts));
    }
    if (res.status === 401) throw new SessionExpired(data.error || "Please log in again");
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function api(path, opts = {}) {
  const method = (opts.method || "GET").toUpperCase();
  const key = `${method} ${path} ${opts.body || ""}`;
  const same = inflight.get(key);
  // A refresh started before your last change finished could show old data: only share newer ones.
  if (same && (method !== "GET" || same.at >= lastWriteDone)) return same.p;
  const btn = method !== "GET" && pressed && pressed.isConnected ? pressed : null;
  if (btn) {
    btn.dataset.busy = "1";
    btn.setAttribute("aria-busy", "true");
  }
  const entry = { at: Date.now() };
  entry.p = request(path, opts)
    .catch((e) => {
      if (e instanceof SessionExpired) loginExpired();
      throw e;
    })
    .finally(() => {
      if (inflight.get(key) === entry) inflight.delete(key);
      if (btn) {
        delete btn.dataset.busy;
        btn.removeAttribute("aria-busy");
      }
      if (method !== "GET") {
        lastWriteDone = Date.now();
        // Home cards show the change right away instead of on the next 4-second refresh.
        if (currentTab === "home" && path !== "/api/tick") setTimeout(loadLive, 150);
      }
    });
  inflight.set(key, entry);
  return entry.p;
}

// Remember which button started an action, and ignore taps on a button whose action is still running.
document.addEventListener("click", (e) => {
  const b = e.target.closest && e.target.closest("button");
  if (!b) return;
  if (b.dataset.busy) {
    e.preventDefault();
    e.stopImmediatePropagation();
    return;
  }
  pressed = b;
  setTimeout(() => pressed === b && (pressed = null), 0);
}, true);
document.addEventListener("submit", (e) => {
  const b = e.submitter || e.target.querySelector('button[type="submit"], button:not([type])');
  if (b && b.dataset.busy) {
    e.preventDefault();
    e.stopImmediatePropagation();
    return;
  }
  if (b) {
    pressed = b;
    setTimeout(() => pressed === b && (pressed = null), 0);
  }
}, true);

$("#toast").addEventListener("click", () => $("#toast").classList.add("hidden"));

// ---------- login ----------
function stopTabs() {
  const def = featureTabs[currentTab];
  if (def && def.hide) try { def.hide(); } catch (e) { console.error(e); }
  clearInterval(ttsTimer);
  clearInterval(liveTimer);
}
function showLogin(message) {
  stopTabs();
  $("#login-error").textContent = message || "";
  $("#login").classList.remove("hidden");
  $("#app").classList.add("hidden");
  $("#toast").classList.add("hidden");
}
function loginExpired() {
  if (!$("#app").classList.contains("hidden")) showLogin("Your login ran out. Please log in again.");
  session = null;
}
function showApp() {
  $("#login").classList.add("hidden");
  $("#app").classList.remove("hidden");
  showTab(currentTab);
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#login-form button[type=submit]");
  if (btn.disabled) return;
  $("#login-error").textContent = "";
  btn.disabled = true;
  btn.textContent = "Logging in…";
  try {
    const { data, error } = await sb.auth.signInWithPassword({
      email: $("#login-email").value.trim(),
      password: $("#login-password").value,
    });
    if (error) return ($("#login-error").textContent = error.message);
    session = data.session;
    $("#login-password").value = "";
    showApp();
  } catch (err) {
    $("#login-error").textContent = "Can't reach the login server. Check your internet and try again.";
  } finally {
    btn.disabled = false;
    btn.textContent = "Log in";
  }
});

$("#logout").addEventListener("click", async () => {
  stopTabs();
  await sb.auth.signOut().catch(() => {});
  session = null;
  showLogin();
});

sb.auth.onAuthStateChange((evt, s) => {
  session = s;
  if (evt === "SIGNED_OUT" && !$("#app").classList.contains("hidden")) showLogin("You were logged out. Please log in again.");
});

// ---------- tabs ----------
// Core tabs are in index.html. Stage 3 features add theirs with Hub.registerTab (see features/*.js).
const featureTabs = {};
let currentTab = "home";
let ttsTimer;
let liveTimer;

// resume = coming back to the page (phone unlocked, switched back from another app): refresh the data
// but keep what you typed in forms.
function showTab(id, resume = false) {
  stopTabs();
  currentTab = id;
  document.querySelectorAll(".tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === id);
    if (b.dataset.tab === id) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  document.querySelectorAll(".tabpanel").forEach((p) => p.classList.add("hidden"));
  $(`#tab-${id}`).classList.remove("hidden");
  if (id === "home") {
    loadHome();
    liveTimer = setInterval(loadLive, 4000);
  }
  if (id === "viewers") loadViewers();
  if (id === "settings" && !resume) loadSettings();
  if (id === "tts") {
    loadTts(!resume);
    ttsTimer = setInterval(() => loadTts(false), 5000);
  }
  const def = featureTabs[id];
  if (def && def.show) try { def.show({ resume }); } catch (e) { console.error(e); toast(e.message, true); }
}

// Stop every refresh while the page can't be seen (phone locked, other app, other browser tab),
// and catch up as soon as it's back.
document.addEventListener("visibilitychange", () => {
  if (!session || $("#app").classList.contains("hidden")) return;
  if (document.hidden) stopTabs();
  else showTab(currentTab, true);
});

$("nav").addEventListener("click", (e) => {
  const btn = e.target.closest(".tab");
  if (!btn) return;
  showTab(btn.dataset.tab);
  btn.scrollIntoView({ block: "nearest", inline: "nearest" });
  window.scrollTo(0, 0);
});

/**
 * Lets a feature script add a dashboard tab.
 * def = { id, title, init(section), show(), hide(), live(cardEl, state) }
 *  - init: build your tab's HTML inside `section` (called once)
 *  - show/hide: start/stop your refresh timers
 *  - live: optional. Render a small card on the Home "Live now" panel from /api/live state
 *          (state = what your feature's overlayState() returns, null when nothing is happening).
 */
function registerTab(def) {
  featureTabs[def.id] = def;
  const btn = document.createElement("button");
  btn.className = "tab";
  btn.dataset.tab = def.id;
  btn.textContent = def.title;
  $("nav").insertBefore(btn, $('nav .tab[data-tab="settings"]'));
  const section = document.createElement("section");
  section.id = `tab-${def.id}`;
  section.className = "tabpanel hidden";
  $("#app").insertBefore(section, $("#tab-settings"));
  if (def.live) {
    const card = document.createElement("div");
    card.className = "card live-card hidden";
    card.id = `live-${def.id}`;
    $("#live-grid").appendChild(card);
  }
  try { def.init && def.init(section); } catch (e) { console.error(e); }
}

/** Shared helpers for feature scripts. */
window.Hub = {
  api, toast, esc, fmt, when, registerTab,
  showTab,
  /** Ask the server to close anything whose timer ran out (polls, predictions...). */
  tick: () => api("/api/tick", { method: "POST" }).catch(() => {}),
  /** Seconds left until an ISO time (never negative). */
  secondsLeft: (iso) => Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 1000)),
  /** "1:05" style countdown text. */
  clock: (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`,
  /** Read every named field of a form into an object (checkboxes become true/false). */
  readForm: (form) => readForm(form),
  fillForm: (form, data) => fillForm(form, data),
  /** Refresh the Home "Live now" panel right away. */
  refreshLive: () => loadLive(),
};

// ---------- live now (home) ----------
async function loadLive() {
  if (currentTab !== "home" || !session || document.hidden) return;
  try {
    const live = await api("/api/live");
    const t = live.tts;
    $("#live-tts").innerHTML = `
      <div class="live-head"><span class="hub-tag">TTS</span>
        <span class="live-meta${t.enabled && !t.paused ? " on" : ""}">${!t.enabled ? '<span class="warn">Commands off</span>' : t.paused ? '<span class="warn">⏸ Paused</span>' : '<span class="ok">● On</span>'}
        · <b class="hub-num">${fmt(t.waiting)}</b> waiting</span></div>
      ${t.playing
        ? `<div class="tts-now"><span class="tts-wave" aria-hidden="true"><i></i><i></i><i></i></span>
            <div class="tts-text"><b>${esc(t.playing.username)}</b> <span class="muted">· ${esc(t.playing.voice_name)}</span><q>${esc(t.playing.text)}</q></div></div>`
        : '<p class="live-sub">Nothing playing right now.</p>'}
      <div class="row">
        <button class="small" data-live="pause">${t.paused ? "Resume" : "Pause"}</button>
        <button class="small ghost" data-live="skip" ${t.playing ? "" : "disabled"}>Skip</button>
        <button class="small ghost" data-live="tts-tab">Open TTS</button>
      </div>`;
    $("#live-tts").dataset.paused = t.paused ? "1" : "";
    for (const [id, def] of Object.entries(featureTabs)) {
      if (!def.live) continue;
      const card = $(`#live-${id}`);
      const state = live.features ? live.features[id] : null;
      try {
        def.live(card, state ?? null);
        card.classList.toggle("hidden", !card.innerHTML.trim());
      } catch (e) {
        console.error(e);
      }
    }
  } catch (e) {
    if (e instanceof SessionExpired) return;
    console.error(e);
    if (!$("#live-tts .live-head")) $("#live-tts").innerHTML = `<p class="live-sub error">Couldn't load what's live: ${esc(e.message)}. Trying again…</p>`;
  }
}
$("#live-tts").addEventListener("click", async (e) => {
  const what = e.target.dataset.live;
  if (!what) return;
  try {
    if (what === "pause") await api("/api/settings", { method: "PUT", body: JSON.stringify({ tts_paused: !$("#live-tts").dataset.paused }) });
    if (what === "skip") await api("/api/tts/skip", { method: "POST", body: "{}" });
    if (what === "tts-tab") return showTab("tts");
    loadLive();
  } catch (err) {
    toast(err.message, true);
  }
});

// ---------- home ----------
async function loadHome() {
  loadLive();
  try {
    const s = await api("/api/status");
    const k = s.kick;
    $("#redirect-uri").textContent = k.redirect_uri;
    $("#webhook-url").textContent = k.webhook_url;
    $("#stat-viewers").textContent = fmt(s.stats.viewers);
    $("#stat-top").textContent = fmt(s.stats.top_points);
    let html;
    if (!k.connected) {
      html = `<p class="warn">Not connected. Click <b>Connect Kick account</b> and log in as your streaming account (garydavid).</p>`;
    } else {
      const events = (k.subscriptions || []).map((x) => x.event);
      const chatOk = events.includes("chat.message.sent");
      html = `<p class="ok">Connected as <b>${esc(k.broadcaster_name)}</b></p>
        <p>${chatOk ? '<span class="ok">Receiving chat messages ✓</span>' : '<span class="warn">Not receiving chat yet. Click "Re-check chat events".</span>'}</p>`;
      html += `<p class="muted">Last chat message received: ${k.last_event_at ? when(k.last_event_at) : "none yet"}</p>`;
      if (k.last_rejected_at) html += `<p class="error">A message from Kick failed the security check at ${when(k.last_rejected_at)}</p>`;
      if (k.error) html += `<p class="error">${esc(k.error)}</p>`;
    }
    $("#kick-status").innerHTML = html;
    $("#kick-connect").textContent = k.connected ? "Reconnect Kick account" : "Connect Kick account";
    const { entries } = await api("/api/ledger");
    $("#ledger").innerHTML =
      entries.map((e) => `<tr><td>${when(e.created_at)}</td><td>${esc(e.viewers?.username)}</td>
        <td class="${e.delta < 0 ? "neg" : "pos"}">${e.delta > 0 ? "+" : ""}${fmt(e.delta)}</td>
        <td>${fmt(e.balance_after)}</td><td>${esc(e.reason)}</td></tr>`).join("") ||
      `<tr><td colspan="5" class="muted">No changes yet.</td></tr>`;
  } catch (e) {
    toast(e.message, true);
  }
}

$("#kick-connect").addEventListener("click", async () => {
  try {
    const { url } = await api("/api/kick/connect", { method: "POST" });
    location.href = url;
  } catch (e) {
    toast(e.message, true);
  }
});
$("#kick-resub").addEventListener("click", async () => {
  try {
    await api("/api/kick/resubscribe", { method: "POST" });
    toast("Chat events reset");
    loadHome();
  } catch (e) {
    toast(e.message, true);
  }
});
$("#kick-disconnect").addEventListener("click", async () => {
  if (!confirm("Disconnect Kick? Points stop until you connect again.")) return;
  try {
    await api("/api/kick/disconnect", { method: "POST" });
    loadHome();
  } catch (e) {
    toast(e.message, true);
  }
});
$("#test-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/api/kick/test-message", { method: "POST", body: JSON.stringify({ content: $("#test-message").value }) });
    $("#test-message").value = "";
    toast("Sent to chat");
  } catch (err) {
    toast(err.message, true);
  }
});

// ---------- viewers ----------
async function loadViewers() {
  const q = new URLSearchParams({
    search: $("#viewer-search").value,
    sort: $("#viewer-sort").value,
    limit: PAGE,
    offset: page * PAGE,
  });
  try {
    const { viewers, total } = await api(`/api/viewers?${q}`);
    $("#viewers").innerHTML =
      viewers.map((v) => `<tr data-id="${v.kick_user_id}">
        <td class="v-name"><b>${esc(v.username)}</b></td>
        <td class="v-points"><b class="hub-num">${fmt(v.points)}</b> <span class="v-unit">pts</span></td>
        <td class="v-meta" data-label="Messages">${fmt(v.message_count)}</td>
        <td class="v-meta" data-label="Chatted">${when(v.last_message_at)}</td>
        <td class="row tight v-adjust"><input type="number" step="1" class="delta" placeholder="+100 or -50" aria-label="Points to add or take for ${esc(v.username)}" />
          <button class="small adjust">Apply</button></td>
        <td class="v-earn"><label class="check"><input type="checkbox" class="earn" ${v.is_blocked ? "" : "checked"} aria-label="${esc(v.username)} earns points" /> on</label></td>
      </tr>`).join("") || `<tr><td colspan="6" class="muted">No viewers yet. They show up after they chat.</td></tr>`;
    $("#page-info").textContent = total ? `${page * PAGE + 1}–${Math.min(total, (page + 1) * PAGE)} of ${fmt(total)}` : "";
    $("#prev").disabled = page === 0;
    $("#next").disabled = (page + 1) * PAGE >= total;
  } catch (e) {
    toast(e.message, true);
  }
}

$("#viewers").addEventListener("click", async (e) => {
  if (!e.target.classList.contains("adjust")) return;
  const tr = e.target.closest("tr");
  const delta = Number(tr.querySelector(".delta").value);
  if (!delta || !Number.isInteger(delta)) return toast("Type a whole number like 100 or -50", true);
  try {
    const { points } = await api(`/api/viewers/${tr.dataset.id}/adjust`, {
      method: "POST",
      body: JSON.stringify({ delta, reason: "Dashboard adjustment" }),
    });
    toast(`New balance: ${fmt(points)}`);
    loadViewers();
  } catch (err) {
    toast(err.message, true);
  }
});
$("#viewers").addEventListener("change", async (e) => {
  if (!e.target.classList.contains("earn")) return;
  const tr = e.target.closest("tr");
  try {
    await api(`/api/viewers/${tr.dataset.id}`, { method: "PATCH", body: JSON.stringify({ is_blocked: !e.target.checked }) });
    toast(e.target.checked ? "Earning turned on" : "Earning turned off");
  } catch (err) {
    e.target.checked = !e.target.checked; // show what's really saved
    toast(err.message, true);
  }
});
let searchTimer;
$("#viewer-search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => ((page = 0), loadViewers()), 300);
});
$("#viewer-sort").addEventListener("change", () => ((page = 0), loadViewers()));
$("#prev").addEventListener("click", () => ((page = Math.max(0, page - 1)), loadViewers()));
$("#next").addEventListener("click", () => ((page += 1), loadViewers()));

// ---------- settings ----------
async function loadSettings() {
  try {
    const { settings } = await api("/api/status");
    const f = $("#settings-form");
    for (const el of f.elements) {
      if (!el.name || !(el.name in settings)) continue;
      const v = settings[el.name];
      if (el.type === "checkbox") el.checked = v;
      else if (Array.isArray(v)) el.value = v.join(", ");
      else el.value = v;
    }
  } catch (e) {
    toast(e.message, true);
  }
}
$("#settings-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = {};
  for (const el of e.target.elements) {
    if (!el.name) continue;
    body[el.name] = el.type === "checkbox" ? el.checked : el.value;
  }
  try {
    await api("/api/settings", { method: "PUT", body: JSON.stringify(body) });
    toast("Settings saved");
  } catch (err) {
    toast(err.message, true);
  }
});

// ---------- TTS ----------
let ttsSettings = {};

function fillForm(form, settings) {
  for (const el of form.elements) {
    if (!el.name || !(el.name in settings)) continue;
    const v = settings[el.name];
    if (el.type === "checkbox") el.checked = v;
    else if (Array.isArray(v)) el.value = v.join(", ");
    else el.value = v ?? "";
  }
}
function readForm(form) {
  const body = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    body[el.name] = el.type === "checkbox" ? el.checked : el.value;
  }
  return body;
}

async function loadTts(withSettings) {
  try {
    const t = await api("/api/tts");
    if (withSettings) {
      const { settings } = await api("/api/status");
      ttsSettings = settings;
      fillForm($("#tts-settings-form"), settings);
    }
    $("#overlay-url").value = t.overlay_url;
    $("#fish-warning").classList.toggle("hidden", t.fish_key_set);
    $("#tts-pause").textContent = ttsSettings.tts_paused ? "Resume TTS" : "Pause TTS";
    const playing = t.queue.find((q) => q.status === "playing");
    $("#tts-state").innerHTML =
      (ttsSettings.tts_enabled === false ? '<span class="warn">TTS commands are off.</span> ' : "") +
      (ttsSettings.tts_paused ? '<span class="warn">Paused: messages wait in line.</span> ' : "") +
      (playing ? `Playing: <b>${esc(playing.username)}</b> (${esc(playing.voice_name)})` : "Nothing playing.") +
      ` ${t.queue.filter((q) => q.status === "queued").length} waiting.`;
    $("#tts-queue").innerHTML =
      t.queue.map((q, i) => `<tr><td class="q-n">${i + 1}</td><td class="q-user"><b>${esc(q.username)}</b></td><td class="q-voice">${esc(q.voice_name)}</td>
        <td class="msg">${esc(q.text)}</td><td class="q-status"><span class="pill ${q.status}">${q.status}</span></td>
        <td class="q-skip"><button class="small ghost skip-one" data-id="${q.id}">Skip</button></td></tr>`).join("") ||
      `<tr><td colspan="6" class="muted">Queue is empty.</td></tr>`;
    // Don't redraw the voices table while you're typing in it.
    if (!document.activeElement || !$("#tts-voices").contains(document.activeElement)) {
      $("#tts-voices").innerHTML =
        t.voices.map((v) => `<tr data-id="${v.id}">
          <td>${esc(v.name)}</td><td><code>!${esc(v.command)}</code></td><td><code>${esc(v.fish_voice_id)}</code></td>
          <td><input class="inline v-cost" type="number" min="0" aria-label="Price for ${esc(v.name)}" value="${v.cost ?? ""}" placeholder="${ttsSettings.tts_cost ?? ""}" /></td>
          <td><input class="inline v-speed" aria-label="Speed for ${esc(v.name)}" type="number" min="0.5" max="2" step="0.1" value="${v.speed}" /></td>
          <td><input type="checkbox" class="v-on" ${v.enabled ? "checked" : ""} aria-label="${esc(v.name)} is on" /></td>
          <td class="row tight"><button class="small v-save">Save</button><button class="small ghost v-test">Test</button>
            <button class="small ghost danger v-del">Delete</button></td></tr>`).join("") ||
        `<tr><td colspan="7" class="muted">No voices yet. Add your first one below.</td></tr>`;
    }
    $("#tts-history").innerHTML =
      t.history.map((h) => `<tr><td>${when(h.created_at)}</td><td>${esc(h.username)}</td><td>${esc(h.voice_name)}</td>
        <td class="msg">${esc(h.text)}</td><td><span class="pill ${h.status}">${h.status}${h.refunded ? " (refunded)" : ""}</span>
        ${h.error ? `<div class="muted">${esc(h.error)}</div>` : ""}</td></tr>`).join("") ||
      `<tr><td colspan="5" class="muted">No TTS yet.</td></tr>`;
  } catch (e) {
    toast(e.message, true);
  }
}

$("#tts-settings-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const { settings } = await api("/api/settings", { method: "PUT", body: JSON.stringify(readForm(e.target)) });
    ttsSettings = settings;
    toast("TTS settings saved");
    loadTts(false);
  } catch (err) {
    toast(err.message, true);
  }
});
$("#tts-pause").addEventListener("click", async () => {
  try {
    const { settings } = await api("/api/settings", { method: "PUT", body: JSON.stringify({ tts_paused: !ttsSettings.tts_paused }) });
    ttsSettings = settings;
    toast(settings.tts_paused ? "TTS paused" : "TTS resumed");
    loadTts(false);
  } catch (err) {
    toast(err.message, true);
  }
});
async function skip(body) {
  try {
    const r = await api("/api/tts/skip", { method: "POST", body: JSON.stringify({ ...body, refund: $("#tts-refund").checked }) });
    toast(r.skipped ? "Skipped" : "Nothing to skip");
    loadTts(false);
  } catch (err) {
    toast(err.message, true);
  }
}
$("#tts-skip").addEventListener("click", () => skip({}));
$("#tts-queue").addEventListener("click", (e) => {
  if (e.target.classList.contains("skip-one")) skip({ id: Number(e.target.dataset.id) });
});
$("#tts-clear").addEventListener("click", async () => {
  if (!confirm("Clear every TTS message waiting in line?")) return;
  try {
    const r = await api("/api/tts/clear", { method: "POST", body: JSON.stringify({ refund: $("#tts-refund").checked }) });
    toast(`Cleared ${r.cleared}`);
    loadTts(false);
  } catch (err) {
    toast(err.message, true);
  }
});
$("#overlay-copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("#overlay-url").value);
    toast("Overlay link copied");
  } catch {
    $("#overlay-url").select();
  }
});
$("#overlay-regen").addEventListener("click", async () => {
  if (!confirm("Make a new overlay link? The old link stops working and you'll need to paste the new one into OBS.")) return;
  try {
    const r = await api("/api/overlay-key/regenerate", { method: "POST" });
    $("#overlay-url").value = r.overlay_url;
    toast("New link made. Update it in OBS.");
  } catch (err) {
    toast(err.message, true);
  }
});
$("#voice-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/api/tts/voices", { method: "POST", body: JSON.stringify(readForm(e.target)) });
    e.target.reset();
    toast("Voice added");
    loadTts(false);
  } catch (err) {
    toast(err.message, true);
  }
});
$("#tts-voices").addEventListener("click", async (e) => {
  const tr = e.target.closest("tr");
  if (!tr || !tr.dataset.id) return;
  const id = tr.dataset.id;
  try {
    if (e.target.classList.contains("v-save")) {
      await api(`/api/tts/voices/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          cost: tr.querySelector(".v-cost").value,
          speed: tr.querySelector(".v-speed").value,
          enabled: tr.querySelector(".v-on").checked,
        }),
      });
      toast("Voice saved");
      document.activeElement.blur();
      loadTts(false);
    } else if (e.target.classList.contains("v-test")) {
      await api("/api/tts/test", { method: "POST", body: JSON.stringify({ voice_id: Number(id) }) });
      toast("Test sent to the overlay (it plays in OBS)");
      loadTts(false);
    } else if (e.target.classList.contains("v-del")) {
      if (!confirm("Delete this voice?")) return;
      await api(`/api/tts/voices/${id}`, { method: "DELETE" });
      loadTts(false);
    }
  } catch (err) {
    toast(err.message, true);
  }
});

// ---------- start ----------
(async () => {
  const params = new URLSearchParams(location.search);
  const kickMsg = params.get("kick");
  if (kickMsg) {
    toast(kickMsg === "connected" ? "Kick account connected!" : kickMsg, kickMsg !== "connected");
    history.replaceState(null, "", "/dashboard/");
  }
  if (!cfg.supabaseUrl || !cfg.supabaseKey) {
    document.body.innerHTML = "<p style='padding:2rem'>The site is missing SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY. See SETUP.md.</p>";
    return;
  }
  const { data } = await sb.auth.getSession();
  session = data.session;
  session ? showApp() : showLogin();
})();
