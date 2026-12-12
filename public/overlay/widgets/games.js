// games overlay widget: trivia / word race round (question, prize, countdown, then the winner),
// plus short cards for big gamble wins and duel results. Uses window.HubOverlay.register (see overlay.js).
// Look: v2 "Broadcast" (dev/DESIGN.md).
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
    if (r.kind === "trivia") return "Type your answer in chat";
    if (r.mode === "scramble") return "Unscramble it in chat";
    return "First to type it wins";
  }

  const pad2 = (n) => String(n ?? "").padStart(2, "0");

  function head(tab, meta, right = "") {
    return `<header class="v-head"><b class="v-tab">${tab}</b><span class="v-meta">${meta}</span><span class="v-spacer"></span>${right}</header>`;
  }

  function roundHtml(r, h) {
    const title = roundTitle(r);
    const prize = r.reward > 0 ? ` · <b class="games-prize">+${h.fmt(r.reward)}</b> pts` : "";
    if (r.status === "open") {
      const left = h.secondsLeft(r.ends_at);
      const bigWord = r.kind === "word" ? " games-word v-display" : " v-title";
      return `<section class="v-panel v-rule-left games-card games-round">
        ${head(title, `${pad2(r.id)}${prize}`, `<b class="v-clock games-clock">${h.clock(left)}</b>`)}
        <div class="v-body">
          <div class="games-prompt${bigWord} v-stagger" style="--i:0">${h.esc(r.prompt)}</div>
          <div class="v-bar games-bar v-stagger" style="--i:1"><i style="width:${pct(r, h)}%"></i></div>
        </div>
        <footer class="v-foot games-hint v-stagger" style="--i:2"><span class="v-meta">${roundHint(r)}</span></footer>
      </section>`;
    }
    if (r.status === "won") {
      return `<section class="v-panel v-rule-left gold games-card games-result games-win">
        ${head("Winner", `${title}${prize}`)}
        <div class="v-paper-block games-winner-line v-stagger" style="--i:0">
          <span class="v-meta">Winner</span><span class="games-winner v-display">${h.esc(r.winner || "")}</span></div>
        <footer class="v-foot games-answer-line v-stagger" style="--i:1">
          <span class="v-meta">Answer</span><b class="games-answer">${h.esc(r.answer || "")}</b></footer>
      </section>`;
    }
    return `<section class="v-panel v-rule-left mute games-card games-result games-timeout">
      ${head(r.status === "timeout" ? "Time" : "Over", `${title} · No winner`)}
      <div class="v-body">
        <span class="v-meta games-was v-stagger" style="--i:0">The answer was</span>
        <div class="games-winner games-answer v-display v-stagger" style="--i:1">${h.esc(r.answer || "")}</div>
      </div>
    </section>`;
  }

  function pct(r, h) {
    const start = new Date(r.started_at).getTime();
    const end = new Date(r.ends_at).getTime();
    if (!(end > start)) return 0;
    return Math.max(0, Math.min(100, ((end - h.now()) / (end - start)) * 100));
  }

  function eventHtml(e, h) {
    const duel = e.kind === "duel";
    const line = duel
      ? `<b>${h.esc(e.user)}</b> <span class="v-meta">beat</span> <b>${h.esc(e.other || "")}</b>`
      : `<b>${h.esc(e.user)}</b> <span class="v-meta">won a gamble</span>`;
    return `<section class="v-panel v-rule-left ${duel ? "heat games-duel" : "gold games-bigwin"} games-card games-event">
      ${head(duel ? "Duel" : "Big win", duel ? "Result" : "Gamble")}
      <div class="v-body games-event-body">
        <div class="games-event-line v-stagger" style="--i:0">${line}</div>
        <b class="games-event-amount v-big v-stagger" style="--i:1">+${h.fmt(e.amount)}<span class="v-meta">pts</span></b>
      </div>
    </section>`;
  }

  function render(el, state, h) {
    clearTimers(el);
    el.innerHTML = "";
    // Cards that were already on screen don't play their entrance again on a refresh.
    // Each card keeps its own entrance start time, so a new card never replays (or cuts) the others'.
    const prevSeen = el._gamesSeen || new Map();
    const seen = new Map();
    el._gamesSeen = seen;
    const still = (box, key) => {
      const panel = box.firstElementChild;
      const t0 = prevSeen.has(key) ? prevSeen.get(key) : performance.now();
      seen.set(key, t0);
      const elapsed = performance.now() - t0;
      if (!panel || elapsed >= 1200) return;
      panel.style.setProperty("--v-elapsed", `${Math.round(elapsed)}ms`);
      panel.classList.add("v-enter");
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
              clock.classList.toggle("urgent", left <= 10);
            }
            if (bar) {
              bar.style.width = pct(r, h) + "%";
              bar.parentElement.classList.toggle("heat", left <= 10);
            }
            if (left <= 0 && !ticked) {
              ticked = true;
              h.tick();
            }
          }, 250);
          el._gamesTimers.push(t);
        } else {
          el._gamesTimers.push(setTimeout(() => h.wipeOut(box, () => box.remove()), endedAt + RESULT_MS - now));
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
      el._gamesTimers.push(setTimeout(() => h.wipeOut(box, () => box.remove()), shownUntil - now));
    }
  }

  window.HubOverlay.register("games", { zone: "left", render });
})();
