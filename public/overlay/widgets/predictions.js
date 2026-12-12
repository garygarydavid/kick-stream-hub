// Predictions overlay widget: question, live pools per outcome, countdown, then the result for ~20 s.
(function () {
  const RESULT_MS = 20000;
  // Side colors (theme: blue = A, pink = B). Gold is kept for the winner.
  const COLORS = ["#38bdf8", "#ff3d8b", "#53fc18", "#8b5cf6", "#22e6b0", "#e09a5b"];
  let countdown = null;
  let hideTimer = null;
  let lastKey = null;

  function clearTimers() {
    clearInterval(countdown);
    clearTimeout(hideTimer);
    countdown = null;
    hideTimer = null;
  }

  function render(el, s, h) {
    clearTimers();
    if (!s) {
      el.innerHTML = "";
      lastKey = null;
      return;
    }
    // Only animate the card in when a prediction (or a new status) first appears, not on every bet.
    const key = `${s.id}:${s.status}`;
    const fresh = key !== lastKey;
    lastKey = key;
    const done = s.status === "resolved" || s.status === "cancelled";
    const winner = s.status === "resolved" ? s.winner : null;

    const rows = s.outcomes
      .map((o, i) => {
        const color = COLORS[i % COLORS.length];
        const cls = winner == null ? "" : o.n === winner ? " win" : " lose";
        return `<div class="pred-row${cls}" style="--c:${color}">
          <div class="pred-line">
            <span class="pred-num">${o.n}</span>
            <span class="pred-title">${h.esc(o.title)}</span>
            <span class="pred-pct hub-num">${o.pct}%</span>
          </div>
          <div class="hub-bar pred-bar"><i style="width:${Math.max(o.pct, o.total ? 2 : 0)}%"></i></div>
          <div class="pred-meta hub-num"><span><b>${h.fmt(o.total)}</b> pts</span><span>${h.fmt(o.bettors)} ${o.bettors === 1 ? "person" : "people"}</span><span class="pred-ratio">${h.esc(o.ratio)}</span></div>
        </div>`;
      })
      .join("");

    let tag;
    let side = "";
    let foot = "";
    let tone = "purple";
    const w = s.outcomes.find((o) => o.n === winner);
    const wName = w ? `${w.n}) ${h.esc(w.title)}` : "";
    if (s.status === "open") {
      tag = `<span class="hub-tag purple">Prediction</span><span class="hub-dot"></span>`;
      side = `<span class="ov-timer pred-clock">${h.clock(h.secondsLeft(s.ends_at))}</span>`;
      foot = `<div class="ov-foot pred-foot"><span>Bet: <b class="ov-cmd">!bet &lt;number&gt; &lt;points&gt;</b></span>
        <span class="hub-muted hub-num"><b class="pred-pool">${h.fmt(s.total)}</b> pts</span></div>`;
    } else if (s.status === "locked") {
      tag = `<span class="hub-tag purple">Prediction</span><span class="hub-tag red pred-locked">🔒 Locked</span>`;
      foot = `<div class="ov-foot pred-foot"><span>Bets are locked. Waiting for the result…</span>
        <span class="hub-muted hub-num"><b class="pred-pool">${h.fmt(s.total)}</b> pts in the pool</span></div>`;
    } else if (s.status === "cancelled") {
      tone = "muted";
      tag = `<span class="hub-tag ghost">Prediction cancelled</span>`;
      foot = `<div class="ov-foot pred-foot"><span>Cancelled · everyone got their points back</span></div>`;
    } else {
      tone = "gold";
      tag = `<span class="hub-tag gold">Prediction result</span>`;
      let sub;
      let top = "";
      if (s.refunded_all) {
        sub = "Nobody picked it, so everyone got their points back.";
      } else if (!Number(s.total)) {
        sub = "Nobody bet this time.";
      } else {
        sub = `${h.fmt(s.winners)} ${s.winners === 1 ? "winner" : "winners"} share <b>${h.fmt(s.total)}</b> points`;
        top = (s.top || [])
          .map((t, i) => `<li><span class="pred-rank">${i + 1}</span><span class="pred-who">${h.esc(t.username)}</span><b class="hub-num">+${h.fmt(t.profit)}</b></li>`)
          .join("");
      }
      foot = `<div class="pred-result">
        <div class="ov-win pred-winner"><span class="ov-trophy">🏆</span><span>${wName} wins!</span></div>
        <div class="pred-sub">${sub}</div>
        ${top ? `<ol class="pred-top">${top}</ol>` : ""}</div>`;
    }

    // Remember old bar widths and numbers so a new bet animates instead of jumping.
    const prevBars = fresh ? [] : Array.from(el.querySelectorAll(".pred-bar > i")).map((b) => b.style.width);
    const prevPct = fresh ? [] : Array.from(el.querySelectorAll(".pred-pct")).map((b) => b.textContent);

    el.innerHTML = `<div class="hub-card ${tone} pred-card${done ? " pred-done" : ""}${fresh ? "" : " pred-still"}">
      <div class="ov-head">${tag}<span class="ov-spacer"></span>${side}</div>
      <h3 class="ov-title">${h.esc(s.question)}</h3>
      <div class="pred-rows">${rows}</div>
      ${foot}
    </div>`;

    if (!fresh) {
      el.querySelectorAll(".pred-bar > i").forEach((b, i) => {
        if (prevBars[i] == null || prevBars[i] === b.style.width) return;
        const to = b.style.width;
        b.style.transition = "none";
        b.style.width = prevBars[i];
        void b.offsetWidth;
        b.style.transition = "";
        b.style.width = to;
      });
      el.querySelectorAll(".pred-pct").forEach((b, i) => {
        if (prevPct[i] != null && prevPct[i] !== b.textContent) b.classList.add("ov-bump");
      });
    }

    if (s.status === "open") {
      const clockEl = el.querySelector(".pred-clock");
      let fired = false;
      countdown = setInterval(() => {
        const left = h.secondsLeft(s.ends_at);
        if (clockEl) {
          clockEl.textContent = h.clock(left);
          clockEl.classList.toggle("hurry", left <= 10);
        }
        if (left <= 0 && !fired) {
          fired = true;
          if (clockEl) clockEl.textContent = "Locking…";
          clearInterval(countdown);
          h.tick();
        }
      }, 500);
    } else if (done) {
      const ended = s.ended_at ? new Date(s.ended_at).getTime() : Date.now();
      const wait = Math.min(RESULT_MS, Math.max(0, ended + RESULT_MS - Date.now()));
      hideTimer = setTimeout(() => {
        el.classList.remove("visible");
        el.innerHTML = "";
      }, wait || 1000);
    }
  }

  window.HubOverlay.register("predictions", { zone: "left", render });
})();
