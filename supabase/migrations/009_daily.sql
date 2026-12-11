-- Stage 4: daily claims and streaks (!daily / !claim, !streak, !shield).
-- Run once in Supabase after 001-008: SQL Editor -> New query -> paste -> Run. Safe to run again.
--
-- How streaks work:
--  * A viewer can claim once per channel-day (channel_today(), in the channel's time zone).
--  * The streak goes on if they claimed on the previous channel-day, else it restarts at 1.
--  * With skip_empty_days on (default), a "channel-day" is a day on which anybody claimed, so days
--    the streamer didn't stream don't break anyone's streak. Off = every calendar day counts.
--  * A streak shield (bought with !shield) is used up automatically to cover exactly one missed day.

create table if not exists public.daily_settings (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default true,
  base_reward int not null default 50 check (base_reward between 0 and 1000000),
  streak_bonus int not null default 10 check (streak_bonus between 0 and 100000),   -- per streak day
  streak_cap int not null default 30 check (streak_cap between 0 and 3650),          -- bonus stops growing after this many days
  -- [{"day":7,"bonus":250}, ...]: extra points + chat shout-out + overlay card on that exact streak day
  milestones jsonb not null default '[{"day":7,"bonus":250},{"day":30,"bonus":1000},{"day":100,"bonus":5000}]',
  min_messages int not null default 3 check (min_messages between 0 and 1000),      -- chat messages today before claiming (the !daily counts)
  live_only boolean not null default false,
  skip_empty_days boolean not null default true,
  shield_enabled boolean not null default true,
  shield_price int not null default 500 check (shield_price between 0 and 100000000),
  shield_max int not null default 1 check (shield_max between 1 and 10),
  nudge_enabled boolean not null default true,
  nudge_min_streak int not null default 3 check (nudge_min_streak between 1 and 10000),
  best_card_min int not null default 10 check (best_card_min between 1 and 10000),    -- overlay card for a new best streak from this length
  overlay_pill boolean not null default true,                                       -- "Daily claims today: 37" on stream while live
  updated_at timestamptz not null default now()
);
insert into public.daily_settings (id) values (1) on conflict (id) do nothing;

-- One row per viewer who ever claimed (or bought a shield).
create table if not exists public.daily_streaks (
  kick_user_id bigint primary key references public.viewers (kick_user_id) on delete cascade,
  streak int not null default 0 check (streak >= 0),
  best_streak int not null default 0 check (best_streak >= 0),
  last_claim_day date,
  shields int not null default 0 check (shields >= 0),
  total_claims int not null default 0,
  total_points bigint not null default 0,
  best_celebrated boolean not null default false,  -- new-best card already shown during this run
  nudged_day date,                                 -- last day the bot reminded them to claim
  updated_at timestamptz not null default now()
);
create index if not exists daily_streaks_streak_idx on public.daily_streaks (streak desc);
create index if not exists daily_streaks_best_idx on public.daily_streaks (best_streak desc);

-- Every claim. The unique key makes a second claim on the same day impossible.
create table if not exists public.daily_claims (
  id bigserial primary key,
  kick_user_id bigint not null references public.viewers (kick_user_id) on delete cascade,
  username text not null,
  day date not null,
  streak int not null,
  reward bigint not null,
  milestone_bonus bigint not null default 0,
  shield_used boolean not null default false,
  celebrate text check (celebrate in ('milestone', 'best')),  -- overlay card
  created_at timestamptz not null default now(),
  unique (kick_user_id, day)
);
create index if not exists daily_claims_day_idx on public.daily_claims (day);
create index if not exists daily_claims_celebrate_idx on public.daily_claims (created_at desc) where celebrate is not null;

alter table public.daily_settings enable row level security;
alter table public.daily_streaks enable row level security;
alter table public.daily_claims enable row level security;

-- The channel-day before p_day (null if there is none yet in skip mode).
create or replace function public.daily_prev_day(p_day date)
returns date
language sql
stable
set search_path = public
as $$
  select case
    when coalesce((select skip_empty_days from public.daily_settings where id = 1), true)
      then (select max(day) from public.daily_claims where day < p_day)
    else p_day - 1
  end;
$$;

-- Would this streak still continue if they claimed today? ('ok' | 'shield' | 'lost')
create or replace function public.daily_streak_fate(p_last date, p_streak int, p_shields int, p_today date)
returns text
language plpgsql
stable
set search_path = public
as $$
declare
  prev date;
  prev2 date;
begin
  if p_last is null or coalesce(p_streak, 0) <= 0 then
    return 'lost';
  end if;
  if p_last >= p_today then
    return 'ok';
  end if;
  prev := public.daily_prev_day(p_today);
  if prev is null then
    -- Skip mode and nobody claimed before today: count the calendar day before.
    prev := p_today - 1;
  end if;
  if p_last >= prev then
    return 'ok';
  end if;
  if coalesce(p_shields, 0) > 0 then
    prev2 := public.daily_prev_day(prev);
    if prev2 is null then
      prev2 := prev - 1;
    end if;
    if p_last >= prev2 then
      return 'shield';
    end if;
  end if;
  return 'lost';
end;
$$;

-- Milestone bonus for an exact streak day (0 if none).
create or replace function public.daily_milestone_bonus(p_milestones jsonb, p_streak int)
returns bigint
language sql
immutable
set search_path = public
as $$
  select coalesce(max((m->>'bonus')::bigint), 0)
  from jsonb_array_elements(coalesce(p_milestones, '[]'::jsonb)) m
  where (m->>'day')::int = p_streak;
$$;

-- !daily. Atomic: locks the viewer's streak row, and the unique (viewer, day) key backs it up.
-- Returns {ok, ...} or {ok:false, error: off|broadcaster|blocked|offline|claimed|messages}.
create or replace function public.daily_claim(p_user_id bigint, p_username text, p_is_broadcaster boolean default false)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  s public.daily_settings;
  st public.daily_streaks;
  v public.viewers;
  today date := public.channel_today();
  msgs int;
  fate text;
  new_streak int;
  old_streak int;
  base bigint;
  bonus bigint;
  milestone bigint;
  total bigint;
  new_best boolean;
  celebrate text;
  bal bigint;
begin
  select * into s from public.daily_settings where id = 1;
  if not s.enabled then
    return jsonb_build_object('ok', false, 'error', 'off');
  end if;
  if p_is_broadcaster then
    return jsonb_build_object('ok', false, 'error', 'broadcaster');
  end if;

  insert into public.viewers (kick_user_id, username) values (p_user_id, p_username)
  on conflict (kick_user_id) do nothing;
  insert into public.daily_streaks (kick_user_id) values (p_user_id)
  on conflict (kick_user_id) do nothing;
  select * into st from public.daily_streaks where kick_user_id = p_user_id for update;
  select * into v from public.viewers where kick_user_id = p_user_id;

  if v.is_blocked then
    return jsonb_build_object('ok', false, 'error', 'blocked');
  end if;
  if st.last_claim_day = today then
    return jsonb_build_object('ok', false, 'error', 'claimed', 'streak', st.streak, 'best', st.best_streak, 'shields', st.shields);
  end if;
  if s.live_only and not coalesce((select is_live from public.settings where id = 1), false) then
    return jsonb_build_object('ok', false, 'error', 'offline');
  end if;
  select coalesce((select messages from public.points_daily where kick_user_id = p_user_id and day = today), 0) into msgs;
  if msgs < s.min_messages then
    return jsonb_build_object('ok', false, 'error', 'messages', 'have', msgs, 'need', s.min_messages);
  end if;

  old_streak := st.streak;
  fate := public.daily_streak_fate(st.last_claim_day, st.streak, st.shields, today);
  if fate = 'lost' then
    new_streak := 1;
  else
    new_streak := st.streak + 1;
  end if;

  base := s.base_reward;
  bonus := s.streak_bonus::bigint * least(new_streak, s.streak_cap);
  milestone := public.daily_milestone_bonus(s.milestones, new_streak);
  total := base + bonus + milestone;

  new_best := new_streak > st.best_streak;
  if milestone > 0 then
    celebrate := 'milestone';
  elsif new_best and new_streak >= s.best_card_min and (fate = 'lost' or not st.best_celebrated) then
    celebrate := 'best';
  end if;

  insert into public.daily_claims (kick_user_id, username, day, streak, reward, milestone_bonus, shield_used, celebrate)
  values (p_user_id, coalesce(v.username, p_username), today, new_streak, total, milestone, fate = 'shield', celebrate)
  on conflict (kick_user_id, day) do nothing;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'claimed', 'streak', st.streak, 'best', st.best_streak, 'shields', st.shields);
  end if;

  update public.daily_streaks
     set streak = new_streak,
         best_streak = greatest(best_streak, new_streak),
         last_claim_day = today,
         shields = shields - case when fate = 'shield' then 1 else 0 end,
         total_claims = total_claims + 1,
         total_points = total_points + total,
         -- A card was shown for this run's new best (only counts from best_card_min days).
         best_celebrated = case
           when fate = 'lost' then (celebrate is not null and new_best and new_streak >= s.best_card_min)
           else best_celebrated or (celebrate is not null and new_best and new_streak >= s.best_card_min) end,
         updated_at = now()
   where kick_user_id = p_user_id
   returning * into st;

  bal := v.points;
  if total > 0 then
    bal := public.adjust_points(p_user_id, total, format('Daily claim (day %s)', new_streak), false);
    perform public.points_daily_add_bonus(p_user_id, total);
  end if;

  return jsonb_build_object(
    'ok', true,
    'username', coalesce(v.username, p_username),
    'streak', new_streak,
    'previous_streak', old_streak,
    'best', st.best_streak,
    'new_best', new_best,
    'reward', total,
    'base', base,
    'streak_bonus', bonus,
    'milestone_bonus', milestone,
    'shield_used', fate = 'shield',
    'shields', st.shields,
    'celebrate', celebrate,
    'points', bal
  );
