# Tasks: read this first (Claude and any other AI tool)

Two AI tools work on this repo. To avoid overwriting each other:
1. Read this file before starting. Work on your own branch, never straight on someone else's branch.
2. Claim a task by adding your name next to it here (commit that first).
3. Shared files need a note here before you edit them: `src/index.ts` (router), `src/features/index.ts`,
   `src/api.ts`, `public/shared/theme.css`, and `supabase/migrations/` (next free number; never edit an
   applied migration; gary must approve before any migration is applied).
4. Run `npx tsc --noEmit` and `npx vitest run` before pushing. `main` deploys to production automatically.

| Task | Owner | Status |
|---|---|---|
| New Year's Eve strip on the overlay (`public/overlay/newyear.{js,css}`), shows itself only that night | Claude | in review |
| Custom chat commands (dashboard tab + !addcom/!editcom/!delcom for mods), migration 015 | Claude | done (015 applied) |
| Live chat through the OBS overlay (Kick webhooks arrive late), now on Kick's current feed. Touches `src/livechat.ts`, `src/index.ts`, `src/overlay.ts`, `src/chat.ts`, `wrangler.jsonc` | Claude | in review |
| TTS popup revamp and overlay polish. Touches `public/overlay/`, `public/shared/theme.css` (v2 section only) | Claude | in review |
| Overlay redesign v2 "Broadcast" (see `dev/DESIGN.md` on branch `overlay-v2`). Done: theme, TTS card, polls. Left: predictions, giveaways, games, daily, leaderboard, hype, then dashboard to match | Claude | overlay done and live; dashboard restyle to match still open |

Applied migrations: 001-013, 015. Written, not applied (gary declined): 014. Next free: 016 (015 = custom commands).
