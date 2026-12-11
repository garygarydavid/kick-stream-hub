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
          ? "No votes"
          : winners.length > 1
            ? "It's a tie!"
            : `Winner: ${h.esc(state.options[winners[0]])}`;
      } else {
        foot = `Type <b>1</b>${n > 1 ? `-<b>${n}</b>` : ""} in chat to vote`;
      }

      el.innerHTML = `
        <div class="hub-card poll-card${ended ? " poll-ended" : ""}${fresh ? "" : " poll-still"}">
          <div class="poll-top">
            <span class="poll-tag">${ended ? "POLL RESULT" : "POLL"}</span>
            <span class="poll-time">${state.ends_at && !ended ? h.clock(h.secondsLeft(state.ends_at)) : ""}</span>
          </div>
          <h3 class="poll-q">${h.esc(state.question)}</h3>
          <div class="poll-opts">
            ${state.options.map((o, i) => {
              const c = counts[i] || 0;
              const cls = ended ? (winners.includes(i) ? " win" : " lose") : lead.includes(i) ? " lead" : "";
              return `<div class="poll-opt${cls}">
                <div class="poll-fill" style="width:${pct(c, total)}%"></div>
                <span class="poll-num">${i + 1}</span>
                <span class="poll-label">${h.esc(o)}</span>
                <span class="poll-stat">${pct(c, total)}% <small>(${h.fmt(c)})</small></span>
              </div>`;
            }).join("")}
          </div>
          <div class="poll-foot">
            <span>${foot}</span>
            <span class="hub-muted">${h.fmt(total)} vote${total === 1 ? "" : "s"}</span>
          </div>
        </div>`;

      if (!ended && state.ends_at) {
        const timeEl = el.querySelector(".poll-time");
        const step = () => {
          const left = h.secondsLeft(state.ends_at);
          timeEl.textContent = h.clock(left);
          timeEl.classList.toggle("poll-hurry", left <= 10);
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