end;
$$;

-- !shield. Returns {ok, shields, points} or {ok:false, error: off|broadcaster|blocked|full|funds}.
create or replace function public.daily_buy_shield(p_user_id bigint, p_username text, p_is_broadcaster boolean default false)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  s public.daily_settings;
  st public.daily_streaks;
  v public.viewers;
  bal bigint;
begin
  select * into s from public.daily_settings where id = 1;
  if not s.enabled or not s.shield_enabled then
    return jsonb_build_object('ok', false, 'error', 'off');
  end if;
  if p_is_broadcaster then
    return jsonb_build_object('ok', false, 'error', 'broadcaster');
  end if;
  insert into public.viewers (kick_user_id, username) values (p_user_id, p_username)
  on conflict (kick_user_id) do nothing;
  insert into public.daily_streaks (kick_user_id) values (p_user_id)
  on conflict (kick_user_id) do nothing;
  select * into st from public.daily_streaks where kick_user_id = p_user_id for update;
  select * into v from public.viewers where kick_user_id = p_user_id;
  if v.is_blocked then
    return jsonb_build_object('ok', false, 'error', 'blocked');
  end if;
  if st.shields >= s.shield_max then
    return jsonb_build_object('ok', false, 'error', 'full', 'shields', st.shields, 'max', s.shield_max);
  end if;
  if s.shield_price > 0 then
    bal := public.adjust_points(p_user_id, -s.shield_price, 'Bought a streak shield', true);
    if bal is null then
      return jsonb_build_object('ok', false, 'error', 'funds', 'price', s.shield_price,
        'points', (select points from public.viewers where kick_user_id = p_user_id));
    end if;
  else
    bal := v.points;
  end if;
  update public.daily_streaks set shields = shields + 1, updated_at = now()
   where kick_user_id = p_user_id returning * into st;
  return jsonb_build_object('ok', true, 'shields', st.shields, 'max', s.shield_max, 'price', s.shield_price, 'points', bal);
