// Predictions overlay widget: question, live pools per outcome, countdown, then the result for ~20 s.
(function () {
  const RESULT_MS = 20000;
  const COLORS = ["#53fc18", "#4db8ff", "#ff6bd6", "#ffc94d", "#b48cff", "#ff8a4d"];
  let countdown = null;
  let hideTimer = null;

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
      return;
    }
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
            <span class="pred-pct">${o.pct}%</span>
          </div>
          <div class="pred-bar"><i style="width:${Math.max(o.pct, o.total ? 2 : 0)}%"></i></div>
          <div class="pred-meta">${h.fmt(o.total)} pts · ${h.fmt(o.bettors)} ${o.bettors === 1 ? "person" : "people"} · ${h.esc(o.ratio)}</div>
        </div>`;
      })
      .join("");

    let foot = "";
    if (s.status === "open") {
      foot = `<div class="pred-foot">Bet: <b>!bet &lt;number&gt; &lt;points&gt;</b> · <span class="pred-clock">${h.clock(h.secondsLeft(s.ends_at))}</span></div>`;
    } else if (s.status === "locked") {
      foot = `<div class="pred-foot"><span class="pred-locked">Locked</span> · ${h.fmt(s.total)} points in the pool</div>`;
    } else if (s.status === "cancelled") {
      foot = `<div class="pred-foot">Cancelled · everyone got their points back</div>`;
    } else if (s.refunded_all) {
      const w = s.outcomes.find((o) => o.n === winner);
      foot = `<div class="pred-result"><div class="pred-winner">${w ? `${w.n}) ${h.esc(w.title)}` : ""} wins!</div>
        <div class="hub-muted">Nobody picked it, so everyone got their points back.</div></div>`;
    } else {
      const w = s.outcomes.find((o) => o.n === winner);
      const top = (s.top || [])
        .map((t, i) => `<li><span>${i + 1}. ${h.esc(t.username)}</span><b>+${h.fmt(t.profit)}</b></li>`)
        .join("");
      foot = `<div class="pred-result"><div class="pred-winner">${w ? `${w.n}) ${h.esc(w.title)}` : ""} wins!</div>
        <div class="hub-muted">${h.fmt(s.winners)} ${s.winners === 1 ? "winner" : "winners"} share ${h.fmt(s.total)} points</div>
        ${top ? `<ol class="pred-top">${top}</ol>` : ""}</div>`;
    }

    el.innerHTML = `<div class="hub-card pred-card${done ? " pred-done" : ""}">
      <div class="pred-label">Prediction</div>
      <h3>${h.esc(s.question)}</h3>
      <div class="pred-rows">${rows}</div>
      ${foot}
    </div>`;

    if (s.status === "open") {
      const clockEl = el.querySelector(".pred-clock");
      let fired = false;
      countdown = setInterval(() => {
        const left = h.secondsLeft(s.ends_at);
        if (clockEl) clockEl.textContent = h.clock(left);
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

  window.HubOverlay.register("predictions", { zone: "right", render });
})();
