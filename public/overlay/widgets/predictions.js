// Predictions overlay widget: question, live pools per outcome, countdown, then the result for ~20 s.
// Look: v2 "Broadcast" (dev/DESIGN.md), same structure as polls.
(function () {
  const RESULT_MS = 20000;
  // Outcome colors (brief): A = signal, B = heat, then paper, mute, gold, cool.
  const COLORS = ["var(--v-side-a)", "var(--v-side-b)", "var(--v-paper)", "var(--v-mute)", "var(--v-gold)", "var(--v-cool)"];
  let countdown = null;
  let hideTimer = null;
  let lastKey = null;
  let lastId = null;
  const pad2 = (n) => String(n ?? "").padStart(2, "0");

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
      lastId = null;
      return;
    }
    // Only animate the panel in when a prediction first appears; a new status brings in only the result.
    const key = `${s.id}:${s.status}`;
    const fresh = key !== lastKey;
    const newPred = s.id !== lastId;
    lastKey = key;
    lastId = s.id;
    const done = s.status === "resolved" || s.status === "cancelled";
    const winner = s.status === "resolved" ? s.winner : null;
    const outcomes = s.outcomes || [];

    const rows = outcomes
      .map((o, i) => {
        const color = COLORS[i % COLORS.length];
        const won = winner != null && o.n === winner;
        const cls = winner == null ? (s.status === "cancelled" ? " lose" : "") : won ? " win" : " lose";
        return `<li class="v-row pred-row${cls}" style="--i:${i + 1};--c:${won ? "var(--v-gold)" : color}">
          <span class="v-optno${won ? " win" : ""}">${o.n}</span>
          <span class="pred-title">${h.esc(o.title)}</span>
          <span class="pred-ratio v-num">${h.esc(o.ratio)}</span>
          <b class="pred-pct v-big">${o.pct}%</b>
          <div class="v-bar pred-bar"><i style="width:${Math.max(o.pct, o.total ? 2 : 0)}%"></i></div>
          <div class="pred-meta v-meta"><b>${h.fmt(o.total)}</b> pts · ${h.fmt(o.bettors)} ${o.bettors === 1 ? "person" : "people"}</div>
        </li>`;
      })
      .join("");

    let tab = "Predict";
    let tone = "";
    let right = "";
    let foot = "";
    const n = outcomes.length;
    const w = outcomes.find((o) => o.n === winner);
    const pool = `<b class="v-big pred-pool">${h.fmt(s.total)}</b><span class="v-meta">pts</span>`;
    if (s.status === "open") {
      right = `<span class="v-meta">Closes in</span><span class="v-clock pred-clock">${h.clock(h.secondsLeft(s.ends_at))}</span>`;
      foot = `<footer class="v-foot v-stagger pred-foot" style="--i:${n + 1}">
        <b class="v-key">!bet &lt;no&gt; &lt;pts&gt;</b><span class="v-spacer"></span>${pool}</footer>`;
    } else if (s.status === "locked") {
      right = `<span class="v-clock pred-locked">Locked</span>`;
      foot = `<footer class="v-foot v-stagger pred-foot" style="--i:${n + 1}">
        <span class="v-meta">Awaiting result</span><span class="v-spacer"></span>${pool}</footer>`;
    } else if (s.status === "cancelled") {
      tone = "mute";
      right = `<span class="v-clock pred-final">Void</span>`;
      foot = `<footer class="v-foot v-stagger pred-foot" style="--i:${n + 1}">
        <span class="v-meta">Cancelled</span><span class="v-spacer"></span><span class="v-meta">Points refunded</span></footer>`;
    } else {
      tone = "gold";
      tab = "Result";
      right = `<span class="v-clock pred-final">Final</span>`;
      let sub;
      let top = "";
      if (s.refunded_all) {
        sub = `<span class="v-meta">No winning bets</span><span class="v-spacer"></span><span class="v-meta">Points refunded</span>`;
      } else if (!Number(s.total)) {
        sub = `<span class="v-meta">No bets placed</span>`;
      } else {
        sub = `<b class="v-big pred-winners">${h.fmt(s.winners)}</b><span class="v-meta">${s.winners === 1 ? "winner" : "winners"} share</span>
          <span class="v-spacer"></span>${pool}`;
        top = (s.top || [])
          .map((t, i) => `<li><span class="v-optno${i === 0 ? " win" : ""}">${i + 1}</span><span class="pred-who">${h.esc(t.username)}</span><b class="v-big pred-profit">+${h.fmt(t.profit)}</b></li>`)
          .join("");
      }
      foot = `<div class="pred-result">
        <div class="v-paper-block pred-winner"><span class="v-meta">Winner</span><span class="pred-winner-name v-display">${w ? h.esc(w.title) : "None"}</span>${w ? `<b class="v-big pred-winner-no">${w.pct}%</b>` : ""}</div>
        <div class="v-foot pred-sub">${sub}</div>
        ${top ? `<ol class="pred-top">${top}</ol>` : ""}</div>`;
    }

    // Remember old bar widths and numbers so a new bet animates instead of jumping.
    const prevBars = fresh ? [] : Array.from(el.querySelectorAll(".pred-bar > i")).map((b) => b.style.width);
    const prevPct = fresh ? [] : Array.from(el.querySelectorAll(".pred-pct")).map((b) => b.textContent);
    const prevPool = fresh ? null : el.querySelector(".pred-pool")?.textContent;

    el.innerHTML = `<section class="v-panel v-rule-left pred-card${tone ? ` ${tone}` : ""}${done ? " pred-done" : ""}">
      <header class="v-head">
        <b class="v-tab">${tab}</b>
        <span class="v-meta">${pad2(s.id)} · ${n} outcomes</span>
        <span class="v-spacer"></span>
        ${right}
      </header>
      <div class="v-body">
        <h3 class="v-title pred-q v-stagger" style="--i:0">${h.esc(s.question)}</h3>
        <ol class="pred-rows">${rows}</ol>
      </div>
      ${foot}
    </section>`;

    h.enter(el.querySelector(".v-panel"), fresh && newPred);
    h.enter(el.querySelector(".pred-result"), fresh && !newPred, "pred-result-in");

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
        if (prevPct[i] == null || prevPct[i] === b.textContent) return;
        h.countUp(b, outcomes[i].pct, { from: Number(prevPct[i].replace(/[^0-9]/g, "")), suffix: "%" });
        b.classList.add("v-flash");
      });
      const poolEl = el.querySelector(".pred-pool");
      if (poolEl && prevPool != null && prevPool !== poolEl.textContent)
        h.countUp(poolEl, Number(s.total) || 0, { from: Number(prevPool.replace(/[^0-9]/g, "")) });
    }

    if (s.status === "open") {
      const clockEl = el.querySelector(".pred-clock");
      let fired = false;
      countdown = setInterval(() => {
        const left = h.secondsLeft(s.ends_at);
        if (clockEl) {
          clockEl.textContent = h.clock(left);
          clockEl.classList.toggle("urgent", left <= 10);
        }
        if (left <= 0 && !fired) {
          fired = true;
          if (clockEl) clockEl.textContent = "Locking";
          clearInterval(countdown);
          h.tick();
        }
      }, 500);
    } else if (done) {
      const ended = s.ended_at ? new Date(s.ended_at).getTime() : h.now();
      const wait = Math.min(RESULT_MS, Math.max(0, ended + RESULT_MS - h.now()));
      hideTimer = setTimeout(() => {
        hideTimer = h.wipeOut(el, () => {
          el.classList.remove("visible");
          el.innerHTML = "";
        });
      }, wait || 1000);
    }
  }

  window.HubOverlay.register("predictions", { zone: "left", render });
})();
