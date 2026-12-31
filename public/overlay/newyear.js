// New Year's Eve strip: midnight arriving around the world, ending with New York.
// Runs by itself (no server state) and is only on screen from the first midnight on Earth until
// 30 minutes after New York's. After that it does nothing: delete it or update YEAR next December.
(() => {
  const YEAR = 2027;
  // [place, hours ahead of UTC on that night], in the order midnight arrives.
  const PLACES = [
    ["Kiribati", 14], ["Auckland", 13], ["Fiji", 12], ["Sydney", 11], ["Brisbane", 10], ["Tokyo", 9],
    ["Beijing", 8], ["Bangkok", 7], ["Dhaka", 6], ["India", 5.5], ["Pakistan", 5], ["Kabul", 4.5],
    ["Dubai", 4], ["Tehran", 3.5], ["Moscow", 3], ["Athens", 2], ["Paris", 1], ["London", 0],
    ["Azores", -1], ["Greenland", -2], ["Rio", -3], ["St. John's", -3.5], ["Puerto Rico", -4], ["New York", -5],
  ];
  const HOUR = 3600000;
  const STOPS = PLACES.map(([name, off]) => ({ name, at: Date.UTC(YEAR, 0, 1) - off * HOUR }));
  const LAST = STOPS.length - 1;
  const END = STOPS[LAST].at + HOUR / 2;
  const CHEER_MS = 60000; // how long "Happy New Year" stays up for each place
  const GAP = 18; // least space between two labels

  const root = document.getElementById("newyear");
  const $q = (s) => root.querySelector(s);
  const pad = (n) => String(n).padStart(2, "0");
  const set = (el, text) => el.textContent !== text && (el.textContent = text);

  /** Clock time in New York (UTC-5 that night). */
  function eastern(ms, seconds) {
    const d = new Date(ms - 5 * HOUR);
    const h = d.getUTCHours();
    const m = d.getUTCMinutes();
    const tail = seconds ? `:${pad(m)}:${pad(d.getUTCSeconds())}` : m ? `:${pad(m)}` : "";
    return `${h % 12 || 12}${tail} ${h < 12 ? "AM" : "PM"}`;
  }
  function countdown(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor(s / 60) % 60;
    return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
  }

  let hit = null; // index of the latest place already in the new year
  let first = 0; // leftmost place on the track
  let xs = []; // x of every place from `first` on

  function build() {
    root.innerHTML = `<section class="v-panel ny-panel">
      <div class="ny-next">
        <b class="v-tab ny-tab">${YEAR}</b>
        <div class="ny-what"><span class="v-meta ny-label"></span><b class="v-display ny-place"></b></div>
        <b class="v-big ny-count"></b>
      </div>
      <div class="ny-track">
        <div class="ny-line"></div><div class="ny-line ny-fill"></div>
        ${STOPS.map((s, i) => `<div class="ny-stop"><i></i><b>${s.name}</b><span>${i === LAST ? "Midnight" : eastern(s.at)}</span></div>`).join("")}
        <div class="ny-now"><b class="v-num"></b><i></i></div>
      </div>
    </section>`;
  }

  /** Spreads the remaining places over the track: by time, but never so close that labels touch. */
  function layout() {
    const els = [...root.querySelectorAll(".ny-stop")];
    first = Math.min(hit, LAST - 1);
    const shown = els.slice(first);
    const w = shown.map((el) => el.offsetWidth);
    const x0 = w[0] / 2;
    const width = $q(".ny-track").clientWidth - x0 - w[w.length - 1] / 2;
    const mins = shown.slice(1).map((_, i) => (w[i] + w[i + 1]) / 2 + GAP);
    const hours = shown.slice(1).map((_, i) => (STOPS[first + i + 1].at - STOPS[first + i].at) / HOUR);
    // Find the pixels per hour that fills the track once the short hops have their least width.
    let lo = 0;
    let hi = 5000;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (hours.reduce((sum, h, k) => sum + Math.max(mins[k], h * mid), 0) > width) hi = mid;
      else lo = mid;
    }
    xs = [x0];
    hours.forEach((h, k) => xs.push(xs[k] + Math.max(mins[k], h * lo)));
    els.forEach((el, i) => {
      el.style.transform = `translateX(${Math.round(i < first ? xs[0] : xs[i - first])}px) translateX(-50%)`;
      el.classList.toggle("gone", i < first);
      el.classList.toggle("done", i <= hit);
      el.classList.toggle("next", i === hit + 1);
    });
    const line = $q(".ny-line");
    line.style.left = `${xs[0]}px`;
    line.style.width = `${xs[xs.length - 1] - xs[0]}px`;
    $q(".ny-fill").style.left = `${xs[0]}px`;
  }

  function update() {
    const now = window.HubOverlay.now();
    const on = now >= STOPS[0].at && now < END;
    document.body.classList.toggle("newyear-on", on);
    if (!on) {
      if (hit !== null) root.innerHTML = "";
      hit = null;
      return;
    }
    const isNew = hit === null;
    if (isNew) build();
    const latest = STOPS.findLastIndex((s) => s.at <= now);
    if (latest !== hit) {
      hit = latest;
      layout();
    }
    if (isNew) window.HubOverlay.enter($q(".v-panel"), true);

    const done = hit === LAST;
    const cheer = done || now - STOPS[hit].at < CHEER_MS;
    const next = STOPS[Math.min(hit + 1, LAST)];
    $q(".ny-panel").classList.toggle("gold", cheer);
    set($q(".ny-label"), cheer ? "Happy New Year" : "Next New Year");
    set($q(".ny-place"), cheer ? STOPS[hit].name : next.name);
    set($q(".ny-count"), cheer ? "" : countdown(next.at - now));
    $q(".ny-count").classList.toggle("urgent", !done && next.at - now <= 10000);

    // The marker: exact position between the last place and the next one.
    const from = hit - first;
    const x = done ? xs[from] : xs[from] + ((now - STOPS[hit].at) / (next.at - STOPS[hit].at)) * (xs[from + 1] - xs[from]);
    const flag = $q(".ny-now b");
    set(flag, `${eastern(now, true)} ET`);
    $q(".ny-now").style.transform = `translateX(${x.toFixed(1)}px)`;
    $q(".ny-fill").style.width = `${(x - xs[0]).toFixed(1)}px`;
    // Keep the time inside the track when the marker is near an end.
    const half = flag.offsetWidth / 2;
    const max = $q(".ny-track").clientWidth;
    flag.style.transform = `translateX(${(Math.min(max - half, Math.max(half, x)) - x - half).toFixed(1)}px)`;
  }

  // Labels are measured, so lay out again once the fonts are in.
  Promise.all(['700 22px "Barlow Condensed"', '600 20px "Barlow Condensed"'].map((f) => document.fonts.load(f)))
    .then(() => hit !== null && layout())
    .catch(() => {});
  update();
  setInterval(update, 250);
})();
