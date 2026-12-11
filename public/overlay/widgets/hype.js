// hype overlay widget: hype meter bar (top of screen) with level, flames, boost badge and level-up celebration.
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

  const LABELS = { 2: "DOUBLE POINTS", 3: "TRIPLE POINTS", 4: "QUADRUPLE POINTS" };
  const boostLabel = (m) => LABELS[Number(m)] || `${Number(m)}x POINTS`;

  function flames(level, max, pct) {
    if (level >= max) return "🔥🔥🔥";
    if (pct >= 95) return "🔥🔥🔥";
    if (pct >= 85) return "🔥🔥";
    if (pct >= 70) return "🔥";
    return "";
  }

  function hide(el) {
    clearInterval(anim);
    anim = null;
    el.innerHTML = "";
    el.classList.remove("visible");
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
        return;
      }
      // Server clock offset, so countdowns and the drain match the server.
      const offset = (state.now ? new Date(state.now).getTime() : Date.now()) - Date.now();
      const now = () => Date.now() + offset;
      const left = (iso) => Math.max(0, Math.round((new Date(iso).getTime() - now()) / 1000));

      if (state.mode === "boost") {
        el.innerHTML = `<div class="hype-solo"><span class="hype-boost">${h.esc(boostLabel(state.boost.multiplier))} <b class="hype-boost-clock">${h.clock(left(state.boost.until))}</b></span></div>`;
        const c = el.querySelector(".hype-boost-clock");
        anim = setInterval(() => {
          const s = left(state.boost.until);
          c.textContent = h.clock(s);
          if (s <= 0) hide(el);
        }, 1000);
        return;
      }

      if (state.mode === "ended") {
        const since = (now() - new Date(state.ended_at).getTime()) / 1000;
        el.innerHTML = `
          <div class="hub-card hype-card hype-ended">
            <div class="hype-over">HYPE TRAIN OVER</div>
            <div class="hype-over-sub">Peak: <b>level ${h.esc(state.peak_level)}</b>${state.points_paid > 0 ? ` · ${h.fmt(state.points_paid)} points paid out` : ""} · Thanks chat!</div>
          </div>`;
        hideTimer = setTimeout(() => hide(el), Math.max(0, ENDED_SECONDS - since) * 1000);
        return;
      }

      // ---------- meter ----------
      const fresh = state.session_id !== lastSession;
      lastSession = state.session_id;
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
            until: Date.now() + CELEBRATE_MS,
            html: `<div class="hype-cele-title">${lu.level >= max ? "MAX HYPE!" : `LEVEL ${h.esc(lu.level)}!`}</div>
                   ${bits.length ? `<div class="hype-cele-sub">${bits.map(h.esc).join(" · ")}</div>` : ""}`,
          };
        }
      }
      const showCele = celebration && celebration.until > Date.now() && celebration.key.startsWith(`${state.session_id}:`);

      el.innerHTML = `
        <div class="hub-card hype-card${fresh ? "" : " hype-still"}">
          <div class="hype-head">
            <span class="hype-lvl">HYPE <b class="hype-lvl-n"></b></span>
            <span class="hype-flames"></span>
            <span class="hype-spacer"></span>
            ${state.boost ? `<span class="hype-boost">${h.esc(boostLabel(state.boost.multiplier))} <b class="hype-boost-clock"></b></span>` : ""}
          </div>
          <div class="hype-bar"><div class="hype-fill"></div><div class="hype-pct"></div></div>
          ${showCele ? `<div class="hype-cele${celebration.shown ? " hype-cele-still" : ""}">${celebration.html}</div>` : ""}
        </div>`;
      if (showCele) celebration.shown = true;

      const card = el.querySelector(".hype-card");
      const lvlEl = el.querySelector(".hype-lvl-n");
      const flamesEl = el.querySelector(".hype-flames");
      const fill = el.querySelector(".hype-fill");
      const pctEl = el.querySelector(".hype-pct");
      const boostClock = el.querySelector(".hype-boost-clock");
      const boostEl = el.querySelector(".hype-boost");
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
        lvlEl.textContent = atMax ? "MAX" : `LV ${shownLevel}`;
        fill.style.width = `${atMax ? 100 : pct}%`;
        pctEl.textContent = atMax ? "MAX" : `${Math.floor(pct)}% to LV ${shownLevel + 1}`;
        const f = flames(shownLevel, max, atMax ? 100 : pct);
        flamesEl.textContent = f;
        card.classList.toggle("hype-hot", f.length > 0);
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
