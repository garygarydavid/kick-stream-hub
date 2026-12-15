# Stream Hub setup guide

This gets stage 1 (chat points, `!points` / `!top`, and the dashboard) running.
It takes about 20 minutes. You only do this once.

You will use three websites: **Supabase** (the database and your dashboard login),
**Cloudflare** (hosts the site), and **Kick** (your developer app).

> Never paste a secret key into chat, into GitHub, or into any file in this repo.
> Secrets only go into the Cloudflare "Variables and Secrets" page.

---

## 1. Supabase (database)

1. Go to <https://supabase.com/dashboard> and click **New project**. Name it `stream-hub`,
   pick a strong database password (save it in your password manager), and choose the
   region closest to you (e.g. *East US*).
2. When it's ready, open **SQL Editor → New query**. Open the file
   `supabase/migrations/001_stage1_points.sql` from this repo, copy everything, paste it,
   and click **Run**. You should see "Success. No rows returned".
3. Make your dashboard login: **Authentication → Users → Add user → Create new user**.
   Enter your email and a password, and tick **Auto Confirm User**.
4. Stop anyone else from signing up: **Authentication → Sign In / Providers** and turn
   **off** "Allow new users to sign up". Save.
5. Get your keys: **Project Settings → API Keys**. Keep this tab open, you need:
   - the **Project URL** (looks like `https://abcd1234.supabase.co`, shown on
     **Project Settings → Data API** or on the project home page)
   - the **Publishable key** (`sb_publishable_...`)
   - the **Secret key** (`sb_secret_...`, click to reveal). This one is private.

   (If your project only shows "anon" and "service_role" keys, use anon as the
   publishable key and service_role as the secret key.)

## 2. Cloudflare (hosting)

1. Go to <https://dash.cloudflare.com> and sign up or log in (the free plan is fine).
2. **Workers & Pages → Create → Import a repository**. Connect GitHub and pick
   `garygarydavid/kick-stream-hub`.
3. Leave the build settings as they are (the deploy command is `npx wrangler deploy`)
   and click **Deploy**. The first deploy works even before the settings below exist.
4. When it finishes you get a site address like
   `https://kick-stream-hub.<your-name>.workers.dev`. That's your hub. Write it down.
5. Open the Worker → **Settings → Variables and Secrets** and add these.
   Use type **Text** for the first three and **Secret** for the rest:

   | Name | Type | Value |
   | --- | --- | --- |
   | `SUPABASE_URL` | Text | your Supabase Project URL |
   | `SUPABASE_PUBLISHABLE_KEY` | Text | the publishable key |
   | `ADMIN_EMAIL` | Text | the email you used in Supabase step 3 |
   | `KICK_CLIENT_ID` | Text | from Kick, step 3 below |
   | `SUPABASE_SECRET_KEY` | **Secret** | the Supabase secret key |
   | `KICK_CLIENT_SECRET` | **Secret** | from Kick, step 3 below |
| `FISH_API_KEY` | **Secret** | from Fish Audio (stage 2, step 5.2) |

   Click **Deploy** after saving so the site picks them up.

From now on, every change pushed to GitHub deploys automatically.

## 3. Kick developer app

1. Go to <https://kick.com/settings/developer> (Kick needs 2FA turned on for this).
2. Click **Create new app** (making a fresh one is simplest; your old app can stay or be deleted).
   - **App name**: whatever you want viewers to see for the bot, e.g. `garydavid bot`
   - **Redirect URL**: `https://YOUR-SITE/auth/kick/callback`
   - **Scopes**: tick `user:read`, `channel:read`, `chat:write`, `events:subscribe`
   - **Enable webhooks**: On
   - **Webhook URL**: `https://YOUR-SITE/webhooks/kick`

   (Replace `YOUR-SITE` with your Cloudflare address from step 2.4. The dashboard also
   shows both URLs under "Settings to paste into your Kick developer app".)
3. Save, then copy the **Client ID** and **Client Secret** into Cloudflare (step 2.5)
   and deploy again.

## 4. Connect and test

