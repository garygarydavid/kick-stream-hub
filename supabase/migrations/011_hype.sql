-- Stage 4: hype meter ("hype train"). Chat, follows, subs, gifts and kicks fill a shared meter with 5 levels.
-- Each level pays bonus points to active chatters and can start a timed double-points boost.
-- Run after 001-008. Safe to run again.
--
-- How it works:
--  * hype_state.hype is the total hype (cumulative over the levels: level k is reached at goals[1] + ... + goals[k]).
--  * Decay is lazy: nothing runs every second. Whenever we look at the meter we work out how much it drained
--    since the last time (from timestamps) and store the result.
--  * A session starts when the meter reaches start_threshold, and ends when it fully drains, after
--    max_session_seconds, when the feature is turned off, or by hand. Then a cooldown before the next one.
--  * Everything that changes the meter locks the single hype_state row (FOR UPDATE), so concurrent messages
--    are serialized and a level reward can only be paid once (hype_level_rewards primary key as a second guard).

-- ---------- settings ----------
create table if not exists public.hype_config (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default true,
  only_live boolean not null default false,
  announce_start boolean not null default true,
  -- hype points per thing
  pts_message int not null default 1 check (pts_message between 0 and 1000),
  message_cooldown_seconds int not null default 10 check (message_cooldown_seconds between 0 and 3600),
  pts_command int not null default 3 check (pts_command between 0 and 1000),          -- !bet or a TTS voice command
  pts_follow int not null default 10 check (pts_follow between 0 and 10000),
  pts_sub int not null default 50 check (pts_sub between 0 and 10000),                 -- new sub or resub
  pts_gift int not null default 50 check (pts_gift between 0 and 10000),               -- per gifted sub
  kicks_per_point int not null default 10 check (kicks_per_point between 1 and 100000), -- kicks amount / this
  start_threshold int not null default 20 check (start_threshold between 0 and 100000),
  -- decay: after decay_delay_seconds without hype, lose decay_percent of the current level's goal every decay_interval_seconds
  decay_delay_seconds int not null default 30 check (decay_delay_seconds between 0 and 3600),
  decay_percent numeric not null default 2 check (decay_percent between 0 and 100),
  decay_interval_seconds int not null default 10 check (decay_interval_seconds between 1 and 3600),
  -- per level (5 entries each)
  goals int[] not null default '{100,250,500,900,1500}'
    check (cardinality(goals) = 5 and 0 < all (goals) and 1000000 >= all (goals)),
  reward_points int[] not null default '{25,50,100,150,250}'
    check (cardinality(reward_points) = 5 and 0 <= all (reward_points) and 100000 >= all (reward_points)),
  boost_multiplier numeric[] not null default '{1,1,2,1,3}'
    check (cardinality(boost_multiplier) = 5 and 1 <= all (boost_multiplier) and 10 >= all (boost_multiplier)),
  boost_minutes int[] not null default '{0,0,5,0,5}'
    check (cardinality(boost_minutes) = 5 and 0 <= all (boost_minutes) and 240 >= all (boost_minutes)),
  announce_levels boolean[] not null default '{t,t,t,t,t}' check (cardinality(announce_levels) = 5),
  -- who gets level rewards: chatted at least min_messages times in the last reward_window_seconds
  reward_window_seconds int not null default 300 check (reward_window_seconds between 30 and 3600),
  min_messages int not null default 2 check (min_messages between 1 and 5),
  max_session_seconds int not null default 900 check (max_session_seconds between 60 and 14400),
  cooldown_seconds int not null default 120 check (cooldown_seconds between 0 and 86400),
  updated_at timestamptz not null default now()
);
insert into public.hype_config (id) values (1) on conflict (id) do nothing;

