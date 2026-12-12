// games: dashboard tab + Home "Live now" card. Uses window.Hub (see app.js registerTab).
(() => {
  const H = window.Hub;
  const API = "/api/f/games";
  let root;
  let refreshTimer;
  let clockTimer;
  let liveClock;
  let data = null;
  let tickedFor = null;
  let settingsFilled = false;
  let revealed = null; // round whose answer you tapped to see (hidden by default: the dashboard may be on stream)

  const post = (path, body) => H.api(`${API}/${path}`, { method: "POST", body: JSON.stringify(body || {}) });
  const KIND = { trivia: "Trivia", word: "Word race", gamble: "Gamble", duel: "Duel", give: "Give" };
  const roundName = (r) => (r.kind === "trivia" ? "Trivia" : r.mode === "scramble" ? "Scramble" : "Word race");

  function clockHtml(r) {
    return `<b class="games-clock" data-ends="${H.esc(r.ends_at)}">${H.clock(H.secondsLeft(r.ends_at))}</b>`;
  }

  function updateClocks(scope) {
    scope.querySelectorAll(".games-clock").forEach((el) => {
      const left = H.secondsLeft(el.dataset.ends);
      el.textContent = H.clock(left);
      if (left === 0 && tickedFor !== el.dataset.ends) {
        tickedFor = el.dataset.ends;
        H.tick().then(() => setTimeout(load, 800));
      }
    });
  }

  // ---------- tab ----------
  function init(section) {
    root = section;
    section.innerHTML = `
      <h2 class="section-title"><span class="hub-dot"></span> Right now</h2>
      <div class="grid">
        <div class="card" id="games-live"></div>
        <div class="card" id="games-stats"></div>
      </div>

      <h2 class="section-title gap-top">Start a round</h2>
      <div class="grid">
        <div class="card">
          <h2>🧠 Trivia</h2>
          <p class="muted">First person in chat to type the right answer wins the prize.</p>
          <div class="row">
            <label class="field-grow">Prize (points)<input type="number" min="0" id="games-t-reward" /></label>
            <label class="field-grow">Seconds<input type="number" min="5" max="600" id="games-t-seconds" /></label>
          </div>
          <div class="row"><button id="games-t-random">🎲 Start a random question</button></div>
          <details>
            <summary>Ask my own question</summary>
            <label>Question<input id="games-t-question" maxlength="200" placeholder="What is the name of my dog?" /></label>
            <label>Accepted answers (separate with commas)<input id="games-t-answers" placeholder="Rex, Rexy" /></label>
            <div class="row"><button id="games-t-custom">Start my question</button></div>
          </details>
        </div>
        <div class="card">
          <h2>⚡ Word race</h2>
          <p class="muted">First person to type the word exactly wins. Leave the word empty for a random one.</p>
          <label>Word or phrase<input id="games-w-word" maxlength="40" placeholder="(random)" /></label>
          <div class="row">
            <label class="check"><input type="radio" name="games-w-mode" value="show" checked /> Show it</label>
            <label class="check"><input type="radio" name="games-w-mode" value="scramble" /> Scramble it</label>
          </div>
          <div class="row">
            <label class="field-grow">Prize (points)<input type="number" min="0" id="games-w-reward" /></label>
            <label class="field-grow">Seconds<input type="number" min="5" max="600" id="games-w-seconds" /></label>
          </div>
          <div class="row"><button id="games-w-start">Start word race</button></div>
        </div>
      </div>

      <h2 class="section-title gap-top">Settings</h2>
      <form class="card" id="games-settings">
        <div class="grid tight-grid games-settings-grid">
          <div>
            <h2>🎰 !gamble</h2>
            <label class="check"><input type="checkbox" name="gamble_enabled" /> Gambling is on</label>
            <label>Chance to win (%)<input type="number" name="gamble_win_chance" min="1" max="99" /></label>
            <label>Smallest bet<input type="number" name="gamble_min_bet" min="1" /></label>
            <label>Biggest bet (0 = no limit)<input type="number" name="gamble_max_bet" min="0" /></label>
            <label>Seconds between gambles (per viewer)<input type="number" name="gamble_cooldown_seconds" min="0" /></label>
            <label>Show "big win" on stream from (points, 0 = never)<input type="number" name="gamble_big_win" min="0" /></label>
          </div>
          <div>
            <h2>⚔️ !duel</h2>
            <label class="check"><input type="checkbox" name="duel_enabled" /> Duels are on</label>
            <label>Smallest duel<input type="number" name="duel_min_bet" min="1" /></label>
            <label>Biggest duel (0 = no limit)<input type="number" name="duel_max_bet" min="0" /></label>
            <label>Seconds to !accept<input type="number" name="duel_seconds" min="10" max="600" /></label>
            <h2 style="margin-top:1.5rem">🎁 !give</h2>
            <label class="check"><input type="checkbox" name="give_enabled" /> Giving points is on</label>
            <label>Smallest gift<input type="number" name="give_min" min="1" /></label>
            <label>Seconds between gifts (per viewer)<input type="number" name="give_cooldown_seconds" min="0" /></label>
          </div>
          <div>
            <h2>⏱️ Rounds (defaults)</h2>
            <label>Trivia prize<input type="number" name="trivia_reward" min="0" /></label>
            <label>Trivia seconds<input type="number" name="trivia_seconds" min="5" max="600" /></label>
            <label>Word race prize<input type="number" name="word_reward" min="0" /></label>
            <label>Word race seconds<input type="number" name="word_seconds" min="5" max="600" /></label>
          </div>
        </div>
        <div class="row"><button type="submit">Save game settings</button></div>
        <p class="muted hint">Chat commands: <code>!gamble &lt;amount|half|all&gt;</code> (or <code>!roll</code>), <code>!duel @name &lt;amount&gt;</code>, <code>!accept</code>, <code>!decline</code>, <code>!give @name &lt;amount&gt;</code></p>
      </form>

      <h2 class="section-title gap-top">Recent games</h2>
      <div class="card wide">
        <div class="table-wrap"><table style="margin-top:0"><thead><tr><th>When</th><th>Game</th><th>What happened</th><th>Points</th></tr></thead>
        <tbody id="games-log"></tbody></table></div>
      </div>
      <style>
        .gap-top { margin-top: 2rem !important; }
        .games-settings-grid { align-items: start; gap: 0 2rem; }
        .games-settings-grid h2 { margin-top: .5rem; }
        .games-clock { font-variant-numeric: tabular-nums; color: var(--text); }
        .games-prompt { font-size: 1.3rem; font-weight: 800; line-height: 1.3; margin: .25rem 0 .6rem; overflow-wrap: anywhere; }
        .games-answer { display: inline-block; padding: .1rem .6rem; border-radius: 8px; background: rgba(83,252,24,.12); color: var(--hub-green); font-weight: 800; }
        .games-event { display: flex; gap: .5rem; align-items: baseline; font-size: .88rem; color: var(--muted); margin: .4rem 0 0; overflow-wrap: anywhere; }
        .games-event b { color: var(--text); }
      </style>`;

    const $ = (s) => section.querySelector(s);
    $("#games-t-random").addEventListener("click", () =>
      start("trivia", { mode: "random", reward: $("#games-t-reward").value, seconds: $("#games-t-seconds").value }),
    );
    $("#games-t-custom").addEventListener("click", async () => {
      const ok = await start("trivia", {
        mode: "custom",
        question: $("#games-t-question").value,
        answers: $("#games-t-answers").value,
        reward: $("#games-t-reward").value,
        seconds: $("#games-t-seconds").value,
      });
      if (ok) {
        $("#games-t-question").value = "";
        $("#games-t-answers").value = "";
      }
    });
    $("#games-w-start").addEventListener("click", async () => {
      const mode = section.querySelector('input[name="games-w-mode"]:checked').value;
      const ok = await start("word", {
        word: $("#games-w-word").value,
        scramble: mode === "scramble",
        reward: $("#games-w-reward").value,
        seconds: $("#games-w-seconds").value,
      });
      if (ok) $("#games-w-word").value = "";
    });
    $("#games-settings").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const r = await H.api(`${API}/settings`, { method: "PUT", body: JSON.stringify(H.readForm(e.target)) });
        H.fillForm(e.target, r.settings);
        fillRoundDefaults(r.settings);
        H.toast("Game settings saved");
      } catch (err) {
        H.toast(err.message, true);
      }
    });
    $("#games-live").addEventListener("click", (e) => {
      const what = e.target.dataset.games;
      if (what === "end") endRound();
      if (what === "reveal" || what === "hide-answer") {
        revealed = what === "reveal" && data && data.round ? data.round.id : null;
        $("#games-live").innerHTML = roundCard(data && data.round);
        updateClocks($("#games-live"));
      }
    });
  }

  function fillRoundDefaults(s) {
    const $ = (q) => root.querySelector(q);
    $("#games-t-reward").value = s.trivia_reward;
    $("#games-t-seconds").value = s.trivia_seconds;
    $("#games-w-reward").value = s.word_reward;
    $("#games-w-seconds").value = s.word_seconds;
  }

  async function start(kind, body) {
    try {
      const r = await post(kind, body);
      const rd = r.round;
      H.toast(`${roundName(rd)} started! Tap "Show answer" on the Games tab to see the answer.`);
      await load();
      return true;
    } catch (err) {
      H.toast(err.message, true);
      return false;
    }
  }

  async function endRound() {
    if (!confirm("End this round now? Nobody wins and the answer is shown.")) return;
    try {
      await post("end");
      H.toast("Round ended");
      load();
    } catch (err) {
      H.toast(err.message, true);
    }
  }

  function roundCard(r) {
    if (!r) return `<h2>Live round</h2><div class="empty"><span class="empty-icon">🎮</span><p>No round yet.</p><p class="muted">Start trivia or a word race below.</p></div>`;
    const prize = Number(r.reward) > 0 ? `${H.fmt(r.reward)} points` : "no prize";
    if (r.status === "open") {
      return `<div class="live-head"><span class="hub-tag mint">${roundName(r)}</span><span class="live-meta on"><span class="hub-dot"></span>${clockHtml(r)} left</span></div>
        <p class="games-prompt">${H.esc(r.prompt)}</p>
        ${revealed === r.id
          ? `<p>Answer: <span class="games-answer">${H.esc(r.answer)}</span>${(r.answers || []).length > 1 ? ` <span class="muted">(also: ${H.esc(r.answers.slice(1).join(", "))})</span>` : ""}
              <button class="small ghost" data-games="hide-answer">Hide</button></p>`
          : `<p><button class="small ghost" data-games="reveal">👁 Show answer</button> <span class="muted">(hidden in case this screen is on stream)</span></p>`}
        <p class="muted">Prize: <b style="color:var(--hub-gold)">${prize}</b></p>
        <div class="row"><button class="small ghost danger" data-games="end">End round</button></div>`;
    }
    const result =
      r.status === "won"
        ? `<span class="ok">${H.esc(r.winner_name)} won ${prize}</span>`
        : `<span class="muted">${r.status === "timeout" ? "Time ran out" : "You ended it"}, nobody won</span>`;
    return `<div class="live-head"><span class="hub-tag ghost">Last round · ${roundName(r)}</span></div>
      <p class="games-prompt" style="font-size:1.1rem">${H.esc(r.prompt)}</p>
      <p>Answer: <b>${H.esc(r.answer)}</b></p>
      <p>${result} · ${H.when(r.ended_at)}</p>`;
  }

  function statsCard(s, duels) {
    const net = Number(s.gamble_won) - Number(s.gamble_lost);
    const waiting = duels.length
      ? `<p class="muted">Waiting duels: ${duels.map((d) => `${H.esc(d.challenger_name)} vs ${H.esc(d.target_name)} (${H.fmt(d.amount)})`).join(", ")}</p>`
      : "";
    return `<h2>📈 Today</h2>
      <div class="stats">
        <div><span class="big pos">+${H.fmt(s.gamble_won)}</span><span class="muted">won gambling</span></div>
        <div><span class="big neg">-${H.fmt(s.gamble_lost)}</span><span class="muted">lost gambling</span></div>
      </div>
      <p class="muted">${H.fmt(s.gamble_count)} gambles (chat is ${net >= 0 ? "up" : "down"} ${H.fmt(Math.abs(net))}) ·
        ${H.fmt(s.duels)} duels · ${H.fmt(s.gives)} gifts (${H.fmt(s.give_points)} pts) · ${H.fmt(s.rounds)} rounds</p>
      ${waiting}`;
  }

  function logRow(e) {
    let what;
    let pts = Number(e.net);
    const d = e.detail || {};
    switch (e.kind) {
      case "gamble":
        what = `<b>${H.esc(e.username)}</b> bet ${H.fmt(e.amount)} and ${e.won ? "won" : "lost"}${d.roll ? ` (rolled ${d.roll})` : ""}`;
        break;
      case "duel":
        what = `<b>${H.esc(e.username)}</b> beat <b>${H.esc(e.other_username)}</b> for ${H.fmt(e.amount)}`;
        break;
      case "give":
        what = `<b>${H.esc(e.username)}</b> gave ${H.fmt(e.amount)} to <b>${H.esc(e.other_username)}</b>`;
        break;
      default:
        what = e.won
          ? `<b>${H.esc(e.username)}</b> got it: ${H.esc(d.answer)}`
          : `<span class="muted">Nobody got it (${d.reason === "ended" ? "ended" : "time ran out"}): ${H.esc(d.answer)}</span>`;
        if (!e.won) pts = 0;
    }
    const cls = pts > 0 ? "pos" : pts < 0 ? "neg" : "muted";
    const ptsText = pts ? `${pts > 0 ? "+" : ""}${H.fmt(pts)}` : "–";
    return `<tr><td>${H.when(e.created_at)}</td><td>${KIND[e.kind] || H.esc(e.kind)}</td><td>${what}</td><td class="${cls}">${ptsText}</td></tr>`;
  }

  async function load() {
    if (!root) return;
    try {
      data = await H.api(`${API}/state`);
      if (!settingsFilled) {
        H.fillForm(root.querySelector("#games-settings"), data.settings);
        fillRoundDefaults(data.settings);
        settingsFilled = true;
      }
      root.querySelector("#games-live").innerHTML = roundCard(data.round);
      root.querySelector("#games-stats").innerHTML = statsCard(data.stats, data.duels || []);
      root.querySelector("#games-log").innerHTML =
        data.log.map(logRow).join("") || `<tr><td colspan="4" class="muted">No games yet.</td></tr>`;
    } catch (e) {
      H.toast(e.message, true);
    }
  }

  function show(opts) {
    if (!(opts && opts.resume)) settingsFilled = false; // coming back to the page keeps unsaved edits
    load();
    clearInterval(refreshTimer);
    clearInterval(clockTimer);
    refreshTimer = setInterval(load, 5000);
    clockTimer = setInterval(() => root && updateClocks(root), 500);
  }

  function hide() {
    clearInterval(refreshTimer);
    clearInterval(clockTimer);
  }

  // ---------- Home "Live now" card ----------
  function live(card, state) {
    clearInterval(liveClock);
    if (!card._gamesBound) {
      card._gamesBound = true;
      card.addEventListener("click", async (e) => {
        const what = e.target.dataset.games;
        if (!what) return;
        try {
          if (what === "end") return await endRound();
          if (what === "tab") return H.showTab("games");
          if (what === "trivia") await start("trivia", { mode: "random" });
          if (what === "scramble") await start("word", { scramble: true });
          if (what === "word") await start("word", { scramble: false });
        } catch (err) {
          H.toast(err.message, true);
        }
      });
    }
    const r = state && state.round;
    let body;
    if (r && r.status === "open") {
      body = `<p class="live-title">${H.esc(r.prompt)}</p>
        <p class="live-sub">Prize: <b style="color:var(--hub-gold)">${H.fmt(r.reward)} points</b></p>
        <div class="row"><button class="small ghost danger" data-games="end">End round</button>
          <button class="small ghost" data-games="tab">Open Games</button></div>`;
    } else {
      const result = r
        ? r.status === "won"
          ? `<p class="live-line">🏆 <b class="ok">${H.esc(r.winner)}</b> won! Answer: <b>${H.esc(r.answer)}</b></p>`
          : `<p class="live-sub">Nobody got it. Answer: <b style="color:var(--text)">${H.esc(r.answer)}</b></p>`
        : `<p class="live-sub">No round running. Start one:</p>`;
      body = `${result}
        <div class="row"><button class="small" data-games="trivia">Random trivia</button>
          <button class="small" data-games="scramble">Scramble</button>
          <button class="small ghost" data-games="word">Word race</button>
          <button class="small ghost" data-games="tab">Open Games</button></div>`;
    }
    const events = ((state && state.events) || [])
      .map((e) =>
        e.kind === "duel"
          ? `<p class="games-event">⚔️ <span><b>${H.esc(e.user)}</b> beat <b>${H.esc(e.other)}</b> <span class="pos">+${H.fmt(e.amount)}</span></span></p>`
          : `<p class="games-event">🎰 <span>Big win: <b>${H.esc(e.user)}</b> <span class="pos">+${H.fmt(e.amount)}</span></span></p>`,
      )
      .join("");
    const open = r && r.status === "open";
    card.innerHTML = `<div class="live-head"><span class="hub-tag mint">${open ? roundName(r) : "Games"}</span>${open ? `<span class="live-meta on"><span class="hub-dot"></span>${clockHtml(r)} left</span>` : ""}</div>${body}${events}`;
    if (r && r.status === "open") liveClock = setInterval(() => (card.offsetParent ? updateClocks(card) : clearInterval(liveClock)), 500);
  }

  H.registerTab({ id: "games", title: "Games", init, show, hide, live });
})();
