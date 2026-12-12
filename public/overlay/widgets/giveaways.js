// giveaways overlay widget: entry card while open, name-spin reveal for winners, claim countdowns.
(function () {
  const REVEAL_MS = 3000; // how long the name "spin" lasts
  const FRESH_MS = 12000; // winners drawn more recently than this get the spin (on first load)
  const LINGER_MS = 20000; // hide this long after the giveaway ends
  const revealUntil = {}; // winner id -> time (ms) the spin ends; 0 = no spin
  const tickedFor = {}; // countdown keys we already asked the server to tick for
  let firstRender = true;
  let lastKey = null; // only animate the card in when the giveaway or its stage changes, not on every !join

  // Only touch the DOM when something actually changed (update() runs many times a second).
  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }
  function setClass(node, cls) {
    if (node.className !== cls) node.className = cls;
  }

  // OBS keeps this page open for hours: forget the oldest entries of a lookup table once it gets big.
  function trim(obj, max = 300) {
    const keys = Object.keys(obj);
    if (keys.length > max) for (const k of keys.slice(0, keys.length - max / 2)) delete obj[k];
  }

  function ms(iso) {
    return iso ? new Date(iso).getTime() : 0;
  }

  function render(el, s, h) {
    clearInterval(el._gwTimer);
    clearTimeout(el._gwHide);
    if (!s) {
      el.innerHTML = "";
      lastKey = null;
      return;
    }
    const now = h.now(); // server time (the OBS clock may be off)
    const winners = Array.isArray(s.winners) ? s.winners : [];

    // Decide which winners get the reveal spin (each only once).
    for (const w of winners) {
      if (w.id in revealUntil) continue;
      const fresh = now - ms(w.drawn_at) < FRESH_MS;
      revealUntil[w.id] = !firstRender || fresh ? now + REVEAL_MS : 0;
    }
    firstRender = false;
    trim(revealUntil);
    trim(tickedFor);

    const key = `${s.id}:${s.status}:${winners.map((w) => w.id).join(",")}`;
    const fresh = key !== lastKey;
    lastKey = key;
    const prevCount = fresh ? null : (el.querySelector(".gw-count") || {}).textContent;

    const pts = Number(s.prize_points) > 0 ? `<div class="gw-points hub-num">+${h.fmt(s.prize_points)} points</div>` : "";
    const head = `<div class="gw-prize">${h.esc(s.prize)}</div>${pts}`;
    const entries = `<span class="gw-entries"><b class="gw-count hub-num">${h.fmt(s.entries)}</b> ${Number(s.entries) === 1 ? "entry" : "entries"}</span>`;
    let body;
    let tone = "gold";

    if (s.status === "open") {
      const extras = [];
      if (Number(s.entry_cost) > 0) extras.push(`${h.fmt(s.entry_cost)} points to enter`);
      if (s.subs_only) extras.push("Subscribers only");
      if (Number(s.num_winners) > 1) extras.push(`${s.num_winners} winners`);
      body = `
        <div class="ov-head gw-head"><span class="hub-tag gold">🎁 Giveaway</span><span class="hub-dot"></span></div>${head}
        ${extras.length ? `<div class="gw-extras">${extras.map((x) => `<span class="hub-tag ghost">${h.esc(x)}</span>`).join("")}</div>` : ""}
        <div class="gw-join">Type <b class="ov-cmd">!join</b> to enter</div>
        <div class="ov-foot gw-stats">${entries}
          ${s.ends_at ? `<span class="ov-timer gw-clock" data-ends="${h.esc(s.ends_at)}"></span>` : ""}</div>`;
    } else if (!winners.length) {
      tone = s.status === "ended" ? "muted" : "purple";
      body = `
        <div class="ov-head gw-head"><span class="hub-tag ${s.status === "ended" ? "ghost" : "purple"}">🎁 Giveaway</span></div>${head}
        <div class="gw-join gw-shut">Entries closed</div>
        <div class="ov-foot gw-stats">${entries}
          <span class="gw-wait">${s.status === "ended" ? "No winner" : "Drawing soon..."}</span></div>`;
    } else {
      body = `
        <div class="ov-head gw-head"><span class="hub-tag gold">🏆 ${winners.length > 1 ? "Winners" : "Winner"}</span></div>${head}
        <div class="gw-slots">${winners
          .map(
            (w) => `<div class="gw-slot" data-id="${w.id}">
              <div class="gw-name"></div><div class="gw-status"></div></div>`,
          )
          .join("")}</div>`;
    }
    el.innerHTML = `<div class="hub-card ${tone} gw gw-${h.esc(s.status)}${fresh ? "" : " gw-still"}">${body}</div>`;
    const countEl = el.querySelector(".gw-count");
    if (countEl && prevCount != null && prevCount !== countEl.textContent) countEl.classList.add("ov-bump");

    const pool = (Array.isArray(s.names) && s.names.length ? s.names : []).concat(winners.map((w) => w.username));
    const slots = Array.from(el.querySelectorAll(".gw-slot")).map((node) => {
      const w = winners.find((x) => String(x.id) === node.dataset.id);
      return { node, w, nameEl: node.querySelector(".gw-name"), statusEl: node.querySelector(".gw-status"), lastSwap: 0 };
    });
    const clockEl = el.querySelector(".gw-clock");

    function update() {
      const t = h.now();
      if (clockEl) {
        const left = h.secondsLeft(clockEl.dataset.ends);
        setText(clockEl, left > 0 ? `Closes in ${h.clock(left)}` : "Closing...");
        clockEl.classList.toggle("hurry", left <= 10);
        const key = `close-${s.id}`;
        if (left <= 0 && !tickedFor[key]) {
          tickedFor[key] = true;
          h.tick();
        }
      }
      for (const slot of slots) {
        const w = slot.w;
        const until = revealUntil[w.id] || 0;
        if (t < until) {
          // Spin: swap names fast at first, slowing down towards the end.
          const progress = 1 - (until - t) / REVEAL_MS;
          if (t - slot.lastSwap > 50 + 350 * progress * progress) {
            slot.lastSwap = t;
            const others = pool.length > 1 ? pool.filter((n) => n !== slot.nameEl.textContent) : pool;
            slot.nameEl.textContent = others[Math.floor(Math.random() * others.length)] || w.username;
          }
          setClass(slot.node, "gw-slot spinning");
          setText(slot.statusEl, "");
          continue;
        }
        setText(slot.nameEl, w.username);
        setClass(slot.node, `gw-slot ${w.status}${until && t - until < 1500 ? " landed" : ""}`);
        if (w.status === "pending") {
          const left = h.secondsLeft(w.claim_ends_at);
          setText(slot.statusEl, left > 0 ? `Type in chat to claim! ${h.clock(left)}` : "Time's up...");
          const key = `claim-${w.id}`;
          if (left <= 0 && !tickedFor[key]) {
            tickedFor[key] = true;
            h.tick();
          }
        } else if (w.status === "claimed") {
          setText(slot.statusEl, "Claimed! GG");
        } else if (w.status === "won") {
          setText(slot.statusEl, "Winner! GG");
        } else if (w.status === "no_show") {
          setText(slot.statusEl, "Didn't claim in time");
        }
      }
    }
    update();
    // Fast only while a name spins (and lands); otherwise a countdown needs just a few updates a second.
    const spinsUntil = Math.max(0, ...slots.map((x) => (revealUntil[x.w.id] || 0) + 1600));
    if (spinsUntil > h.now()) {
      el._gwTimer = setInterval(() => {
        update();
        if (h.now() > spinsUntil) {
          clearInterval(el._gwTimer);
          el._gwTimer = setInterval(update, 250);
        }
      }, 80);
    } else {
      el._gwTimer = setInterval(update, 250);
    }

    // Hide by ourselves once a finished giveaway has been shown long enough.
    if (s.status === "ended") {
      const spinLeft = Math.max(0, ...winners.map((w) => (revealUntil[w.id] || 0) - h.now()));
      const wait = Math.max(ms(s.ended_at) + LINGER_MS - h.now(), spinLeft + 6000);
      el._gwHide = setTimeout(() => {
        clearInterval(el._gwTimer);
        el.classList.remove("visible");
        el.innerHTML = "";
      }, wait);
    }
  }

  window.HubOverlay.register("giveaways", { zone: "center", render });
})();
