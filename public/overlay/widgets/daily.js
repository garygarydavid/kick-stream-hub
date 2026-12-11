// daily overlay widget: short celebration cards for streak milestones and new best streaks
// (one after another, ~8 s each), plus a small "Daily claims today" pill while live.
// Uses window.HubOverlay.register (see overlay.js).
(function () {
  const CARD_MS = 8000;
  const firstSeen = {}; // event id -> when this overlay first saw it (guards against clock drift)
  let last = { el: null, state: null, h: null };

  function clearTimers(el) {
    clearTimeout(el._dailyTimer);
    el._dailyTimer = null;
  }

  // Each card gets its own 8 s slot, starting when it happened or when the card before it ends.
  function schedule(events, now) {
    let prevEnd = 0;
    return events
      .slice()
      .sort((a, b) => a.id - b.id)
      .map((e) => {
        if (!firstSeen[e.id]) firstSeen[e.id] = now;
        const at = Math.min(new Date(e.at).getTime() || now, firstSeen[e.id]);
        const start = Math.max(at, prevEnd);
        prevEnd = start + CARD_MS;
        return { e, start, end: prevEnd };
      });
  }

  function cardHtml(e, h) {
    if (e.kind === "milestone") {
      return `<div class="hub-card daily-card daily-milestone">
        <div class="daily-flame">🔥</div>
        <div class="daily-body">
          <h3>${h.fmt(e.streak)}-DAY STREAK!</h3>
          <div class="daily-user">${h.esc(e.user)}</div>
          <div class="daily-reward">+${h.fmt(e.reward)} points <span class="hub-muted">(${h.fmt(e.bonus)} bonus)</span></div>
        </div>
      </div>`;
    }
    return `<div class="hub-card daily-card daily-best">
      <div class="daily-flame">🏆</div>
      <div class="daily-body">
        <h3>NEW BEST STREAK</h3>
        <div class="daily-user">${h.esc(e.user)}</div>
        <div class="daily-reward">${h.fmt(e.streak)} days in a row!</div>
      </div>
    </div>`;
  }

  function render(el, state, h) {
    clearTimers(el);
    last = { el, state, h };
    el.innerHTML = "";
    if (!state) return;
    const now = Date.now();
    const slots = schedule(state.events || [], now);
    const current = slots.find((s) => s.start <= now && now < s.end);
    const upcoming = slots.filter((s) => s.end > now).map((s) => (s.start > now ? s.start : s.end));

    if (current) el.insertAdjacentHTML("beforeend", cardHtml(current.e, h));
    if (state.pill && state.live && state.claims_today > 0) {
      el.insertAdjacentHTML(
        "beforeend",
        `<div class="daily-pill">🔥 Daily claims today: <b>${h.fmt(state.claims_today)}</b> <span>· type !daily</span></div>`,
      );
    }
    // Redraw when the current card ends or the next one starts.
    if (upcoming.length) {
      const next = Math.min(...upcoming);
      el._dailyTimer = setTimeout(() => last.el === el && render(el, last.state, last.h), Math.max(50, next - now + 20));
    }
  }

  window.HubOverlay.register("daily", { zone: "left", render });
})();
