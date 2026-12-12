// hype overlay widget: hype meter bar (top of screen) with level, heat marks, boost and level-up celebration.
// Look: v2 "Broadcast" (dev/DESIGN.md).
// The server only pushes when the level or whole percent changes; between pushes this widget drains the bar
// locally from decay_starts_at / decay_pct_per_sec. Uses window.HubOverlay.register (see overlay.js).
(() => {
  const ENDED_SECONDS = 12;
  const CELEBRATE_MS = 6500;
  let anim = null;
  let hideTimer = null;
  let celebrated = new Set();
  let celebration = null; // { key, html, until }
  let tickedFor = null;
  let lastSession = null;
  let lastFill = null; // { level, width } last drawn, so a new push animates the bar from where it was

  let lastKey = null; // what the panel showed last (mode + id), so a refresh never replays the entrance
  const boostLabel = (m) => `${Number(m)}x points`;

  // Heat marks (■) as the meter nears the next level: 0-3.
  function heat(level, max, pct) {
    if (level >= max) return 3;
    if (pct >= 95) return 3;
    if (pct >= 85) return 2;
    if (pct >= 70) return 1;
    return 0;
  }

  function hide(el, h) {
    clearInterval(anim);
    anim = null;
    hideTimer = h.wipeOut(el, () => {
      el.innerHTML = "";
      el.classList.remove("visible");
    });
  }

  window.HubOverlay.register("hype", {
    zone: "top",
    render(el, state, h) {
      clearInterval(anim);
      clearTimeout(hideTimer);
      anim = null;
      if (!state || state.mode === "idle") {
        // Idle: nothing on screen (the empty widget is hidden by hype.css).
        el.innerHTML = "";
        lastSession = null;
        lastKey = null;
        return;
      }
      // Server clock offset, so countdowns and the drain match the server.
      const offset = (state.now ? new Date(state.now).getTime() : h.now()) - Date.now();
      const now = () => Date.now() + offset;
      const left = (iso) => Math.max(0, Math.round((new Date(iso).getTime() - now()) / 1000));

      if (state.mode === "boost") {
        const key = `boost:${state.boost.until}`;
        const freshBoost = key !== lastKey;
        lastKey = key;
        el.innerHTML = `<div class="hype-solo"><section class="v-panel v-rule-left gold hype-solo-card">
          <header class="v-head">
            <b class="v-tab">Boost</b>
            <span class="v-meta">Active · <b class="hype-boost">${h.esc(boostLabel(state.boost.multiplier))}</b></span>
            <span class="v-spacer"></span>
            <span class="v-meta">Ends in</span><b class="v-clock hype-boost-clock">${h.clock(left(state.boost.until))}</b>
          </header>
        </section></div>`;
        h.enter(el.querySelector(".v-panel"), freshBoost);
        const c = el.querySelector(".hype-boost-clock");
        anim = setInterval(() => {
          const s = left(state.boost.until);
          c.textContent = h.clock(s);
          c.classList.toggle("urgent", s <= 10);
          if (s <= 0) hide(el, h);
        }, 1000);
        return;
      }

      if (state.mode === "ended") {
        const since = (now() - new Date(state.ended_at).getTime()) / 1000;
        const key = `ended:${state.session_id ?? state.ended_at}`;
        const freshEnd = key !== lastKey;
        lastKey = key;
        el.innerHTML = `
          <section class="v-panel v-rule-left mute hype-card hype-ended">
            <header class="v-head">
              <b class="v-tab">Hype train</b>
              <span class="v-meta">Over</span>
              <span class="v-spacer"></span>
              <span class="v-clock hype-final">Final</span>
            </header>
            <div class="v-body hype-over v-stagger" style="--i:0">
              <span class="v-meta">Peak</span><b class="v-big hype-over-lv">Level ${h.esc(state.peak_level)}</b>
              ${state.points_paid > 0 ? `<span class="v-spacer"></span><b class="v-big hype-paid">${h.fmt(state.points_paid)}</b><span class="v-meta">points paid out</span>` : ""}
            </div>
          </section>`;
        h.enter(el.querySelector(".v-panel"), freshEnd);
        hideTimer = setTimeout(() => hide(el, h), Math.max(0, ENDED_SECONDS - since) * 1000);
        return;
      }

      // ---------- meter ----------
      const fresh = state.session_id !== lastSession;
      lastSession = state.session_id;
      const meterKey = `meter:${state.session_id}`;
      const freshPanel = meterKey !== lastKey;
      lastKey = meterKey;
      const max = state.max_level || 5;
      const lu = state.levelup;
      if (lu) {
        const key = `${state.session_id}:${lu.level}`;
        const age = now() - new Date(lu.at).getTime();
        if (!celebrated.has(key) && age < 8000) {
          celebrated.add(key);
          if (celebrated.size > 50) celebrated = new Set([...celebrated].slice(-20));
          const bits = [];
          if (lu.points_each > 0 && lu.viewers > 0) bits.push(`+${h.fmt(lu.points_each)} points to ${h.fmt(lu.viewers)} chatter${lu.viewers === 1 ? "" : "s"}`);
          if (lu.boost_applied && lu.boost_multiplier > 1) bits.push(`${boostLabel(lu.boost_multiplier)} for ${lu.boost_minutes} min`);
          celebration = {
            key,
            until: now() + CELEBRATE_MS, // server time, like everything else here
            html: `<span class="v-meta">Level up</span><b class="hype-cele-title v-display">Level ${h.esc(lu.level)}${lu.level >= max ? " · Max" : ""}</b>
                   ${bits.length ? `<span class="hype-cele-sub v-meta">${bits.map(h.esc).join(" · ")}</span>` : ""}`,
          };
        }
      }
      const celeLeft = celebration ? celebration.until - now() : 0;
      const showCele = celeLeft > 0 && celebration.key.startsWith(`${state.session_id}:`);

      let pips = "";
      for (let i = 1; i <= max; i++) pips += `<i class="hype-pip" data-lv="${i}"></i>`;
      el.innerHTML = `
        <section class="v-panel v-rule-left heat hype-card">
          <header class="v-head">
            <b class="v-tab">Hype train</b>
            <span class="v-meta">Level <b class="hype-lvl-meta"></b> / ${max}</span>
            <span class="v-spacer"></span>
            ${state.boost ? `<span class="v-meta hype-boost"><b>${h.esc(boostLabel(state.boost.multiplier))}</b> <b class="hype-boost-clock"></b></span>` : ""}
            ${state.max_ends_at ? `<span class="v-meta">Ends in</span><b class="v-clock hype-time hype-time-n"></b>` : ""}
          </header>
          <div class="v-body hype-main">
            <div class="hype-lvl v-stagger" style="--i:0"><span class="v-meta hype-lvl-label">Level</span><b class="hype-lvl-n v-big"></b></div>
            <div class="hype-track v-stagger" style="--i:1">
              <div class="hype-bar"><div class="hype-fill"></div></div>
              <div class="hype-bar-label"><span class="hype-pips">${pips}</span><span class="hype-flames"></span><span class="v-spacer"></span><span class="v-meta hype-pct"></span></div>
            </div>
          </div>
          ${showCele ? `<div class="hype-cele v-paper-block${celebration.shown ? " hype-cele-still" : ""}" style="--cele-out:${Math.max(0, Math.round(celeLeft) - 300)}ms">${celebration.html}</div>` : ""}
        </section>`;
      h.enter(el.querySelector(".v-panel"), freshPanel);
      if (showCele) celebration.shown = true;

      const card = el.querySelector(".hype-card");
      const lvlEl = el.querySelector(".hype-lvl-n");
      const lvlMeta = el.querySelector(".hype-lvl-meta");
      const flamesEl = el.querySelector(".hype-flames");
      const fill = el.querySelector(".hype-fill");
      const pctEl = el.querySelector(".hype-pct");
      const boostClock = el.querySelector(".hype-boost-clock");
      const boostEl = el.querySelector(".hype-boost");
      const timeEl = el.querySelector(".hype-time-n");
      const lvlBox = el.querySelector(".hype-lvl");
      const pipEls = el.querySelectorAll(".hype-pip");
      // Where the bar was before this push (same session only), so the change animates instead of jumping.
      let from = fresh ? null : lastFill;
      let firstStep = true;
      const decayStart = state.decay_starts_at ? new Date(state.decay_starts_at).getTime() : Infinity;
      // state.pct already includes the drain up to state.now.
      const pushedAt = state.now ? new Date(state.now).getTime() : now();

      const step = () => {
        // Drain locally: decay_pct_per_sec of the bar per second, through levels, after decay_starts_at.
        const t = now();
        const drained = Math.max(0, (t - Math.max(decayStart, pushedAt)) / 1000) * (state.decay_pct_per_sec || 0);
        let level = state.level;
        let pct = state.pct;
        if (level >= max) { level = max - 1; pct = 100; } // full meter drains from the top of the last level
        pct -= drained;
        while (pct < 0 && level > 0) { level -= 1; pct += 100; }
        const empty = pct <= 0 && level === 0;
        pct = Math.max(0, pct);
        const atMax = state.level >= max && drained === 0;
        const shownLevel = atMax ? max : level;
        lvlEl.textContent = String(shownLevel);
        lvlMeta.textContent = String(shownLevel);
        const width = atMax ? 100 : pct;
        if (from) {
          // Start from the old width (0 after a level up, full after a level down), then transition.
          const start = shownLevel > from.level ? 0 : shownLevel < from.level ? 100 : from.width;
          fill.style.width = `${start}%`;
          void fill.offsetWidth;
          if (shownLevel !== from.level) {
            lvlBox.classList.remove("v-flash");
            void lvlBox.offsetWidth;
            lvlBox.classList.add("v-flash");
          }
          from = null;
        } else if (firstStep && fresh) {
          void fill.offsetWidth; // new train: grow the bar in from empty
        }
        firstStep = false;
        fill.style.width = `${width}%`;
        lastFill = { level: shownLevel, width };
        pipEls.forEach((p, i) => {
          p.classList.toggle("on", i + 1 <= shownLevel);
          p.classList.toggle("next", !atMax && i + 1 === shownLevel + 1);
        });
        if (timeEl) timeEl.textContent = h.clock(left(state.max_ends_at));
        pctEl.textContent = atMax ? "Max level" : `${Math.floor(pct)}% to level ${shownLevel + 1}`;
        const f = heat(shownLevel, max, atMax ? 100 : pct);
        const marks = "■".repeat(f);
        if (flamesEl.textContent !== marks) flamesEl.textContent = marks;
        card.classList.toggle("hype-hot", f > 0);
        card.classList.toggle("hype-max", atMax);
        if (boostClock && state.boost) {
          const s = left(state.boost.until);
          boostClock.textContent = h.clock(s);
          if (s <= 0 && boostEl) boostEl.remove();
        }
        // Drained or out of time: the server ends it and pushes the result.
        const over = empty || (state.max_ends_at && left(state.max_ends_at) <= 0);
        if (over && tickedFor !== state.session_id) {
          tickedFor = state.session_id;
          h.tick();
        }
      };
      step();
      anim = setInterval(step, 250);
    },
  });
})();