1. Open `https://YOUR-SITE/dashboard/` and log in with your Supabase email and password.
2. Click **Connect Kick account** and approve it while logged into Kick as **garydavid**
   (your streaming account, not a bot account).
3. Back on the dashboard you should see "Connected as garydavid" and
   "Receiving chat messages ✓".
4. Type `hello` in your Kick chat, then `!points`. The bot should answer. Use the
   **Bot test** box on the dashboard to check what name the bot posts under, and add
   that name to "Usernames that never earn points" in Points settings.

## 5. Stage 2: TTS and the OBS overlay

1. **Database:** in Supabase open **SQL Editor → New query**, paste everything from
   `supabase/migrations/002_stage2_tts.sql`, and click **Run**.
2. **Fish Audio key:** go to <https://fish.audio> → your account → **API Keys** and create a key.
   In Cloudflare, add it as `FISH_API_KEY` with type **Secret**, then deploy.
3. **Your voices:** on fish.audio open each of your custom voices. The voice ID is the long code in
   the page address (`fish.audio/m/THIS-PART`). On the dashboard **TTS** tab, add each voice with a
   name, a command (e.g. `gary` makes `!gary`), and that ID.
4. **OBS:** on the TTS tab, copy the overlay link. In OBS add a **Browser** source, paste the link,
   set width 1920 and height 1080, and tick **Control audio via OBS**. Keep the link private.
5. **Test:** press **Test** next to a voice. You should hear it in OBS. Then try `!gary hello chat`
   in your Kick chat.

Viewers can type `!voices` to see the voice commands. If Fish Audio fails, the viewer gets their
points back automatically.

## 6. Stage 3: polls, predictions, giveaways and chat games

1. In Supabase **SQL Editor**, run these four files one at a time (paste, Run, wait for Success):
   `004_polls.sql`, `005_predictions.sql`, `006_giveaways.sql`, `007_games.sql`.
2. Refresh the dashboard. You'll see new tabs (Polls, Predictions, Giveaways, Games) and a
   **Live now** panel on Home with quick buttons for whatever is running.
3. Nothing else to set up: the same OBS overlay link shows polls and predictions (top right),
   giveaways (center) and games (top left).

Viewer commands: `!vote 2` (or just type `2`), `!bet 1 500` / `!bet 2 all`, `!bets`, `!join`,
`!gamble 100` / `!gamble all`, `!duel @name 100` then `!accept` / `!decline`, `!give @name 50`.
Mods can also run `!poll Question? | Yes | No | 60s` and `!endpoll`.

## 7. Stage 4: daily streaks, leaderboard and hype meter

Database files `008_core_stage4.sql`, `009_daily.sql`, `010_leaderboard.sql`, `011_hype.sql` (run in order).
Viewer commands: `!daily` (or `!claim`), `!streak`, `!shield`, `!rank`, `!leaderboard` (or `!lb`), `!hype`.
Follows, subs, gifted subs and kicks now feed the hype meter (Kick starts sending them within 15 minutes,
or right away if you press **Re-check chat events** on the dashboard).

## 8. TEN wins pay channel points

When a viewer signed in with Kick wins a match of the game TEN against another real player, TEN
calls `POST /api/ten/win` (signed with `TEN_LINK_SECRET`). The bot pays them points (default 500,
setting `ten_win_points`; ledger reason "TEN win") and congratulates them in chat.

1. In Supabase **SQL Editor**, run `016_ten_wins.sql` (paste, Run, wait for Success).
2. Nothing else: `TEN_LINK_SECRET` is already set for Sign in with Kick. Points follow
   **points enabled**, chat follows **bot enabled**. One payout per match, at most 20 paid wins per
   viewer per hour.

## Troubleshooting

- **Dashboard says "not allowed"**: `ADMIN_EMAIL` must match your Supabase login email exactly.
- **No points after chatting**: click **Re-check chat events**. In Cloudflare, open the
  Worker → **Logs** to see each chat message and what happened to it.
- **Kick says redirect mismatch**: the Redirect URL in the Kick app must match the one on
  the dashboard exactly, including `https://` and no trailing slash.
