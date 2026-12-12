// polls: dashboard tab + Home "Live now" card. Uses window.Hub (see app.js registerTab).
(() => {
  const H = window.Hub;
  const MAX = 6;
  const TIMERS = [
    [0, "No timer (until I end it)"], [30, "30 seconds"], [60, "1 minute"], [120, "2 minutes"], [180, "3 minutes"],
    [300, "5 minutes"], [600, "10 minutes"], [900, "15 minutes"], [1800, "30 minutes"],
  ];
  const TEMPLATES = {
    yesno: { question: "", options: ["Yes", "No"] },
    one4: { question: "", options: ["1", "2", "3", "4"] },
  };
  let root;
  let refreshTimer;
  let clockTimer;
  let liveClock;
  let data = { poll: null, history: [] };
  let tickedFor = null;

  const pct = (n, total) => (total ? Math.round((n / total) * 100) : 0);
  const timerText = (sec) => {
    if (!sec) return "no timer";
    return sec < 60 ? `${sec}s` : sec % 60 ? `${Math.floor(sec / 60)}m${sec % 60}s` : `${sec / 60} min`;
  };

  function winnersOf(counts) {
    const top = Math.max(0, ...counts);
    return top ? counts.map((c, i) => (c === top ? i : -1)).filter((i) => i >= 0) : [];
  }

  function bars(p, limit) {
    const counts = p.counts || [];
    const total = p.total || 0;
    const lead = p.status === "open" ? winnersOf(counts) : (p.winners || []).map((w) => w - 1);
    let rows = p.options.map((o, i) => ({ o, i, n: counts[i] || 0 }));
    if (limit) rows = rows.slice().sort((a, b) => b.n - a.n).slice(0, limit);
    return rows.map(({ o, i, n }) => `
      <div class="poll-row${lead.includes(i) ? " lead" : ""}">
        <div class="poll-row-head"><span><b>${i + 1}.</b> ${H.esc(o)}</span><span>${pct(n, total)}% · ${H.fmt(n)}</span></div>
        <div class="poll-bar"><div style="width:${pct(n, total)}%"></div></div>
      </div>`).join("");
  }

  function countdownHtml(p) {
    if (!p.ends_at) return `<span class="muted">No timer: runs until you end it</span>`;
    return `<span class="poll-clock" data-ends="${H.esc(p.ends_at)}">${H.clock(H.secondsLeft(p.ends_at))}</span> left`;
  }

  function updateClocks(scope) {
    scope.querySelectorAll(".poll-clock").forEach((el) => {
      const left = H.secondsLeft(el.dataset.ends);
      el.textContent = H.clock(left);
      if (left === 0 && tickedFor !== el.dataset.ends) {
        tickedFor = el.dataset.ends;
        H.tick().then(() => setTimeout(load, 800));
      }
    });
  }

  // ---------- tab ----------
  function optionInputs(values) {
    const box = root.querySelector("#poll-options");
    const vals = values && values.length ? values : ["", ""];
    box.innerHTML = vals.map((v, i) => `
      <div class="row tight poll-opt">
        <span class="opt-num">${i + 1}</span>
        <input name="opt" maxlength="80" placeholder="Option ${i + 1}" aria-label="Option ${i + 1}" value="${H.esc(v)}" />
        <button type="button" class="small ghost danger poll-del" title="Remove" aria-label="Remove option ${i + 1}" ${vals.length <= 2 ? "disabled" : ""}>✕</button>
      </div>`).join("");
    root.querySelector("#poll-add").disabled = vals.length >= MAX;
  }
  const currentOptions = () => [...root.querySelectorAll('#poll-options input[name="opt"]')].map((i) => i.value);

  function fillPoll(question, options, duration) {
    root.querySelector("#poll-question").value = question || "";
    optionInputs(options.slice(0, MAX));
    const sel = root.querySelector("#poll-timer");
    const has = TIMERS.some(([s]) => s === (duration || 0));
    if (!has) {
      const o = document.createElement("option");
      o.value = duration;
      o.textContent = timerText(duration);
      sel.appendChild(o);
    }
    sel.value = String(duration || 0);
  }

  function render() {
    const p = data.poll;
    const liveEl = root.querySelector("#poll-live");
    root.querySelector("#poll-start").disabled = Boolean(p);
    root.querySelector("#poll-busy").classList.toggle("hidden", !p);
    if (!p) {
      liveEl.innerHTML = `<h2>Live results</h2><div class="empty"><span class="empty-icon">📊</span><p>No poll running.</p><p class="muted">Start one with the form and the results show up here live.</p></div>`;
    } else {
      liveEl.innerHTML = `
        <div class="live-head"><span class="hub-tag purple">Live poll</span><span class="live-meta on"><span class="hub-dot"></span>${countdownHtml(p)}</span></div>
        <h2 class="poll-q">${H.esc(p.question)}</h2>
        ${bars(p)}
        <p class="poll-total"><b class="hub-num">${H.fmt(p.total)}</b> vote${p.total === 1 ? "" : "s"}</p>
        <p class="muted">Chat votes with <code>!vote 1</code> or just types the number.</p>
        <div class="row">
          <button data-act="end">End poll now</button>
          <button class="ghost danger" data-act="cancel">Cancel (no winner)</button>
        </div>`;
    }
    const hist = data.history || [];
    root.querySelector("#poll-history").innerHTML = hist.length
      ? hist.map((h) => {
          const counts = h.results || [];
          const total = h.total_votes || 0;
          let result;
          if (h.status === "canceled") result = `<span class="pill">canceled</span>`;
          else if (!total) result = `<span class="muted">No votes</span>`;
          else {
            const w = (h.winners || []).map((n) => `${H.esc(h.options[n - 1])} (${pct(counts[n - 1], total)}%)`);
            result = (w.length > 1 ? "Tie: " : "Winner: ") + `<b>${w.join(", ")}</b>`;
          }
          return `<tr data-id="${h.id}">
            <td>${H.when(h.ended_at || h.created_at)}</td>
            <td class="msg"><b>${H.esc(h.question)}</b><div class="muted">${h.options.map((o, i) => `${i + 1}. ${H.esc(o)} (${H.fmt(counts[i] || 0)})`).join(" · ")}</div></td>
            <td>${result}</td><td>${H.fmt(total)}</td>
            <td><button class="small ghost poll-again" data-id="${h.id}">Run again</button></td></tr>`;
        }).join("")
      : `<tr><td colspan="5" class="muted">No polls yet.</td></tr>`;
    updateClocks(liveEl);
  }

  async function load() {
    try {
      data = await H.api("/api/f/polls/state");
      render();
    } catch (e) {
      console.error(e);
    }
  }

  async function act(what) {
    if (what === "cancel" && !confirm("Cancel this poll? Nobody wins and the votes are thrown away.")) return;
    try {
      await H.api(`/api/f/polls/${what}`, { method: "POST", body: JSON.stringify({ id: data.poll ? data.poll.id : null }) });
      H.toast(what === "end" ? "Poll ended. The result is in chat." : "Poll canceled");
      load();
    } catch (e) {
      H.toast(e.message, true);
      load();
    }
  }
  function init(section) {
    root = section;
    section.innerHTML = `
      <div class="grid">
        <div class="card">
          <h2>📊 New poll</h2>
          <form id="poll-form" autocomplete="off">
            <div class="row" style="margin-top:0">
              <span class="muted">Quick:</span>
              <button type="button" class="small ghost" data-tpl="yesno">Yes / No</button>
              <button type="button" class="small ghost" data-tpl="one4">1-4</button>
              <button type="button" class="small ghost" data-tpl="clear">Clear</button>
            </div>
            <label>Question
              <input id="poll-question" name="question" maxlength="200" placeholder="Which game next?" required />
            </label>
            <label style="margin-bottom:.35rem">Options (2 to 6)</label>
            <div id="poll-options"></div>
            <div class="row"><button type="button" class="small ghost" id="poll-add">+ Add option</button></div>
            <label>Timer
              <select id="poll-timer" name="duration_seconds">
                ${TIMERS.map(([s, t]) => `<option value="${s}">${t}</option>`).join("")}
              </select>
            </label>
            <div class="row">
              <button id="poll-start" type="submit">Start poll</button>
              <span id="poll-busy" class="muted hidden">A poll is running. End it first.</span>
            </div>
            <p class="muted">Mods can also start one in chat: <code>!poll Question? | option 1 | option 2 | 60s</code> and end it with <code>!endpoll</code>.</p>
          </form>
        </div>
        <div class="card" id="poll-live"></div>
        <div class="card wide">
          <h2>Past polls</h2>
          <div class="table-wrap"><table>
            <thead><tr><th>When</th><th>Question</th><th>Result</th><th>Votes</th><th></th></tr></thead>
            <tbody id="poll-history"></tbody>
          </table></div>
        </div>
      </div>
      <style>
        .poll-row { margin: .7rem 0; }
        .poll-row-head { display: flex; justify-content: space-between; gap: .75rem; }
        .poll-row-head span:first-child { min-width: 0; overflow-wrap: anywhere; }
        .poll-row-head span:last-child { color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
        .poll-row.lead .poll-row-head span:first-child { color: var(--hub-green); font-weight: 800; }
        .poll-bar { height: 12px; background: rgba(255,255,255,.07); border-radius: 999px; overflow: hidden; margin-top: .3rem; }
        .poll-bar div { height: 100%; border-radius: inherit; background: linear-gradient(90deg, var(--hub-purple), var(--hub-blue)); transition: width .6s var(--hub-ease); }
        .poll-row.lead .poll-bar div { background: var(--hub-grad); }
        .poll-q { font-size: 1.25rem; margin-bottom: .5rem; overflow-wrap: anywhere; }
        .poll-total { color: var(--muted); }
        .poll-total b { color: var(--text); font-size: 1.1rem; }
        .poll-opt { margin: .4rem 0; }
        .poll-opt input { flex: 1 !important; width: auto !important; }
        .opt-num { display: grid; place-items: center; flex: none; width: 28px; height: 28px; border-radius: 50%; background: rgba(139,92,246,.18); color: #c4b5fd; font-weight: 800; font-size: .85rem; }
        .poll-clock { font-weight: 800; color: var(--text); font-variant-numeric: tabular-nums; }
      </style>`;
    optionInputs(["", ""]);

    section.querySelector("#poll-add").addEventListener("click", () => {
      const vals = currentOptions();
      if (vals.length < MAX) optionInputs([...vals, ""]);
      const inputs = section.querySelectorAll('#poll-options input[name="opt"]');
      inputs[inputs.length - 1].focus();
    });
    section.querySelector("#poll-options").addEventListener("click", (e) => {
      const del = e.target.closest(".poll-del");
      if (!del) return;
      const rows = [...section.querySelectorAll(".poll-opt")];
      const vals = currentOptions();
      vals.splice(rows.indexOf(del.closest(".poll-opt")), 1);
      optionInputs(vals);
    });
    section.querySelector("#poll-form").addEventListener("click", (e) => {
      const tpl = e.target.dataset.tpl;
      if (!tpl) return;
      if (tpl === "clear") return fillPoll("", ["", ""], Number(section.querySelector("#poll-timer").value));
      const t = TEMPLATES[tpl];
      fillPoll(section.querySelector("#poll-question").value, t.options, Number(section.querySelector("#poll-timer").value));
      section.querySelector("#poll-question").focus();
    });
    section.querySelector("#poll-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const options = currentOptions().map((o) => o.trim()).filter(Boolean);
      if (options.length < 2) return H.toast("Add at least 2 options", true);
      const btn = section.querySelector("#poll-start");
      btn.disabled = true;
      try {
        await H.api("/api/f/polls/start", {
          method: "POST",
          body: JSON.stringify({
            question: section.querySelector("#poll-question").value,
            options,
            duration_seconds: Number(section.querySelector("#poll-timer").value) || null,
          }),
        });
        H.toast("Poll started and posted in chat");
      } catch (err) {
        H.toast(err.message, true);
      }
      await load();
      btn.disabled = Boolean(data.poll);
    });
    section.querySelector("#poll-live").addEventListener("click", (e) => {
      const what = e.target.dataset.act;
      if (what) act(what);
    });
    section.querySelector("#poll-history").addEventListener("click", (e) => {
      const btn = e.target.closest(".poll-again");
      if (!btn) return;
      const h = (data.history || []).find((x) => String(x.id) === btn.dataset.id);
      if (!h) return;
      fillPoll(h.question, h.options, h.duration_seconds || 0);
      section.querySelector("#poll-form").scrollIntoView({ behavior: "smooth" });
      H.toast(data.poll ? "Filled in. End the current poll, then press Start." : "Filled in. Press Start poll.");
    });
  }

  function show() {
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
  // While no poll is open the card shows a quick-start form. It is drawn once and kept,
  // so the 4-second refresh never wipes what you're typing.
  const QUICK = { yesno: "Yes, No", one4: "1, 2, 3, 4", ab: "A, B" };
  function quickForm() {
    return `
      <form class="poll-quick" autocomplete="off">
        <input name="q" maxlength="200" placeholder="Ask chat something…" aria-label="Poll question" />
        <input name="opts" maxlength="400" value="${QUICK.yesno}" placeholder="Options, separated by commas" aria-label="Poll options, separated by commas" />
        <div class="chip-row">
          <button type="button" class="small ghost" data-poll="preset" data-preset="yesno">Yes / No</button>
          <button type="button" class="small ghost" data-poll="preset" data-preset="one4">1 to 4</button>
          <button type="button" class="small ghost" data-poll="preset" data-preset="ab">A / B</button>
          <select name="timer" aria-label="Timer">${TIMERS.map(([v, t]) => `<option value="${v}"${v === 120 ? " selected" : ""}>${t}</option>`).join("")}</select>
        </div>
        <div class="row">
          <button type="submit" class="small" data-poll="start">Start poll</button>
          <button type="button" class="small ghost" data-poll="tab">More options</button>
        </div>
      </form>`;
  }

  function live(card, state) {
    clearInterval(liveClock);
    if (!card.dataset.pollBound) {
      card.dataset.pollBound = "1";
      card.addEventListener("click", async (e) => {
        const t = e.target.closest("[data-poll]");
        const what = t && t.dataset.poll;
        if (!what) return;
        if (what === "tab") return H.showTab("polls");
        if (what === "preset") {
          card.querySelector('.poll-quick [name="opts"]').value = QUICK[t.dataset.preset];
          return;
        }
        if (what === "end") {
          // Same request as the Polls tab: name the poll, so a tap on an old card can't end a newer poll.
          const id = t.dataset.id ? Number(t.dataset.id) : null;
          t.disabled = true;
          try {
            await H.api("/api/f/polls/end", { method: "POST", body: JSON.stringify({ id }) });
            H.toast("Poll ended. The result is in chat.");
          } catch (err) {
            H.toast(err.message, true);
          } finally {
            t.disabled = false;
          }
        }
      });
      card.addEventListener("submit", async (e) => {
        e.preventDefault();
        const f = e.target;
        const question = f.q.value.trim();
        const options = f.opts.value.split(",").map((o) => o.trim()).filter(Boolean).slice(0, MAX);
        if (!question) return H.toast("Type a question first", true);
        if (options.length < 2) return H.toast("Add at least 2 options, separated by commas", true);
        const btn = f.querySelector('[type="submit"]');
        btn.disabled = true;
        try {
          await H.api("/api/f/polls/start", {
            method: "POST",
            body: JSON.stringify({ question, options, duration_seconds: Number(f.timer.value) || null }),
          });
          H.toast("Poll started and posted in chat");
          f.q.value = "";
          card.dataset.mode = ""; // redraw as the running poll on the next refresh
          H.refreshLive && H.refreshLive();
        } catch (err) {
          H.toast(err.message, true);
        } finally {
          btn.disabled = false;
        }
      });
    }

    const open = state && state.status === "open";
    if (open) {
      card.dataset.mode = "open";
      card.innerHTML = `
        <div class="live-head"><span class="hub-tag purple">Poll</span><span class="live-meta on"><span class="hub-dot"></span>${countdownHtml(state)}</span></div>
        <p class="live-title">${H.esc(state.question)}</p>
        ${bars(state, 3)}
        <p class="live-sub"><b class="hub-num" style="color:var(--text)">${H.fmt(state.total)}</b> vote${state.total === 1 ? "" : "s"}${state.options.length > 3 ? ` · top 3 of ${state.options.length} options` : ""}</p>
        <div class="row">
          <button class="small" data-poll="end" data-id="${H.esc(state.id)}">End poll</button>
          <button class="small ghost" data-poll="tab">Open Polls</button>
        </div>`;
      if (state.ends_at) {
        updateClocks(card);
        liveClock = setInterval(() => (card.offsetParent ? updateClocks(card) : clearInterval(liveClock)), 1000);
      }
      return;
    }

    if (card.dataset.mode !== "idle") {
      card.dataset.mode = "idle";
      card.innerHTML = `<div class="live-head"><span class="hub-tag purple">Poll</span><span class="live-meta">Quick start</span></div><div class="poll-last"></div>${quickForm()}`;
    }
    card.querySelector(".poll-last").innerHTML = state
      ? `<p class="live-sub">Last poll: <b style="color:var(--text)">${H.esc(state.question)}</b> · ${H.fmt(state.total)} vote${state.total === 1 ? "" : "s"}</p>${bars(state, 3)}`
      : "";
  }

  H.registerTab({ id: "polls", title: "Polls", init, show, hide, live });
})();
