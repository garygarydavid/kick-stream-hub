// polls overlay widget: live poll results, then the winner for ~15 s. Uses window.HubOverlay.register (see overlay.js).
// Look: v2 "Broadcast" (dev/DESIGN.md). This is the reference widget for the v2 header, rows, bars and motion.
(() => {
  let countdown = null;
  let hideTimer = null;
  let lastKey = null;
  let lastId = null;

  const pct = (n, total) => (total ? Math.round((n / total) * 100) : 0);
  const pad2 = (n) => String(n ?? "").padStart(2, "0");
  const plural = (n, one, many) => (n === 1 ? one : many);

  // Index of the single option in front, or -1 (nobody voted, or a tie at the top).
  function leader(counts) {
    const top = Math.max(0, ...counts);
    if (!top) return -1;
    const at = counts.filter((c) => c === top).length;
    return at === 1 ? counts.indexOf(top) : -1;
  }

  window.HubOverlay.register("polls", {
    zone: "right",
    render(el, state, h) {
      clearInterval(countdown);
      clearTimeout(hideTimer);
      countdown = null;
      if (!state) {
        el.innerHTML = "";
        lastKey = null;
        lastId = null;
        return;
      }
      // Motion: the whole panel wipes in only when a poll first appears. When the same poll ends, only the
      // result line comes in. A vote (same poll, same status) never replays anything: numbers tick, bars ease.
      const key = `${state.id}:${state.status}`;
      const fresh = key !== lastKey;
      const newPoll = state.id !== lastId;
      lastKey = key;
      lastId = state.id;

      const options = state.options || [];
      const counts = state.counts || [];
      const total = state.total || 0;
      const ended = state.status === "ended";
      const winners = ended ? (state.winners || []).map((w) => w - 1) : [];
      const lead = ended ? -1 : leader(counts);
      const n = options.length;
      const tone = ended ? (winners.length ? "gold" : "mute") : "";

      // Header: tab, meta, clock (or FINAL).
      const meta = ended
        ? `${pad2(state.id)} · <b>${h.fmt(total)}</b> ${plural(total, "vote", "votes")}`
        : `${pad2(state.id)} · ${n} ${plural(n, "option", "options")}`;
      const right = ended
        ? `<span class="v-clock poll-final">Final</span>`
        : state.ends_at
          ? `<span class="v-meta poll-closes">Closes in</span><span class="v-clock poll-time">${h.clock(h.secondsLeft(state.ends_at))}</span>`
          : `<span class="v-meta poll-closes">Open</span>`;

      const rows = options
        .map((o, i) => {
          const c = counts[i] || 0;
          const p = pct(c, total);
          const won = winners.includes(i);
          const cls = ended ? (won ? " win" : " lose") : i === lead ? " lead" : "";
          const bar = ended ? (won ? " gold" : " mute") : i === lead ? " lead" : "";
          return `<li class="v-row poll-opt${cls}" style="--i:${i + 1}">
            <span class="v-optno${won ? " win" : i === lead ? " lead" : ""}">${i + 1}</span>
            <span class="poll-label">${h.esc(o)}</span>
            <span class="poll-count v-num">${h.fmt(c)}</span>
            <b class="poll-pct v-big" data-v="${p}">${p}%</b>
            <div class="v-bar poll-bar${bar}"><i style="width:${fresh && newPoll ? 0 : p}%" data-w="${p}"></i></div>
          </li>`;
        })
        .join("");

      let foot;
      if (ended && winners.length) {
        const tie = winners.length > 1;
        const names = winners.map((w) => h.esc(options[w])).join(" / ");
        foot = `<footer class="poll-result v-paper-block v-stagger" style="--i:${n + 1}">
            <span class="v-meta">${tie ? "Tie" : "Winner"}</span>
            <span class="poll-result-name v-display">${names}</span>
            <b class="v-big poll-result-pct">${pct(counts[winners[0]] || 0, total)}%</b>
          </footer>`;
      } else if (ended) {
        foot = `<footer class="v-foot v-stagger" style="--i:${n + 1}">
            <span class="v-meta">Poll closed</span><span class="v-spacer"></span><span class="v-meta">No winner</span>
          </footer>`;
      } else {
        const keys = n > 1 ? `<b class="v-key">1</b><span class="v-meta">–</span><b class="v-key">${n}</b>` : `<b class="v-key">1</b>`;
        foot = `<footer class="v-foot v-stagger" style="--i:${n + 1}">
            <span class="v-meta">Type</span>${keys}<span class="v-meta">in chat</span>
            <span class="v-spacer"></span>
            <b class="v-big poll-total" data-v="${total}">${h.fmt(total)}</b><span class="v-meta">${plural(total, "vote", "votes")}</span>
          </footer>`;
      }

      // Remember the numbers and bar widths on screen so a vote animates instead of jumping.
      const prevPct = fresh ? [] : Array.from(el.querySelectorAll(".poll-pct")).map((b) => b.dataset.v);
      const prevW = fresh ? [] : Array.from(el.querySelectorAll(".poll-bar > i")).map((b) => b.style.width);
      const prevCount = fresh ? [] : Array.from(el.querySelectorAll(".poll-count")).map((b) => b.textContent);
      const prevTotal = fresh ? null : el.querySelector(".poll-total")?.dataset.v;

      el.innerHTML = `
        <section class="v-panel v-rule-left poll${tone ? ` ${tone}` : ""}${ended ? " poll-ended" : ""}">
          <header class="v-head">
            <b class="v-tab">${ended ? "Result" : "Poll"}</b>
            <span class="v-meta poll-meta">${meta}</span>
            <span class="v-spacer"></span>
            ${right}
          </header>
          <div class="v-body">
            <h3 class="v-title poll-q v-stagger" style="--i:0">${h.esc(state.question)}</h3>
            <ol class="poll-opts">${rows}</ol>
          </div>
          ${foot}
        </section>`;

      // Entrance: the whole panel for a new poll; only the result line when the same poll just ended.
      h.enter(el.querySelector(".v-panel"), fresh && newPoll);
      h.enter(el.querySelector(".poll-result"), fresh && !newPoll, "poll-result-in");

      const bars = el.querySelectorAll(".poll-bar > i");
      if (fresh && newPoll) {
        // Bars grow from zero as their rows come in (transition-delay is set in polls.css).
        void el.offsetWidth;
        bars.forEach((b) => (b.style.width = `${b.dataset.w}%`));
      } else if (!fresh) {
        bars.forEach((b, i) => {
          if (prevW[i] == null || prevW[i] === b.style.width) return;
          const to = b.style.width;
          b.style.transition = "none";
          b.style.width = prevW[i];
          void b.offsetWidth;
          b.style.transition = "";
          b.style.width = to;
        });
        el.querySelectorAll(".poll-pct").forEach((b, i) => {
          if (prevPct[i] == null || prevPct[i] === b.dataset.v) return;
          h.countUp(b, Number(b.dataset.v), { from: Number(prevPct[i]), suffix: "%" });
          b.classList.add("v-flash");
        });
        el.querySelectorAll(".poll-count").forEach((b, i) => {
          if (prevCount[i] == null || prevCount[i] === b.textContent) return;
          h.countUp(b, counts[i] || 0, { from: Number(prevCount[i].replace(/[^0-9]/g, "")) });
        });
        const totalEl = el.querySelector(".poll-total");
        if (totalEl && prevTotal != null && prevTotal !== totalEl.dataset.v) h.countUp(totalEl, total, { from: Number(prevTotal) });
      }

      if (!ended && state.ends_at) {
        const timeEl = el.querySelector(".poll-time");
        const step = () => {
          const left = h.secondsLeft(state.ends_at);
          timeEl.textContent = h.clock(left);
          timeEl.classList.toggle("urgent", left <= 10);
          if (left === 0) {
            clearInterval(countdown);
            h.tick();
          }
        };
        step();
        countdown = setInterval(step, 1000);
      }
      if (ended && state.hide_at) {
        const ms = Math.max(0, new Date(state.hide_at).getTime() - h.now());
        hideTimer = setTimeout(() => {
          hideTimer = h.wipeOut(el, () => {
            el.classList.remove("visible");
            el.innerHTML = "";
          });
        }, Math.min(ms, 20000));
      }
    },
  });
})();
