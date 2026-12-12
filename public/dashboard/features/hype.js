// hype: dashboard tab (live meter, boosts, settings, history) + Home "Live now" card. Uses window.Hub (see app.js).
(() => {
  const H = window.Hub;
  const LABELS = { 2: "Double points", 3: "Triple points", 4: "Quadruple points" };
  const boostLabel = (m) => LABELS[Number(m)] || `${Number(m)}x points`;
  const BOOST_MULTS = [[1.5, "1.5x"], [2, "2x (double)"], [3, "3x (triple)"]];
  const BOOST_MINS = [[5, "5 minutes"], [10, "10 minutes"], [15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"]];
  const REASONS = {
    drained: "chat went quiet",
    "time limit": "time limit",
    "turned off": "turned off",
    "stream offline": "stream ended",
    "ended by streamer": "you ended it",
  };
  let root;
  let refreshTimer;
  let clockTimer;
  let liveClock;
  let data = null;
  let formFilled = false;
  let tickedFor = null;

  const dur = (sec) => {
    const s = Math.max(0, Math.round(sec || 0));
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  };

  function meterHtml(st) {
    // st = hype_status() (tab) or overlay state (home card)
    const active = st.active || st.mode === "meter";
    const max = st.max_level || 5;
    const lvl = st.level || 0;
    const pct = Math.max(0, Math.min(100, Number(st.pct) || 0));
    const isMax = active && lvl >= max;
    const fire = isMax || pct >= 95 ? "🔥🔥🔥" : pct >= 85 ? "🔥🔥" : pct >= 70 ? "🔥" : "";
    let label;
    if (!active) label = pct > 0 ? `Warming up (${Math.floor(pct)}% of level 1)` : "Not started";
    else if (isMax) label = `MAX HYPE (level ${lvl})`;
    else label = `Level ${lvl} · ${Math.floor(pct)}% to level ${lvl + 1}`;
    return `
      <div class="hype-dash-meter${active ? " on" : ""}${fire ? " hot" : ""}">
        <div class="hype-dash-head"><b>${H.esc(label)}</b><span>${fire}</span></div>
        <div class="hype-dash-pips">${Array.from({ length: max }, (_, i) => `<i class="${active && i < lvl ? "done" : ""}">${i + 1}</i>`).join("")}</div>
        <div class="hype-dash-bar"><div style="width:${isMax ? 100 : pct}%"></div></div>
      </div>`;
  }

  function boostHtml(boost) {
    if (!boost) return `<p class="muted">No points boost running.</p>`;
    return `<p><span class="pill hype-pill">${H.esc(boostLabel(boost.multiplier))}</span>
      <b class="hype-clock" data-ends="${H.esc(boost.until)}">${H.clock(H.secondsLeft(boost.until))}</b> left
      ${boost.reason ? `<span class="muted">· ${H.esc(boost.reason)}</span>` : ""}</p>`;
  }

  function updateClocks(scope) {
    scope.querySelectorAll(".hype-clock").forEach((el) => {
      const left = H.secondsLeft(el.dataset.ends);
      el.textContent = H.clock(left);
      if (left === 0 && tickedFor !== el.dataset.ends) {
        tickedFor = el.dataset.ends;
        H.tick().then(() => setTimeout(() => root && !root.classList.contains("hidden") && load(), 800));
      }
    });
  }

  // ---------- tab ----------
  function renderLive() {
    const s = data.status;
    const box = root.querySelector("#hype-live");
    let state;
    if (!s.enabled) state = `<span class="warn">The hype meter is off.</span> Turn it on in the settings below.`;
    else if (s.only_live && !s.is_live) state = `<span class="warn">Waiting for you to go live</span> (only runs while live).`;
    else if (s.active) state = `<span class="ok">Hype train running</span> · ${dur((Date.parse(s.now) - Date.parse(s.started_at)) / 1000)} so far · peak level ${H.esc(s.peak_level)} · ${H.fmt(s.points_paid)} points paid · ends by itself at the latest in <b class="hype-clock" data-ends="${H.esc(s.max_ends_at)}">${H.clock(H.secondsLeft(s.max_ends_at))}</b>`;
    else if (s.cooldown_until) state = `Cooling down: a new hype train can start in <b class="hype-clock" data-ends="${H.esc(s.cooldown_until)}">${H.clock(H.secondsLeft(s.cooldown_until))}</b>`;
    else state = `<span class="muted">No hype train right now. It starts when chat gets busy (${H.fmt(s.start_threshold)} hype).</span>`;
    box.innerHTML = `
      <div class="live-head"><span class="hub-tag hot">Hype meter</span>${s.active ? '<span class="live-meta on"><span class="hub-dot"></span>Train running</span>' : ""}</div>
      ${meterHtml(s)}
      <p>${state}</p>
      ${boostHtml(s.boost)}
      <div class="row">
        ${s.active ? `<button class="ghost danger small" data-act="end">End hype train</button>` : ""}
        <button class="ghost small" data-act="add" ${s.enabled ? "" : "disabled"} title="Adds 50 hype, like a sub would">+50 hype (test)</button>
      </div>`;
    updateClocks(box);
  }

  function renderBoost() {
    const b = data.status.boost;
    root.querySelector("#hype-boost-now").innerHTML = boostHtml(b);
    root.querySelector("#hype-end-boost").disabled = !b;
    updateClocks(root.querySelector("#hype-boost-now"));
  }

  function renderHistory() {
    const rows = data.history || [];
    root.querySelector("#hype-history").innerHTML = rows.length
      ? rows.map((h) => {
          const lv = (h.levels || []).map((l) =>
            `L${l.level}: ${l.viewers ? `${H.fmt(l.points_each)} pts × ${H.fmt(l.viewers)}` : "no chatters"}${l.boost_applied ? ` + ${H.esc(l.boost_multiplier)}x ${H.esc(l.boost_minutes)}m` : ""}`).join("<br>");
          return `<tr>
            <td>${H.when(h.started_at)}</td>
            <td><b>${h.peak_level ? `Level ${h.peak_level}` : "—"}</b></td>
            <td>${dur(h.duration_seconds)}${h.status === "active" ? ' <span class="pill hype-pill">live</span>' : ""}</td>
            <td>${H.fmt(h.points_paid)}${lv ? `<div class="muted small-text">${lv}</div>` : ""}</td>
            <td class="muted">${H.esc(h.status === "active" ? "running" : REASONS[h.end_reason] || h.end_reason || "")}</td></tr>`;
        }).join("")
      : `<tr><td colspan="5" class="muted">No hype trains yet.</td></tr>`;
  }

  function fillConfig(c) {
    const f = root.querySelector("#hype-form");
    H.fillForm(f, c);
    for (let i = 0; i < 5; i++) {
      f.querySelector(`[name="goal${i}"]`).value = c.goals[i];
      f.querySelector(`[name="reward${i}"]`).value = c.reward_points[i];
      f.querySelector(`[name="bmult${i}"]`).value = c.boost_multiplier[i];
      f.querySelector(`[name="bmin${i}"]`).value = c.boost_minutes[i];
    }
  }

  function render() {
    renderLive();
    renderBoost();
    renderHistory();
    if (!formFilled && data.config) {
      fillConfig(data.config);
      formFilled = true;
    }
  }

  async function load() {
    try {
      data = await H.api("/api/f/hype/state");
      render();
    } catch (e) {
      console.error(e);
    }
  }

  async function post(path, body, okMsg) {
    try {
      await H.api(`/api/f/hype/${path}`, { method: "POST", body: JSON.stringify(body || {}) });
      if (okMsg) H.toast(okMsg);
    } catch (e) {
      H.toast(e.message, true);
    }
    load();
  }

  function levelRows() {
    let html = "";
    for (let i = 0; i < 5; i++) {
      html += `<tr><td><b>${i + 1}</b></td>
        <td><input class="inline" type="number" min="1" name="goal${i}" required /></td>
        <td><input class="inline" type="number" min="0" name="reward${i}" required /></td>
        <td><input class="inline" type="number" min="1" max="10" step="0.5" name="bmult${i}" required /></td>
        <td><input class="inline" type="number" min="0" max="240" name="bmin${i}" required /></td></tr>`;
    }
    return html;
  }

  function init(section) {
    root = section;
    section.innerHTML = `
      <div class="grid">
        <div class="card" id="hype-live"><h2>Hype meter</h2><p class="muted">Loading…</p></div>
        <div class="card">
          <h2>⚡ Points boost</h2>
          <div id="hype-boost-now"></div>
          <div class="row">
            <select id="hype-bm" class="field-grow" style="width:auto" aria-label="Boost size">${BOOST_MULTS.map(([v, t]) => `<option value="${v}"${v === 2 ? " selected" : ""}>${t}</option>`).join("")}</select>
            <select id="hype-bmin" class="field-grow" style="width:auto" aria-label="Boost length">${BOOST_MINS.map(([v, t]) => `<option value="${v}"${v === 10 ? " selected" : ""}>${t}</option>`).join("")}</select>
          </div>
          <div class="row">
            <button id="hype-start-boost">Start a boost now</button>
            <button id="hype-end-boost" class="ghost danger">End boost</button>
          </div>
          <p class="muted">Every chat message earns more points while a boost runs. Chat is told when you start one.</p>
        </div>
        <div class="card wide">
          <h2>Settings</h2>
          <form id="hype-form" autocomplete="off">
            <label class="check"><input type="checkbox" name="enabled" /> Hype meter on</label>
            <label class="check"><input type="checkbox" name="only_live" /> Only while I'm live</label>
            <label class="check"><input type="checkbox" name="announce_start" /> Say in chat when a hype train starts</label>
            <p class="section-title">What fills the meter</p>
            <div class="grid tight-grid">
              <label>Each chat message <input type="number" min="0" name="pts_message" /></label>
              <label>…counted once per viewer every (seconds) <input type="number" min="0" name="message_cooldown_seconds" /></label>
              <label>!bet or a TTS command <input type="number" min="0" name="pts_command" /></label>
              <label>Follow <input type="number" min="0" name="pts_follow" /></label>
              <label>Sub or resub <input type="number" min="0" name="pts_sub" /></label>
              <label>Each gifted sub <input type="number" min="0" name="pts_gift" /></label>
              <label>1 hype per this many Kicks <input type="number" min="1" name="kicks_per_point" /></label>
              <label>Hype needed to start a train <input type="number" min="0" name="start_threshold" /></label>
            </div>
            <p class="section-title">Levels and rewards</p>
            <p class="muted">Each level is reached once per hype train. Reward points go to everyone who chatted at least
              <input class="inline" type="number" min="1" max="5" name="min_messages" style="width:60px" /> times in the last
              <input class="inline" type="number" min="30" max="3600" name="reward_window_seconds" style="width:80px" /> seconds
              (not you, not blocked or ignored viewers). A boost never replaces a bigger one that's already running.</p>
            <div class="table-wrap"><table>
              <thead><tr><th>Level</th><th>Hype to fill</th><th>Points each</th><th>Boost (x, 1 = none)</th><th>Boost minutes</th></tr></thead>
              <tbody>${levelRows()}</tbody>
            </table></div>
            <p class="section-title">Draining and timing</p>
            <div class="grid tight-grid">
              <label>Starts draining after (seconds of no hype) <input type="number" min="0" name="decay_delay_seconds" /></label>
              <label>Drains this % of the level <input type="number" min="0" max="100" step="0.5" name="decay_percent" /></label>
              <label>…every (seconds) <input type="number" min="1" name="decay_interval_seconds" /></label>
              <label>Longest hype train (seconds) <input type="number" min="60" name="max_session_seconds" /></label>
              <label>Break before the next one (seconds) <input type="number" min="0" name="cooldown_seconds" /></label>
            </div>
            <div class="row">
              <button type="submit">Save settings</button>
              <button type="button" class="ghost" id="hype-reset">Undo changes</button>
            </div>
          </form>
        </div>
        <div class="card wide">
          <h2>🚂 Past hype trains</h2>
          <div class="table-wrap"><table>
            <thead><tr><th>Started</th><th>Peak</th><th>Lasted</th><th>Points paid</th><th>Ended because</th></tr></thead>
            <tbody id="hype-history"></tbody>
          </table></div>
          <p class="muted">Chat can type <code>!hype</code> to see the meter. Add the overlay link (TTS tab) in OBS to show the bar on stream.</p>
        </div>
      </div>
      <style>
        .hype-dash-meter { margin: .25rem 0 .75rem; }
        .hype-dash-head { display: flex; justify-content: space-between; align-items: center; gap: .75rem; margin-bottom: .45rem; font-size: 1.05rem; }
        .hype-dash-bar { height: 18px; background: rgba(255,255,255,.07); border-radius: 999px; overflow: hidden; }
        .hype-dash-bar div { height: 100%; border-radius: inherit; background: var(--hub-faint); transition: width .6s var(--hub-ease); }
        .hype-dash-meter.on .hype-dash-bar div { background: var(--hub-grad); }
        .hype-dash-meter.hot .hype-dash-bar div { background: var(--hub-grad-hot); box-shadow: 0 0 18px rgba(255,61,139,.55); }
        .hype-dash-meter.hot .hype-dash-head b { color: var(--hub-gold); }
        .hype-dash-pips { display: flex; gap: .3rem; margin-bottom: .45rem; }
        .hype-dash-pips i { flex: 1; text-align: center; font-style: normal; font-size: .7rem; font-weight: 800; line-height: 18px; border-radius: 6px; background: rgba(255,255,255,.06); color: var(--hub-faint); }
        .hype-dash-pips i.done { background: rgba(255,200,61,.18); color: var(--hub-gold); }
        .hype-pill { background: var(--hub-gold); color: var(--hub-on-accent); font-weight: 800; }
        .hype-clock { font-variant-numeric: tabular-nums; }
        .small-text { font-size: .8rem; }
        #hype-form .table-wrap input.inline { width: 100%; min-width: 80px; }
      </style>`;

    section.addEventListener("click", (e) => {
      const act = e.target.dataset.act;
      if (act === "end") {
        if (!confirm("End the hype train now? Rewards already paid stay paid.")) return;
        post("end", {}, "Hype train ended");
      }
      if (act === "add") post("add", { amount: 50 }, "+50 hype");
    });
    section.querySelector("#hype-start-boost").addEventListener("click", () => {
      const multiplier = Number(section.querySelector("#hype-bm").value);
      const minutes = Number(section.querySelector("#hype-bmin").value);
      post("boost", { multiplier, minutes }, `${boostLabel(multiplier)} for ${minutes} min started`);
    });
    section.querySelector("#hype-end-boost").addEventListener("click", () => {
      if (!confirm("End the points boost now?")) return;
      post("end-boost", {}, "Boost ended");
    });
    section.querySelector("#hype-reset").addEventListener("click", () => data && data.config && fillConfig(data.config));
    section.querySelector("#hype-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target;
      const raw = H.readForm(f);
      const body = {};
      for (const k of ["enabled", "only_live", "announce_start"]) body[k] = raw[k];
      for (const k of ["pts_message", "message_cooldown_seconds", "pts_command", "pts_follow", "pts_sub", "pts_gift",
        "kicks_per_point", "start_threshold", "min_messages", "reward_window_seconds", "decay_delay_seconds",
        "decay_percent", "decay_interval_seconds", "max_session_seconds", "cooldown_seconds"]) body[k] = Number(raw[k]);
      const col = (p) => [0, 1, 2, 3, 4].map((i) => Number(raw[`${p}${i}`]));
      body.goals = col("goal");
      body.reward_points = col("reward");
      body.boost_multiplier = col("bmult");
      body.boost_minutes = col("bmin");
      try {
        await H.api("/api/f/hype/config", { method: "POST", body: JSON.stringify(body) });
        H.toast("Hype settings saved");
        formFilled = false;
      } catch (err) {
        H.toast(err.message, true);
      }
      load();
    });
  }

  function show(opts) {
    if (!(opts && opts.resume)) formFilled = false; // coming back to the page keeps unsaved edits
    load();
    clearInterval(refreshTimer);
    clearInterval(clockTimer);
    refreshTimer = setInterval(load, 3000);
    clockTimer = setInterval(() => root && updateClocks(root), 1000);
  }
  function hide() {
    clearInterval(refreshTimer);
    clearInterval(clockTimer);
  }

  // ---------- Home "Live now" card ----------
  function live(card, state) {
    clearInterval(liveClock);
    if (!state) {
      card.innerHTML = "";
      return;
    }
    const boost = state.boost || null;
    let body;
    if (state.mode === "meter") body = meterHtml(state);
    else if (state.mode === "ended") body = `<p>Hype train over · peak <b>level ${H.esc(state.peak_level)}</b> · ${H.fmt(state.points_paid)} points paid</p>`;
    else if (state.mode === "idle") {
      body = state.waiting_for_live
        ? `<p class="muted">Waiting for you to go live.</p>`
        : state.cooldown_until
          ? `<p class="muted">Cooling down: next one can start in <b class="hype-clock" data-ends="${H.esc(state.cooldown_until)}">${H.clock(H.secondsLeft(state.cooldown_until))}</b></p>`
          : meterHtml({ ...state, active: false });
    } else body = "";
    card.innerHTML = `
      <div class="live-head"><span class="hub-tag hot">Hype</span>${state.mode === "meter" ? '<span class="live-meta on"><span class="hub-dot"></span>Hype train!</span>' : ""}</div>
      ${body}
      ${boostHtml(boost)}
      <div class="row">
        ${boost ? `<button class="small ghost danger" data-hype="endboost">End boost</button>` : `<button class="small" data-hype="boost">2x points for 10 min</button>`}
        <button class="small ghost" data-hype="tab">Open Hype</button>
      </div>
      <style>
        .live-card .hype-dash-head { display: flex; justify-content: space-between; align-items: center; gap: .75rem; margin-bottom: .45rem; }
        .live-card .hype-dash-bar { height: 14px; background: rgba(255,255,255,.07); border-radius: 999px; overflow: hidden; }
        .live-card .hype-dash-bar div { height: 100%; border-radius: inherit; background: var(--hub-faint); }
        .live-card .hype-dash-meter.on .hype-dash-bar div { background: var(--hub-grad); }
        .live-card .hype-dash-meter.hot .hype-dash-bar div { background: var(--hub-grad-hot); box-shadow: 0 0 18px rgba(255,61,139,.55); }
        .live-card .hype-dash-meter.hot .hype-dash-head b { color: var(--hub-gold); }
        .live-card .hype-dash-pips { display: flex; gap: .3rem; margin-bottom: .45rem; }
        .live-card .hype-dash-pips i { flex: 1; text-align: center; font-style: normal; font-size: .7rem; font-weight: 800; line-height: 18px; border-radius: 6px; background: rgba(255,255,255,.06); color: var(--hub-faint); }
        .live-card .hype-dash-pips i.done { background: rgba(255,200,61,.18); color: var(--hub-gold); }
        .live-card .hype-pill { background: var(--hub-gold); color: var(--hub-on-accent); font-weight: 800; }
      </style>`;
    if (!card.dataset.hypeBound) {
      card.dataset.hypeBound = "1";
      card.addEventListener("click", async (e) => {
        const what = e.target.dataset.hype;
        if (!what) return;
        if (what === "tab") return H.showTab("hype");
        if (what === "endboost" && !confirm("End the points boost now?")) return;
        const btn = e.target;
        btn.disabled = true;
        try {
          if (what === "boost") {
            await H.api("/api/f/hype/boost", { method: "POST", body: JSON.stringify({ multiplier: 2, minutes: 10 }) });
            H.toast("Double points for 10 minutes!");
          }
          if (what === "endboost") {
            await H.api("/api/f/hype/end-boost", { method: "POST", body: "{}" });
            H.toast("Boost ended");
          }
        } catch (err) {
          H.toast(err.message, true);
        } finally {
          btn.disabled = false; // the card redraws with the new state right after (app.js refreshes Home)
        }
      });
    }
    if (card.querySelector(".hype-clock")) {
      updateClocks(card);
      liveClock = setInterval(() => (card.offsetParent ? updateClocks(card) : clearInterval(liveClock)), 1000);
    }
  }

  H.registerTab({ id: "hype", title: "Hype", init, show, hide, live });
})();
