-- Stage 3: chat games (!gamble, !duel, !give) and streamer-run rounds (trivia, word race).
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

-- One row of game settings that the dashboard edits.
create table if not exists public.games_settings (
  id int primary key default 1 check (id = 1),
  gamble_enabled boolean not null default true,
  gamble_win_chance int not null default 48 check (gamble_win_chance between 1 and 99),
  gamble_min_bet bigint not null default 10 check (gamble_min_bet >= 1),
  gamble_max_bet bigint not null default 0 check (gamble_max_bet >= 0),          -- 0 = no limit
  gamble_cooldown_seconds int not null default 30 check (gamble_cooldown_seconds >= 0),
  gamble_big_win bigint not null default 1000 check (gamble_big_win >= 0),        -- 0 = never show
  duel_enabled boolean not null default true,
  duel_min_bet bigint not null default 10 check (duel_min_bet >= 1),
  duel_max_bet bigint not null default 0 check (duel_max_bet >= 0),              -- 0 = no limit
  duel_seconds int not null default 60 check (duel_seconds between 10 and 600),
  give_enabled boolean not null default true,
  give_min bigint not null default 1 check (give_min >= 1),
  give_cooldown_seconds int not null default 30 check (give_cooldown_seconds >= 0),
  trivia_reward bigint not null default 100 check (trivia_reward >= 0),
  trivia_seconds int not null default 30 check (trivia_seconds between 5 and 600),
  word_reward bigint not null default 100 check (word_reward >= 0),
  word_seconds int not null default 30 check (word_seconds between 5 and 600),
  updated_at timestamptz not null default now()
);
insert into public.games_settings (id) values (1) on conflict (id) do nothing;

-- When each viewer last used a game command (per-game cooldowns).
create table if not exists public.game_cooldowns (
  kick_user_id bigint not null references public.viewers (kick_user_id) on delete cascade,
  game text not null,
  last_at timestamptz not null default now(),
  primary key (kick_user_id, game)
);

-- Duel challenges. pending -> done | declined | cancelled | expired | failed
create table if not exists public.game_duels (
  id bigserial primary key,
  challenger_id bigint not null,
  challenger_name text not null,
  target_id bigint not null,
  target_name text not null,
  amount bigint not null check (amount > 0),
  status text not null default 'pending'
    check (status in ('pending', 'done', 'declined', 'cancelled', 'expired', 'failed')),
  winner_id bigint,
  created_at timestamptz not null default now(),
  ends_at timestamptz not null,
  resolved_at timestamptz
);
-- Only one waiting duel per person (as challenger or as target).
create unique index if not exists game_duels_one_challenger on public.game_duels (challenger_id) where status = 'pending';
create unique index if not exists game_duels_one_target on public.game_duels (target_id) where status = 'pending';

-- Trivia / word race rounds. open -> won | timeout | ended
create table if not exists public.game_rounds (
  id bigserial primary key,
  kind text not null check (kind in ('trivia', 'word')),
  mode text not null default '',          -- trivia: random | custom; word: show | scramble
  prompt text not null,                   -- what chat sees (question, word or scrambled word)
  answer text not null,                   -- the answer shown at the end
  answers text[] not null,                -- every accepted answer
  reward bigint not null default 0 check (reward >= 0),
  status text not null default 'open' check (status in ('open', 'won', 'timeout', 'ended')),
  winner_id bigint,
  winner_name text,
  started_at timestamptz not null default now(),
  ends_at timestamptz not null,
  ended_at timestamptz
);
-- Only one round at a time.
create unique index if not exists game_rounds_one_open on public.game_rounds ((true)) where status = 'open';
create index if not exists game_rounds_id_desc on public.game_rounds (id desc);

