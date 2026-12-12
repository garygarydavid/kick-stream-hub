// daily overlay widget: short celebration cards for streak milestones and new best streaks
// (one after another, ~8 s each), plus a small "claims today" strip while live.
// Uses window.HubOverlay.register (see overlay.js). Look: v2 "Broadcast" (dev/DESIGN.md).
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

  // Entrance per element (card id / pill), timed here so one never replays or cuts the other's entrance.
  const enterAt = {};
  function enterOwn(node, key, fresh) {
    if (!node) return;
    if (fresh || enterAt[key] == null) enterAt[key] = performance.now();
    const elapsed = performance.now() - enterAt[key];
    if (elapsed >= 1200) return;
    node.style.setProperty("--v-elapsed", `${Math.round(elapsed)}ms`);
    node.classList.add("v-enter");
  }

  function cardHtml(e, h) {
    const best = e.kind !== "milestone";
    const foot = best
      ? `<span class="v-meta">Personal best</span>`
      : `<b class="v-big daily-pts">+${h.fmt(e.reward)}</b><span class="v-meta">pts</span>${e.bonus ? `<span class="v-spacer"></span><span class="v-meta daily-bonus">Incl. <b>${h.fmt(e.bonus)}</b> bonus</span>` : ""}`;
    return `<section class="v-panel v-rule-left ${best ? "gold daily-best" : "heat daily-milestone"} daily-card">
      <header class="v-head"><b class="v-tab">${best ? "Record" : "Streak"}</b><span class="v-meta">${best ? "New best streak" : "Milestone"}</span></header>
      <div class="v-body daily-body">
        <b class="daily-n v-big v-stagger" style="--i:0">${h.fmt(e.streak)}</b>
        <div class="daily-who v-stagger" style="--i:1"><span class="v-meta">Day streak</span><span class="daily-user">${h.esc(e.user)}</span></div>
      </div>
      <footer class="v-foot v-stagger" style="--i:2">${foot}</footer>
    </section>`;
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
      enterOwn(el.lastElementChild, `c${current.e.id}`, current.e.id !== shownCardId);
    }
    shownCardId = current ? current.e.id : null;
    const pill = state.pill && state.live && state.claims_today > 0;
    if (pill) {
      const still = shownClaims !== null;
      const bump = still && shownClaims !== state.claims_today;
      el.insertAdjacentHTML(
        "beforeend",
        `<section class="v-panel v-rule-left daily-pill"><header class="v-head">
          <b class="v-tab">Daily</b><span class="v-meta daily-pill-label">Claims today</span>
          <b class="v-big daily-pill-n">${h.fmt(state.claims_today)}</b>
          <span class="v-spacer"></span><b class="v-key">!daily</b>
        </header></section>`,
      );
      const pillEl = el.lastElementChild;
      enterOwn(pillEl, "pill", !still);
      if (bump) {
        const n = pillEl.querySelector(".daily-pill-n");
        h.countUp(n, Number(state.claims_today) || 0, { from: Number(shownClaims) || 0 });
        n.classList.add("v-flash");
      }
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
