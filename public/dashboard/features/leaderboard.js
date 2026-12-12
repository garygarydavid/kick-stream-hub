// leaderboard: dashboard tab (boards, show on stream, ranks editor, weekly prizes) + Home "Live now" card.
(() => {
  const H = window.Hub;
  const BOARDS = [
    ["week", "This week"],
    ["month", "This month"],
    ["all", "All time"],
    ["messages", "Messages (week)"],
  ];
  const SHOW = [
    ["week", "This week"],
    ["month", "This month"],
    ["all", "All time"],
  ];
  const DEFAULT_TIERS = [
    { name: "Rookie", emoji: "🌱", min_points: 0 },
    { name: "Bronze", emoji: "🥉", min_points: 1000 },
    { name: "Silver", emoji: "🥈", min_points: 5000 },
    { name: "Gold", emoji: "🥇", min_points: 15000 },
    { name: "Platinum", emoji: "💠", min_points: 40000 },
    { name: "Diamond", emoji: "💎", min_points: 100000 },
    { name: "Legend", emoji: "👑", min_points: 250000 },
  ];
  const MEDALS = ["🥇", "🥈", "🥉"];

  let root;
  let board = "week";
  let state = null; // GET /state
  let refreshTimer;
  let clockTimer;
  let tickedFor = null;
  let tiersDirty = false;
  let formsFilled = false;
  // Home card cache
  let home = null;
  let homeAt = 0;
  let homeLoading = false;

  const api = (path, body) =>
    H.api(`/api/f/leaderboard/${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) });
  const boardName = (b) => (BOARDS.find(([k]) => k === b) || SHOW.find(([k]) => k === b) || [b, b])[1];

  function showingText(showing) {
    if (!showing) return `<span class="muted">Nothing from the leaderboard is on stream right now.</span>`;
    const left = H.secondsLeft(showing.until);
    return `<span class="hub-tag on-stream"><span class="hub-dot" style="background:var(--hub-green)"></span>On stream</span> <b>${H.esc(boardName(showing.board))}</b>
      · <b class="lb-clock hub-num" data-until="${H.esc(showing.until)}">${H.clock(left)}</b> left`;
  }

  function updateClocks() {
    document.querySelectorAll(".lb-clock").forEach((el) => {
      const left = H.secondsLeft(el.dataset.until);
      el.textContent = H.clock(left);
      if (left === 0 && tickedFor !== el.dataset.until) {
        tickedFor = el.dataset.until;
        H.tick().then(() => {
          homeAt = 0;
          if (root && !root.classList.contains("hidden")) loadState();
        });
      }
    });
  }

  async function showOnStream(which, seconds) {
    try {
      const body = { board: which };
      if (seconds) body.seconds = seconds;
      await api("show", body);
      H.toast(`Showing "${boardName(which)}" on stream`);
    } catch (e) {
      H.toast(e.message, true);
    }
    homeAt = 0;
    if (root && !root.classList.contains("hidden")) loadState();
  }

  async function hideFromStream() {
    try {
      await api("hide", {});
      H.toast("Leaderboard hidden from stream");
    } catch (e) {
      H.toast(e.message, true);
    }
    homeAt = 0;
    if (root && !root.classList.contains("hidden")) loadState();
  }

  // ---------- boards ----------
  async function loadBoard() {
    const box = root.querySelector("#lb-board");
    try {
      const r = await H.api(`/api/f/leaderboard/board?board=${encodeURIComponent(board)}&limit=25`);
      const isMsgs = board === "messages";
      const range = r.from ? `<p class="muted">${H.esc(r.from)} to ${H.esc(r.to)} (weeks start on Monday)</p>` : `<p class="muted">Current points balance (same as <code>!top</code>).</p>`;
      const rows = r.rows || [];
      box.innerHTML = range + (rows.length
        ? `<div class="table-wrap"><table>
            <thead><tr><th>#</th><th>Viewer</th><th>Rank</th><th>${isMsgs ? "Messages" : "Points"}</th>${r.from ? `<th>${isMsgs ? "Points" : "Messages"}</th>` : ""}</tr></thead>
            <tbody>${rows.map((x) => `<tr>
              <td class="lb-rank">${MEDALS[x.rank - 1] || x.rank}</td>
              <td><b>${H.esc(x.username)}</b></td>
              <td>${H.esc(x.emoji || "")} ${H.esc(x.tier || "")}</td>
              <td><b>${H.fmt(isMsgs ? x.messages : x.points)}</b></td>
              ${r.from ? `<td class="muted">${H.fmt(isMsgs ? x.points : x.messages)}</td>` : ""}
            </tr>`).join("")}</tbody></table></div>`
        : `<p class="muted">Nobody on this board yet.</p>`);
    } catch (e) {
      box.innerHTML = `<p class="error">${H.esc(e.message)}</p>`;
    }
  }

  // ---------- state: settings, prizes, showing ----------
  function renderState() {
    if (!state) return;
    const s = state.settings;
    root.querySelector("#lb-showing").innerHTML = showingText(state.showing);
    root.querySelector("#lb-hide").disabled = !state.showing;

    if (!formsFilled) {
      H.fillForm(root.querySelector("#lb-settings-form"), s);
      H.fillForm(root.querySelector("#lb-prize-form"), s);
      formsFilled = true;
    }
    if (!tiersDirty) tierRows(state.tiers);

    // Weekly prizes
    const lw = state.last_week || {};
    const top = lw.top || [];
    const prize = [s.prize_1, s.prize_2, s.prize_3];
    let html = `<p class="muted">Last week: ${H.esc(lw.from || "")} to ${H.esc(lw.to || "")}</p>`;
    if (lw.paid) {
      html += `<p class="ok">Paid ${H.esc(H.when(lw.paid.paid_at))}:</p><ul>` +
        (lw.paid.winners || []).map((w) => `<li>${MEDALS[w.place - 1] || w.place} <b>${H.esc(w.username)}</b> +${H.fmt(w.prize)}</li>`).join("") + `</ul>`;
    } else if (!top.length) {
      html += `<p class="muted">Nobody earned points last week.</p>`;
    } else {
      html += `<ul>` + top.map((w, i) => `<li>${MEDALS[i]} <b>${H.esc(w.username)}</b> (${H.fmt(w.points)} pts) gets <b>+${H.fmt(prize[i])}</b></li>`).join("") + `</ul>`;
    }
    root.querySelector("#lb-prize-info").innerHTML = html;
    const pay = root.querySelector("#lb-pay");
    pay.disabled = !s.prizes_enabled || Boolean(lw.paid) || !top.length;
    root.querySelector("#lb-pay-note").textContent = !s.prizes_enabled
      ? "Turn on weekly prizes and save to use this button."
      : lw.paid ? "Already paid for last week. Come back next Monday." : !top.length ? "" : "Pays once per week and posts the winners in chat.";
    updateClocks();
  }

  async function loadState() {
    try {
      state = await api("state");
      renderState();
    } catch (e) {
      console.error(e);
    }
  }

  // ---------- tiers editor ----------
  function tierRows(tiers) {
    const body = root.querySelector("#lb-tiers");
    body.innerHTML = (tiers || []).map((t) => `
      <tr class="lb-tier">
        <td><input class="inline lb-t-emoji" maxlength="16" value="${H.esc(t.emoji)}" style="width:3.5rem" /></td>
        <td><input class="inline lb-t-name" maxlength="30" value="${H.esc(t.name)}" /></td>
        <td><input class="inline lb-t-min" type="number" min="0" step="1" value="${H.esc(t.min_points)}" /></td>
        <td><button type="button" class="small ghost danger lb-t-del" title="Remove">✕</button></td>
      </tr>`).join("");
  }
  const readTiers = () =>
    [...root.querySelectorAll(".lb-tier")].map((tr) => ({
      emoji: tr.querySelector(".lb-t-emoji").value.trim(),
      name: tr.querySelector(".lb-t-name").value.trim(),
      min_points: tr.querySelector(".lb-t-min").value === "" ? "" : Number(tr.querySelector(".lb-t-min").value),
    }));

  // ---------- tab ----------
  function init(section) {
    root = section;
    section.innerHTML = `
      <div class="grid">
        <div class="card wide">
          <h2>🏆 Leaderboards</h2>
          <div class="row lb-switch" id="lb-switch">
            ${BOARDS.map(([k, t]) => `<button type="button" class="small ${k === board ? "" : "ghost"}" data-board="${k}">${t}</button>`).join("")}
          </div>
          <div id="lb-board"><p class="muted">Loading...</p></div>
          <div class="row">
            <button type="button" id="lb-show-current">Show this board on stream</button>
          </div>
          <p class="muted">Weekly and monthly boards count points from chatting and bonuses (not gambling). Chat can type <code>!rank</code> and <code>!lb</code>.</p>
        </div>

        <div class="card">
          <h2>📺 Show on stream</h2>
          <p id="lb-showing"></p>
          <div class="row">
            ${SHOW.map(([k, t]) => `<button type="button" class="small" data-show="${k}">${t}</button>`).join("")}
          </div>
          <div class="row"><button type="button" class="small ghost" id="lb-hide">Hide now</button></div>
          <form id="lb-settings-form" autocomplete="off">
            <label>Show for (seconds)<input name="show_seconds" type="number" min="5" max="300" /></label>
            <label>Show automatically every (minutes, 0 = off)
              <input name="auto_show_minutes" type="number" min="0" max="240" />
            </label>
            <label>Board to show automatically
              <select name="auto_show_board">${BOARDS.map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select>
            </label>
            <p class="muted">Auto-show only runs while you're live.</p>
            <label class="check"><input type="checkbox" name="announce_rankups" /> Announce rank-ups in chat and on stream</label>
            <div class="row"><button type="submit">Save</button></div>
          </form>
        </div>

        <div class="card">
          <h2>🎁 Weekly prizes</h2>
          <form id="lb-prize-form" autocomplete="off">
            <label class="check"><input type="checkbox" name="prizes_enabled" /> Give prizes to last week's top 3</label>
            <div class="row lb-prizes">
              <label class="field-grow">🥇 1st<input name="prize_1" type="number" min="0" max="10000000" /></label>
              <label class="field-grow">🥈 2nd<input name="prize_2" type="number" min="0" max="10000000" /></label>
              <label class="field-grow">🥉 3rd<input name="prize_3" type="number" min="0" max="10000000" /></label>
            </div>
            <div class="row"><button type="submit" class="ghost">Save prizes</button></div>
          </form>
          <div id="lb-prize-info"></div>
          <div class="row"><button type="button" id="lb-pay">Pay weekly prizes</button></div>
          <p class="muted" id="lb-pay-note"></p>
        </div>

        <div class="card wide">
          <h2>⭐ Ranks</h2>
          <p class="muted">Viewers rank up from the total points they ever earned. The first rank must start at 0.</p>
          <div class="table-wrap"><table>
            <thead><tr><th>Emoji</th><th>Name</th><th>Points needed</th><th></th></tr></thead>
            <tbody id="lb-tiers"></tbody>
          </table></div>
          <div class="row">
            <button type="button" class="small ghost" id="lb-t-add">+ Add rank</button>
            <button type="button" class="small ghost" id="lb-t-defaults">Use default ranks</button>
            <button type="button" id="lb-t-save">Save ranks</button>
          </div>
          <p class="muted">Saving doesn't announce anything: everyone just keeps the rank their points give them.</p>
        </div>
      </div>
      <style>
        .lb-rank { font-size: 1.15rem; width: 2.5rem; font-weight: 800; }
        .lb-switch { gap: .35rem; }
        .lb-prizes .field-grow { flex-basis: 90px; }
        #lb-showing { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem; }
        #lb-prize-info ul, .lb-live-list { list-style: none; padding: 0; }
        #lb-prize-info li { padding: .3rem 0; }
      </style>`;

    section.querySelector("#lb-switch").addEventListener("click", (e) => {
      const b = e.target.dataset.board;
      if (!b) return;
      board = b;
      section.querySelectorAll("#lb-switch button").forEach((x) => x.classList.toggle("ghost", x.dataset.board !== b));
      loadBoard();
    });
    section.querySelector("#lb-show-current").addEventListener("click", () => showOnStream(board));
    section.addEventListener("click", (e) => {
      const which = e.target.dataset.show;
      if (which) showOnStream(which);
    });
    section.querySelector("#lb-hide").addEventListener("click", hideFromStream);

    const saveForm = (form, okMsg) => async (e) => {
      e.preventDefault();
      try {
        const r = await H.api("/api/f/leaderboard/settings", { method: "PUT", body: JSON.stringify(H.readForm(form)) });
        if (state) state.settings = r.settings;
        H.fillForm(form, r.settings);
        H.toast(okMsg);
        loadState();
      } catch (err) {
        H.toast(err.message, true);
      }
    };
    const sf = section.querySelector("#lb-settings-form");
    sf.addEventListener("submit", saveForm(sf, "Saved"));
    const pf = section.querySelector("#lb-prize-form");
    pf.addEventListener("submit", saveForm(pf, "Prize settings saved"));

    section.querySelector("#lb-pay").addEventListener("click", async () => {
      if (!confirm("Pay last week's top 3 now? This can only be done once per week.")) return;
      try {
        const r = await api("pay-prizes", {});
        const paid = (r.winners || []).filter((w) => w.prize > 0);
        H.toast(paid.length ? `Paid ${paid.map((w) => w.username).join(", ")}. Announced in chat.` : "Done. Announced in chat.");
      } catch (err) {
        H.toast(err.message, true);
      }
      loadState();
    });

    // Ranks editor
    const tiersBox = section.querySelector("#lb-tiers");
    tiersBox.addEventListener("input", () => (tiersDirty = true));
    tiersBox.addEventListener("click", (e) => {
      if (!e.target.closest(".lb-t-del")) return;
      tiersDirty = true;
      e.target.closest(".lb-tier").remove();
    });
    section.querySelector("#lb-t-add").addEventListener("click", () => {
      const tiers = readTiers();
      if (tiers.length >= 20) return H.toast("20 ranks at most", true);
      const top = tiers.reduce((m, t) => Math.max(m, Number(t.min_points) || 0), 0);
      tiers.push({ emoji: "⭐", name: "", min_points: top ? top * 2 : 1000 });
      tiersDirty = true;
      tierRows(tiers);
      const names = tiersBox.querySelectorAll(".lb-t-name");
      names[names.length - 1].focus();
    });
    section.querySelector("#lb-t-defaults").addEventListener("click", () => {
      tiersDirty = true;
      tierRows(DEFAULT_TIERS);
      H.toast("Default ranks filled in. Press Save ranks to use them.");
    });
    section.querySelector("#lb-t-save").addEventListener("click", async () => {
      try {
        const r = await H.api("/api/f/leaderboard/tiers", { method: "PUT", body: JSON.stringify({ tiers: readTiers() }) });
        tiersDirty = false;
        tierRows(r.tiers);
        H.toast("Ranks saved");
        loadBoard();
      } catch (err) {
        H.toast(err.message, true);
      }
    });
  }

  function show() {
    loadState();
    loadBoard();
    clearInterval(refreshTimer);
    clearInterval(clockTimer);
    refreshTimer = setInterval(() => {
      loadState();
      loadBoard();
    }, 10000);
    clockTimer = setInterval(updateClocks, 1000);
  }

  function hide() {
    clearInterval(refreshTimer);
    clearInterval(clockTimer);
  }

  // ---------- Home "Live now" card ----------
  // Always shown (top 3 this week); state = overlay state (what's on stream right now, or null).
  function drawLive(card, st) {
    if (!home) {
      card.innerHTML = "";
      return;
    }
    const top = home.top || [];
    const onStream = st && st.board && H.secondsLeft(st.board.until) > 0 ? { board: st.board.board, until: st.board.until } : home.showing;
    card.innerHTML = `
      <div class="live-head"><span class="hub-tag gold">🏆 Top this week</span></div>
      ${top.length
        ? `<ol class="lb-live-list">${top.map((r, i) => `<li><span class="medal">${MEDALS[i] || i + 1}</span><b>${H.esc(r.username)}</b> ${H.esc(r.emoji || "")} <span class="muted">${H.fmt(r.points)} pts</span></li>`).join("")}</ol>`
        : `<p class="live-sub">Nobody yet this week.</p>`}
      <p class="live-line lb-live-showing">${showingText(onStream)}</p>
      <div class="row">
        <button class="small" data-lb-live="show">Show on stream</button>
        ${onStream ? `<button class="small ghost" data-lb-live="hide">Hide</button>` : ""}
        <button class="small ghost" data-lb-live="tab">Open</button>
      </div>`;
    if (!card._lbBound) {
      card._lbBound = true;
      card.addEventListener("click", (e) => {
        const what = e.target.dataset.lbLive;
        if (what === "show") showOnStream("week").then(() => refreshHome(card, null, true));
        if (what === "hide") hideFromStream().then(() => refreshHome(card, null, true));
        if (what === "tab") H.showTab("leaderboard");
      });
    }
    updateClocks();
  }

  async function refreshHome(card, st, force) {
    if (homeLoading) return;
    homeLoading = true;
    try {
      home = await api("home");
      homeAt = Date.now();
    } catch (e) {
      console.error(e);
    } finally {
      homeLoading = false;
    }
    drawLive(card, force ? null : st);
    card.classList.toggle("hidden", !card.innerHTML.trim());
  }

  function live(card, st) {
    if (!home || Date.now() - homeAt > 20000) {
      if (home) drawLive(card, st);
      refreshHome(card, st);
      return;
    }
    drawLive(card, st);
  }

  H.registerTab({ id: "leaderboard", title: "Leaderboard", init, show, hide, live });
})();