-- ---------- live meter (one row) ----------
create table if not exists public.hype_state (
  id int primary key default 1 check (id = 1),
  session_id bigint,
  hype numeric not null default 0 check (hype >= 0),
  calc_at timestamptz not null default now(),     -- when `hype` was last worked out (decay applied up to here)
  last_hype_at timestamptz,                        -- last time hype was added (decay starts decay_delay later)
  cooldown_until timestamptz,
  -- what the overlay was last sent (so we only push when the level or whole percent changes)
  pushed_session bigint,
  pushed_level int,
  pushed_pct int,
  pushed_decay_at timestamptz
);
insert into public.hype_state (id) values (1) on conflict (id) do nothing;

create table if not exists public.hype_sessions (
  id bigserial primary key,
  status text not null default 'active' check (status in ('active', 'ended')),
  started_at timestamptz not null default now(),
  max_ends_at timestamptz not null,
  ended_at timestamptz,
  end_reason text,
  peak_level int not null default 0,
  rewarded_level int not null default 0,
  total_hype numeric not null default 0,
  points_paid bigint not null default 0
);
create unique index if not exists hype_sessions_one_active_idx on public.hype_sessions ((true)) where status = 'active';
create index if not exists hype_sessions_id_idx on public.hype_sessions (id desc);

-- One row per level reached per session (the primary key stops a level paying twice).
create table if not exists public.hype_level_rewards (
  session_id bigint not null references public.hype_sessions (id) on delete cascade,
  level int not null check (level between 1 and 5),
  reached_at timestamptz not null default now(),
  points_each int not null default 0,
  viewers int not null default 0,
  points_total bigint not null default 0,
  boost_multiplier numeric not null default 1,
  boost_minutes int not null default 0,
  boost_applied boolean not null default false,
  primary key (session_id, level)
);

-- Recent chat activity per viewer (for the per-viewer hype cooldown and reward eligibility).
create table if not exists public.hype_chatters (
  kick_user_id bigint primary key,
  username text not null default '',
  is_broadcaster boolean not null default false,
  recent timestamptz[] not null default '{}',     -- last few message times (max 5)
  last_msg_at timestamptz,
  last_hype_at timestamptz,
  last_follow_hype_at timestamptz
);
create index if not exists hype_chatters_last_msg_idx on public.hype_chatters (last_msg_at desc);

alter table public.hype_config enable row level security;
alter table public.hype_state enable row level security;
alter table public.hype_sessions enable row level security;
alter table public.hype_level_rewards enable row level security;
alter table public.hype_chatters enable row level security;

-- ---------- math helpers ----------

-- Total hype needed to reach level k (sum of the first k goals). k = 0 -> 0.
create or replace function public.hype_cum(p_goals int[], p_k int)
returns numeric
language sql immutable
set search_path = public
as $$
  select coalesce(sum(g), 0)::numeric from unnest(p_goals[1:greatest(p_k, 0)]) g;
$$;

-- Level reached (0-5) for a total hype amount.
create or replace function public.hype_level_of(p_hype numeric, p_goals int[])
returns int
language sql immutable
set search_path = public
as $$
  select count(*)::int from generate_series(1, 5) k where p_hype >= public.hype_cum(p_goals, k);
$$;

