// polls overlay widget: live poll results, then the winner for ~15 s. Uses window.HubOverlay.register (see overlay.js).
(() => {
  let countdown = null;
  let hideTimer = null;
  let lastKey = null;

  const pct = (n, total) => (total ? Math.round((n / total) * 100) : 0);

  function leaders(counts) {
    const top = Math.max(0, ...counts);
    return top ? counts.map((c, i) => (c === top ? i : -1)).filter((i) => i >= 0) : [];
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
        return;
      }
      // Only animate the card in when a poll (or its result) first appears, not on every vote.
      const key = `${state.id}:${state.status}`;
      const fresh = key !== lastKey;
      lastKey = key;
      const counts = state.counts || [];
      const total = state.total || 0;
      const ended = state.status === "ended";
      const winners = ended ? (state.winners || []).map((w) => w - 1) : [];
      const lead = ended ? winners : leaders(counts);
      const n = state.options.length;

      let foot;
      if (ended) {
        foot = !winners.length
          ? `<div class="ov-foot poll-foot"><span>No votes</span><span class="hub-muted">0 votes</span></div>`
          : `<div class="ov-win poll-foot"><span class="ov-trophy">🏆</span><span class="poll-win-text">${
              winners.length > 1 ? "It's a tie!" : `Winner: ${h.esc(state.options[winners[0]])}`
            }</span><span class="poll-win-total hub-num">${h.fmt(total)} vote${total === 1 ? "" : "s"}</span></div>`;
      } else {
        foot = `<div class="ov-foot poll-foot"><span>Type <b class="ov-cmd">1</b>${n > 1 ? `-<b class="ov-cmd">${n}</b>` : ""} in chat to vote</span>
          <span class="hub-muted hub-num"><b class="poll-total">${h.fmt(total)}</b> vote${total === 1 ? "" : "s"}</span></div>`;
      }

      // Remember the old bar widths and numbers so a vote animates instead of jumping.
      const prevBars = fresh ? [] : Array.from(el.querySelectorAll(".poll-opt .hub-bar > i")).map((b) => b.style.width);
      const prevStats = fresh ? [] : Array.from(el.querySelectorAll(".poll-pct")).map((b) => b.textContent);

      el.innerHTML = `
        <div class="hub-card poll-card${ended ? ` poll-ended ${winners.length ? "gold" : "muted"}` : ""}${fresh ? "" : " poll-still"}">
          <div class="ov-head poll-top">
            <span class="hub-tag${ended ? (winners.length ? " gold" : " ghost") : ""}">${ended ? "Poll result" : "Poll"}</span>
            ${ended ? "" : `<span class="hub-dot"></span>`}
            <span class="ov-spacer"></span>
            <span class="ov-timer poll-time">${state.ends_at && !ended ? h.clock(h.secondsLeft(state.ends_at)) : ""}</span>
          </div>
          <h3 class="ov-title poll-q">${h.esc(state.question)}</h3>
          <div class="poll-opts">
            ${state.options.map((o, i) => {
              const c = counts[i] || 0;
              const cls = ended ? (winners.includes(i) ? " win" : " lose") : lead.includes(i) ? " lead" : "";
              return `<div class="poll-opt${cls}">
                <div class="poll-line">
                  <span class="poll-num">${i + 1}</span>
                  <span class="poll-label">${h.esc(o)}</span>
                  <span class="poll-stat hub-num"><small>${h.fmt(c)}</small><b class="poll-pct">${pct(c, total)}%</b></span>
                </div>
                <div class="hub-bar poll-bar${ended && winners.includes(i) ? " gold" : ""}"><i style="width:${pct(c, total)}%"></i></div>
              </div>`;
            }).join("")}
          </div>
          ${foot}
        </div>`;

      if (!fresh) {
        el.querySelectorAll(".poll-opt .hub-bar > i").forEach((b, i) => {
          if (prevBars[i] == null || prevBars[i] === b.style.width) return;
          const to = b.style.width;
          b.style.transition = "none";
          b.style.width = prevBars[i];
          void b.offsetWidth;
          b.style.transition = "";
          b.style.width = to;
        });
        el.querySelectorAll(".poll-pct").forEach((b, i) => {
          if (prevStats[i] != null && prevStats[i] !== b.textContent) b.classList.add("ov-bump");
        });
      }

      if (!ended && state.ends_at) {
        const timeEl = el.querySelector(".poll-time");
        const step = () => {
          const left = h.secondsLeft(state.ends_at);
          timeEl.textContent = h.clock(left);
          timeEl.classList.toggle("poll-hurry", left <= 10);
          timeEl.classList.toggle("hurry", left <= 10);
          if (left === 0) {
            clearInterval(countdown);
            h.tick();
          }
        };
        step();
        countdown = setInterval(step, 1000);
      }
      if (ended && state.hide_at) {
        const ms = Math.max(0, new Date(state.hide_at).getTime() - Date.now());
        hideTimer = setTimeout(() => {
          el.classList.remove("visible");
          el.innerHTML = "";
        }, Math.min(ms, 20000));
      }
    },
  });
})();
