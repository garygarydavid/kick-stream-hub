// Screenshot the streamer dashboard with fake data, no server or Supabase needed.
// Usage: node dev/shoot-dashboard.mjs [shot ...]   (default: every shot below)
// Shots: login, home, home-idle, viewers, tts, settings, polls, predictions, giveaways, games, daily, leaderboard, hype,
//        home-poll-start, expired (login ran out), offline (server unreachable), busy (a button mid-request)
// Pictures go to /tmp/shots/dash-<shot>-<desktop|phone>.png (desktop 1440x900, phone 390x844), full page.
// With SLICES=1 it also saves screen-sized pieces to /tmp/shots/slices/.
// Fake API data lives in dev/fixtures/dashboard/: api.json (GET path -> response) and live-*.json (/api/live).
// Any string like "+90s" or "-3600s" in a fixture becomes an ISO time that many seconds from now.
// Writes (POST/PUT/PATCH/DELETE) answer from writes.json ("METHOD /path" -> response), else a sensible echo.
//
// Button checks: node dev/shoot-dashboard.mjs --flows [flow ...]
//   Presses every button / sends every form on every tab and Home card (phone size) and checks that exactly
//   the right requests (method, path, body) go to the server. Prints PASS/FAIL per flow. Also checks
//   double taps, login expiry and that refreshing stops while the page is hidden.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
let pw;
try { pw = require("playwright"); } catch { pw = require("/opt/node22/lib/node_modules/playwright"); }

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const PUB = path.join(ROOT, "public");
const FIX = path.join(ROOT, "dev/fixtures/dashboard");
const OUT = "/tmp/shots";
fs.mkdirSync(path.join(OUT, "slices"), { recursive: true });
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml" };

function load(name) {
  if (!fs.existsSync(path.join(FIX, name))) return {};
  const now = Date.now();
  return JSON.parse(fs.readFileSync(path.join(FIX, name), "utf8"), (_k, v) =>
    typeof v === "string" && /^[+-]\d+s$/.test(v) ? new Date(now + Number(v.slice(0, -1)) * 1000).toISOString() : v,
  );
}

// tab: which tab to open; live: which /api/live fixture; then: extra steps in the page.
const SHOTS = {
  login: { signedIn: false },
  home: { tab: "home", live: "live-busy.json" },
  "home-idle": { tab: "home", live: "live-quiet.json" },
  viewers: { tab: "viewers" },
  tts: { tab: "tts" },
  settings: { tab: "settings", toast: "Settings saved" },
  polls: { tab: "polls" },
  predictions: { tab: "predictions" },
  giveaways: { tab: "giveaways" },
  games: { tab: "games" },
  daily: { tab: "daily", then: async (page) => { await page.fill("#daily-lookup input[name=name]", "xXSuperLongUsername2024Xx"); await page.click("#daily-lookup button[type=submit]"); } },
  leaderboard: { tab: "leaderboard" },
  hype: { tab: "hype" },
  custom: { tab: "custom" },
  // Flow check: fill in the Home quick poll and press Start. Run with POSTS=1 to print what was sent.
  "home-poll-start": {
    tab: "home",
    live: "live-quiet.json",
    then: async (page) => {
      await page.fill('.poll-quick [name="q"]', "Best snack?");
      await page.click('.poll-quick [data-preset="one4"]');
      await page.selectOption('.poll-quick [name="timer"]', "60");
      await page.click('.poll-quick [type="submit"]');
    },
  },
};
Object.assign(SHOTS, {
  expired: { tab: "home", status: 401 },
  offline: { tab: "home", status: 503, allowErrors: true },
  busy: { tab: "tts", slowWrites: 5000, then: async (page) => { await page.click("#tts-skip"); } },
});
const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
};

// What the fake server answers to a write.
function writeResponse(method, p, body, api, writes) {
  const key = `${method} ${p}`;
  if (key in writes) return writes[key];
  if (p === "/api/settings") return { settings: { ...api["/api/status"].settings, ...body } };
  if (p.endsWith("/settings")) return { ok: true, settings: body };
  if (p === "/api/f/leaderboard/tiers") return { ok: true, tiers: body.tiers };
  if (p === "/api/f/daily/fix") return { viewer: { ...api["/api/f/daily/lookup"].viewer, ...body } };
  return { ok: true };
}

