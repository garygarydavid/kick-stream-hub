// Screenshot the OBS overlay with fake data, no server needed.
// Usage: node dev/shoot-overlay.mjs [fixtureName ...]   (default: every file in dev/fixtures/overlay)
// A fixture is JSON: { "features": { "<widget>": <state> }, "tts": { "username", "voice", "text" } | null, "wait": ms,
//   "serverOffsetMs": n }  (optional: the fake server's clock runs n ms ahead of this PC, sent in the Date header)
//   "at": ISO time  (optional: like serverOffsetMs, but the fake server's clock starts at this moment)
// BG=white or BG=black swaps the fake game for a flat background (worst cases for readability).
// Pictures go to /tmp/shots/overlay-<fixture>.png at 1920x1080 over a fake busy game background.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
let pw;
try { pw = require("playwright"); } catch { pw = require("/opt/node22/lib/node_modules/playwright"); }

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const PUB = path.join(ROOT, "public");
const FIX = path.join(ROOT, "dev/fixtures/overlay");
const OUT = process.env.BG ? `/tmp/shots-${process.env.BG}` : "/tmp/shots";
fs.mkdirSync(OUT, { recursive: true });
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml" };

const names = process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(FIX).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
const browser = await pw.chromium.launch();
let failed = 0;
const todo = [...names];
async function shootNext() {
  const name = todo.shift();
  if (!name) return;
  // Times in fixtures are relative: 2099-01-01T00:MM:SSZ means "now + MM:SS",
  // 2098-12-31T23:59:SSZ means "now - (60 - SS) seconds".
  const fx = JSON.parse(
    fs.readFileSync(path.join(FIX, `${name}.json`), "utf8")
      .replace(/2099-01-01T00:(\d\d):(\d\d)(?:\.000)?Z/g, (_, m, s2) => new Date(Date.now() + (m * 60 + +s2) * 1000).toISOString())
      .replace(/2098-12-31T23:59:(\d\d)Z/g, (_, s2) => new Date(Date.now() - (60 - s2) * 1000).toISOString()),
  );
  if (fx.at) fx.serverOffsetMs = Date.parse(fx.at) - Date.now();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (u.hostname.includes("jsdelivr")) {
      // Fake realtime: joins right away (like the real one) and never sends anything.
      return route.fulfill({
        contentType: "text/javascript",
        body: "window.supabase={createClient:()=>({channel:()=>{const c={on:()=>c,subscribe:(cb)=>{setTimeout(()=>cb&&cb('SUBSCRIBED'),50);return c;}};return c;},removeChannel:async()=>'ok'})};",
      });
    }
    if (u.hostname !== "hub.localhost") return route.abort();
    const headers = fx.serverOffsetMs ? { Date: new Date(Date.now() + fx.serverOffsetMs).toUTCString() } : {};
    if (u.pathname === "/api/overlay/config") return route.fulfill({ headers, json: { volume: 80, supabaseUrl: "x", supabaseKey: "x", channel: "c" } });
    if (u.pathname === "/api/overlay/state") return route.fulfill({ headers, json: { features: fx.features || {} } });
    if (u.pathname === "/api/overlay/next") return route.fulfill({ headers, json: { item: null, volume: 80 } });
    if (u.pathname.startsWith("/api/")) return route.fulfill({ headers, json: {} });
    const file = path.join(PUB, u.pathname.endsWith("/") ? u.pathname + "index.html" : u.pathname);
    if (!file.startsWith(PUB) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ contentType: TYPES[path.extname(file)] || "application/octet-stream", body: fs.readFileSync(file) });
  });
  await page.goto("http://hub.localhost/overlay/?key=test");
  // Fake gameplay behind the transparent overlay, so we can judge readability.
  await page.addStyleTag({ content: `html{background:
    radial-gradient(circle at 20% 30%, #3a7bd5 0, transparent 35%),
    radial-gradient(circle at 80% 70%, #f5d020 0, transparent 30%),
    radial-gradient(circle at 60% 20%, #e8e8e8 0, transparent 25%),
    linear-gradient(135deg, #2d5016, #6b8e23 40%, #87ceeb 70%, #4a4a4a) !important;}` });
  if (process.env.BG) await page.addStyleTag({ content: `html{background:${process.env.BG} !important;}` });
  if (fx.tts) {
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate((t) => {
      show(t); // the overlay's own TTS display function
    }, fx.tts);
  }
  await page.waitForTimeout(fx.wait ?? 1200);
  const file = path.join(OUT, `overlay-${name}.png`);
  await page.screenshot({ path: file });
  console.log(`${errors.length ? "ERRORS" : "ok    "} ${file}${errors.length ? "\n   " + errors.join("\n   ") : ""}`);
  if (errors.length) failed++;
  await page.close();
  return shootNext();
}
await Promise.all([1, 2, 3, 4].map(shootNext)); // 4 pages at a time
await browser.close();
process.exit(failed ? 1 : 0);
