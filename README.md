# Kick Stream Hub

Stream hub for the **garydavid** Kick channel: chat points, bot commands, Fish Audio TTS
and an OBS overlay, all managed from one dashboard.

**Start here: [SETUP.md](SETUP.md)**

## Stages

1. **Chat points + dashboard** (live): viewers earn points for chatting (with a cooldown),
   `!points`, `!points @name`, `!top`, `!commands`; dashboard to tune settings, adjust points and connect Kick.
2. **TTS + OBS overlay** (built): custom Fish Audio voices as chat commands (e.g. `!gary hello`),
   `!voices`, a queue with skip/pause/clear, blocked words, character limit, per-viewer cooldown,
   daily cap, and automatic refunds if Fish fails. Overlay at `/overlay/?key=...`.
3. **Interactive moments**: polls, predictions, giveaways on the overlay.

## How it fits together

- `src/` is a Cloudflare Worker. It receives Kick webhooks at `/webhooks/kick`
  (checked with Kick's signature), awards points through Supabase, and answers commands
  as the bot through the Kick API.
- `public/` holds the dashboard (`/dashboard/`), served by the same Worker.
- `supabase/migrations/` holds the database tables. Row Level Security is on with no
  public policies, so only the Worker (secret key) can touch the data.

## Developing

```
npm install
cp .dev.vars.example .dev.vars   # fill in, never commit
npm run dev
npm test
npm run typecheck
```
