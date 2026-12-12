// daily overlay widget: short celebration cards for streak milestones and new best streaks
// (one after another, ~8 s each), plus a small "Daily claims today" pill while live.
// Uses window.HubOverlay.register (see overlay.js).
(function () {
  const CARD_MS = 8000;
  const firstSeen = {}; // event id -> when this overlay first saw it (guards against clock drift)
  let last = { el: null, state: null, h: null };
  let shownCardId = null; // card on screen last render: don't replay its entrance on a refresh
  let shownClaims = null; // pill count on screen last render (null = no pill)

  function clearTimers(el) {
    clearTimeout(el._dailyTimer);
    el._dailyTimer = null;
  }

  // Each card gets its own 8 s slot, starting when it happened or when the card before it ends.
  function schedule(events, now) {
    // OBS keeps this page open for hours: forget old ids (numeric keys iterate in ascending order, oldest first).
    const ids = Object.keys(firstSeen);
    if (ids.length > 300) for (const id of ids.slice(0, ids.length - 150)) delete firstSeen[id];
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
      return `<div class="hub-card hot daily-card daily-milestone">
        <div class="daily-flame"><span>🔥</span></div>
        <div class="daily-body">
          <div class="daily-tags"><span class="hub-tag pink">Streak milestone</span></div>
          <h3><span class="hub-num">${h.fmt(e.streak)}</span>-DAY STREAK!</h3>
          <div class="daily-user">${h.esc(e.user)}</div>
          <div class="daily-reward">+<span class="hub-num">${h.fmt(e.reward)}</span> points <span class="daily-bonus">incl. ${h.fmt(e.bonus)} bonus</span></div>
        </div>
      </div>`;
    }
    return `<div class="hub-card gold daily-card daily-best">
      <div class="daily-flame"><span>🏆</span></div>
      <div class="daily-body">
        <div class="daily-tags"><span class="hub-tag gold">New record</span></div>
        <h3>NEW BEST STREAK!</h3>
        <div class="daily-user">${h.esc(e.user)}</div>
        <div class="daily-reward"><span class="hub-num">${h.fmt(e.streak)}</span> days in a row!</div>
      </div>
    </div>`;
  }

  function render(el, state, h) {
    clearTimers(el);
    last = { el, state, h };
    el.innerHTML = "";
    if (!state) {
      shownCardId = null;
      shownClaims = null;
      return;
    }
    const now = h.now(); // server time (the OBS clock may be off)
    const slots = schedule(state.events || [], now);
    const current = slots.find((s) => s.start <= now && now < s.end);
    const upcoming = slots.filter((s) => s.end > now).map((s) => (s.start > now ? s.start : s.end));

    if (current) {
      el.insertAdjacentHTML("beforeend", cardHtml(current.e, h));
      if (current.e.id === shownCardId) el.lastElementChild.classList.add("daily-still");
    }
    shownCardId = current ? current.e.id : null;
    const pill = state.pill && state.live && state.claims_today > 0;
    if (pill) {
      const still = shownClaims !== null;
      const bump = still && shownClaims !== state.claims_today;
      el.insertAdjacentHTML(
        "beforeend",
        `<div class="daily-pill${still ? " daily-still" : ""}${bump ? " daily-bump" : ""}"><span class="daily-pill-icon">🔥</span><span class="daily-pill-label">Daily claims today</span><b class="hub-num">${h.fmt(state.claims_today)}</b><span class="daily-pill-cmd">type <b class="ov-cmd">!daily</b></span></div>`,
      );
    }
    shownClaims = pill ? state.claims_today : null;
    // Redraw when the current card ends or the next one starts.
    if (upcoming.length) {
      const next = Math.min(...upcoming);
      el._dailyTimer = setTimeout(() => last.el === el && render(el, last.state, last.h), Math.max(50, next - now + 20));
    }
  }

  window.HubOverlay.register("daily", { zone: "left", render });
})();