-- Drains p_hype for p_secs seconds. In each level band the meter loses p_pct % of that level's goal every
-- p_interval seconds (continuous), and it can drain back down through levels.
-- Returns {hype_after, seconds_until_empty} (second is null if it didn't empty).
create or replace function public.hype_decay(p_hype numeric, p_secs numeric, p_goals int[], p_pct numeric, p_interval int)
returns numeric[]
language plpgsql immutable
set search_path = public
as $$
declare
  h numeric := greatest(coalesce(p_hype, 0), 0);
  left_s numeric := greatest(coalesce(p_secs, 0), 0);
  used numeric := 0;
  j int;
  floor_ numeric;
  rate numeric;
  need numeric;
begin
  if h <= 0 then return array[0, null]; end if;
  if left_s <= 0 or p_pct <= 0 then return array[h, null]; end if;
  loop
    -- band j covers (cum(j), cum(j+1)]
    select count(*)::int into j from generate_series(1, 4) k where public.hype_cum(p_goals, k) < h;
    floor_ := public.hype_cum(p_goals, j);
    rate := p_pct / 100 * p_goals[j + 1] / p_interval;
    need := (h - floor_) / rate;
    if left_s < need then
      return array[h - left_s * rate, null];
    end if;
    left_s := left_s - need;
    used := used + need;
    h := floor_;
    if h <= 0 then return array[0, used]; end if;
  end loop;
end;
$$;

-- ---------- boosts ----------

-- Starts a timed points boost (settings.points_multiplier / multiplier_until).
-- Without p_force it never lowers an active higher boost (same multiplier: extends it).
-- Returns {applied, multiplier, until, reason}.
create or replace function public.hype_apply_boost(p_mult numeric, p_minutes int, p_reason text, p_force boolean default false)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  s public.settings;
  active boolean;
  applied boolean := false;
begin
  if p_mult is null or p_mult < 1 or p_mult > 10 or p_minutes is null or p_minutes < 1 or p_minutes > 240 then
    return jsonb_build_object('applied', false, 'error', 'bad_boost');
  end if;
  select * into s from public.settings where id = 1 for update;
  active := s.multiplier_until is not null and s.multiplier_until > now() and s.points_multiplier > 1;
  if p_force or not active or p_mult > s.points_multiplier then
    update public.settings
      set points_multiplier = p_mult, multiplier_until = now() + make_interval(mins => p_minutes),
          multiplier_reason = left(p_reason, 100)
      where id = 1 returning * into s;
    applied := true;
  elsif p_mult = s.points_multiplier then
    update public.settings
      set multiplier_until = greatest(multiplier_until, now() + make_interval(mins => p_minutes))
      where id = 1 returning * into s;
    applied := true;
  end if;
  return jsonb_build_object('applied', applied, 'multiplier', s.points_multiplier, 'until', s.multiplier_until,
                            'reason', s.multiplier_reason);
end;
$$;

-- Ends any running boost. Returns true if one was running.
create or replace function public.hype_end_boost()
returns boolean
language plpgsql
set search_path = public
as $$
begin
  update public.settings
    set points_multiplier = 1, multiplier_until = null, multiplier_reason = null
    where id = 1 and multiplier_until is not null and multiplier_until > now();
  return found;
end;
$$;

-- ---------- rewards ----------

-- Pays level p_level's reward for session p_session (caller holds the hype_state lock).
-- Returns what happened as JSON, or null if this level was already rewarded in this session.
create or replace function public.hype_reward_level(p_session bigint, p_level int)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  cfg public.hype_config;
  s public.settings;
  bid bigint;
  pts int;
  mult numeric;
  mins int;
  n int := 0;
  r record;
  boost jsonb := null;
  win interval;
begin
  select * into cfg from public.hype_config where id = 1;
  select * into s from public.settings where id = 1;
  select broadcaster_user_id into bid from public.kick_connection where id = 1;
  pts := coalesce(cfg.reward_points[p_level], 0);
  mult := coalesce(cfg.boost_multiplier[p_level], 1);
  mins := coalesce(cfg.boost_minutes[p_level], 0);
  win := make_interval(secs => cfg.reward_window_seconds);

  insert into public.hype_level_rewards (session_id, level, points_each, boost_multiplier, boost_minutes)
  values (p_session, p_level, pts, mult, mins)
  on conflict (session_id, level) do nothing;
  if not found then return null; end if;

  if pts > 0 then
    for r in
      select c.kick_user_id
      from public.hype_chatters c
      join public.viewers v on v.kick_user_id = c.kick_user_id
      where c.last_msg_at >= now() - win
        and (select count(*) from unnest(c.recent) t where t >= now() - win) >= cfg.min_messages
        and not v.is_blocked
        and not c.is_broadcaster
        and c.kick_user_id is distinct from bid
        and not (lower(v.username) = any (s.ignored_usernames))
        and not (lower(c.username) = any (s.ignored_usernames))
      order by c.kick_user_id
    loop
      if public.adjust_points(r.kick_user_id, pts, format('Hype train level %s reward', p_level), false) is not null then
        perform public.points_daily_add_bonus(r.kick_user_id, pts);
        n := n + 1;
      end if;
    end loop;
  end if;

  if mult > 1 and mins > 0 then
    boost := public.hype_apply_boost(mult, mins, format('Hype train level %s', p_level), false);
  end if;

  update public.hype_level_rewards
    set viewers = n, points_total = n::bigint * pts, boost_applied = coalesce((boost ->> 'applied')::boolean, false)
    where session_id = p_session and level = p_level;
  update public.hype_sessions set points_paid = points_paid + n::bigint * pts where id = p_session;

  return jsonb_build_object(
    'level', p_level, 'points_each', pts, 'viewers', n, 'boost_multiplier', mult, 'boost_minutes', mins,
    'boost_applied', coalesce((boost ->> 'applied')::boolean, false), 'boost_until', boost -> 'until',
    'announce', coalesce(cfg.announce_levels[p_level], true), 'is_max', p_level = 5);
end;
$$;

-- ---------- status ----------

-- The meter right now (decay worked out, nothing written). Used by the overlay, dashboard and !hype.
create or replace function public.hype_status()
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  cfg public.hype_config;
  st public.hype_state;
  s public.settings;
  sess public.hype_sessions;
  last_s public.hype_sessions;
  h numeric;
  d numeric[];
  decay_from timestamptz;
  lvl int;
  goal numeric;
  within numeric;
  active boolean;
  lu public.hype_level_rewards;
begin
  select * into cfg from public.hype_config where id = 1;
  select * into st from public.hype_state where id = 1;
  select * into s from public.settings where id = 1;
  if st.session_id is not null then
    select * into sess from public.hype_sessions where id = st.session_id;
  end if;

  decay_from := greatest(st.calc_at, coalesce(st.last_hype_at, st.calc_at) + make_interval(secs => cfg.decay_delay_seconds));
  d := public.hype_decay(st.hype, extract(epoch from now() - decay_from), cfg.goals, cfg.decay_percent, cfg.decay_interval_seconds);
  h := d[1];
  active := sess.id is not null and h > 0 and now() < sess.max_ends_at and cfg.enabled
            and (not cfg.only_live or s.is_live);
  if not active then h := case when sess.id is null and (st.cooldown_until is null or st.cooldown_until <= now()) then h else 0 end; end if;

  lvl := public.hype_level_of(h, cfg.goals);
  if lvl >= 5 then
    goal := cfg.goals[5];
    within := goal;
  else
    goal := cfg.goals[lvl + 1];
    within := h - public.hype_cum(cfg.goals, lvl);
  end if;

  if active then
    select * into lu from public.hype_level_rewards where session_id = sess.id order by level desc limit 1;
  end if;
  select * into last_s from public.hype_sessions where status = 'ended' order by id desc limit 1;

  return jsonb_build_object(
    'enabled', cfg.enabled,
    'only_live', cfg.only_live,
    'is_live', s.is_live,
    'active', active,
    'session_id', case when active then sess.id end,
    'started_at', case when active then sess.started_at end,
    'max_ends_at', case when active then sess.max_ends_at end,
    'peak_level', case when active then sess.peak_level end,
    'total_hype', case when active then sess.total_hype end,
    'points_paid', case when active then sess.points_paid end,
    'hype', round(h, 2),
    'level', lvl,
    'max_level', 5,
    'goal', goal,
    'within', round(within, 2),
    'pct', least(100, round(within / goal * 100, 2)),
    'pct_int', least(100, floor(within / goal * 100))::int,
    'start_threshold', least(cfg.start_threshold, cfg.goals[1]),
    'decay_starts_at', coalesce(st.last_hype_at, st.calc_at) + make_interval(secs => cfg.decay_delay_seconds),
    'decay_pct_per_sec', round(cfg.decay_percent / cfg.decay_interval_seconds, 6),
    'cooldown_until', case when st.cooldown_until > now() then st.cooldown_until end,
    'boost', case when s.multiplier_until is not null and s.multiplier_until > now() and s.points_multiplier > 1
                  then jsonb_build_object('multiplier', s.points_multiplier, 'until', s.multiplier_until, 'reason', s.multiplier_reason)
             end,
    'last_levelup', case when lu.level is not null then jsonb_build_object(
        'level', lu.level, 'at', lu.reached_at, 'points_each', lu.points_each, 'viewers', lu.viewers,
        'boost_multiplier', lu.boost_multiplier, 'boost_minutes', lu.boost_minutes, 'boost_applied', lu.boost_applied) end,
    'last_session', case when last_s.id is not null then jsonb_build_object(
        'id', last_s.id, 'started_at', last_s.started_at, 'ended_at', last_s.ended_at, 'end_reason', last_s.end_reason,
        'peak_level', last_s.peak_level, 'points_paid', last_s.points_paid) end,
    'rewards', jsonb_build_object('points', to_jsonb(cfg.reward_points), 'boost_multiplier', to_jsonb(cfg.boost_multiplier),
                                  'boost_minutes', to_jsonb(cfg.boost_minutes)),
    'now', now()
  );
end;
$$;

-- ---------- settle (decay + session end) ----------

-- Applies decay up to now and ends the session if it drained / ran too long / the feature is off /
-- the stream went offline (with only_live) / p_force_reason is given. The CALLER must hold the
-- hype_state row lock. Returns the ended session as JSON (only to the caller that ended it), else null.
create or replace function public.hype_settle(p_force_reason text default null)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  cfg public.hype_config;
  st public.hype_state;
  s public.settings;
  sess public.hype_sessions;
  d numeric[];
  decay_from timestamptz;
  new_h numeric;
  drained_at timestamptz;
  end_at timestamptz;
  reason text;
begin
  select * into cfg from public.hype_config where id = 1;
  select * into st from public.hype_state where id = 1;
  select * into s from public.settings where id = 1;

  decay_from := greatest(st.calc_at, coalesce(st.last_hype_at, st.calc_at) + make_interval(secs => cfg.decay_delay_seconds));
  if now() > decay_from then
    d := public.hype_decay(st.hype, extract(epoch from now() - decay_from), cfg.goals, cfg.decay_percent, cfg.decay_interval_seconds);
    new_h := d[1];
    if d[2] is not null then drained_at := decay_from + make_interval(secs => d[2]); end if;
  else
    new_h := st.hype;
  end if;

  if st.session_id is not null then
    select * into sess from public.hype_sessions where id = st.session_id for update;
    if sess.id is null or sess.status <> 'active' then
      -- should not happen; recover
      update public.hype_state set session_id = null, hype = 0, calc_at = now() where id = 1;
      return null;
    end if;
    if p_force_reason is not null then
      end_at := now(); reason := p_force_reason;
    elsif not cfg.enabled then
      end_at := now(); reason := 'turned off';
    elsif cfg.only_live and not s.is_live then
      end_at := now(); reason := 'stream offline';
    elsif new_h <= 0 and (drained_at is null or drained_at <= sess.max_ends_at) then
      end_at := least(coalesce(drained_at, now()), now()); reason := 'drained';
    elsif now() >= sess.max_ends_at then
      end_at := sess.max_ends_at; reason := 'time limit';
    end if;
    if end_at is not null then
      update public.hype_sessions
        set status = 'ended', ended_at = greatest(end_at, started_at), end_reason = reason
        where id = sess.id returning * into sess;
      update public.hype_state
        set session_id = null, hype = 0, calc_at = now(),
            cooldown_until = sess.ended_at + make_interval(secs => cfg.cooldown_seconds)
        where id = 1;
      return jsonb_build_object('id', sess.id, 'started_at', sess.started_at, 'ended_at', sess.ended_at,
        'end_reason', sess.end_reason, 'peak_level', sess.peak_level, 'points_paid', sess.points_paid,
        'total_hype', sess.total_hype);
    end if;
  elsif st.cooldown_until is not null and st.cooldown_until > now() then
    new_h := 0;
  end if;

  update public.hype_state set hype = new_h, calc_at = now() where id = 1;
  return null;
end;
$$;

-- Decides whether the overlay needs a push (level / whole percent / session changed, or decay start moved
-- by 5+ s), and if so records it. Caller holds the hype_state lock.
create or replace function public.hype_mark_push(p_status jsonb, p_force boolean default false)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  st public.hype_state;
  sid bigint := (p_status ->> 'session_id')::bigint;
  lvl int := (p_status ->> 'level')::int;
  pct int := (p_status ->> 'pct_int')::int;
  dstart timestamptz := (p_status ->> 'decay_starts_at')::timestamptz;
begin
  select * into st from public.hype_state where id = 1;
  if not p_force then
    if sid is null and st.pushed_session is null then return false; end if;  -- idle and already hidden
    if sid is not distinct from st.pushed_session and lvl is not distinct from st.pushed_level
       and pct is not distinct from st.pushed_pct
       and (st.pushed_decay_at is not null and dstart < st.pushed_decay_at + interval '5 seconds') then
      return false;
    end if;
  end if;
  update public.hype_state
    set pushed_session = sid, pushed_level = lvl, pushed_pct = pct, pushed_decay_at = dstart
    where id = 1;
  return true;
end;
$$;

-- ---------- adding hype ----------

-- Adds hype from one source. p_source: message | follow | sub | resub | gift_subs | kicks | manual.
-- p_amount: number of gifted subs, kicks amount, or the hype for 'manual'. p_command: for messages, the
-- command word if the message starts with "!" (counts as pts_command if it is !bet or an enabled TTS voice).
-- Returns {ok, added, reason?, started, announce_start, levelups[], ended, push, state}.
create or replace function public.hype_add(
  p_source text,
  p_user_id bigint default null,
  p_username text default null,
  p_amount numeric default 1,
  p_is_broadcaster boolean default false,
  p_command text default null
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  cfg public.hype_config;
  s public.settings;
  st public.hype_state;
  sess public.hype_sessions;
  amt numeric := 0;
  is_cmd boolean := false;
  ended jsonb;
  started boolean := false;
  new_h numeric;
  lvl int;
  levelups jsonb := '[]'::jsonb;
  lu jsonb;
  v_status jsonb;
  win interval;
begin
  select * into cfg from public.hype_config where id = 1;
  select * into s from public.settings where id = 1;
  if p_username is not null and lower(p_username) = any (s.ignored_usernames) then
    return jsonb_build_object('ok', false, 'reason', 'ignored', 'added', 0, 'push', false);
  end if;
  if not cfg.enabled then
    return jsonb_build_object('ok', false, 'reason', 'off', 'added', 0, 'push', false);
  end if;
  if cfg.only_live and not s.is_live then
    return jsonb_build_object('ok', false, 'reason', 'offline', 'added', 0, 'push', false);
  end if;
  win := make_interval(secs => cfg.reward_window_seconds);

  if p_source = 'message' then
    if p_user_id is null then return jsonb_build_object('ok', false, 'reason', 'no_user', 'added', 0, 'push', false); end if;
    insert into public.hype_chatters as c (kick_user_id, username, is_broadcaster, recent, last_msg_at)
    values (p_user_id, coalesce(p_username, ''), coalesce(p_is_broadcaster, false), array[now()], now())
    on conflict (kick_user_id) do update
      set username = excluded.username,
          is_broadcaster = excluded.is_broadcaster,
          recent = (select coalesce(array_agg(t order by t), '{}') from (
                      select t from unnest(c.recent) t where t >= now() - win order by t desc limit 4) x) || now(),
          last_msg_at = now();
    -- The streamer's own messages and blocked viewers don't fill the meter.
    if coalesce(p_is_broadcaster, false)
       or exists (select 1 from public.viewers where kick_user_id = p_user_id and is_blocked) then
      return jsonb_build_object('ok', true, 'added', 0, 'push', false);
    end if;
    update public.hype_chatters
      set last_hype_at = now()
      where kick_user_id = p_user_id
        and (last_hype_at is null or last_hype_at <= now() - make_interval(secs => cfg.message_cooldown_seconds));
    if found then
      if p_command is not null and p_command <> '' then
        is_cmd := lower(p_command) = 'bet'
          or exists (select 1 from public.tts_voices where command = lower(p_command) and enabled);
      end if;
      amt := case when is_cmd then cfg.pts_command else cfg.pts_message end;
    end if;
  elsif p_source = 'follow' then
    if p_user_id is not null then
      insert into public.hype_chatters (kick_user_id, username) values (p_user_id, coalesce(p_username, ''))
      on conflict (kick_user_id) do nothing;
      -- a follow counts once per hour per viewer (stops follow/unfollow farming)
      update public.hype_chatters set last_follow_hype_at = now()
        where kick_user_id = p_user_id
          and (last_follow_hype_at is null or last_follow_hype_at <= now() - interval '1 hour');
      if found then amt := cfg.pts_follow; end if;
    else
      amt := cfg.pts_follow;
    end if;
  elsif p_source in ('sub', 'resub') then
    amt := cfg.pts_sub;
  elsif p_source = 'gift_subs' then
    amt := cfg.pts_gift * greatest(1, least(coalesce(floor(p_amount), 1), 1000));
  elsif p_source = 'kicks' then
    amt := floor(greatest(coalesce(p_amount, 0), 0) / cfg.kicks_per_point);
  elsif p_source = 'manual' then
    amt := greatest(0, least(coalesce(floor(p_amount), 0), 100000));
  else
    return jsonb_build_object('ok', false, 'reason', 'bad_source', 'added', 0, 'push', false);
  end if;

  if amt <= 0 then
    return jsonb_build_object('ok', true, 'added', 0, 'push', false);
  end if;

  -- One at a time from here: lock the meter.
  perform 1 from public.hype_state where id = 1 for update;
  ended := public.hype_settle(null);
  select * into st from public.hype_state where id = 1;

  if st.session_id is null and st.cooldown_until is not null and st.cooldown_until > now() then
    v_status := public.hype_status();
    return jsonb_build_object('ok', true, 'added', 0, 'reason', 'cooldown', 'ended', ended,
      'push', public.hype_mark_push(v_status, ended is not null), 'state', v_status, 'levelups', '[]'::jsonb,
      'started', false);
  end if;

  new_h := least(st.hype + amt, public.hype_cum(cfg.goals, 5));

  if st.session_id is null and new_h >= least(cfg.start_threshold, cfg.goals[1]) then
    begin
      insert into public.hype_sessions (max_ends_at) values (now() + make_interval(secs => cfg.max_session_seconds))
      returning * into sess;
      started := true;
    exception when unique_violation then
      -- a stray active session (should not happen while we hold the lock): reuse it
      select * into sess from public.hype_sessions hs where hs.status = 'active' limit 1;
    end;
  elsif st.session_id is not null then
    select * into sess from public.hype_sessions where id = st.session_id for update;
  end if;

  update public.hype_state
    set hype = new_h, calc_at = now(), last_hype_at = now(), session_id = sess.id
    where id = 1;

  if sess.id is not null then
    lvl := public.hype_level_of(new_h, cfg.goals);
    update public.hype_sessions
      set total_hype = total_hype + amt, peak_level = greatest(peak_level, lvl)
      where id = sess.id returning * into sess;
    if lvl > sess.rewarded_level then
      for k in sess.rewarded_level + 1 .. lvl loop
        lu := public.hype_reward_level(sess.id, k);
        if lu is not null then levelups := levelups || jsonb_build_array(lu); end if;
      end loop;
      update public.hype_sessions set rewarded_level = lvl where id = sess.id;
    end if;
  end if;

  v_status := public.hype_status();
  return jsonb_build_object(
    'ok', true, 'added', amt, 'command', is_cmd, 'started', started, 'announce_start', started and cfg.announce_start,
    'levelups', levelups, 'ended', ended,
    'push', public.hype_mark_push(v_status, started or ended is not null or jsonb_array_length(levelups) > 0),
    'state', v_status);
end;
$$;

-- Timer: drains the meter and ends a finished session. Only the caller that ended it gets `ended`.
-- p_end_reason: end the running session now (e.g. 'ended by streamer'). Returns {ended, state, push}.
create or replace function public.hype_tick(p_end_reason text default null)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  ended jsonb;
  v_status jsonb;
begin
  perform 1 from public.hype_state where id = 1 for update;
  ended := public.hype_settle(p_end_reason);
  v_status := public.hype_status();
  return jsonb_build_object('ended', ended, 'state', v_status,
                            'push', public.hype_mark_push(v_status, ended is not null));
end;
$$;

-- Recent sessions for the dashboard (newest first), with the levels reached.
create or replace function public.hype_history(p_limit int default 20)
returns jsonb
language sql stable
set search_path = public
as $$
  select coalesce(jsonb_agg(x order by x.id desc), '[]'::jsonb)
  from (
    select s.id, s.status, s.started_at, s.ended_at, s.end_reason, s.peak_level, s.points_paid,
           round(s.total_hype) as total_hype,
           extract(epoch from coalesce(s.ended_at, now()) - s.started_at)::int as duration_seconds,
           coalesce((select jsonb_agg(jsonb_build_object('level', r.level, 'viewers', r.viewers,
                       'points_each', r.points_each, 'points_total', r.points_total,
                       'boost_multiplier', r.boost_multiplier, 'boost_minutes', r.boost_minutes,
                       'boost_applied', r.boost_applied, 'reached_at', r.reached_at) order by r.level)
                     from public.hype_level_rewards r where r.session_id = s.id), '[]'::jsonb) as levels
    from public.hype_sessions s
    order by s.id desc
    limit greatest(1, least(coalesce(p_limit, 20), 100))
  ) x;
$$;

revoke all on function public.hype_cum(int[], int) from public, anon, authenticated;
revoke all on function public.hype_level_of(numeric, int[]) from public, anon, authenticated;
revoke all on function public.hype_decay(numeric, numeric, int[], numeric, int) from public, anon, authenticated;
revoke all on function public.hype_apply_boost(numeric, int, text, boolean) from public, anon, authenticated;
revoke all on function public.hype_end_boost() from public, anon, authenticated;
revoke all on function public.hype_reward_level(bigint, int) from public, anon, authenticated;
revoke all on function public.hype_status() from public, anon, authenticated;
revoke all on function public.hype_settle(text) from public, anon, authenticated;
revoke all on function public.hype_mark_push(jsonb, boolean) from public, anon, authenticated;
revoke all on function public.hype_add(text, bigint, text, numeric, boolean, text) from public, anon, authenticated;
revoke all on function public.hype_tick(text) from public, anon, authenticated;
revoke all on function public.hype_history(int) from public, anon, authenticated;
grant execute on function public.hype_cum(int[], int) to service_role;
grant execute on function public.hype_level_of(numeric, int[]) to service_role;
grant execute on function public.hype_decay(numeric, numeric, int[], numeric, int) to service_role;
grant execute on function public.hype_apply_boost(numeric, int, text, boolean) to service_role;
grant execute on function public.hype_end_boost() to service_role;
grant execute on function public.hype_reward_level(bigint, int) to service_role;
grant execute on function public.hype_status() to service_role;
grant execute on function public.hype_settle(text) to service_role;
grant execute on function public.hype_mark_push(jsonb, boolean) to service_role;
grant execute on function public.hype_add(text, bigint, text, numeric, boolean, text) to service_role;
grant execute on function public.hype_tick(text) to service_role;
grant execute on function public.hype_history(int) to service_role;