-- History for the dashboard log, stats and the overlay's short result cards.
create table if not exists public.game_log (
  id bigserial primary key,
  kind text not null check (kind in ('gamble', 'duel', 'give', 'trivia', 'word')),
  kick_user_id bigint,
  username text,
  other_user_id bigint,
  other_username text,
  amount bigint not null default 0,       -- bet / stake / gift / reward
  net bigint not null default 0,          -- points change for kick_user_id
  won boolean not null default false,
  overlay boolean not null default false, -- show a short card on the overlay
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists game_log_created_idx on public.game_log (created_at desc);

alter table public.games_settings enable row level security;
alter table public.game_cooldowns enable row level security;
alter table public.game_duels enable row level security;
alter table public.game_rounds enable row level security;
alter table public.game_log enable row level security;

-- Seconds left on a viewer's cooldown for one game (0 = ready).
create or replace function public.games_cooldown_left(p_user_id bigint, p_game text, p_seconds int)
returns int
language sql
stable
set search_path = public
as $$
  select coalesce(greatest(0, ceil(extract(epoch from (
    max(last_at) + make_interval(secs => p_seconds) - now()))))::int, 0)
  from public.game_cooldowns where kick_user_id = p_user_id and game = p_game;
$$;

-- Finds a viewer by name (case-insensitive, without @). Most recently active wins.
create or replace function public.games_find_viewer(p_name text)
returns public.viewers
language sql
stable
set search_path = public
as $$
  select * from public.viewers
   where lower(username) = lower(ltrim(trim(p_name), '@'))
   order by last_message_at desc nulls last
   limit 1;
$$;

-- !gamble. p_mode: 'num' (use p_amount), 'all' or 'half'.
create or replace function public.games_gamble(
  p_user_id bigint,
  p_username text,
  p_mode text,
  p_amount bigint,
  p_is_broadcaster boolean default false
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  s public.games_settings;
  v public.viewers;
  bet bigint;
  wait int;
  roll int;
  won boolean;
  delta bigint;
  new_balance bigint;
  big boolean;
begin
  select * into s from public.games_settings where id = 1;
  if not s.gamble_enabled then return jsonb_build_object('ok', false, 'error', 'disabled'); end if;

  insert into public.viewers (kick_user_id, username) values (p_user_id, p_username)
  on conflict (kick_user_id) do nothing;
  select * into v from public.viewers where kick_user_id = p_user_id for update;
  if v.is_blocked and not p_is_broadcaster then return jsonb_build_object('ok', false, 'error', 'blocked'); end if;

  if not p_is_broadcaster and s.gamble_cooldown_seconds > 0 then
    wait := public.games_cooldown_left(p_user_id, 'gamble', s.gamble_cooldown_seconds);
    if wait > 0 then return jsonb_build_object('ok', false, 'error', 'cooldown', 'wait', wait); end if;
  end if;

  bet := case p_mode when 'all' then v.points when 'half' then v.points / 2 else p_amount end;
  if p_mode in ('all', 'half') and s.gamble_max_bet > 0 then bet := least(bet, s.gamble_max_bet); end if;
  bet := coalesce(bet, 0);
  if bet < s.gamble_min_bet then
    -- "all"/"half" too small means they don't have enough for the minimum bet.
    return jsonb_build_object('ok', false, 'error', case when p_mode = 'num' then 'min' else 'funds' end,
      'min', s.gamble_min_bet, 'points', v.points, 'bet', bet);
  end if;
  if s.gamble_max_bet > 0 and bet > s.gamble_max_bet then
    return jsonb_build_object('ok', false, 'error', 'max', 'max', s.gamble_max_bet, 'points', v.points);
  end if;
  if bet > v.points then
    return jsonb_build_object('ok', false, 'error', 'funds', 'points', v.points, 'bet', bet,
      'min', s.gamble_min_bet);
  end if;

  roll := floor(random() * 100)::int + 1;   -- 1..100
  won := roll <= s.gamble_win_chance;
  delta := case when won then bet else -bet end;
  new_balance := v.points + delta;
  update public.viewers
     set points = new_balance,
         lifetime_points = lifetime_points + greatest(0, delta)
   where kick_user_id = p_user_id;
  insert into public.points_ledger (kick_user_id, delta, balance_after, reason)
  values (p_user_id, delta, new_balance, case when won then 'Gamble win' else 'Gamble loss' end);

  insert into public.game_cooldowns (kick_user_id, game, last_at) values (p_user_id, 'gamble', now())
  on conflict (kick_user_id, game) do update set last_at = excluded.last_at;

  big := won and s.gamble_big_win > 0 and bet >= s.gamble_big_win;
  insert into public.game_log (kind, kick_user_id, username, amount, net, won, overlay, detail)
  values ('gamble', p_user_id, p_username, bet, delta, won, big, jsonb_build_object('roll', roll));

  return jsonb_build_object('ok', true, 'won', won, 'bet', bet, 'roll', roll, 'points', new_balance, 'big', big);
end;
$$;

-- !duel @target amount: creates a waiting challenge.
create or replace function public.games_duel_challenge(
  p_user_id bigint,
  p_username text,
  p_target text,
  p_amount bigint
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  s public.games_settings;
  v public.viewers;
  t public.viewers;
  d public.game_duels;
begin
  select * into s from public.games_settings where id = 1;
  if not s.duel_enabled then return jsonb_build_object('ok', false, 'error', 'disabled'); end if;

  -- One duel change at a time keeps "one waiting duel per person" simple and race-free.
  perform pg_advisory_xact_lock(hashtext('games_duel'));
  update public.game_duels set status = 'expired', resolved_at = now()
   where status = 'pending' and ends_at <= now();

  insert into public.viewers (kick_user_id, username) values (p_user_id, p_username)
  on conflict (kick_user_id) do nothing;
  select * into v from public.viewers where kick_user_id = p_user_id;
  if v.is_blocked then return jsonb_build_object('ok', false, 'error', 'blocked'); end if;

  t := public.games_find_viewer(p_target);
  if t.kick_user_id is null or t.is_blocked then return jsonb_build_object('ok', false, 'error', 'no_target'); end if;
  if t.kick_user_id = p_user_id then return jsonb_build_object('ok', false, 'error', 'self'); end if;

  if p_amount is null or p_amount < s.duel_min_bet then
    return jsonb_build_object('ok', false, 'error', 'min', 'min', s.duel_min_bet);
  end if;
  if s.duel_max_bet > 0 and p_amount > s.duel_max_bet then
    return jsonb_build_object('ok', false, 'error', 'max', 'max', s.duel_max_bet);
  end if;
  if v.points < p_amount then
    return jsonb_build_object('ok', false, 'error', 'funds', 'points', v.points);
  end if;
  if t.points < p_amount then
    return jsonb_build_object('ok', false, 'error', 'target_funds', 'target', t.username);
  end if;
  if exists (select 1 from public.game_duels where status = 'pending'
              and (challenger_id = p_user_id or target_id = p_user_id)) then
    return jsonb_build_object('ok', false, 'error', 'busy');
  end if;
  if exists (select 1 from public.game_duels where status = 'pending'
              and (challenger_id = t.kick_user_id or target_id = t.kick_user_id)) then
    return jsonb_build_object('ok', false, 'error', 'target_busy', 'target', t.username);
  end if;

  insert into public.game_duels (challenger_id, challenger_name, target_id, target_name, amount, ends_at)
  values (p_user_id, p_username, t.kick_user_id, t.username, p_amount, now() + make_interval(secs => s.duel_seconds))
  returning * into d;

  return jsonb_build_object('ok', true, 'id', d.id, 'target', t.username, 'amount', p_amount,
    'seconds', s.duel_seconds);
end;
$$;

-- !accept / !decline. The target accepts or declines; the challenger may also "decline" to cancel.
-- On accept: re-checks both balances, takes both stakes and pays the pot to a 50/50 winner.
create or replace function public.games_duel_respond(p_user_id bigint, p_accept boolean)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  d public.game_duels;
  c public.viewers;
  t public.viewers;
  winner public.viewers;
  loser public.viewers;
  w_bal bigint;
  l_bal bigint;
begin
  perform pg_advisory_xact_lock(hashtext('games_duel'));
  update public.game_duels set status = 'expired', resolved_at = now()
   where status = 'pending' and ends_at <= now();

  select * into d from public.game_duels
   where status = 'pending'
     and (target_id = p_user_id or (not p_accept and challenger_id = p_user_id))
   order by (target_id = p_user_id) desc, id desc
   limit 1
   for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'none'); end if;

  if not p_accept then
    update public.game_duels
       set status = case when d.target_id = p_user_id then 'declined' else 'cancelled' end,
           resolved_at = now()
     where id = d.id;
    return jsonb_build_object('ok', true, 'accepted', false, 'by_target', d.target_id = p_user_id,
      'challenger', d.challenger_name, 'target', d.target_name, 'amount', d.amount);
  end if;

  -- Lock both viewers in a fixed order so two transfers can never deadlock.
  perform 1 from public.viewers where kick_user_id in (d.challenger_id, d.target_id)
   order by kick_user_id for update;
  select * into c from public.viewers where kick_user_id = d.challenger_id;
  select * into t from public.viewers where kick_user_id = d.target_id;
  if c.kick_user_id is null or c.points < d.amount then
    update public.game_duels set status = 'failed', resolved_at = now() where id = d.id;
    return jsonb_build_object('ok', false, 'error', 'challenger_funds', 'challenger', d.challenger_name,
      'amount', d.amount);
  end if;
  if t.points < d.amount then
    update public.game_duels set status = 'failed', resolved_at = now() where id = d.id;
    return jsonb_build_object('ok', false, 'error', 'funds', 'points', t.points, 'amount', d.amount,
      'challenger', d.challenger_name);
  end if;

  if random() < 0.5 then winner := c; loser := t; else winner := t; loser := c; end if;
  w_bal := winner.points + d.amount;
  l_bal := loser.points - d.amount;
  update public.viewers set points = w_bal, lifetime_points = lifetime_points + d.amount
   where kick_user_id = winner.kick_user_id;
  update public.viewers set points = l_bal where kick_user_id = loser.kick_user_id;
  insert into public.points_ledger (kick_user_id, delta, balance_after, reason) values
    (winner.kick_user_id, d.amount, w_bal, 'Duel won vs ' || loser.username),
    (loser.kick_user_id, -d.amount, l_bal, 'Duel lost vs ' || winner.username);

  update public.game_duels set status = 'done', winner_id = winner.kick_user_id, resolved_at = now()
   where id = d.id;
  insert into public.game_log (kind, kick_user_id, username, other_user_id, other_username, amount, net, won, overlay)
  values ('duel', winner.kick_user_id, winner.username, loser.kick_user_id, loser.username, d.amount, d.amount, true, true);

  return jsonb_build_object('ok', true, 'accepted', true, 'amount', d.amount,
    'winner', winner.username, 'loser', loser.username, 'winner_points', w_bal, 'loser_points', l_bal);
end;
$$;

-- Lapses waiting duels whose time ran out. Returns how many.
create or replace function public.games_expire_duels()
returns int
language plpgsql
set search_path = public
as $$
declare
  n int;
begin
  update public.game_duels set status = 'expired', resolved_at = now()
   where status = 'pending' and ends_at <= now();
  get diagnostics n = row_count;
  return n;
end;
$$;

-- !give @target amount
create or replace function public.games_give(
  p_user_id bigint,
  p_username text,
  p_target text,
  p_amount bigint,
  p_is_broadcaster boolean default false
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  s public.games_settings;
  v public.viewers;
  t public.viewers;
  wait int;
  v_bal bigint;
  t_bal bigint;
begin
  select * into s from public.games_settings where id = 1;
  if not s.give_enabled then return jsonb_build_object('ok', false, 'error', 'disabled'); end if;

  insert into public.viewers (kick_user_id, username) values (p_user_id, p_username)
  on conflict (kick_user_id) do nothing;

  t := public.games_find_viewer(p_target);
  if t.kick_user_id is null or t.is_blocked then return jsonb_build_object('ok', false, 'error', 'no_target'); end if;
  if t.kick_user_id = p_user_id then return jsonb_build_object('ok', false, 'error', 'self'); end if;
  if p_amount is null or p_amount < s.give_min then
    return jsonb_build_object('ok', false, 'error', 'min', 'min', s.give_min);
  end if;

  perform 1 from public.viewers where kick_user_id in (p_user_id, t.kick_user_id)
   order by kick_user_id for update;
  select * into v from public.viewers where kick_user_id = p_user_id;
  select * into t from public.viewers where kick_user_id = t.kick_user_id;
  if v.is_blocked and not p_is_broadcaster then return jsonb_build_object('ok', false, 'error', 'blocked'); end if;

  if not p_is_broadcaster and s.give_cooldown_seconds > 0 then
    wait := public.games_cooldown_left(p_user_id, 'give', s.give_cooldown_seconds);
    if wait > 0 then return jsonb_build_object('ok', false, 'error', 'cooldown', 'wait', wait); end if;
  end if;
  if v.points < p_amount then
    return jsonb_build_object('ok', false, 'error', 'funds', 'points', v.points);
  end if;

  v_bal := v.points - p_amount;
  t_bal := t.points + p_amount;
  update public.viewers set points = v_bal where kick_user_id = v.kick_user_id;
  update public.viewers set points = t_bal, lifetime_points = lifetime_points + p_amount
   where kick_user_id = t.kick_user_id;
  insert into public.points_ledger (kick_user_id, delta, balance_after, reason) values
    (v.kick_user_id, -p_amount, v_bal, 'Gave to ' || t.username),
    (t.kick_user_id, p_amount, t_bal, 'Gift from ' || v.username);

  insert into public.game_cooldowns (kick_user_id, game, last_at) values (p_user_id, 'give', now())
  on conflict (kick_user_id, game) do update set last_at = excluded.last_at;
  insert into public.game_log (kind, kick_user_id, username, other_user_id, other_username, amount, net)
  values ('give', v.kick_user_id, v.username, t.kick_user_id, t.username, p_amount, -p_amount);

  return jsonb_build_object('ok', true, 'amount', p_amount, 'target', t.username, 'points', v_bal,
    'target_points', t_bal);
end;
$$;

-- Starts a trivia / word race round (only one at a time).
create or replace function public.games_round_start(
  p_kind text,
  p_mode text,
  p_prompt text,
  p_answer text,
  p_answers text[],
  p_reward bigint,
  p_seconds int
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  r public.game_rounds;
begin
  if exists (select 1 from public.game_rounds where status = 'open') then
    return jsonb_build_object('ok', false, 'error', 'busy');
  end if;
  begin
    insert into public.game_rounds (kind, mode, prompt, answer, answers, reward, ends_at)
    values (p_kind, coalesce(p_mode, ''), p_prompt, p_answer, p_answers, greatest(0, p_reward),
            now() + make_interval(secs => p_seconds))
    returning * into r;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'busy');
  end;
  return jsonb_build_object('ok', true, 'round', to_jsonb(r));
end;
$$;

-- A chatter typed a correct answer. Only the first one wins (the row can only leave 'open' once).
create or replace function public.games_round_win(p_round_id bigint, p_user_id bigint, p_username text)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  r public.game_rounds;
  v public.viewers;
  new_balance bigint;
begin
  insert into public.viewers (kick_user_id, username) values (p_user_id, p_username)
  on conflict (kick_user_id) do nothing;
  select * into v from public.viewers where kick_user_id = p_user_id;
  if v.is_blocked then return jsonb_build_object('ok', false, 'error', 'blocked'); end if;

  update public.game_rounds
     set status = 'won', winner_id = p_user_id, winner_name = p_username, ended_at = now()
   where id = p_round_id and status = 'open' and ends_at > now()
  returning * into r;
  if not found then return jsonb_build_object('ok', false, 'error', 'closed'); end if;

  new_balance := v.points;
  if r.reward > 0 then
    new_balance := public.adjust_points(p_user_id, r.reward,
      case when r.kind = 'trivia' then 'Trivia win' else 'Word race win' end, false);
  end if;
  insert into public.game_log (kind, kick_user_id, username, amount, net, won, detail)
  values (r.kind, p_user_id, p_username, r.reward, r.reward, true,
          jsonb_build_object('round_id', r.id, 'prompt', r.prompt, 'answer', r.answer));

  return jsonb_build_object('ok', true, 'reward', r.reward, 'points', new_balance, 'round', to_jsonb(r));
end;
$$;

-- Closes the open round. p_reason 'timeout' only closes it if its time is up; 'ended' closes it now.
-- Returns the closed round, or null if there was nothing to close (so only one caller announces).
create or replace function public.games_round_close(p_reason text)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  r public.game_rounds;
begin
  update public.game_rounds
     set status = case when p_reason = 'ended' then 'ended' else 'timeout' end, ended_at = now()
   where status = 'open' and (p_reason = 'ended' or ends_at <= now())
  returning * into r;
  if not found then return null; end if;
  insert into public.game_log (kind, amount, net, won, detail)
  values (r.kind, r.reward, 0, false,
          jsonb_build_object('round_id', r.id, 'prompt', r.prompt, 'answer', r.answer, 'reason', r.status));
  return to_jsonb(r);
end;
$$;

-- Simple numbers for the dashboard: today's gambling, duels, gifts and rounds.
create or replace function public.games_stats(p_timezone text default 'America/New_York')
returns jsonb
language sql
stable
set search_path = public
as $$
  with day as (
    select (date_trunc('day', now() at time zone p_timezone) at time zone p_timezone) as start
  )
  select jsonb_build_object(
    'gamble_count', count(*) filter (where kind = 'gamble'),
    'gamble_won', coalesce(sum(net) filter (where kind = 'gamble' and net > 0), 0),
    'gamble_lost', coalesce(-sum(net) filter (where kind = 'gamble' and net < 0), 0),
    'duels', count(*) filter (where kind = 'duel'),
    'duel_points', coalesce(sum(amount) filter (where kind = 'duel'), 0),
    'gives', count(*) filter (where kind = 'give'),
    'give_points', coalesce(sum(amount) filter (where kind = 'give'), 0),
    'rounds', count(*) filter (where kind in ('trivia', 'word')),
    'round_points', coalesce(sum(net) filter (where kind in ('trivia', 'word')), 0)
  )
  from public.game_log, day
  where created_at >= day.start;
$$;

-- Only the server (secret key) may call these.
revoke all on function public.games_cooldown_left(bigint, text, int) from public, anon, authenticated;
revoke all on function public.games_find_viewer(text) from public, anon, authenticated;
revoke all on function public.games_gamble(bigint, text, text, bigint, boolean) from public, anon, authenticated;
revoke all on function public.games_duel_challenge(bigint, text, text, bigint) from public, anon, authenticated;
revoke all on function public.games_duel_respond(bigint, boolean) from public, anon, authenticated;
revoke all on function public.games_expire_duels() from public, anon, authenticated;
revoke all on function public.games_give(bigint, text, text, bigint, boolean) from public, anon, authenticated;
revoke all on function public.games_round_start(text, text, text, text, text[], bigint, int) from public, anon, authenticated;
revoke all on function public.games_round_win(bigint, bigint, text) from public, anon, authenticated;
revoke all on function public.games_round_close(text) from public, anon, authenticated;
revoke all on function public.games_stats(text) from public, anon, authenticated;
grant execute on function public.games_cooldown_left(bigint, text, int) to service_role;
grant execute on function public.games_find_viewer(text) to service_role;
grant execute on function public.games_gamble(bigint, text, text, bigint, boolean) to service_role;
grant execute on function public.games_duel_challenge(bigint, text, text, bigint) to service_role;
grant execute on function public.games_duel_respond(bigint, boolean) to service_role;
grant execute on function public.games_expire_duels() to service_role;
grant execute on function public.games_give(bigint, text, text, bigint, boolean) to service_role;
grant execute on function public.games_round_start(text, text, text, text, text[], bigint, int) to service_role;
grant execute on function public.games_round_win(bigint, bigint, text) to service_role;
grant execute on function public.games_round_close(text) to service_role;
grant execute on function public.games_stats(text) to service_role;
