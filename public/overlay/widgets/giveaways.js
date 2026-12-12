// giveaways overlay widget: entry card while open, name-spin reveal for winners, claim countdowns.
// Look: v2 "Broadcast" (dev/DESIGN.md).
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

    const n = Number(s.entries) || 0;
    const pad2 = (x) => String(x ?? "").padStart(2, "0");
    const pts = Number(s.prize_points) > 0 ? `<span class="v-meta gw-points">+<b>${h.fmt(s.prize_points)}</b> points</span>` : "";
    const prize = `<h3 class="v-display gw-prize v-stagger" style="--i:0">${h.esc(s.prize)}</h3>`;
    const entries = `<b class="v-big gw-count" data-v="${n}">${h.fmt(n)}</b><span class="v-meta">${n === 1 ? "entry" : "entries"}</span>`;
    let tab = "Giveaway";
    let right = "";
    let body = "";
    let foot = "";
    let tone = "";

    if (s.status === "open") {
      const extras = [];
      if (Number(s.entry_cost) > 0) extras.push(`${h.fmt(s.entry_cost)} pts to enter`);
      if (s.subs_only) extras.push("Subs only");
      if (Number(s.num_winners) > 1) extras.push(`${s.num_winners} winners`);
      if (s.ends_at) right = `<span class="v-meta">Closes in</span><span class="v-clock gw-clock" data-ends="${h.esc(s.ends_at)}"></span>`;
      else right = `<span class="v-meta">Open</span>`;
      body = `${prize}${pts || extras.length ? `<div class="gw-sub v-stagger" style="--i:1">${pts}${extras.map((x) => `<span class="v-meta">${h.esc(x)}</span>`).join("")}</div>` : ""}`;
      foot = `<footer class="v-foot gw-stats v-stagger" style="--i:2">
          <span class="v-meta">Type</span><b class="v-key">!join</b><span class="v-meta">to enter</span>
          <span class="v-spacer"></span>${entries}</footer>`;
    } else if (!winners.length) {
      tone = s.status === "ended" ? "mute" : "paper";
      right = `<span class="v-clock gw-wait">${s.status === "ended" ? "Final" : "Drawing"}</span>`;
      body = `${prize}${pts ? `<div class="gw-sub v-stagger" style="--i:1">${pts}</div>` : ""}`;
      foot = `<footer class="v-foot gw-stats v-stagger" style="--i:2">
          <span class="v-meta">${s.status === "ended" ? "Closed · No winner" : "Entries closed"}</span>
          <span class="v-spacer"></span>${entries}</footer>`;
    } else {
      tone = "gold";
      tab = winners.length > 1 ? "Winners" : "Winner";
      right = `<span class="v-meta">${h.fmt(n)} ${n === 1 ? "entry" : "entries"}</span>`;
      body = `${prize}${pts ? `<div class="gw-sub v-stagger" style="--i:1">${pts}</div>` : ""}`;
      foot = `<ol class="gw-slots">${winners
        .map(
          (w, i) => `<li class="v-row gw-slot" data-id="${w.id}" style="--i:${i + 2}">
              <span class="v-optno">${i + 1}</span><span class="gw-name v-display"></span>
              <span class="v-meta gw-status"></span><span class="v-clock gw-claim"></span></li>`,
        )
        .join("")}</ol>`;
    }
    el.innerHTML = `<section class="v-panel v-rule-left gw gw-${h.esc(s.status)}${tone ? ` ${tone}` : ""}">
      <header class="v-head">
        <b class="v-tab">${tab}</b>
        <span class="v-meta">${pad2(s.id)}</span>
        <span class="v-spacer"></span>
        ${right}
      </header>
      <div class="v-body">${body}</div>
      ${foot}
    </section>`;
    h.enter(el.querySelector(".v-panel"), fresh);
    const countEl = el.querySelector(".gw-count");
    if (countEl && prevCount != null && prevCount !== countEl.textContent) {
      h.countUp(countEl, n, { from: Number(prevCount.replace(/[^0-9]/g, "")) });
      countEl.classList.add("v-flash");
    }

    const pool = (Array.isArray(s.names) && s.names.length ? s.names : []).concat(winners.map((w) => w.username));
    const slots = Array.from(el.querySelectorAll(".gw-slot")).map((node) => {
      const w = winners.find((x) => String(x.id) === node.dataset.id);
      return { node, w, nameEl: node.querySelector(".gw-name"), statusEl: node.querySelector(".gw-status"), claimEl: node.querySelector(".gw-claim"), lastSwap: 0 };
    });
    const clockEl = el.querySelector(".gw-clock");

    function update() {
      const t = h.now();
      if (clockEl) {
        const left = h.secondsLeft(clockEl.dataset.ends);
        setText(clockEl, left > 0 ? h.clock(left) : "Closing");
        clockEl.classList.toggle("urgent", left <= 10);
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
          setClass(slot.node, "v-row gw-slot spinning");
          setText(slot.statusEl, "Drawing");
          setText(slot.claimEl, "");
          continue;
        }
        setText(slot.nameEl, w.username);
        setClass(slot.node, `v-row gw-slot ${w.status}${until && t - until < 1500 ? " landed v-flash" : ""}`);
        if (w.status === "pending") {
          const left = h.secondsLeft(w.claim_ends_at);
          setText(slot.statusEl, left > 0 ? "Claim in chat" : "Time up");
          setText(slot.claimEl, left > 0 ? h.clock(left) : "");
          slot.claimEl.classList.toggle("urgent", left > 0 && left <= 10);
          const key = `claim-${w.id}`;
          if (left <= 0 && !tickedFor[key]) {
            tickedFor[key] = true;
            h.tick();
          }
        } else if (w.status === "claimed") {
          setText(slot.statusEl, "Claimed");
          setText(slot.claimEl, "");
        } else if (w.status === "won") {
          setText(slot.statusEl, "Winner");
          setText(slot.claimEl, "");
        } else if (w.status === "no_show") {
          setText(slot.statusEl, "Not claimed");
          setText(slot.claimEl, "");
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
        el._gwHide = h.wipeOut(el, () => {
          el.classList.remove("visible");
          el.innerHTML = "";
        });
      }, wait);
    }
  }

  window.HubOverlay.register("giveaways", { zone: "center", render });
})();
