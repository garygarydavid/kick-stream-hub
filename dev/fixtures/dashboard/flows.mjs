// Button checks for dev/shoot-dashboard.mjs --flows. Each flow opens the dashboard (phone size, fake data,
// confirm() dialogs accepted unless acceptDialogs: false), runs `steps`, then checks the writes sent:
// expect = [[method, path, {body keys that must match}], ...] in order, nothing else (GETs and /api/tick ignored).
// `check(page, log)` may return a problem string.
const wait = (page, ms = 300) => page.waitForTimeout(ms);
const tap = async (page, sel) => { await page.click(sel); await wait(page); };
const quiet = { live: "live-quiet.json" };
const noPoll = { "/api/f/polls/state": { poll: null, history: [] } };
const noPred = { "/api/f/predictions/": { current: null, history: [], settings: { min_bet: 10, max_bet: 0 } } };
const noGw = { "/api/f/giveaways/state": { current: null, history: [] } };

export const FLOWS = {
  // ---------- Home ----------
  "home-tts-pause": { tab: "home", steps: (p) => tap(p, '#live-tts [data-live="pause"]'), expect: [["PUT", "/api/settings", { tts_paused: true }]] },
  "home-tts-skip": { tab: "home", steps: (p) => tap(p, '#live-tts [data-live="skip"]'), expect: [["POST", "/api/tts/skip", {}]] },
  "home-kick-resub": { tab: "home", steps: (p) => tap(p, "#kick-resub"), expect: [["POST", "/api/kick/resubscribe"]] },
  "home-kick-connect": { tab: "home", steps: (p) => tap(p, "#kick-connect"), expect: [["POST", "/api/kick/connect"]] },
  "home-kick-disconnect": {
    tab: "home", steps: (p) => tap(p, "#kick-disconnect"), expect: [["POST", "/api/kick/disconnect"]],
    check: (_p, log) => (log.dialogs.length === 1 ? "" : "no confirm before disconnect"),
  },
  "home-kick-disconnect-cancelled": { tab: "home", acceptDialogs: false, steps: (p) => tap(p, "#kick-disconnect"), expect: [] },
  "home-bot-test": {
    tab: "home",
    steps: async (p) => { await p.fill("#test-message", "hello chat"); await p.press("#test-message", "Enter"); },
    expect: [["POST", "/api/kick/test-message", { content: "hello chat" }]],
  },
  "home-poll-end": { tab: "home", steps: (p) => tap(p, '#live-polls [data-poll="end"]'), expect: [["POST", "/api/f/polls/end", { id: 7 }]] },
  "home-poll-start": {
    tab: "home", ...quiet,
    steps: async (p) => {
      await p.fill('.poll-quick [name="q"]', "Best snack?");
      await p.click('.poll-quick [data-preset="one4"]');
      await p.selectOption('.poll-quick [name="timer"]', "60");
      await tap(p, '.poll-quick [type="submit"]');
    },
    expect: [["POST", "/api/f/polls/start", { question: "Best snack?", options: ["1", "2", "3", "4"], duration_seconds: 60 }]],
  },
  "home-poll-start-empty": { tab: "home", ...quiet, steps: (p) => tap(p, '.poll-quick [type="submit"]'), expect: [] },
  "home-pred-lock": { tab: "home", steps: (p) => tap(p, '#live-predictions [data-pl="lock"]'), expect: [["POST", "/api/f/predictions/lock", {}]] },
  "home-pred-win": { tab: "home", steps: (p) => tap(p, '#live-predictions [data-pl="win"][data-n="2"]'), expect: [["POST", "/api/f/predictions/resolve", { id: 3, outcome: 2 }]] },
  "home-pred-cancel": { tab: "home", steps: (p) => tap(p, '#live-predictions [data-pl="cancel"]'), expect: [["POST", "/api/f/predictions/cancel", { id: 3 }]] },
  "home-gw-close": { tab: "home", steps: (p) => tap(p, '#live-giveaways [data-gw="close"]'), expect: [["POST", "/api/f/giveaways/close", { id: 9 }]] },
  "home-gw-draw": { tab: "home", steps: (p) => tap(p, '#live-giveaways [data-gw="draw"]'), expect: [["POST", "/api/f/giveaways/draw", { id: 9 }]] },
  "home-games-end": { tab: "home", steps: (p) => tap(p, '#live-games [data-games="end"]'), expect: [["POST", "/api/f/games/end", {}]] },
  "home-games-trivia": {
    tab: "home", ...quiet, steps: (p) => tap(p, '#live-games [data-games="trivia"]'), expect: [["POST", "/api/f/games/trivia", { mode: "random" }]],
    check: async (p) => ((await p.textContent("#toast")).includes("Canberra") ? "toast shows the answer" : ""),
  },
  "home-games-scramble": { tab: "home", ...quiet, steps: (p) => tap(p, '#live-games [data-games="scramble"]'), expect: [["POST", "/api/f/games/word", { scramble: true }]] },
  "home-games-word": { tab: "home", ...quiet, steps: (p) => tap(p, '#live-games [data-games="word"]'), expect: [["POST", "/api/f/games/word", { scramble: false }]] },
  "home-daily-open": {
    tab: "home", steps: (p) => tap(p, "#live-daily [data-daily-open]"), expect: [],
    check: async (p) => ((await p.isVisible("#tab-daily")) ? "" : "Daily tab didn't open"),
  },
  "home-lb-show": { tab: "home", steps: async (p) => { await wait(p, 400); await tap(p, '#live-leaderboard [data-lb-live="show"]'); }, expect: [["POST", "/api/f/leaderboard/show", { board: "week" }]] },
  "home-lb-hide": { tab: "home", steps: async (p) => { await wait(p, 400); await tap(p, '#live-leaderboard [data-lb-live="hide"]'); }, expect: [["POST", "/api/f/leaderboard/hide", {}]] },
  "home-hype-endboost": { tab: "home", steps: (p) => tap(p, '#live-hype [data-hype="endboost"]'), expect: [["POST", "/api/f/hype/end-boost", {}]] },
  "home-hype-boost": {
    tab: "home", ...quiet,
    steps: (p) => tap(p, '#live-hype [data-hype="boost"]'),
    expect: [["POST", "/api/f/hype/boost", { multiplier: 2, minutes: 10 }]],
    check: async (p) => ((await p.isDisabled('#live-hype [data-hype="boost"]')) ? "boost button still disabled after success" : ""),
  },

  // ---------- double taps: one request only ----------
  "double-tap-home-boost": {
    tab: "home", ...quiet, slowWrites: 900, settle: 1200,
    steps: async (p) => { await p.click('#live-hype [data-hype="boost"]'); await p.click('#live-hype [data-hype="boost"]', { force: true }); },
    expect: [["POST", "/api/f/hype/boost", { multiplier: 2, minutes: 10 }]],
  },
  "double-tap-tts-skip": {
    tab: "tts", slowWrites: 900, settle: 1200,
    steps: async (p) => { await p.click("#tts-skip"); await p.click("#tts-skip", { force: true }); await p.click("#tts-skip", { force: true }); },
    expect: [["POST", "/api/tts/skip", { refund: false }]],
  },
  "double-submit-settings": {
    tab: "settings", slowWrites: 900, settle: 1200,
    steps: async (p) => { await p.click('#settings-form [type="submit"]'); await p.press('#settings-form [name="points_per_message"]', "Enter"); },
    expect: [["PUT", "/api/settings", { points_per_message: "10" }]],
  },

  // ---------- Viewers ----------
  "viewers-adjust": {
    tab: "viewers",
    steps: async (p) => { await p.fill('#viewers tr[data-id="1"] .delta', "-50"); await tap(p, '#viewers tr[data-id="1"] .adjust'); },
    expect: [["POST", "/api/viewers/1/adjust", { delta: -50, reason: "Dashboard adjustment" }]],
  },
  "viewers-adjust-empty": { tab: "viewers", steps: (p) => tap(p, '#viewers tr[data-id="1"] .adjust'), expect: [] },
  "viewers-earn-off": { tab: "viewers", steps: (p) => tap(p, '#viewers tr[data-id="2"] .earn'), expect: [["PATCH", "/api/viewers/2", { is_blocked: true }]] },
  "viewers-earn-on": { tab: "viewers", steps: (p) => tap(p, '#viewers tr[data-id="4"] .earn'), expect: [["PATCH", "/api/viewers/4", { is_blocked: false }]] },

  // ---------- Points settings ----------
  "settings-save": {
    tab: "settings",
    steps: async (p) => { await p.fill('#settings-form [name="points_per_message"]', "25"); await tap(p, '#settings-form [type="submit"]'); },
    expect: [["PUT", "/api/settings", { points_enabled: true, points_per_message: "25", message_cooldown_seconds: "30", award_broadcaster: false, ignored_usernames: "botrix, kickbot", bot_enabled: true, command_cooldown_seconds: "5" }]],
  },

  // ---------- TTS ----------
  "tts-pause": { tab: "tts", steps: (p) => tap(p, "#tts-pause"), expect: [["PUT", "/api/settings", { tts_paused: true }]] },
  "tts-skip-refund": { tab: "tts", steps: async (p) => { await p.check("#tts-refund"); await tap(p, "#tts-skip"); }, expect: [["POST", "/api/tts/skip", { refund: true }]] },
  "tts-skip-one": { tab: "tts", steps: (p) => tap(p, '#tts-queue .skip-one[data-id="42"]'), expect: [["POST", "/api/tts/skip", { id: 42, refund: false }]] },
  "tts-clear": { tab: "tts", steps: (p) => tap(p, "#tts-clear"), expect: [["POST", "/api/tts/clear", { refund: false }]] },
  "tts-regen": { tab: "tts", steps: (p) => tap(p, "#overlay-regen"), expect: [["POST", "/api/overlay-key/regenerate"]] },
  "tts-voice-add": {
    tab: "tts",
    steps: async (p) => {
      await p.fill('#voice-form [name="name"]', "Robot");
      await p.fill('#voice-form [name="command"]', "robot");
      await p.fill('#voice-form [name="fish_voice_id"]', "abc123");
      await tap(p, '#voice-form [type="submit"]');
    },
    expect: [["POST", "/api/tts/voices", { name: "Robot", command: "robot", fish_voice_id: "abc123", cost: "" }]],
  },
  "tts-voice-save": {
    tab: "tts",
    steps: async (p) => { const row = "#tts-voices tr:first-child"; await p.fill(`${row} .v-speed`, "1.2"); await tap(p, `${row} .v-save`); },
    expect: [["PATCH", "/api/tts/voices/1", { speed: "1.2" }]],
  },
  "tts-voice-test": { tab: "tts", steps: (p) => tap(p, "#tts-voices tr:first-child .v-test"), expect: [["POST", "/api/tts/test", { voice_id: 1 }]] },
  "tts-voice-delete": { tab: "tts", steps: (p) => tap(p, "#tts-voices tr:first-child .v-del"), expect: [["DELETE", "/api/tts/voices/1"]] },
  "tts-settings-save": {
    tab: "tts",
    steps: async (p) => { await p.fill('#tts-settings-form [name="tts_cost"]', "750"); await tap(p, '#tts-settings-form [type="submit"]'); },
    expect: [["PUT", "/api/settings", { tts_enabled: true, tts_cost: "750", tts_blocked_words: "slur1, slur2", fish_model: "s1" }]],
  },

  // ---------- Polls ----------
  "polls-end": { tab: "polls", steps: (p) => tap(p, '#poll-live [data-act="end"]'), expect: [["POST", "/api/f/polls/end", { id: 7 }]] },
  "polls-cancel": { tab: "polls", steps: (p) => tap(p, '#poll-live [data-act="cancel"]'), expect: [["POST", "/api/f/polls/cancel", { id: 7 }]] },
  "polls-start": {
    tab: "polls", api: noPoll,
    steps: async (p) => {
      await p.fill("#poll-question", "Which map?");
      await p.click('[data-tpl="yesno"]');
      await p.click("#poll-add");
      await p.fill('#poll-options .poll-opt:nth-child(3) input', "Maybe");
      await p.selectOption("#poll-timer", "120");
      await tap(p, "#poll-start");
    },
    expect: [["POST", "/api/f/polls/start", { question: "Which map?", options: ["Yes", "No", "Maybe"], duration_seconds: 120 }]],
  },

  // ---------- Predictions ----------
  "pred-lock": { tab: "predictions", steps: (p) => tap(p, '#pred-current [data-act="lock"]'), expect: [["POST", "/api/f/predictions/lock", {}]] },
  "pred-win": { tab: "predictions", steps: (p) => tap(p, '#pred-current [data-act="win"][data-n="1"]'), expect: [["POST", "/api/f/predictions/resolve", { id: 3, outcome: 1 }]] },
  "pred-cancel": { tab: "predictions", steps: (p) => tap(p, '#pred-current [data-act="cancel"]'), expect: [["POST", "/api/f/predictions/cancel", { id: 3 }]] },
  "pred-create": {
    tab: "predictions", api: noPred,
    steps: async (p) => { await p.fill('#pred-form [name="question"]', "Win?"); await tap(p, '#pred-form [type="submit"]'); },
    expect: [["POST", "/api/f/predictions/create", { question: "Win?", outcomes: ["Yes", "No"], seconds: 120 }]],
  },
  "pred-settings": {
    tab: "predictions",
    steps: async (p) => { await p.fill('#pred-settings [name="max_bet"]', "5000"); await tap(p, '#pred-settings [type="submit"]'); },
    expect: [["PUT", "/api/f/predictions/settings", { max_bet: "5000" }]],
  },

  // ---------- Giveaways ----------
  "gw-reroll-one": { tab: "giveaways", steps: (p) => tap(p, '#gw-current [data-gw="reroll-one"]'), expect: [["POST", "/api/f/giveaways/reroll", { id: 9, winner_id: 1 }]] },
  "gw-end": { tab: "giveaways", steps: (p) => tap(p, '#gw-current [data-gw="end"]'), expect: [["POST", "/api/f/giveaways/end", { id: 9 }]] },
  "gw-cancel": { tab: "giveaways", steps: (p) => tap(p, '#gw-current [data-gw="cancel"]'), expect: [["POST", "/api/f/giveaways/cancel", { id: 9 }]] },
  "gw-create": {
    tab: "giveaways", api: noGw,
    steps: async (p) => { await p.fill('#gw-create [name="prize"]', "Skin"); await p.fill('#gw-create [name="entry_cost"]', "100"); await tap(p, '#gw-create [type="submit"]'); },
    expect: [["POST", "/api/f/giveaways/create", { prize: "Skin", prize_points: "0", entry_cost: "100", duration_seconds: "0", num_winners: "1", claim_seconds: "60", subs_only: false }]],
  },

  // ---------- Games ----------
  "games-trivia": {
    tab: "games", steps: (p) => tap(p, "#games-t-random"), expect: [["POST", "/api/f/games/trivia", { mode: "random", reward: "500", seconds: "45" }]],
    check: async (p) => ((await p.textContent("#toast")).includes("Canberra") ? "toast shows the answer" : ""),
  },
  "games-custom": {
    tab: "games",
    steps: async (p) => {
      await p.click("#tab-games details summary");
      await p.fill("#games-t-question", "Dog name?");
      await p.fill("#games-t-answers", "Rex, Rexy");
      await tap(p, "#games-t-custom");
    },
    expect: [["POST", "/api/f/games/trivia", { mode: "custom", question: "Dog name?", answers: "Rex, Rexy" }]],
  },
  "games-word": {
    tab: "games",
    steps: async (p) => { await p.check('input[name="games-w-mode"][value="scramble"]'); await tap(p, "#games-w-start"); },
    expect: [["POST", "/api/f/games/word", { word: "", scramble: true }]],
  },
  "games-end": { tab: "games", steps: (p) => tap(p, '#games-live [data-games="end"]'), expect: [["POST", "/api/f/games/end", {}]] },
  "games-answer-hidden": {
    tab: "games", expect: [],
    steps: async () => {},
    check: async (p) => {
      if ((await p.textContent("#games-live")).includes("Canberra")) return "answer visible before tapping Show answer";
      await tap(p, '#games-live [data-games="reveal"]');
      if (!(await p.textContent("#games-live")).includes("Canberra")) return "Show answer didn't show it";
      await wait(p, 5300); // survives the 5 s refresh
      if (!(await p.textContent("#games-live")).includes("Canberra")) return "answer hid itself on refresh";
      return "";
    },
  },
  "games-settings": {
    tab: "games",
    steps: async (p) => { await p.fill('#games-settings [name="gamble_win_chance"]', "40"); await tap(p, '#games-settings [type="submit"]'); },
    expect: [["PUT", "/api/f/games/settings", { gamble_win_chance: "40", gamble_enabled: true }]],
  },

  // ---------- Daily ----------
  "daily-settings": {
    tab: "daily",
    steps: async (p) => { await p.fill('#daily-settings [name="base_reward"]', "150"); await tap(p, '#daily-settings [type="submit"]'); },
    expect: [["PUT", "/api/f/daily/settings", { base_reward: "150", enabled: true }]],
    check: (_p, log) => (Array.isArray(log.writes[0]?.body.milestones) ? "" : "milestones missing"),
  },
  "daily-fix-streak": {
    tab: "daily",
    steps: async (p) => {
      await p.fill("#daily-lookup input[name=name]", "xXSuperLongUsername2024Xx");
      await tap(p, "#daily-lookup button[type=submit]");
      await p.fill('#daily-fix [name="streak"]', "200");
      await tap(p, '#daily-fix [type="submit"]');
    },
    expect: [["POST", "/api/f/daily/fix", { user_id: 1, streak: "200" }]],
  },
  "daily-shields": {
    tab: "daily",
    steps: async (p) => {
      await p.fill("#daily-lookup input[name=name]", "xXSuperLongUsername2024Xx");
      await tap(p, "#daily-lookup button[type=submit]");
      await tap(p, '[data-shield="1"]');
      await tap(p, '[data-shield="0"]');
    },
    expect: [["POST", "/api/f/daily/fix", { user_id: 1, shields: 3 }], ["POST", "/api/f/daily/fix", { user_id: 1, shields: 0 }]],
    check: (_p, log) => (log.dialogs.length === 1 ? "" : `expected a confirm before removing shields, got ${log.dialogs.length}`),
  },

  // ---------- Leaderboard ----------
  "lb-show-current": { tab: "leaderboard", steps: (p) => tap(p, "#lb-show-current"), expect: [["POST", "/api/f/leaderboard/show", { board: "week" }]] },
  "lb-show-other": { tab: "leaderboard", steps: (p) => tap(p, "[data-show]:nth-child(2)"), expect: [["POST", "/api/f/leaderboard/show"]] },
  "lb-hide": { tab: "leaderboard", steps: (p) => tap(p, "#lb-hide"), expect: [["POST", "/api/f/leaderboard/hide", {}]] },
  "lb-settings": { tab: "leaderboard", steps: (p) => tap(p, '#lb-settings-form [type="submit"]'), expect: [["PUT", "/api/f/leaderboard/settings", { show_seconds: "20" }]] },
  "lb-prizes": { tab: "leaderboard", steps: (p) => tap(p, '#lb-prize-form [type="submit"]'), expect: [["PUT", "/api/f/leaderboard/settings", { prize_1: "10000", prizes_enabled: true }]] },
  "lb-pay": { tab: "leaderboard", steps: (p) => tap(p, "#lb-pay"), expect: [["POST", "/api/f/leaderboard/pay-prizes", {}]] },
  "lb-tiers": { tab: "leaderboard", steps: (p) => tap(p, "#lb-t-save"), expect: [["PUT", "/api/f/leaderboard/tiers"]] },

  // ---------- Hype ----------
  "hype-end-train": { tab: "hype", steps: (p) => tap(p, '#hype-live [data-act="end"]'), expect: [["POST", "/api/f/hype/end", {}]] },
  "hype-add": { tab: "hype", steps: (p) => tap(p, '#hype-live [data-act="add"]'), expect: [["POST", "/api/f/hype/add", { amount: 50 }]] },
  "hype-boost": {
    tab: "hype",
    steps: async (p) => { await p.selectOption("#hype-bm", "3"); await p.selectOption("#hype-bmin", "30"); await tap(p, "#hype-start-boost"); },
    expect: [["POST", "/api/f/hype/boost", { multiplier: 3, minutes: 30 }]],
  },
  "hype-end-boost": {
    tab: "hype", steps: (p) => tap(p, "#hype-end-boost"), expect: [["POST", "/api/f/hype/end-boost", {}]],
    check: (_p, log) => (log.dialogs.length === 1 ? "" : "no confirm before ending the boost"),
  },
  "hype-config": {
    tab: "hype", steps: (p) => tap(p, '#hype-form [type="submit"]'),
    expect: [["POST", "/api/f/hype/config", { enabled: true, pts_message: 1, goals: [100, 200, 350, 500, 800] }]],
  },

  // ---------- login, expiry, background ----------
  "login-expired": {
    tab: "home", status: 401, expect: [], steps: async () => {},
    check: async (p) => {
      if (!(await p.isVisible("#login"))) return "login screen not shown after a 401";
      const msg = await p.textContent("#login-error");
      if (!/log in again/i.test(msg)) return `login message is "${msg}"`;
      if (await p.isVisible("#toast")) return "error toast shown on top of the login screen";
      return "";
    },
  },
  "hidden-page-stops-refresh": {
    tab: "polls", expect: [], steps: async () => {},
    check: async (p, log) => {
      const setHidden = (h) => p.evaluate((hidden) => {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
        document.dispatchEvent(new Event("visibilitychange"));
      }, h);
      await setHidden(true);
      await wait(p, 300);
      const n = log.gets.length;
      await wait(p, 7000);
      if (log.gets.length !== n) return `${log.gets.length - n} request(s) while hidden: ${log.gets.slice(n).map((g) => g.path).join(", ")}`;
      await setHidden(false);
      await wait(p, 500);
      if (log.gets.length === n) return "didn't refresh when the page came back";
      return "";
    },
  },
};
