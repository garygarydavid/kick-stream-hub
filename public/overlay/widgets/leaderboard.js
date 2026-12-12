// leaderboard overlay widget (right zone): a top-10 board shown on demand, plus rank-up cards (~8 s each, in turn).
// Look: v2 "Broadcast" (dev/DESIGN.md).
(function () {
  const CARD_MS = 8000;
  const FRESH_MS = 25000; // rank-ups older than this (server time) are not shown (server keeps them 25 s)
  const seen = new Set(); // rank-up ids already queued (capped below: OBS runs this page for hours)
  const SEEN_MAX = 200;
  const queue = [];
  let cardTimer = null;
  let cardNow = null; // the rank-up currently showing
  let widgetEl = null;
  let h = null;

  function boardHtml(b) {
    const rows = Array.isArray(b.rows) ? b.rows : [];
    const isMsgs = b.board === "messages";
    const list = rows.length
      ? rows.map((r, i) => `
        <li class="v-row lb-row${r.rank === 1 ? " first" : ""}" style="--i:${i + 1}">
          <span class="v-optno lb-place${r.rank === 1 ? " win" : r.rank <= 3 ? " lead" : ""}">${r.rank}</span>
          <span class="lb-name">${h.esc(r.username)}</span>
          <b class="lb-val v-big">${h.fmt(isMsgs ? r.messages : r.points)}</b><span class="v-meta lb-unit">${isMsgs ? "msgs" : "pts"}</span>
        </li>`).join("")
      : `<li class="v-row lb-empty" style="--i:1"><span class="v-meta">No entries yet</span></li>`;
    return `<section class="v-panel v-rule-left gold lb-board">
      <header class="v-head">
        <b class="v-tab">Leaders</b>
        <span class="v-meta">${rows.length ? `Top ${rows.length} · ` : ""}${isMsgs ? "Messages" : "Points"}</span>
      </header>
      <div class="v-body">
        <h3 class="v-title lb-title v-stagger" style="--i:0">${h.esc(b.title || "Leaderboard")}</h3>
        <ol class="lb-list">${list}</ol>
      </div>
      <footer class="v-foot lb-foot v-stagger" style="--i:${rows.length + 1}">
        <span class="v-meta">Type</span><b class="v-key">!rank</b><span class="v-meta">for yours</span>
      </footer>
    </section>`;
  }

  function showNextCard() {
    const slot = widgetEl && widgetEl.querySelector(".lb-card-slot");
    if (!slot) return;
    cardNow = queue.shift() || null;
    if (!cardNow) {
      slot.innerHTML = "";
      cardTimer = null;
      // Nothing left to show: don't leave an empty widget in the zone.
      const board = widgetEl.querySelector(".lb-board-slot");
      if (!board || !board.innerHTML) widgetEl.classList.remove("visible");
      return;
    }
    slot.innerHTML = `<section class="v-panel v-rule-left gold lb-rankup">
      <header class="v-head"><b class="v-tab">Rank up</b><span class="v-meta">Chat rank</span></header>
      <div class="v-body lb-rk-body"><div class="lb-rk-name v-display v-stagger" style="--i:0">${h.esc(cardNow.username)}</div></div>
      <div class="v-paper-block lb-rk-tier v-stagger" style="--i:1"><span class="v-meta">Now</span><b class="v-display">${h.esc(cardNow.tier)}</b></div>
    </section>`;
    // Always a new card: play the full entrance (own class list, so the board's entrance memory is untouched).
    slot.firstElementChild.classList.add("v-enter");
    widgetEl.classList.add("visible");
    cardTimer = setTimeout(() => {
      cardTimer = h.wipeOut(slot, showNextCard);
    }, CARD_MS);
  }

  function render(el, s, helpers) {
    h = helpers;
    widgetEl = el;
    clearTimeout(el._lbHide);
    if (!el.querySelector(".lb-card-slot")) el.innerHTML = `<div class="lb-board-slot"></div><div class="lb-card-slot"></div>`;
    const boardSlot = el.querySelector(".lb-board-slot");
    // Server clock offset, so OBS's clock being off doesn't matter.
    const offset = Date.now() - (s && s.now ? new Date(s.now).getTime() : helpers.now());

    // Board
    const b = s && s.board;
    const left = b && b.until ? new Date(b.until).getTime() + offset - Date.now() : 0;
    if (b && left > 0) {
      // Only redraw when something changed (the overlay re-renders every 20 s; don't replay the animation).
      const html = boardHtml(b);
      if (boardSlot._html !== html) {
        const freshBoard = !boardSlot._html;
        boardSlot.innerHTML = html;
        boardSlot._html = html;
        h.enter(boardSlot.querySelector(".v-panel"), freshBoard);
      }
      el._lbHide = setTimeout(() => {
        el._lbHide = h.wipeOut(boardSlot, () => {
          boardSlot.innerHTML = "";
          boardSlot._html = "";
          if (!cardNow) el.classList.remove("visible");
        });
      }, left);
    } else {
      boardSlot.innerHTML = "";
      boardSlot._html = "";
    }

    // Rank-up cards (each one once)
    for (const r of (s && s.rankups) || []) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      // Sets iterate oldest first: drop the oldest ids. The server only keeps rank-ups ~25 s, so old ids never return.
      if (seen.size > SEEN_MAX) for (const id of seen) { seen.delete(id); if (seen.size <= SEEN_MAX / 2) break; }
      const age = Date.now() - offset - new Date(r.at).getTime();
      if (age < FRESH_MS) queue.push(r);
    }
    if (!cardNow && queue.length) {
      clearTimeout(cardTimer);
      showNextCard();
    }
    // The core hides the widget when the state is null; keep a playing card on screen.
    if (cardNow) setTimeout(() => el.classList.add("visible"), 0);
  }

  window.HubOverlay.register("leaderboard", { zone: "right", render });
})();
