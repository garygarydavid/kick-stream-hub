// giveaways: dashboard tab + Home "Live now" card. Uses window.Hub (see app.js registerTab).
(() => {
  const H = window.Hub;
  const TIMERS = [
    [0, "No timer (I close it myself)"], [30, "30 seconds"], [60, "1 minute"], [120, "2 minutes"], [180, "3 minutes"],
    [300, "5 minutes"], [600, "10 minutes"], [900, "15 minutes"], [1800, "30 minutes"], [3600, "1 hour"],
  ];
  const STATUS = {
    open: ["Taking entries", "playing"],
    closed: ["Entries closed, ready to draw", ""],
    drawing: ["Winners picked", ""],
    ended: ["Finished", ""],
    cancelled: ["Cancelled (refunded)", "failed"],
  };
  const WIN = {
    pending: ["Waiting to claim", ""],
    claimed: ["Claimed", "playing"],
    won: ["Won", "playing"],
    no_show: ["Didn't claim", "failed"],
    rerolled: ["Rerolled", ""],
    void: ["Cancelled", ""],
  };

  let root;
  let refreshTimer;
  let clockTimer;
  let searchTimer;
  let current = null;
  let history = [];
  let viewId = null; // giveaway whose entries are shown (null = the running one)
  const ticked = {};

  const $ = (s) => root.querySelector(s);
  const plural = (n, one, many) => `${H.fmt(n)} ${Number(n) === 1 ? one : many}`;
  const post = (path, body = {}) => H.api(`/api/f/giveaways/${path}`, { method: "POST", body: JSON.stringify(body) });

  function pill(map, status) {
    const [text, cls] = map[status] || [status, ""];
    return `<span class="pill ${cls}">${H.esc(text)}</span>`;
  }

  /** Small countdown span; updated every second by updateClocks(). */
  function clockSpan(iso, kind, id) {
    return iso ? `<span class="gw-clock" data-ends="${H.esc(iso)}" data-key="${kind}-${id}"></span>` : "";
  }

  function updateClocks(scope) {
    (scope || document).querySelectorAll(".gw-clock").forEach((el) => {
      const left = H.secondsLeft(el.dataset.ends);
      el.textContent = left > 0 ? H.clock(left) : "0:00";
      if (left <= 0 && !ticked[el.dataset.key]) {
        ticked[el.dataset.key] = true;
        H.tick().then(() => setTimeout(refresh, 800));
      }
    });
  }

  function freeSlots(g) {
    return Math.max(0, Number(g.num_winners) - (g.winners || []).length);
  }

  /** The action buttons for a giveaway (used on the tab and the Home card). */
  function buttons(g, compact) {
    const b = [];
    const small = compact ? "small " : "";
    const noShows = (g.winners || []).some((w) => w.status === "no_show");
    if (g.status === "open") b.push(`<button class="${small}" data-gw="close">Close entries</button>`);
    if (["open", "closed"].includes(g.status) || (g.status === "drawing" && freeSlots(g) > 0)) {
      const label = g.status === "drawing" ? "Draw more" : Number(g.num_winners) > 1 ? `Draw ${g.num_winners} winners` : "Draw winner";
      b.push(`<button class="${small}${g.status === "open" ? "ghost" : ""}" data-gw="draw">${label}</button>`);
    }
    if (noShows) b.push(`<button class="${small}" data-gw="reroll">Reroll no-shows</button>`);
    if (!compact) {
      if (g.status === "drawing") b.push(`<button class="${small}ghost" data-gw="end">Finish giveaway</button>`);
      if (["open", "closed", "drawing"].includes(g.status)) {
        b.push(`<button class="${small}ghost danger" data-gw="cancel">Cancel${Number(g.entry_cost) > 0 ? " &amp; refund" : ""}</button>`);
      }
    } else {
      b.push(`<button class="small ghost" data-gw="tab">Open Giveaways</button>`);
    }
    return `<div class="row">${b.join("")}</div>`;
  }

  function winnersList(g, withReroll) {
    const ws = g.winners || [];
    if (!ws.length) return "";
    return `<div class="gw-winners">${ws.map((w) => `<div class="gw-winner">
        <b class="gw-w-name">🏆 ${H.esc(w.username)}</b>
        <span class="gw-w-status">${pill(WIN, w.status)} ${w.status === "pending" ? clockSpan(w.claim_ends_at, "claim", w.id) : ""}</span>
        ${withReroll && (w.status === "pending" || w.status === "no_show") ? `<button class="small ghost" data-gw="reroll-one" data-id="${w.id}">Reroll</button>` : ""}
      </div>`).join("")}</div>`;
  }

  async function action(what, extra = {}) {
    const g = current;
    try {
      if (what === "tab") return H.showTab("giveaways");
      if (what === "cancel") {
        const msg = Number(g?.entry_cost) > 0
          ? "Cancel this giveaway? Everyone who paid to enter gets their points back."
          : "Cancel this giveaway?";
        if (!confirm(msg)) return;
      }
      if (what === "reroll-one" && !confirm("Pick someone else instead of this winner?")) return;
      const body = g ? { id: g.id } : {};
      if (what === "close") { await post("close", body); H.toast("Entries closed"); }
      if (what === "draw") {
        const r = await post("draw", body);
        H.toast(r.winners?.length ? `Winner: ${r.winners.map((w) => w.username).join(", ")}` : "Done");
      }
      if (what === "reroll") {
        const r = await post("reroll", body);
        H.toast(r.winners?.length ? `New winner: ${r.winners.map((w) => w.username).join(", ")}` : "Nobody left to pick");
      }
      if (what === "reroll-one") {
        const r = await post("reroll", { ...body, winner_id: Number(extra.id) });
        H.toast(r.winners?.length ? `New winner: ${r.winners.map((w) => w.username).join(", ")}` : "Nobody left to pick");
      }
      if (what === "end") { await post("end", body); H.toast("Giveaway finished"); }
      if (what === "cancel") {
        const r = await post("cancel", body);
        H.toast(r.refunded ? `Cancelled. Refunded ${plural(r.refunded, "entry", "entries")} (${H.fmt(r.points)} points).` : "Cancelled");
      }
    } catch (err) {
      H.toast(err.message, true);
    }
    refresh();
  }

  function onClick(e) {
    const btn = e.target.closest("[data-gw]");
    if (!btn) return;
    btn.disabled = true;
    action(btn.dataset.gw, { id: btn.dataset.id }).finally(() => (btn.disabled = false));
  }

  // ---------- tab ----------
  function renderCurrent() {
    const g = current;
    $("#gw-create").classList.toggle("hidden", Boolean(g));
    if (!g) {
      $("#gw-current").innerHTML = `<div class="empty"><span class="empty-icon">🎁</span><p>No giveaway running.</p><p class="muted">Start one with the form. Chat enters with <code>!join</code>.</p></div>`;
      return;
    }
    const facts = [
      `<b>${plural(g.entries, "entry", "entries")}</b>`,
      Number(g.entry_cost) > 0 ? `${H.fmt(g.entry_cost)} points to enter` : "Free to enter",
      g.subs_only ? "Subscribers only" : "",
      Number(g.num_winners) > 1 ? `${g.num_winners} winners` : "",
      Number(g.claim_seconds) > 0 ? `${g.claim_seconds}s to claim` : "No claim needed",
    ].filter(Boolean);
    $("#gw-current").innerHTML = `
      <p class="gw-prize">🎁 ${H.esc(g.prize)}${Number(g.prize_points) > 0 ? ` <span class="gw-bonus">+${H.fmt(g.prize_points)} points</span>` : ""}</p>
      <p>${pill(STATUS, g.status)} ${g.status === "open" && g.ends_at ? `closes in ${clockSpan(g.ends_at, "close", g.id)}` : ""}</p>
      <p class="muted">${facts.join(" &middot; ")}</p>
      ${g.status === "open" ? `<p class="muted">Viewers type <code>!join</code> in chat to enter.</p>` : ""}
      ${winnersList(g, ["drawing", "ended"].includes(g.status))}
      ${buttons(g, false)}`;
    updateClocks(root);
  }

  function renderHistory() {
    $("#gw-history").innerHTML =
      history.map((h) => `<tr>
        <td>${H.when(h.created_at)}</td>
        <td>${H.esc(h.prize)}</td>
        <td>${H.fmt(h.entries)}</td>
        <td>${h.winners.length ? h.winners.map((w) => `${H.esc(w.username)} ${pill(WIN, w.status)}`).join("<br>") : '<span class="muted">none</span>'}</td>
        <td>${pill(STATUS, h.status)}</td>
        <td><button class="small ghost" data-view="${h.id}">Entries</button></td>
      </tr>`).join("") || `<tr><td colspan="6" class="muted">No giveaways yet.</td></tr>`;
  }

  async function loadEntries() {
    const id = viewId || current?.id;
    const title = $("#gw-entries-title");
    if (!id) {
      title.textContent = "Entries";
      $("#gw-entries").innerHTML = `<tr><td colspan="3" class="muted">No giveaway running.</td></tr>`;
      $("#gw-entries-count").textContent = "";
      return;
    }
    const q = new URLSearchParams({ id, search: $("#gw-search").value.trim() });
    const { entries, total } = await H.api(`/api/f/giveaways/entries?${q}`);
    const past = viewId && viewId !== current?.id ? history.find((h) => h.id === viewId) : null;
    title.textContent = past ? `Entries: ${past.prize}` : "Entries";
    $("#gw-back").classList.toggle("hidden", !past);
    $("#gw-entries-count").textContent = `${plural(total, "match", "matches")}${total > entries.length ? ` (showing newest ${entries.length})` : ""}`;
    $("#gw-entries").innerHTML =
      entries.map((e) => `<tr><td>${H.esc(e.username)}</td>
        <td>${Number(e.cost) > 0 ? `${H.fmt(e.cost)}${e.refunded ? ' <span class="muted">(refunded)</span>' : ""}` : '<span class="muted">free</span>'}</td>
        <td>${H.when(e.created_at)}</td></tr>`).join("") ||
      `<tr><td colspan="3" class="muted">${$("#gw-search").value.trim() ? "Nobody matches that name." : "No entries yet."}</td></tr>`;
  }

  async function refresh() {
    if (!root || root.classList.contains("hidden")) return;
    try {
      const r = await H.api("/api/f/giveaways/state");
      current = r.current;
      history = r.history || [];
      renderCurrent();
      renderHistory();
      await loadEntries();
    } catch (err) {
      console.error(err);
    }
  }

  function init(section) {
    root = section;
    section.innerHTML = `
      <div class="grid">
        <div class="card gw-current-card">
          <div class="live-head"><span class="hub-tag gold">Giveaway</span><span class="live-meta">Current</span></div>
          <div id="gw-current"><p class="muted">Loading...</p></div>
        </div>
        <form class="card" id="gw-create">
          <h2>🎁 Start a giveaway</h2>
          <label>Prize <input name="prize" required maxlength="200" placeholder="e.g. Steam gift card" /></label>
          <label>Bonus points for each winner <input name="prize_points" type="number" min="0" step="1" value="0" /></label>
          <label>Points to enter <input name="entry_cost" type="number" min="0" step="1" value="0" /></label>
          <label>Entry timer <select name="duration_seconds">${TIMERS.map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</select></label>
          <label>Number of winners <input name="num_winners" type="number" min="1" max="10" step="1" value="1" /></label>
          <label>Seconds a winner has to type in chat to claim (0 = no claim needed)
            <input name="claim_seconds" type="number" min="0" max="3600" step="1" value="60" /></label>
          <label class="check"><input name="subs_only" type="checkbox" /> Subscribers only</label>
          <div class="row"><button type="submit">Start giveaway</button></div>
          <p class="muted hint">The bot announces it in chat and it shows on your OBS overlay.</p>
        </form>
        <div class="card wide">
          <h2 id="gw-entries-title">Entries</h2>
          <div class="row"><input id="gw-search" type="search" placeholder="Search a name" aria-label="Search entries" autocomplete="off" autocapitalize="off" spellcheck="false" style="max-width:340px" />
            <span id="gw-entries-count" class="muted"></span>
            <button class="small ghost hidden" id="gw-back">Back to current</button></div>
          <div class="table-wrap"><table><thead><tr><th>Viewer</th><th>Paid</th><th>Joined</th></tr></thead><tbody id="gw-entries"></tbody></table></div>
        </div>
        <div class="card wide">
          <h2>Past giveaways</h2>
          <div class="table-wrap"><table><thead><tr><th>Started</th><th>Prize</th><th>Entries</th><th>Winners</th><th>Result</th><th></th></tr></thead>
            <tbody id="gw-history"></tbody></table></div>
        </div>
      </div>
      <style>
        .gw-prize { font-size: 1.35rem; font-weight: 900; margin: .25rem 0 .5rem; overflow-wrap: anywhere; }
        .gw-bonus { display: inline-block; font-size: .95rem; font-weight: 800; color: var(--hub-gold); }
        .gw-winners { margin: .75rem 0; border-top: 1px solid var(--line-soft); }
        .gw-winner { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem .75rem; padding: .6rem 0; border-bottom: 1px solid var(--line-soft); }
        .gw-w-name { flex: 1 1 160px; min-width: 0; overflow-wrap: anywhere; }
        .gw-w-status { display: inline-flex; align-items: center; gap: .5rem; white-space: nowrap; }
        .gw-current-card:has(+ #gw-create.hidden) { grid-column: 1 / -1; }
        .gw-clock { font-weight: 800; font-variant-numeric: tabular-nums; color: var(--text); }
        .gw-live-winners { display: flex; flex-wrap: wrap; gap: .35rem .75rem; margin: .5rem 0; }
        .gw-live-winners span { display: inline-flex; gap: .4rem; align-items: center; min-width: 0; overflow-wrap: anywhere; }
      </style>`;
    section.addEventListener("click", (e) => {
      const view = e.target.closest("[data-view]");
      if (view) {
        viewId = Number(view.dataset.view);
        $("#gw-search").value = "";
        loadEntries().catch((err) => H.toast(err.message, true));
        $("#gw-entries-title").scrollIntoView({ behavior: "smooth" });
        return;
      }
      if (e.target.id === "gw-back") {
        viewId = null;
        loadEntries().catch((err) => H.toast(err.message, true));
        return;
      }
      onClick(e);
    });
    $("#gw-search").addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => loadEntries().catch((err) => H.toast(err.message, true)), 300);
    });
    $("#gw-create").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        await H.api("/api/f/giveaways/create", { method: "POST", body: JSON.stringify(H.readForm(e.target)) });
        e.target.querySelector("[name=prize]").value = "";
        viewId = null;
        H.toast("Giveaway started!");
      } catch (err) {
        H.toast(err.message, true);
      }
      btn.disabled = false;
      refresh();
    });
  }

  // ---------- Home "Live now" card ----------
  function live(card, g) {
    if (!g || !["open", "closed", "drawing"].includes(g.status)) {
      card.innerHTML = "";
      return;
    }
    current = current && current.id === g.id ? { ...current, ...g } : g;
    const left = g.status === "open" && g.ends_at ? H.secondsLeft(g.ends_at) : null;
    if (left === 0 && !ticked[`close-${g.id}`]) {
      ticked[`close-${g.id}`] = true;
      H.tick();
    }
    const ws = (g.winners || []).map((w) => `<span>🏆 <b>${H.esc(w.username)}</b> ${pill(WIN, w.status)}</span>`).join("");
    card.innerHTML = `
      <div class="live-head"><span class="hub-tag gold">Giveaway</span>${left !== null ? `<span class="live-meta on"><span class="hub-dot"></span>closes in <b class="hub-num">${H.clock(left)}</b></span>` : ""}</div>
      <p class="live-title">🎁 ${H.esc(g.prize)}</p>
      <p class="live-line">${pill(STATUS, g.status)} &middot; <b class="hub-num">${H.fmt(g.entries)}</b> ${Number(g.entries) === 1 ? "entry" : "entries"}${Number(g.num_winners) > 1 ? ` &middot; ${g.num_winners} winners` : ""}</p>
      ${ws ? `<div class="gw-live-winners">${ws}</div>` : ""}
      ${buttons(g, true)}`;
    if (!card.dataset.gwBound) {
      card.dataset.gwBound = "1";
      card.addEventListener("click", onClick);
    }
  }

  H.registerTab({
    id: "giveaways",
    title: "Giveaways",
    init,
    show(opts) {
      if (!(opts && opts.resume)) viewId = null;
      refresh();
      clearInterval(refreshTimer);
      clearInterval(clockTimer);
      refreshTimer = setInterval(refresh, 3000);
      clockTimer = setInterval(() => root && updateClocks(root), 1000);
    },
    hide() {
      clearInterval(refreshTimer);
      clearInterval(clockTimer);
      clearTimeout(searchTimer);
    },
    live,
  });
})();
