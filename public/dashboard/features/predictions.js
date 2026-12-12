// Predictions dashboard tab + Home "Live now" card. Uses window.Hub (see app.js registerTab).
(function () {
  const { api, toast, esc, fmt, when } = window.Hub;
  const BASE = "/api/f/predictions";
  const TIMES = [[30, "30 seconds"], [60, "1 minute"], [120, "2 minutes"], [180, "3 minutes"], [300, "5 minutes"], [600, "10 minutes"], [900, "15 minutes"]];
  let root = null;
  let refreshTimer = null;
  let clockTimer = null;
  let current = null;
  let tickedFor = null;

  // ---------- shared actions ----------
  async function act(what, p, outcome) {
    try {
      if (what === "lock") {
        await api(`${BASE}/lock`, { method: "POST", body: "{}" });
        toast("Bets locked");
      } else if (what === "win") {
        const o = p.outcomes.find((x) => x.n === outcome);
        if (!confirm(`Pay out "${o ? o.title : outcome}" as the winner?\n\nThis can't be undone.`)) return false;
        const r = await api(`${BASE}/resolve`, { method: "POST", body: JSON.stringify({ id: p.id, outcome }) });
        const res = r.result || {};
        toast(res.refunded_all ? "Nobody picked that, everyone got their points back" : `Paid ${fmt(res.winners)} winner${res.winners === 1 ? "" : "s"}`);
      } else if (what === "cancel") {
        if (!confirm("Cancel this prediction and give everyone their points back?")) return false;
        const r = await api(`${BASE}/cancel`, { method: "POST", body: JSON.stringify({ id: p.id }) });
        toast(`Cancelled. ${fmt(r.refunded)} ${r.refunded === 1 ? "person" : "people"} refunded.`);
      }
      return true;
    } catch (e) {
      toast(e.message, true);
      return false;
    }
  }

  function maybeTick(p) {
    if (p && p.status === "open" && Hub.secondsLeft(p.ends_at) <= 0 && tickedFor !== p.id) {
      tickedFor = p.id;
      Hub.tick().then(() => setTimeout(refresh, 800));
    }
  }

  function statusText(p) {
    if (p.status === "open") return `<span class="ok">Open</span> · <b class="pred-clock" data-ends="${esc(p.ends_at)}">${Hub.clock(Hub.secondsLeft(p.ends_at))}</b> left to bet`;
    if (p.status === "locked") return '<span class="warn">Locked</span> · pick the winner below';
    if (p.status === "cancelled") return '<span class="muted">Cancelled, everyone refunded</span>';
    const w = p.outcomes.find((o) => o.n === p.winner);
    return `<span class="ok">Finished</span> · winner: <b>${w ? esc(w.title) : "?"}</b>${p.refunded_all ? " (nobody picked it, all refunded)" : ` · ${fmt(p.winners)} winners`}`;
  }

  function outcomeTable(p, withWinButtons) {
    const active = p.status === "open" || p.status === "locked";
    return `<table class="pred-table"><thead><tr><th>#</th><th>Outcome</th><th>Points</th><th>%</th><th>People</th><th>Pays</th>${withWinButtons && active ? "<th></th>" : ""}</tr></thead><tbody>
      ${p.outcomes.map((o) => `<tr${p.winner === o.n ? ' class="ok"' : ""}>
        <td class="po-n">${o.n}</td><td class="po-title"><b>${esc(o.title)}</b></td><td class="po-stat" data-label="Points"><b>${fmt(o.total)}</b></td><td class="po-stat" data-label="%">${o.pct}%</td><td class="po-stat" data-label="People">${fmt(o.bettors)}</td><td class="po-stat" data-label="Pays">${esc(o.ratio)}</td>
        ${withWinButtons && active ? `<td class="po-win"><button class="small" data-act="win" data-n="${o.n}">This won</button></td>` : ""}</tr>`).join("")}
      </tbody></table>`;
  }
  const STYLE = `<style>
    .pred-bars { margin: .6rem 0; max-width: 820px; }
    .pred-bars .pred-live-out { margin-top: .55rem; }
    .pred-bar { height: 10px; margin-top: .3rem; }
    .pred-q { font-size: 1.25rem; overflow-wrap: anywhere; }
    .pred-out input { min-width: 0; }
    @media (max-width: 760px) {
      .pred-stack tr { display: flex; flex-wrap: wrap; align-items: center; gap: .3rem .9rem; }
      .pred-stack .po-n { display: none; }
      .pred-stack .po-title { order: 1; flex: 1 1 calc(100% - 140px); overflow-wrap: anywhere; }
      .pred-stack .po-win { order: 2; margin-left: auto; }
      .pred-stack .po-stat { order: 3; font-size: .85rem; white-space: nowrap; }
    }
  </style>`;

  const BAR_COLORS = ["var(--hub-blue)", "var(--hub-pink)", "var(--hub-purple)", "var(--hub-gold)", "var(--hub-mint)", "var(--hub-green)"];
  /** One coloured bar per outcome (blue vs pink, like on stream). */
  function predBars(p) {
    return `<div class="pred-bars">${p.outcomes.map((o, i) => `
      <div class="pred-live-out"><span><b>${o.n}.</b> ${esc(o.title)}</span><span><b>${fmt(o.total)}</b> · ${o.pct}% · ${esc(o.ratio)}</span></div>
      <div class="hub-bar pred-bar"><i style="width:${Math.max(0, Math.min(100, Number(o.pct) || 0))}%;background:${BAR_COLORS[i % BAR_COLORS.length]}"></i></div>`).join("")}</div>`;
  }

  // ---------- tab ----------
  function outcomeInput(value) {
    return `<div class="row tight pred-out"><input name="outcome" maxlength="60" placeholder="Outcome" aria-label="Outcome" style="flex:1;width:auto" value="${esc(value || "")}" />
      <button type="button" class="small ghost danger" data-rm title="Remove" aria-label="Remove outcome">✕</button></div>`;
  }

  function init(section) {
    root = section;
    section.innerHTML = `
      <div class="grid">
        <div class="card wide" id="pred-current"></div>
        <div class="card" id="pred-create">
          <h2>🔮 Start a prediction</h2>
          <p class="muted">Viewers bet their points with <code>!bet 1 100</code>. Winners split the losers' points.</p>
          <form id="pred-form">
            <label>Question <input name="question" maxlength="200" required placeholder="Will I win this game?" /></label>
            <label style="margin-bottom:.35rem">Outcomes (2 to 6)</label>
            <div id="pred-outs" style="display:flex;flex-direction:column;gap:.4rem;margin-top:.25rem">${outcomeInput("Yes")}${outcomeInput("No")}</div>
            <div class="row"><button type="button" class="small ghost" id="pred-add">+ Add outcome</button></div>
            <label>Betting time
              <select name="seconds">${TIMES.map(([s, t]) => `<option value="${s}"${s === 120 ? " selected" : ""}>${t}</option>`).join("")}</select>
            </label>
            <div class="row"><button type="submit">Start prediction</button></div>
          </form>
        </div>
        <div class="card">
          <h2>Settings</h2>
          <form id="pred-settings">
            <label>Minimum bet (points) <input name="min_bet" type="number" min="1" step="1" required /></label>
            <label>Maximum bet (points, 0 = no limit) <input name="max_bet" type="number" min="0" step="1" required /></label>
            <p class="muted">"!bet 1 all" uses all their points (up to the maximum).</p>
            <div class="row"><button type="submit">Save</button></div>
          </form>
        </div>
        <div class="card wide">
          <h2>Last 10 predictions</h2>
          <div class="table-wrap"><table><thead><tr><th>When</th><th>Question</th><th>Result</th><th>Points</th></tr></thead>
          <tbody id="pred-history"></tbody></table></div>
        </div>
      </div>${STYLE}`;

    const outs = section.querySelector("#pred-outs");
    section.querySelector("#pred-add").addEventListener("click", () => {
      if (outs.children.length >= 6) return toast("6 outcomes is the most", true);
      outs.insertAdjacentHTML("beforeend", outcomeInput(""));
      outs.lastElementChild.querySelector("input").focus();
    });
    outs.addEventListener("click", (e) => {
      if (!e.target.hasAttribute("data-rm")) return;
      if (outs.children.length <= 2) return toast("You need at least 2 outcomes", true);
      e.target.closest(".pred-out").remove();
    });

    section.querySelector("#pred-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target;
      const body = {
        question: f.question.value,
        outcomes: [...f.querySelectorAll('input[name="outcome"]')].map((i) => i.value),
        seconds: Number(f.seconds.value),
      };
      try {
        await api(`${BASE}/create`, { method: "POST", body: JSON.stringify(body) });
        toast("Prediction started! It's announced in chat.");
        f.question.value = "";
        refresh();
      } catch (err) {
        toast(err.message, true);
      }
    });

    section.querySelector("#pred-settings").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api(`${BASE}/settings`, { method: "PUT", body: JSON.stringify(Hub.readForm(e.target)) });
        toast("Prediction settings saved");
      } catch (err) {
        toast(err.message, true);
      }
    });

    section.querySelector("#pred-current").addEventListener("click", async (e) => {
      const b = e.target.closest("button[data-act]");
      if (!b || !current) return;
      b.disabled = true;
      await act(b.dataset.act, current, Number(b.dataset.n));
      b.disabled = false;
      refresh();
    });
  }

  function drawCurrent(p) {
    const box = root.querySelector("#pred-current");
    const active = p && (p.status === "open" || p.status === "locked");
    root.querySelector("#pred-create").classList.toggle("hidden", Boolean(active));
    if (!p) {
      box.innerHTML = `<h2>Predictions</h2><div class="empty"><span class="empty-icon">🔮</span><p>No prediction running.</p><p class="muted">Start one below. Chat bets points on what happens next.</p></div>`;
      return;
    }
    box.innerHTML = `
      <div class="live-head"><span class="hub-tag blue">Prediction</span>${active ? '<span class="live-meta on"><span class="hub-dot"></span>Live</span>' : ""}</div>
      <h2 class="pred-q">${esc(p.question)}</h2>
      <p>${statusText(p)} · <b class="hub-num">${fmt(p.total)}</b> points from <b class="hub-num">${fmt(p.bettors)}</b> ${p.bettors === 1 ? "person" : "people"}</p>
      ${predBars(p)}
      <div class="table-wrap stack-sm pred-stack">${outcomeTable(p, true)}</div>
      ${active ? `<p class="muted">Click <b>This won</b> next to the right answer to pay everyone out.</p>
      <div class="row">
        ${p.status === "open" ? '<button class="ghost" data-act="lock">Lock bets now</button>' : ""}
        <button class="ghost danger" data-act="cancel">Cancel + refund everyone</button>
      </div>` : ""}
      ${!active && p.top && p.top.length ? `<p>Top winners: ${p.top.map((t) => `${esc(t.username)} <span class="ok">+${fmt(t.profit)}</span>`).join(", ")}</p>` : ""}`;
  }

  function drawHistory(list) {
    root.querySelector("#pred-history").innerHTML =
      list.map((h) => {
        const r = h.result || {};
        let result;
        if (h.status === "cancelled") result = '<span class="muted">Cancelled (refunded)</span>';
        else {
          const w = h.outcomes[(h.winning_outcome || 0) - 1];
          result = `<b>${esc(w || "?")}</b>` + (r.refunded_all ? ' <span class="muted">(all refunded)</span>' :
            ` · ${fmt(r.winners)} won${r.biggest && r.biggest.profit > 0 ? `, best ${esc(r.biggest.username)} +${fmt(r.biggest.profit)}` : ""}`);
        }
        return `<tr><td>${when(h.ended_at || h.created_at)}</td><td>${esc(h.question)}</td><td>${result}</td><td>${fmt(r.total)}</td></tr>`;
      }).join("") || `<tr><td colspan="4" class="muted">No predictions yet.</td></tr>`;
  }

  async function refresh(withSettings) {
    if (!root) return;
    try {
      const d = await api(BASE + "/");
      current = d.current;
      drawCurrent(current);
      drawHistory(d.history || []);
      if (withSettings) Hub.fillForm(root.querySelector("#pred-settings"), d.settings);
      maybeTick(current);
    } catch (e) {
      toast(e.message, true);
    }
  }

  function updateClocks() {
    document.querySelectorAll(".pred-clock[data-ends]").forEach((el) => {
      el.textContent = Hub.clock(Hub.secondsLeft(el.dataset.ends));
    });
    if (current) maybeTick(current);
  }

  // ---------- home live card ----------
  let liveState = null;
  function live(card, s) {
    liveState = s;
    if (!s) {
      card.innerHTML = "";
      return;
    }
    const active = s.status === "open" || s.status === "locked";
    card.innerHTML = `
      <div class="live-head"><span class="hub-tag blue">Prediction</span>${active ? '<span class="live-meta on"><span class="hub-dot"></span>Live</span>' : ""}</div>
      <p class="live-title">${esc(s.question)}</p>
      <p class="live-line">${statusText(s)}</p>
      ${predBars(s)}
      <p class="live-sub">${fmt(s.total)} points from ${fmt(s.bettors)} ${s.bettors === 1 ? "person" : "people"}</p>
      ${active ? `<div class="row">
        ${s.status === "open" ? '<button class="small" data-pl="lock">Lock now</button>' : ""}
        ${s.outcomes.map((o) => `<button class="small ghost" data-pl="win" data-n="${o.n}">${o.n} won</button>`).join("")}
        <button class="small ghost danger" data-pl="cancel">Cancel</button>
        <button class="small ghost" data-pl="tab">Open</button>
      </div>` : ""}`;
    if (!card.dataset.bound) {
      card.dataset.bound = "1";
      card.addEventListener("click", async (e) => {
        const b = e.target.closest("button[data-pl]");
        if (!b || !liveState) return;
        if (b.dataset.pl === "tab") return Hub.showTab("predictions");
        b.disabled = true;
        await act(b.dataset.pl, liveState, Number(b.dataset.n));
        b.disabled = false;
      });
    }
    maybeTick(s);
  }

  Hub.registerTab({
    id: "predictions",
    title: "Predictions",
    init,
    show(opts) {
      refresh(!(opts && opts.resume)); // coming back to the page keeps unsaved edits
      clearInterval(refreshTimer);
      clearInterval(clockTimer);
      refreshTimer = setInterval(() => refresh(false), 3000);
      clockTimer = setInterval(updateClocks, 1000);
    },
    hide() {
      clearInterval(refreshTimer);
      clearInterval(clockTimer);
      refreshTimer = clockTimer = null;
    },
    live,
  });
})();
