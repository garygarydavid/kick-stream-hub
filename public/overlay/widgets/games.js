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

  function roundHtml(r, h) {
    const title = roundTitle(r);
    const prize = r.reward > 0 ? `<span class="games-prize">${h.fmt(r.reward)} pts</span>` : "";
    if (r.status === "open") {
      const left = h.secondsLeft(r.ends_at);
      const bigWord = r.kind === "word" ? " games-word" : "";
      return `<div class="hub-card games-card games-round">
        <h3><span>${title}</span>${prize}</h3>
        <div class="games-prompt${bigWord}">${h.esc(r.prompt)}</div>
        <div class="games-hint hub-muted">${roundHint(r)}</div>
        <div class="games-timer"><div class="games-bar"><i style="width:${pct(r)}%"></i></div>
          <b class="games-clock">${h.clock(left)}</b></div>
      </div>`;
    }
    if (r.status === "won") {
      return `<div class="hub-card games-card games-result games-win">
        <h3><span>${title} WINNER</span>${prize}</h3>
        <div class="games-winner">${h.esc(r.winner || "")}</div>
        <div class="hub-muted">Answer: <b class="games-answer">${h.esc(r.answer || "")}</b></div>
      </div>`;
    }
    return `<div class="hub-card games-card games-result games-timeout">
      <h3><span>${r.status === "timeout" ? "TIME'S UP" : "ROUND OVER"}</span></h3>
      <div class="hub-muted">The answer was</div>
      <div class="games-winner games-answer">${h.esc(r.answer || "")}</div>
    </div>`;
  }

  function pct(r) {
    const start = new Date(r.started_at).getTime();
    const end = new Date(r.ends_at).getTime();
    if (!(end > start)) return 0;
    return Math.max(0, Math.min(100, ((end - Date.now()) / (end - start)) * 100));
  }

  function eventHtml(e, h) {
    if (e.kind === "duel") {
      return `<div class="hub-card games-card games-event games-duel">
        <h3>DUEL</h3>
        <div class="games-event-line"><b>${h.esc(e.user)}</b> beat <b>${h.esc(e.other || "")}</b></div>
        <div class="games-event-amount">+${h.fmt(e.amount)} pts</div>
      </div>`;
    }
    return `<div class="hub-card games-card games-event games-bigwin">
      <h3>BIG WIN!</h3>
      <div class="games-event-line"><b>${h.esc(e.user)}</b> won a gamble</div>
      <div class="games-event-amount">+${h.fmt(e.amount)} pts</div>
    </div>`;
  }

  function render(el, state, h) {
    clearTimers(el);
    el.innerHTML = "";
    if (!state) return;
    const now = Date.now();
    const r = state.round;

    if (r) {
      const endedAt = r.ended_at ? new Date(r.ended_at).getTime() : 0;
      if (r.status === "open" || endedAt + RESULT_MS > now) {
        const box = document.createElement("div");
        box.innerHTML = roundHtml(r, h);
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
            }
            if (bar) bar.style.width = pct(r) + "%";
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
      el.appendChild(box);
      el._gamesTimers.push(setTimeout(() => box.remove(), shownUntil - now));
    }
  }

  window.HubOverlay.register("games", { zone: "left", render });
})();