end;
$$;

-- !streak and the dashboard lookup: where a viewer stands right now (null if never seen).
create or replace function public.daily_status(p_user_id bigint)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  st public.daily_streaks;
  v public.viewers;
  today date := public.channel_today();
  fate text;
  s public.daily_settings;
begin
  select * into v from public.viewers where kick_user_id = p_user_id;
  if not found then
    return null;
  end if;
  select * into s from public.daily_settings where id = 1;
  select * into st from public.daily_streaks where kick_user_id = p_user_id;
  fate := public.daily_streak_fate(st.last_claim_day, st.streak, st.shields, today);
  return jsonb_build_object(
    'kick_user_id', v.kick_user_id,
    'username', v.username,
    'is_blocked', v.is_blocked,
    'points', v.points,
    'streak', coalesce(st.streak, 0),
    'active_streak', case when fate = 'lost' then 0 else coalesce(st.streak, 0) end,
    'fate', fate,
    'best', coalesce(st.best_streak, 0),
    'shields', coalesce(st.shields, 0),
    'shield_max', s.shield_max,
    'shield_price', s.shield_price,
    'shield_enabled', s.shield_enabled,
    'claimed_today', st.last_claim_day is not distinct from today,
    'last_claim_day', st.last_claim_day,
    'total_claims', coalesce(st.total_claims, 0),
    'total_points', coalesce(st.total_points, 0),
    'messages_today', coalesce((select messages from public.points_daily where kick_user_id = p_user_id and day = today), 0),
    'min_messages', s.min_messages
  );
