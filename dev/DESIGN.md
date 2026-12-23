# Overlay v2 "Broadcast": guide for widget designers

The full art direction is the v2 brief. This file covers how to apply it here. The reference
implementation is the polls widget (`public/overlay/widgets/polls.{js,css}`) together with the TTS
popup (`public/overlay/index.html`, `overlay.css`). Copy their structure.

The TTS popup is the one element that isn't a `.v-panel`. It is a dialogue box: a signal nameplate with the
viewer's name and the voice meter, the voice next to it, and the message underneath. `fitTts()` in
`overlay.js` picks the type size by line count (36, 30, 24) and trims the box to its longest line.

- Tokens and components: `public/shared/theme.css`, in the section that starts at "v2 Broadcast". It
  uses the `--v-*` and `.v-*` names.
- Legacy `.hub-*` and `.ov-*` classes still exist so that widgets nobody has migrated yet keep working.
  **Don't put them in new markup.** Once a widget is migrated, it must not contain any `hub-` or `ov-`
  class.
- To check your work, run `node dev/shoot-overlay.mjs <fixtures>` and then open `/tmp/shots/overlay-*.png`.
  The `motion-enter-{120,250,400,700}` fixtures capture the entrance partway through.

## 1. Panel markup (copy this)

```html
<section class="v-panel">                 <!-- + gold | heat | paper | mute for the state -->
  <header class="v-head">
    <b class="v-tab">Poll</b>                            <!-- one word, uppercase via CSS -->
    <span class="v-meta">4 options</span>               <!-- small label; <b> inside = paper emphasis -->
    <span class="v-spacer"></span>
    <span class="v-meta">Closes in</span>               <!-- optional label before the clock -->
    <span class="v-clock">1:34</span>                   <!-- or "Final"; add .urgent at <= 10 s -->
  </header>
  <div class="v-body">
    <h3 class="v-title v-stagger" style="--i:0">What should Gary play next?</h3>
    <ol class="my-rows">
      <li class="v-row" style="--i:1">...</li>         <!-- 1px rule between rows, staggers in -->
      <li class="v-row" style="--i:2">...</li>
    </ol>
  </div>
  <footer class="v-foot v-stagger" style="--i:3">
    <span class="v-meta">Type</span><b class="v-key">!join</b><span class="v-meta">in chat</span>
    <span class="v-spacer"></span>
    <b class="v-big" style="font-size:26px">1,234</b><span class="v-meta">entries</span>
  </footer>
</section>
```

The `.v-tab` label starts at the content edge (24px), so the label, the title and the rows all share one
left line. Keep anything you add on that line too.

## 2. Class reference

| Class | What it is |
|---|---|
| `.v-panel` | An 88% ink panel with the 45° cut in the top-right corner. It sets `--v-accent`. |
| `.v-panel.gold/.heat/.paper/.mute` | The state colour. The tab follows it. |
| `.v-head` | The 40px header row with a 1px rule underneath. |
| `.v-tab` (`.signal .heat .gold .paper .mute`) | The coloured block at the top left, with Barlow 700 ink text. Its colour comes from the panel state by default. |
| `.v-meta` | Barlow Condensed 600 at 20px, uppercase, +0.04em tracking, mute colour. A `<b>` inside it is paper. |
| `.v-clock` (`.urgent`) | Barlow 700 at 30px with tabular figures, right-aligned. It turns heat when urgent. |
| `.v-spacer` | A flex spacer for the head and foot. |
| `.v-body` / `.v-title` | Body padding / Inter Tight 650 at 28px, balanced wrapping. |
| `.v-row` | A data row with a 1px `--v-rule` line above it (no line on the first row). |
| `.v-foot` | The footer row with a full-width rule above it. |
| `.v-num` | Tabular figures for any font. |
| `.v-big` | Barlow 700 with tabular figures, for numbers. Set the size yourself (26/30/34/48...). |
| `.v-display` | Barlow 800, uppercase, for headline moments. Add `.v-name` for usernames, which keep their own capitals. |
| `.v-bar > i` (`.lead .heat .gold .mute`) | A flat 6px bar on an ink-2 track. The fill is paper by default and signal for `.lead`. |
| `.v-key` | A chat command chip, written exactly as viewers type it (`!join`), in a 1px paper outline with no fill. |
| `.v-optno` (`.lead .win`) | A 28px square holding a number. `.lead` is paper; `.win` is gold. |
| `.v-paper-block` | The single most important line, in ink on paper. `.v-meta` inside it turns ink. |
| `.v-mark` | An 8px square (■) to use in place of an emoji or icon. |
| `.v-stagger` | Any element other than a row that should stagger in. Give it `style="--i:N"`. |
| `.v-flash` | One flash of the background to ink-2, for a changed value. |

Type scale: 20 for labels, 22 for small body, 28 for body, 34 for titles, and 48/64/96 for display
numbers (`--v-fs-*`). Spacing follows an 8px grid. Panel padding is `--v-pad` (24px).

## 3. Motion recipe (JS)

You get the helpers in `render(el, state, h)`:

```js
// 1. Decide "fresh" yourself: true only when this thing is NEW on screen (new id, or a new status you
//    want to announce). A refresh of the same data is never fresh.
const key = `${state.id}:${state.status}`;
const fresh = key !== lastKey; lastKey = key;

// 2. Render the markup WITHOUT .v-enter in it, then:
el.innerHTML = `<section class="v-panel">...</section>`;
h.enter(el.querySelector(".v-panel"), fresh);
//    - fresh: adds .v-enter (panel wipes in 260ms, rows stagger 40ms apart).
//    - not fresh but re-rendered mid-entrance (this happens: the overlay resyncs ~50ms after load):
//      it continues the running entrance through --v-elapsed instead of cutting it off.
//    - Use your own class for partial entrances, e.g. only the result line once a poll ends:
h.enter(el.querySelector(".poll-result"), endedJustNow, "poll-result-in");
//      .poll-result-in { animation: v-row-in 240ms var(--v-ease) calc(80ms - var(--v-elapsed, 0ms)) both; }

// 3. Updates (not fresh): numbers tick, bars ease, changed values flash.
const prev = el.querySelector(".x-total")?.dataset.v;          // read BEFORE innerHTML
// ...render with the final value, then:
h.countUp(el.querySelector(".x-total"), total, { from: Number(prev) });   // 400ms ease-out, fmt()
h.countUp(pctEl, 48, { from: 31, suffix: "%" });
pctEl.classList.add("v-flash");
//    Bars: keep the old width, force a reflow, then set the new width (see polls.js) and the
//    .v-bar > i transition (500ms) does the easing.

// 4. Exit. If the state becomes null, the core plays the reverse wipe (220ms) by itself before it
//    calls render(el, null). If YOU hide something on a timer (e.g. results after hide_at), do this:
hideTimer = h.wipeOut(el, () => { el.classList.remove("visible"); el.innerHTML = ""; });
//    clearTimeout(hideTimer) at the top of render, like every other timer you own.

// 5. Clocks: toggle .urgent at <= 10 s. Nothing pulses.
clockEl.classList.toggle("urgent", left <= 10);
```

Never put `.v-enter` into the markup string itself. That replays the entrance on every vote.

## 4. Colour by state

| State | Panel/tab | Notes |
|---|---|---|
| Live / open / accepting input | default (signal) | Signal shows up as one block per widget at most: the tab. Only the leading bar (`.v-bar.lead`) may use it as well. |
| Urgent (last 10 s) | keep the tab | `.v-clock.urgent` only (heat). |
| Hype / losing side / side B | `.heat` | Prediction sides: A = `--v-side-a` (signal), B = `--v-side-b` (heat). Further outcomes use paper, mute, gold, then `--v-cool`, in that order. |
| Winner / result / #1 / reward | `.gold` | The tab label becomes "Result" or "Winner". The winning row gets `.v-optno.win`, `.v-bar.gold` and a gold %. Put the single key line in a `.v-paper-block`. |
| Closed with no result / cancelled / refunded | `.mute` | Footer label: "Poll closed · No winner". |
| Neutral info | `.paper` | Use it sparingly. |

Other rows of a finished panel turn mute: label, %, and bar (`.v-bar.mute`).

## 5. Do / don't

Do:
- Write short copy in broadcast style, as labels: `CLOSES IN`, `FINAL`, `WINNER`, `TIE`, `ENTRIES`, `4 OPTIONS`.
- Truncate long names with an ellipsis (`white-space:nowrap; overflow:hidden; text-overflow:ellipsis`), or
  clamp body text to 2–3 lines with `-webkit-line-clamp`. A long username in a winner line gets one line and an ellipsis.
- Put every number in `.v-big`, or `.v-num` so it never jiggles. Right-align percentages in a fixed-width column (polls uses 72px).
- Line up every row of a widget on the same grid columns: [28px box] 12px [label] [count] [72px %].
- Let a paper block run edge to edge (like `.poll-result`) and keep its padding at `--v-pad`.

Don't:
- Use emoji (no 🏆🎁🔥). Write `WINNER`, or use a `.v-mark` square.
- Write hype copy: "It's a tie!" becomes `TIE`, "MAX HYPE!" becomes `LEVEL 5 · MAX`, and "Type your answer in chat!" becomes
  `TYPE YOUR ANSWER IN CHAT`.
- Use pills, rounded corners, gradients, glows, coloured shadows, or `hub-dot` pulsing.
- Put more than one signal block in a widget, as with a green tab plus a green command chip plus a green name. Commands go in `.v-key` (outlined).
- Add scale bumps (`hub-bump`, `ov-bump`), overshoot easing, or infinite animations. The only exception is the TTS meter, which runs only while audio plays.
- Animate anything except transform, opacity and clip-path, plus bar width, which is allowed.

## 6. Gotchas

- `.v-panel` uses `clip-path`, so `box-shadow` doesn't show. That's intended: the brief wants flat panels.
- OBS can't blur the game behind the page, so `backdrop-filter` does nothing. Keep panels at `--v-panel-bg`.
- `--v-rule` and `--v-ink-2` are see-through tints: don't use them as an opaque background.
- Keep every id, class and data-attribute your JS queries. Only change the presentational ones.
- The widths are 520 in the left and right zones and 752 in the centre lane. The top and centre zones share that lane and stack.
  The TTS popup sits at the bottom centre and is at most 752 wide.
- Fonts load with `font-display: block` from `/shared/fonts`, and the families are self-hosted. Don't link a CDN.
