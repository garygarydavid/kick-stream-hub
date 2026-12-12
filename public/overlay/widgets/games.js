// games overlay widget: trivia / word race round (question, prize, countdown, then the winner),
// plus short cards for big gamble wins and duel results. Uses window.HubOverlay.register (see overlay.js).
(function () {
  const RESULT_MS = 10000; // round result stays ~10 s
  const EVENT_MS = 8000; // big win / duel cards stay ~8 s
  const TITLES = { trivia: "TRIVIA", show: "WORD RACE", scramble: "SCRAMBLE" };

  function clearTimers(el) {
    (el._gamesTimers || []).forEach((t) => clearInterval(t));
    el._gamesTimers = [];
  }

  function roundTitle(r) {
    return r.kind === "trivia" ? TITLES.trivia : TITLES[r.mode] || TITLES.show;
  }

  function roundHint(r) {
    if (r.kind === "trivia") return "Type your answer in chat!";
    if (r.mode === "scramble") return "Unscramble it and type it in chat!";
    return "First to type it in chat wins!";
  }

  const TAGS = { trivia: "blue", show: "purple", scramble: "pink" };
  const ICONS = { trivia: "🧠", show: "⚡", scramble: "🔀" };

  function roundTag(r) {
    const k = r.kind === "trivia" ? "trivia" : TITLES[r.mode] ? r.mode : "show";
    return { cls: TAGS[k], icon: ICONS[k] };
  }

  function roundHtml(r, h) {
    const title = roundTitle(r);
    const t = roundTag(r);
    const prize = r.reward > 0 ? `<span class="games-prize hub-num">+${h.fmt(r.reward)} pts</span>` : "";
    if (r.status === "open") {
      const left = h.secondsLeft(r.ends_at);
      const bigWord = r.kind === "word" ? " games-word" : "";
      return `<div class="hub-card games-card games-round games-${t.cls}">
        <div class="ov-head"><span class="hub-tag ${t.cls}">${t.icon} ${title}</span><span class="ov-spacer"></span>${prize}</div>
        <div class="games-prompt${bigWord}">${h.esc(r.prompt)}</div>
        <div class="games-timer"><div class="hub-bar games-bar"><i style="width:${pct(r, h)}%"></i></div>
          <b class="ov-timer games-clock">${h.clock(left)}</b></div>
        <div class="ov-foot games-hint">${roundHint(r)}</div>
      </div>`;
    }
    if (r.status === "won") {
      return `<div class="hub-card gold games-card games-result games-win">
        <div class="ov-head"><span class="hub-tag gold">🏆 ${title} winner</span><span class="ov-spacer"></span>${prize}</div>
        <div class="games-winner">${h.esc(r.winner || "")}</div>
        <div class="games-answer-line">Answer: <b class="games-answer">${h.esc(r.answer || "")}</b></div>
      </div>`;
    }
    return `<div class="hub-card muted games-card games-result games-timeout">
      <div class="ov-head"><span class="hub-tag ghost">⏰ ${r.status === "timeout" ? "Time's up" : "Round over"}</span></div>
      <div class="hub-muted games-was">The answer was</div>
      <div class="games-winner games-answer">${h.esc(r.answer || "")}</div>
    </div>`;
  }

  function pct(r, h) {
    const start = new Date(r.started_at).getTime();
    const end = new Date(r.ends_at).getTime();
    if (!(end > start)) return 0;
    return Math.max(0, Math.min(100, ((end - h.now()) / (end - start)) * 100));
  }

  function eventHtml(e, h) {
    if (e.kind === "duel") {
      return `<div class="hub-card hot games-card games-event games-duel">
        <div class="ov-head"><span class="hub-tag pink">⚔️ Duel</span></div>
        <div class="games-event-line"><b>${h.esc(e.user)}</b> beat <b>${h.esc(e.other || "")}</b></div>
        <div class="games-event-amount hub-num">+${h.fmt(e.amount)} pts</div>
      </div>`;
    }
    return `<div class="hub-card gold games-card games-event games-bigwin">
      <div class="ov-head"><span class="hub-tag gold">💰 Big win!</span></div>
      <div class="games-event-line"><b>${h.esc(e.user)}</b> won a gamble</div>
      <div class="games-event-amount hub-num">+${h.fmt(e.amount)} pts</div>
    </div>`;
  }

  function render(el, state, h) {
    clearTimers(el);
    el.innerHTML = "";
    // Cards that were already on screen don't play their entrance again on a refresh.
    const prevSeen = el._gamesSeen || new Set();
    const seen = new Set();
    el._gamesSeen = seen;
    const still = (box, key) => {
      seen.add(key);
      if (prevSeen.has(key) && box.firstElementChild) box.firstElementChild.classList.add("games-still");
    };
    if (!state) return;
    const now = h.now(); // server time (the OBS clock may be off)
    const r = state.round;

    if (r) {
      const endedAt = r.ended_at ? new Date(r.ended_at).getTime() : 0;
      if (r.status === "open" || endedAt + RESULT_MS > now) {
        const box = document.createElement("div");
        box.innerHTML = roundHtml(r, h);
        still(box, `r${r.id}:${r.status}`);
        el.appendChild(box);
        if (r.status === "open") {
          let ticked = false;
          const t = setInterval(() => {
            const left = h.secondsLeft(r.ends_at);
            const clock = box.querySelector(".games-clock");
            const bar = box.querySelector(".games-bar i");
            if (clock) {
              clock.textContent = h.clock(left);
              clock.classList.toggle("games-hurry", left <= 5);
              clock.classList.toggle("hurry", left <= 5);
            }
            if (bar) bar.style.width = pct(r, h) + "%";
            if (left <= 0 && !ticked) {
              ticked = true;
              h.tick();
            }
          }, 250);
          el._gamesTimers.push(t);
        } else {
          el._gamesTimers.push(setTimeout(() => box.remove(), endedAt + RESULT_MS - now));
        }
      }
    }

    for (const e of state.events || []) {
      const shownUntil = new Date(e.at).getTime() + EVENT_MS;
      if (shownUntil <= now) continue;
      const box = document.createElement("div");
      box.innerHTML = eventHtml(e, h);
      still(box, `e${e.id}`);
      el.appendChild(box);
      el._gamesTimers.push(setTimeout(() => box.remove(), shownUntil - now));
    }
  }

  window.HubOverlay.register("games", { zone: "left", render });
})();