end;
$$;

-- Chat reminder: once per viewer per day, when a viewer with a live streak (nudge_min_streak+)
-- hasn't claimed yet and has chatted enough to claim. Returns their streak, or null (no reminder).
create or replace function public.daily_nudge(p_user_id bigint)
returns int
language plpgsql
set search_path = public
as $$
declare
  s public.daily_settings;
  st public.daily_streaks;
  today date := public.channel_today();
  msgs int;
begin
  select * into s from public.daily_settings where id = 1;
  if not s.enabled or not s.nudge_enabled then
    return null;
  end if;
  select * into st from public.daily_streaks where kick_user_id = p_user_id;
  if not found or st.streak < s.nudge_min_streak or st.last_claim_day is not distinct from today
     or st.nudged_day is not distinct from today then
    return null;
  end if;
  select coalesce((select messages from public.points_daily where kick_user_id = p_user_id and day = today), 0) into msgs;
  if msgs < greatest(3, s.min_messages) then
    return null;
  end if;
  if s.live_only and not coalesce((select is_live from public.settings where id = 1), false) then
    return null;
  end if;
  if exists (select 1 from public.viewers where kick_user_id = p_user_id and is_blocked) then
    return null;
  end if;
  if public.daily_streak_fate(st.last_claim_day, st.streak, st.shields, today) = 'lost' then
    return null;
  end if;
  -- Only one caller wins the reminder for today.
  update public.daily_streaks set nudged_day = today
   where kick_user_id = p_user_id and nudged_day is distinct from today and last_claim_day is distinct from today;
  if not found then
    return null;
  end if;
  return st.streak;
end;
$$;

-- Dashboard / Home card: today's numbers, top current streaks, all-time streak leaderboard.
create or replace function public.daily_stats(p_limit int default 10)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  today date := public.channel_today();
  lim int := least(greatest(coalesce(p_limit, 10), 1), 100);
  result jsonb;
begin
  with active as (
    select d.kick_user_id, v.username, d.streak, d.best_streak, d.shields, d.last_claim_day
      from public.daily_streaks d
      join public.viewers v using (kick_user_id)
     where d.streak > 0 and not v.is_blocked
       and public.daily_streak_fate(d.last_claim_day, d.streak, d.shields, today) <> 'lost'
  )
  select jsonb_build_object(
    'day', today,
    'claims_today', (select count(*) from public.daily_claims where day = today),
    'points_today', (select coalesce(sum(reward), 0) from public.daily_claims where day = today),
    'avg_streak_today', (select coalesce(round(avg(streak), 1), 0) from public.daily_claims where day = today),
    'active_streaks', (select count(*) from active),
    'top_current', coalesce((
      select jsonb_agg(jsonb_build_object('kick_user_id', kick_user_id, 'username', username, 'streak', streak,
                       'best', best_streak, 'shields', shields, 'claimed_today', last_claim_day = today)
                       order by streak desc, username)
        from (select * from active order by streak desc, username limit lim) a), '[]'::jsonb),
    'leaderboard', coalesce((
      select jsonb_agg(jsonb_build_object('kick_user_id', kick_user_id, 'username', username, 'best', best_streak,
                       'streak', active_streak, 'total_claims', total_claims, 'total_points', total_points)
                       order by best_streak desc, total_claims desc, username)
        from (select d.kick_user_id, v.username, d.best_streak, d.total_claims, d.total_points,
                     case when public.daily_streak_fate(d.last_claim_day, d.streak, d.shields, today) = 'lost'
                          then 0 else d.streak end as active_streak
                from public.daily_streaks d join public.viewers v using (kick_user_id)
               where d.best_streak > 0 and not v.is_blocked
               order by d.best_streak desc, d.total_claims desc, v.username
               limit 25) l), '[]'::jsonb)
  ) into result;
  return result;
end;
$$;