const fakeSupabase = (signedIn) => `window.supabase={createClient:()=>({
  auth:{
    getSession:async()=>({data:{session:${signedIn ? '{access_token:"test",user:{email:"gary@example.com"}}' : "null"}}}),
    onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),
    signOut:async()=>({error:null}),
    signInWithPassword:async()=>({data:{session:null},error:{message:"Invalid login credentials"}}),
  },
  channel:()=>{const c={on:()=>c,subscribe:()=>c};return c;},
})};
window.supabase.createClient=((make)=>(...a)=>{const c=make(...a);c.auth.refreshSession=async()=>({data:{session:null},error:{message:"Refresh token expired"}});return c;})(window.supabase.createClient);`;


/** Opens the dashboard with fake data. Returns the page plus logs of writes, GETs, dialogs and errors. */
async function openDashboard(browser, opts, shot) {
  const api = { ...load("api.json"), ...(shot.api || {}) };
  const writes = load("writes.json");
  const live = load(shot.live || "live-busy.json");
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  const log = { errors: [], missing: new Set(), writes: [], gets: [], dialogs: [] };
  page.on("pageerror", (e) => log.errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !/status of 401|SessionExpired/.test(m.text()) && log.errors.push(m.text()));
  page.on("dialog", (d) => {
    log.dialogs.push(d.message());
    return shot.acceptDialogs ? d.accept() : d.dismiss();
  });
  await page.route("**/*", async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.hostname.includes("jsdelivr")) return route.fulfill({ contentType: "text/javascript", body: fakeSupabase(shot.signedIn !== false) });
    if (u.hostname !== "hub.localhost") return route.abort();
    if (u.pathname === "/config.js") return route.fulfill({ contentType: "text/javascript", body: 'window.HUB_CONFIG={supabaseUrl:"https://x.supabase.co",supabaseKey:"x"};' });
    if (u.pathname.startsWith("/api/")) {
      if (shot.status) return route.fulfill({ status: shot.status, json: { error: shot.status === 401 ? "Please log in again" : "Service unavailable" } });
      if (req.method() !== "GET") {
        const raw = req.postData() || "";
        if (process.env.POSTS) console.log(`   ${req.method()} ${u.pathname} ${raw}`);
        let body = {};
        try { body = raw ? JSON.parse(raw) : {}; } catch { body = { _raw: raw }; }
        log.writes.push({ method: req.method(), path: u.pathname, body, raw });
        if (shot.slowWrites) await new Promise((r) => setTimeout(r, shot.slowWrites));
        return route.fulfill({ json: writeResponse(req.method(), u.pathname, body, api, writes) });
      }
      log.gets.push({ path: u.pathname + u.search, at: Date.now() });
      if (u.pathname === "/api/live") return route.fulfill({ json: live });
      if (u.pathname in api) return route.fulfill({ json: api[u.pathname] });
      log.missing.add(u.pathname);
      return route.fulfill({ status: 404, json: { error: `no fixture for ${u.pathname}` } });
    }
    const file = path.join(PUB, u.pathname.endsWith("/") ? u.pathname + "index.html" : u.pathname);
    if (!file.startsWith(PUB) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ contentType: TYPES[path.extname(file)] || "application/octet-stream", body: fs.readFileSync(file) });
  });
  await page.goto("http://hub.localhost/dashboard/");
  if (shot.tab && shot.tab !== "home") await page.click(`nav .tab[data-tab="${shot.tab}"]`);
  await page.waitForTimeout(700);
  return { ctx, page, log };
}

