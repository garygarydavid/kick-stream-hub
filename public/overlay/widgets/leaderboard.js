// leaderboard overlay widget (right zone): a top-10 board shown on demand, plus rank-up cards (~8 s each, in turn).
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

  const PLACE_CLASS = ["gold", "silver", "bronze"];

  function boardHtml(b) {
    const rows = Array.isArray(b.rows) ? b.rows : [];
    const isMsgs = b.board === "messages";
    const list = rows.length
      ? rows.map((r) => `
        <li class="lb-row ${PLACE_CLASS[r.rank - 1] || ""}" style="animation-delay:${200 + (r.rank - 1) * 70}ms">
          <span class="lb-place hub-num">${r.rank}</span>
          <span class="lb-emoji">${h.esc(r.emoji || "")}</span>
          <span class="lb-name">${h.esc(r.username)}</span>
          <span class="lb-val hub-num">${h.fmt(isMsgs ? r.messages : r.points)}<small>${isMsgs ? " msgs" : " pts"}</small></span>
        </li>`).join("")
      : `<li class="lb-empty"><span class="lb-empty-icon">🏁</span><b>Nobody yet</b><span class="hub-muted">Start chatting to claim #1!</span></li>`;
    return `<div class="hub-card gold lb-board">
      <div class="ov-head"><span class="hub-tag gold">🏆 Leaderboard</span><span class="ov-spacer"></span>${rows.length ? `<span class="hub-tag ghost">Top ${rows.length}</span>` : ""}</div>
      <h3 class="ov-title lb-title">${h.esc(b.title || "Leaderboard")}</h3>
      <ol class="lb-list">${list}</ol>
      <div class="ov-foot lb-foot"><span>Type <b class="ov-cmd">!rank</b> to see yours</span></div>
    </div>`;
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
    slot.innerHTML = `<div class="hub-card gold lb-rankup">
      <div class="lb-rk-rays"></div>
      <div class="lb-rk-emoji">${h.esc(cardNow.emoji || "🏆")}</div>
      <div class="lb-rk-body">
        <span class="hub-tag gold lb-rk-label">⬆ Rank up!</span>
        <div class="lb-rk-name">${h.esc(cardNow.username)}</div>
        <div class="lb-rk-tier">is now <b>${h.esc(cardNow.tier)}</b></div>
      </div>
    </div>`;
    widgetEl.classList.add("visible");
    cardTimer = setTimeout(showNextCard, CARD_MS);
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
        boardSlot.innerHTML = html;
        boardSlot._html = html;
      }
      el._lbHide = setTimeout(() => {
        boardSlot.innerHTML = "";
        boardSlot._html = "";
        if (!cardNow) el.classList.remove("visible");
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
