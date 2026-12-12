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
| Custom chat commands (dashboard tab + !addcom/!editcom/!delcom for mods), migration 015 | Claude | done on `main` (migration 015 needs gary OK) |
| Overlay redesign v2 "Broadcast" (see `dev/DESIGN.md` on branch `overlay-v2`). Done: theme, TTS card, polls. Left: predictions, giveaways, games, daily, leaderboard, hype, then dashboard to match | Claude after 3:50 PM ET unless claimed | branch `overlay-v2` |

Applied migrations: 001-013. Written, not applied (gary declined): 014. Next free: 016 (015 = custom commands).
