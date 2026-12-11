// daily: dashboard tab "Daily" (settings, today's stats, streak leaderboard, fix a viewer's streak)
// + Home "Live now" card. Uses window.Hub (see app.js registerTab). API: /api/f/daily/...
(() => {
  const H = window.Hub;
  const REFRESH_MS = 8000;
  let root;
  let timer;
  let viewer = null; // the viewer shown in the lookup box
  let formDirty = false;

  const days = (n) => `${H.fmt(n)} day${Number(n) === 1 ? "" : "s"}`;

  function html() {
    return `
      <div class="grid">
        <div class="card wide">
          <h2>Daily claims 🔥</h2>
          <p class="muted">Viewers type <code>!daily</code> (or <code>!claim</code>) once per stream day for free points.
            Claiming on back-to-back days builds a streak that pays more. <code>!streak</code> shows their streak,
            <code>!shield</code> buys a shield that saves the streak if they miss one day.</p>
          <div class="stats" id="daily-stats"><span class="muted">Loading…</span></div>
        </div>

        <div class="card">
          <h2>Top current streaks</h2>
          <div id="daily-top"><span class="muted">Loading…</span></div>
        </div>

        <div class="card">
          <h2>Best streaks ever</h2>
          <div id="daily-board"><span class="muted">Loading…</span></div>
        </div>

        <div class="card">
          <h2>Look up a viewer</h2>
          <p class="muted">See or fix someone's streak (e.g. if the bot was down on a stream day).</p>
          <form id="daily-lookup" class="row" autocomplete="off">
            <input name="name" placeholder="Viewer name" maxlength="50" required />
            <button type="submit">Find</button>
          </form>
          <div id="daily-viewer"></div>
        </div>

        <div class="card wide">
          <h2>Settings</h2>
          <form id="daily-settings">
            <label class="check"><input type="checkbox" name="enabled" /> Daily claims are on</label>
            <div class="grid tight-grid">
              <label>Points for every claim <input name="base_reward" type="number" min="0" max="1000000" step="1" /></label>
              <label>Extra points per streak day <input name="streak_bonus" type="number" min="0" max="100000" step="1" /></label>
              <label>Extra stops growing after (days) <input name="streak_cap" type="number" min="0" max="3650" step="1" /></label>
              <label>Chat messages needed today before claiming <input name="min_messages" type="number" min="0" max="1000" step="1" /></label>
            </div>
            <p class="muted" id="daily-example"></p>

            <p class="section-title" style="margin-top:1rem">Milestones (bonus + shout-out + stream card)</p>
            <div id="daily-milestones"></div>
            <div class="row"><button type="button" class="small ghost" id="daily-add-ms">+ Add milestone</button></div>

            <p class="section-title" style="margin-top:1rem">Rules</p>
            <label class="check"><input type="checkbox" name="live_only" /> Only allow claims while I'm live</label>
            <label class="check"><input type="checkbox" name="skip_empty_days" /> Days nobody claims (no stream) don't break streaks</label>

            <p class="section-title" style="margin-top:1rem">Streak shields</p>
            <label class="check"><input type="checkbox" name="shield_enabled" /> Viewers can buy shields with <code>!shield</code></label>
            <div class="grid tight-grid">
              <label>Shield price (points) <input name="shield_price" type="number" min="0" max="100000000" step="1" /></label>
              <label>Most shields a viewer can hold <input name="shield_max" type="number" min="1" max="10" step="1" /></label>
            </div>

            <p class="section-title" style="margin-top:1rem">Reminders and stream</p>
            <label class="check"><input type="checkbox" name="nudge_enabled" /> Remind viewers in chat once a day if they haven't claimed yet</label>
            <div class="grid tight-grid">
              <label>Remind from a streak of (days) <input name="nudge_min_streak" type="number" min="1" max="10000" step="1" /></label>
              <label>Show "new best streak" card from (days) <input name="best_card_min" type="number" min="1" max="10000" step="1" /></label>
            </div>
            <label class="check"><input type="checkbox" name="overlay_pill" /> Show "Daily claims today" on stream while live</label>

            <div class="row"><button type="submit">Save settings</button></div>
          </form>
        </div>
      </div>`;
  }

  // ---------- milestones editor ----------
  function milestoneRows(list) {
    const box = root.querySelector("#daily-milestones");
    const rows = list && list.length ? list : [];
    box.innerHTML = rows.map((m) => `
      <div class="row tight daily-ms" style="margin-top:.4rem">
        <span class="muted">Day</span>
        <input class="ms-day" type="number" min="1" max="10000" step="1" value="${H.esc(m.day)}" />
        <span class="muted">bonus</span>
        <input class="ms-bonus" type="number" min="0" max="10000000" step="1" value="${H.esc(m.bonus)}" />
        <button type="button" class="small ghost danger ms-del" title="Remove">✕</button>
      </div>`).join("") || `<p class="muted">No milestones.</p>`;
    root.querySelector("#daily-add-ms").disabled = rows.length >= 10;
  }
  const readMilestones = () =>
    [...root.querySelectorAll(".daily-ms")].map((r) => ({
      day: r.querySelector(".ms-day").value,
      bonus: r.querySelector(".ms-bonus").value,
    }));

  function exampleText() {
    const f = root.querySelector("#daily-settings");
    const base = Number(f.base_reward.value) || 0;
    const per = Number(f.streak_bonus.value) || 0;
    const cap = Number(f.streak_cap.value) || 0;
    const at = (d) => base + per * Math.min(d, cap);
    root.querySelector("#daily-example").textContent =
      `Example: day 1 pays ${H.fmt(at(1))}, day 5 pays ${H.fmt(at(5))}, day ${cap || 30} and later pay ${H.fmt(at(Math.max(cap, 1)))} (plus any milestone bonus).`;
  }

  // ---------- data ----------
  function renderStats(st) {
    root.querySelector("#daily-stats").innerHTML = `
      <div><span class="big">${H.fmt(st.claims_today)}</span><span class="muted">claims today</span></div>
      <div><span class="big">${H.esc(st.avg_streak_today)}</span><span class="muted">average streak today</span></div>
      <div><span class="big">${H.fmt(st.active_streaks)}</span><span class="muted">active streaks</span></div>
      <div><span class="big">${H.fmt(st.points_today)}</span><span class="muted">points given today</span></div>`;

    const top = st.top_current || [];
    root.querySelector("#daily-top").innerHTML = top.length
      ? `<table><tr><th>#</th><th>Viewer</th><th>Streak</th><th>Today</th></tr>
          ${top.map((r, i) => `<tr>
            <td>${i + 1}</td>
            <td><a href="#" data-look="${H.esc(r.username)}">${H.esc(r.username)}</a>${r.shields > 0 ? " 🛡️" : ""}</td>
            <td>🔥 ${days(r.streak)}</td>
            <td>${r.claimed_today ? '<span class="ok">claimed</span>' : '<span class="muted">not yet</span>'}</td></tr>`).join("")}
        </table>`
      : `<p class="muted">No active streaks yet.</p>`;

    const board = st.leaderboard || [];
    root.querySelector("#daily-board").innerHTML = board.length
      ? `<table><tr><th>#</th><th>Viewer</th><th>Best</th><th>Now</th><th>Claims</th></tr>
          ${board.map((r, i) => `<tr>
            <td>${i + 1}</td>
            <td><a href="#" data-look="${H.esc(r.username)}">${H.esc(r.username)}</a></td>
            <td>${days(r.best)}</td>
            <td>${r.streak ? H.fmt(r.streak) : '<span class="muted">0</span>'}</td>
            <td>${H.fmt(r.total_claims)}</td></tr>`).join("")}
        </table>`
      : `<p class="muted">Nobody has claimed yet.</p>`;
  }

  async function load(withSettings) {
    try {
      const d = await H.api("/api/f/daily/state");
      renderStats(d.stats || {});
      if (withSettings || !formDirty) {
        const f = root.querySelector("#daily-settings");
        H.fillForm(f, d.settings);
        milestoneRows(d.settings.milestones || []);
        exampleText();
        formDirty = false;
      }
    } catch (e) {
      H.toast(e.message, true);
    }
  }

  // ---------- viewer lookup ----------
  function renderViewer() {
    const box = root.querySelector("#daily-viewer");
    const v = viewer;
    if (!v) return (box.innerHTML = "");
    const status = v.claimed_today
      ? '<span class="ok">claimed today ✅</span>'
      : v.fate === "lost"
        ? '<span class="warn">streak is broken (next claim starts at 1)</span>'
        : v.fate === "shield"
          ? '<span class="warn">missed a day, a shield will save it</span>'
          : '<span class="muted">not claimed today yet</span>';
    box.innerHTML = `
      <p><b>${H.esc(v.username)}</b>${v.is_blocked ? ' <span class="pill failed">blocked</span>' : ""}<br>
        🔥 Streak: <b>${H.fmt(v.active_streak)}</b> ${v.active_streak !== v.streak ? `<span class="muted">(was ${H.fmt(v.streak)})</span>` : ""}
        · Best: <b>${H.fmt(v.best)}</b> · 🛡️ Shields: <b>${H.fmt(v.shields)}</b>/${H.fmt(v.shield_max)}<br>
        ${status}<br>
        <span class="muted">Messages today: ${H.fmt(v.messages_today)} (needs ${H.fmt(v.min_messages)}) ·
          ${H.fmt(v.total_claims)} claims, ${H.fmt(v.total_points)} points from dailies · last claim: ${H.esc(v.last_claim_day || "never")}</span></p>
      <form id="daily-fix" class="row" autocomplete="off">
        <label style="margin:0;flex:1">Set streak to <input name="streak" type="number" min="0" max="100000" step="1" value="${H.esc(v.active_streak)}" /></label>
        <button type="submit" class="small">Save streak</button>
      </form>
      <div class="row">
        <button type="button" class="small ghost" data-shield="1" ${v.shields >= 10 ? "disabled" : ""}>🛡️ Give a shield</button>
        <button type="button" class="small ghost danger" data-shield="0" ${v.shields > 0 ? "" : "disabled"}>Remove shields</button>
      </div>
      <p class="muted">A streak you set continues if they claim today.</p>`;
  }

  async function lookup(name) {
    try {
      const d = await H.api(`/api/f/daily/lookup?name=${encodeURIComponent(name)}`);
      viewer = d.viewer;
      renderViewer();
    } catch (e) {
      viewer = null;
      renderViewer();
      H.toast(e.message, true);
    }
  }

  async function fix(body, msg) {
    try {
      const d = await H.api("/api/f/daily/fix", { method: "POST", body: JSON.stringify({ user_id: viewer.kick_user_id, ...body }) });
      viewer = d.viewer;
      renderViewer();
      H.toast(msg);
      load(false);
    } catch (e) {
      H.toast(e.message, true);
    }
  }

  // ---------- registration ----------
  H.registerTab({
    id: "daily",
    title: "Daily",
    init(section) {
      root = section;
      root.innerHTML = html();
      const form = root.querySelector("#daily-settings");

      form.addEventListener("input", (e) => {
        formDirty = true;
        if (["base_reward", "streak_bonus", "streak_cap"].includes(e.target.name)) exampleText();
      });
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const body = H.readForm(form);
        delete body.name;
        body.milestones = readMilestones();
        try {
          const d = await H.api("/api/f/daily/settings", { method: "PUT", body: JSON.stringify(body) });
          H.fillForm(form, d.settings);
          milestoneRows(d.settings.milestones || []);
          exampleText();
          formDirty = false;
          H.toast("Daily settings saved");
        } catch (err) {
          H.toast(err.message, true);
        }
      });
      root.querySelector("#daily-add-ms").addEventListener("click", () => {
        const list = readMilestones();
        const lastDay = Number(list.length ? list[list.length - 1].day : 0) || 0;
        list.push({ day: lastDay ? Math.min(10000, lastDay * 2) : 7, bonus: 500 });
        milestoneRows(list);
        formDirty = true;
      });
      root.querySelector("#daily-milestones").addEventListener("click", (e) => {
        const del = e.target.closest(".ms-del");
        if (!del) return;
        del.closest(".daily-ms").remove();
        milestoneRows(readMilestones());
        formDirty = true;
      });

      root.querySelector("#daily-lookup").addEventListener("submit", (e) => {
        e.preventDefault();
        lookup(e.target.name.value);
      });
      root.addEventListener("click", (e) => {
        const a = e.target.closest("[data-look]");
        if (a) {
          e.preventDefault();
          root.querySelector("#daily-lookup").name.value = a.dataset.look;
          lookup(a.dataset.look);
          root.querySelector("#daily-lookup").scrollIntoView({ behavior: "smooth", block: "center" });
          return;
        }
        const sh = e.target.closest("[data-shield]");
        if (sh && viewer) {
          if (sh.dataset.shield === "1") fix({ shields: Math.min(10, viewer.shields + 1) }, "Shield given");
          else fix({ shields: 0 }, "Shields removed");
        }
      });
      root.addEventListener("submit", (e) => {
        if (e.target.id !== "daily-fix") return;
        e.preventDefault();
        const v = e.target.streak.value;
        if (v === "") return H.toast("Type a streak number.", true);
        fix({ streak: v }, "Streak saved");
      });
    },
    show() {
      load(true);
      clearInterval(timer);
      timer = setInterval(() => load(false), REFRESH_MS);
    },
    hide() {
      clearInterval(timer);
      timer = null;
    },
    live(card, state) {
      if (!state || !state.enabled) {
        card.innerHTML = "";
        return;
      }
      card.innerHTML = `
        <h2>Daily claims 🔥</h2>
        <p><b>${H.fmt(state.claims_today)}</b> claimed today</p>
        <p>${state.top_user
          ? `Longest streak: <b>${H.esc(state.top_user)}</b> · ${days(state.top_streak)}`
          : '<span class="muted">No active streaks yet</span>'}</p>
        <div class="row"><button class="small ghost" data-daily-open>Open Daily</button></div>`;
      const btn = card.querySelector("[data-daily-open]");
      if (btn) btn.onclick = () => H.showTab("daily");
    },
  });
})();