-- What the overlay shows: today's count, the longest live streak, and recent celebration cards.
create or replace function public.daily_overlay_state(p_seconds int default 60)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  today date := public.channel_today();
  s public.daily_settings;
  top record;
begin
  select * into s from public.daily_settings where id = 1;
  select v.username, d.streak into top
    from public.daily_streaks d join public.viewers v using (kick_user_id)
   where d.streak > 0 and not v.is_blocked
     and public.daily_streak_fate(d.last_claim_day, d.streak, d.shields, today) <> 'lost'
   order by d.streak desc, d.last_claim_day desc nulls last
   limit 1;
  return jsonb_build_object(
    'enabled', s.enabled,
    'live', coalesce((select is_live from public.settings where id = 1), false),
    'pill', s.enabled and s.overlay_pill,
    'claims_today', (select count(*) from public.daily_claims where day = today),
    'top_user', top.username,
    'top_streak', coalesce(top.streak, 0),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('id', id, 'kind', celebrate, 'user', username, 'streak', streak,
                       'reward', reward, 'bonus', milestone_bonus, 'at', created_at) order by id)
        from (select * from public.daily_claims
               where celebrate is not null and created_at > now() - make_interval(secs => greatest(p_seconds, 1))
               order by id desc limit 5) e), '[]'::jsonb)
  );
end;
$$;

-- Dashboard fix-ups: set a viewer's streak and/or shield count (null = leave as is).
-- A streak set by hand continues if they claim today (or stays as today's claim if they already did).
create or replace function public.daily_admin_set(p_user_id bigint, p_streak int default null, p_shields int default null)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  today date := public.channel_today();
  st public.daily_streaks;
  prev date;
begin
  if not exists (select 1 from public.viewers where kick_user_id = p_user_id) then
    return null;
  end if;
  if p_streak is not null and (p_streak < 0 or p_streak > 100000) then
    raise exception 'streak out of range';
  end if;
  if p_shields is not null and (p_shields < 0 or p_shields > 10) then
    raise exception 'shields out of range';
  end if;
  insert into public.daily_streaks (kick_user_id) values (p_user_id) on conflict (kick_user_id) do nothing;
  select * into st from public.daily_streaks where kick_user_id = p_user_id for update;
  if p_streak is not null then
    prev := coalesce(public.daily_prev_day(today), today - 1);
    update public.daily_streaks
       set streak = p_streak,
           best_streak = greatest(best_streak, p_streak),
           last_claim_day = case
             when p_streak = 0 then last_claim_day
             when last_claim_day = today then today
             else prev end,
           updated_at = now()
     where kick_user_id = p_user_id;
  end if;
  if p_shields is not null then
    update public.daily_streaks set shields = p_shields, updated_at = now() where kick_user_id = p_user_id;
  end if;
  return public.daily_status(p_user_id);
end;
$$;

revoke all on function public.daily_prev_day(date) from public, anon, authenticated;
revoke all on function public.daily_streak_fate(date, int, int, date) from public, anon, authenticated;
revoke all on function public.daily_milestone_bonus(jsonb, int) from public, anon, authenticated;
revoke all on function public.daily_claim(bigint, text, boolean) from public, anon, authenticated;
revoke all on function public.daily_buy_shield(bigint, text, boolean) from public, anon, authenticated;
revoke all on function public.daily_status(bigint) from public, anon, authenticated;
revoke all on function public.daily_nudge(bigint) from public, anon, authenticated;
revoke all on function public.daily_stats(int) from public, anon, authenticated;
revoke all on function public.daily_overlay_state(int) from public, anon, authenticated;
revoke all on function public.daily_admin_set(bigint, int, int) from public, anon, authenticated;
grant execute on function public.daily_prev_day(date) to service_role;
grant execute on function public.daily_streak_fate(date, int, int, date) to service_role;
grant execute on function public.daily_milestone_bonus(jsonb, int) to service_role;
grant execute on function public.daily_claim(bigint, text, boolean) to service_role;
grant execute on function public.daily_buy_shield(bigint, text, boolean) to service_role;
grant execute on function public.daily_status(bigint) to service_role;
grant execute on function public.daily_nudge(bigint) to service_role;
grant execute on function public.daily_stats(int) to service_role;
grant execute on function public.daily_overlay_state(int) to service_role;
grant execute on function public.daily_admin_set(bigint, int, int) to service_role;