if (process.argv[2] === "--flows") {
  const { FLOWS } = await import("./fixtures/dashboard/flows.mjs");
  const wanted = process.argv.slice(3);
  const browser = await pw.chromium.launch();
  let bad = 0;
  for (const [name, flow] of Object.entries(FLOWS)) {
    if (wanted.length && !wanted.includes(name)) continue;
    const { ctx, page, log } = await openDashboard(browser, SIZES.phone, { acceptDialogs: true, ...flow });
    let problem = "";
    try {
      log.writes.length = 0;
      await flow.steps(page, log);
      await page.waitForTimeout(flow.settle ?? 500);
      const got = log.writes.filter((w) => w.path !== "/api/tick");
      if (flow.expect) {
        const exp = flow.expect;
        if (got.length !== exp.length) problem = `expected ${exp.length} write(s), got ${got.length}`;
        exp.forEach(([m, p, body], i) => {
          const g = got[i];
          if (!g) return;
          if (g.method !== m || g.path !== p) problem ||= `#${i + 1}: expected ${m} ${p}, got ${g.method} ${g.path}`;
          for (const [k, v] of Object.entries(body || {})) {
            if (JSON.stringify(g.body[k]) !== JSON.stringify(v)) problem ||= `#${i + 1} ${p}: ${k} = ${JSON.stringify(g.body[k])}, expected ${JSON.stringify(v)}`;
          }
        });
      }
      if (!problem && flow.check) problem = (await flow.check(page, log)) || "";
    } catch (e) {
      problem = String(e.message || e).split("\n")[0];
    }
    const errs = [...log.errors, ...(log.missing.size ? [`missing fixtures: ${[...log.missing].join(", ")}`] : [])];
    if (errs.length && !problem) problem = errs.join("; ");
    console.log(`${problem ? "FAIL" : "PASS"} ${name}${problem ? `\n     ${problem}` : ""}`);
    if (process.env.VERBOSE || problem) for (const w of log.writes) console.log(`       ${w.method} ${w.path} ${w.raw}`);
    if (problem) bad++;
    await ctx.close();
  }
  await browser.close();
  console.log(bad ? `${bad} flow(s) failed` : "all flows passed");
  process.exit(bad ? 1 : 0);
}

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SHOTS);
const browser = await pw.chromium.launch();
let failed = 0;
for (const name of names) {
  const shot = SHOTS[name];
  if (!shot) { console.log(`unknown shot ${name}`); failed++; continue; }
  for (const [size, opts] of Object.entries(SIZES)) {
    const { ctx, page, log } = await openDashboard(browser, opts, shot);
    const errors = log.errors;
    const missing = log.missing;
    if (shot.then) { await shot.then(page); await page.waitForTimeout(400); }
    if (shot.toast) await page.evaluate((t) => window.Hub.toast(t), shot.toast);
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    // Anything wider than the screen (sideways scrolling) is a bug on the phone.
    const wide = await page.evaluate(() => {
      const w = document.documentElement.clientWidth;
      if (document.documentElement.scrollWidth <= w) return [];
      return [...document.querySelectorAll("body *")]
        .filter((el) => el.offsetParent && el.getBoundingClientRect().right > w + 1 && !el.closest("nav, .scroll-x, [style*='overflow-x']"))
        .slice(0, 5)
        .map((el) => `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}.${[...el.classList].join(".")} right=${Math.round(el.getBoundingClientRect().right)}`);
    });
    const file = path.join(OUT, `dash-${name}-${size}.png`);
    await page.screenshot({ path: file, fullPage: true });
    // SLICES=1: also save screen-sized pieces of tall pages (easier to inspect than one long picture).
    if (process.env.SLICES) {
      const h = await page.evaluate(() => document.documentElement.scrollHeight);
      const { width, height } = opts.viewport;
      for (let y = 0, i = 1; y < h; y += height, i++) {
        await page.screenshot({ path: path.join(OUT, "slices", `dash-${name}-${size}-${i}.png`), fullPage: true, clip: { x: 0, y, width, height: Math.min(height, h - y) } });
      }
    }
    if (missing.size) errors.push(`missing fixtures: ${[...missing].join(", ")}`);
    const notes = [...errors, ...(wide.length ? [`page wider than screen: ${wide.join("; ")}`] : [])];
    console.log(`${errors.length ? "ERRORS" : wide.length ? "WIDE  " : "ok    "} ${file}${notes.length ? "\n   " + notes.join("\n   ") : ""}`);
    if (errors.length && !shot.allowErrors) failed++;
    await ctx.close();
  }
}
await browser.close();
process.exit(failed ? 1 : 0);
