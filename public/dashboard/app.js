// Stream Hub dashboard. Talks to the site's /api routes with your login token.
const cfg = window.HUB_CONFIG || {};
const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);
const $ = (s) => document.querySelector(s);
const PAGE = 50;
let page = 0;
let session = null;

function toast(msg, isError = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast" + (isError ? " error-bg" : "");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add("hidden"), 4000);
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const fmt = (n) => Number(n || 0).toLocaleString();
const when = (d) => (d ? new Date(d).toLocaleString() : "never");

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: {
      Authorization: `Bearer ${session?.access_token}`,
      ...(opts.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) showLogin();
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------- login ----------
function showLogin() {
  $("#login").classList.remove("hidden");
  $("#app").classList.add("hidden");
}
function showApp() {
  $("#login").classList.add("hidden");
  $("#app").classList.remove("hidden");
  loadHome();
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#login-error").textContent = "";
  const { data, error } = await sb.auth.signInWithPassword({
    email: $("#login-email").value.trim(),
    password: $("#login-password").value,
  });
  if (error) return ($("#login-error").textContent = error.message);
  session = data.session;
  showApp();
});

$("#logout").addEventListener("click", async () => {
  await sb.auth.signOut();
  session = null;
  showLogin();
});

sb.auth.onAuthStateChange((_evt, s) => (session = s));

// ---------- tabs ----------
document.querySelectorAll(".tab").forEach((btn) =>
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll(".tabpanel").forEach((p) => p.classList.add("hidden"));
    $(`#tab-${btn.dataset.tab}`).classList.remove("hidden");
    if (btn.dataset.tab === "home") loadHome();
    if (btn.dataset.tab === "viewers") loadViewers();
    if (btn.dataset.tab === "settings") loadSettings();
    clearInterval(ttsTimer);
    if (btn.dataset.tab === "tts") {
      loadTts(true);
      ttsTimer = setInterval(() => loadTts(false), 5000);
    }
  }),
);
let ttsTimer;

// ---------- home ----------
async function loadHome() {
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
    toast("Chat events checked");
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
        <td>${esc(v.username)}</td>
        <td><b>${fmt(v.points)}</b></td>
        <td>${fmt(v.message_count)}</td>
        <td>${when(v.last_message_at)}</td>
        <td class="row tight"><input type="number" class="delta" placeholder="+100 or -50" />
          <button class="small adjust">Apply</button></td>
        <td><label class="check"><input type="checkbox" class="earn" ${v.is_blocked ? "" : "checked"} /> on</label></td>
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
  if (!delta) return toast("Type a number like 100 or -50", true);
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
      t.queue.map((q, i) => `<tr><td>${i + 1}</td><td>${esc(q.username)}</td><td>${esc(q.voice_name)}</td>
        <td class="msg">${esc(q.text)}</td><td><span class="pill ${q.status}">${q.status}</span></td>
        <td><button class="small ghost skip-one" data-id="${q.id}">Skip</button></td></tr>`).join("") ||
      `<tr><td colspan="6" class="muted">Queue is empty.</td></tr>`;
    // Don't redraw the voices table while you're typing in it.
    if (!document.activeElement || !$("#tts-voices").contains(document.activeElement)) {
      $("#tts-voices").innerHTML =
        t.voices.map((v) => `<tr data-id="${v.id}">
          <td>${esc(v.name)}</td><td><code>!${esc(v.command)}</code></td><td><code>${esc(v.fish_voice_id)}</code></td>
          <td><input class="inline v-cost" type="number" min="0" value="${v.cost ?? ""}" placeholder="${ttsSettings.tts_cost ?? ""}" /></td>
          <td><input class="inline v-speed" type="number" min="0.5" max="2" step="0.1" value="${v.speed}" /></td>
          <td><input type="checkbox" class="v-on" ${v.enabled ? "checked" : ""} /></td>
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
