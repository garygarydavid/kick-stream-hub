-- Stage 4: leaderboards and ranks (tiers).
-- Ranks come from viewers.lifetime_points. Weekly / monthly "most active" boards come from
-- points_daily (chat_points + bonus_points, so gambling never counts). Weeks start on Monday
-- in the channel time zone (settings.tts_timezone). Run after 001-008. Safe to run again.

-- ---------- tables ----------

-- The ranks a viewer can reach. The lowest one should start at 0.
create table if not exists public.lb_tiers (
  id serial primary key,
  name text not null check (char_length(name) between 1 and 30),
  emoji text not null default '' check (char_length(emoji) <= 16),
  min_points bigint not null unique check (min_points >= 0)
);
insert into public.lb_tiers (name, emoji, min_points)
select * from (values
  ('Rookie', '🌱', 0::bigint),
  ('Bronze', '🥉', 1000),
  ('Silver', '🥈', 5000),
  ('Gold', '🥇', 15000),
  ('Platinum', '💠', 40000),
  ('Diamond', '💎', 100000),
  ('Legend', '👑', 250000)
) as d (name, emoji, min_points)
where not exists (select 1 from public.lb_tiers);

-- One row of leaderboard settings plus what the overlay is showing right now.
create table if not exists public.lb_settings (
  id int primary key default 1 check (id = 1),
  announce_rankups boolean not null default true,
  show_seconds int not null default 30 check (show_seconds between 5 and 300),
  auto_show_minutes int not null default 0 check (auto_show_minutes between 0 and 240),
  auto_show_board text not null default 'week' check (auto_show_board in ('week', 'month', 'all', 'messages')),
  last_auto_show_at timestamptz,
  show_board text check (show_board in ('week', 'month', 'all', 'messages', 'last_week')),
  show_until timestamptz,
  prizes_enabled boolean not null default false,
  prize_1 bigint not null default 5000 check (prize_1 between 0 and 10000000),
  prize_2 bigint not null default 2500 check (prize_2 between 0 and 10000000),
  prize_3 bigint not null default 1000 check (prize_3 between 0 and 10000000),
  updated_at timestamptz not null default now()
);
insert into public.lb_settings (id) values (1) on conflict (id) do nothing;
-- Set once the stored ranks were first filled in (so re-running this file never swallows real rank-ups).
alter table public.lb_settings add column if not exists tiers_synced boolean not null default false;

-- The rank each viewer was last announced at (tiers min_points). No row = the lowest rank,
-- so brand-new viewers cost no writes.
create table if not exists public.lb_viewer_tier (
  kick_user_id bigint primary key references public.viewers (kick_user_id) on delete cascade,
  tier_min bigint not null,
  updated_at timestamptz not null default now()
);

-- Recent rank-ups (for the overlay card). Old rows are cleaned up by lb_cleanup().
create table if not exists public.lb_rankups (
  id bigserial primary key,
  kick_user_id bigint not null,
  username text not null,
  tier_name text not null,
  emoji text not null default '',
  min_points bigint not null,
  created_at timestamptz not null default now()
);
create index if not exists lb_rankups_created_idx on public.lb_rankups (created_at desc);

-- One row per week whose prizes were paid (week_start = that week's Monday). Makes paying idempotent.
create table if not exists public.lb_prize_payouts (
  week_start date primary key,
  paid_at timestamptz not null default now(),
  winners jsonb not null default '[]'
);

alter table public.lb_tiers enable row level security;
alter table public.lb_settings enable row level security;
alter table public.lb_viewer_tier enable row level security;
alter table public.lb_rankups enable row level security;
alter table public.lb_prize_payouts enable row level security;

-- Boards read a day range of points_daily; this lets Postgres answer from the index alone.
create index if not exists points_daily_day_cover_idx
  on public.points_daily (day) include (kick_user_id, messages, chat_points, bonus_points);
-- Rank catch-up looks at recent ledger rows (points_ledger_created_idx exists already).

-- ---------- helpers ----------

-- Monday of the current week in the channel time zone.
create or replace function public.lb_week_start()
returns date
language sql stable
set search_path = public
as $$
  select d - (extract(isodow from d)::int - 1) from (select public.channel_today() as d) x;
$$;

-- [from, to) day range of a board. Unknown boards give null.
create or replace function public.lb_range(p_board text, out d_from date, out d_to date)
language plpgsql stable
set search_path = public
as $$
declare
  ws date := public.lb_week_start();
  ms date := date_trunc('month', public.channel_today()::timestamp)::date;
begin
  if p_board in ('week', 'messages') then
    d_from := ws; d_to := ws + 7;
  elsif p_board = 'last_week' then
    d_from := ws - 7; d_to := ws;
  elsif p_board = 'month' then
    d_from := ms; d_to := (ms + interval '1 month')::date;
  end if;
end;
$$;

-- The tier for a lifetime points amount (null if there are no tiers at all).
create or replace function public.lb_tier_for(p_points bigint)
returns public.lb_tiers
language sql stable
set search_path = public
as $$
  select * from public.lb_tiers where min_points <= p_points order by min_points desc limit 1;
$$;

-- ---------- boards (one query each) ----------

-- p_board: 'week' | 'month' | 'last_week' (points from chat + bonuses), 'messages' (messages this week),
-- 'all' (current points balance, same as !top). Blocked and ignored accounts are left out.
create or replace function public.lb_board(p_board text, p_limit int default 10)
returns jsonb
language plpgsql stable
set search_path = public
as $$
declare
  r record;
  lim int := least(greatest(coalesce(p_limit, 10), 1), 100);
  ign text[] := coalesce((select ignored_usernames from public.settings where id = 1), '{}');
  rows jsonb;
begin
  if p_board = 'all' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.rank), '[]') into rows from (
      select row_number() over (order by v.points desc, v.kick_user_id) as rank,
             v.kick_user_id, v.username, v.points, 0::bigint as messages,
             t.name as tier, t.emoji
      from public.viewers v
      left join lateral (
        select name, emoji from public.lb_tiers where min_points <= v.lifetime_points order by min_points desc limit 1
      ) t on true
      where not v.is_blocked and v.points > 0 and not (lower(v.username) = any (ign))
      order by v.points desc, v.kick_user_id
      limit lim
    ) x;
    return jsonb_build_object('board', p_board, 'rows', rows);
  end if;

  select * into r from public.lb_range(p_board);
  if r.d_from is null then
    raise exception 'unknown board %', p_board;
  end if;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.rank), '[]') into rows from (
    select row_number() over (
             order by case when p_board = 'messages' then a.messages else a.points end desc,
                      case when p_board = 'messages' then a.points else a.messages end desc,
                      a.kick_user_id) as rank,
           a.kick_user_id, v.username, a.points, a.messages, t.name as tier, t.emoji
    from (
      select d.kick_user_id, sum(d.chat_points + d.bonus_points)::bigint as points, sum(d.messages)::bigint as messages
      from public.points_daily d
      where d.day >= r.d_from and d.day < r.d_to
      group by d.kick_user_id
    ) a
    join public.viewers v on v.kick_user_id = a.kick_user_id
    left join lateral (
      select name, emoji from public.lb_tiers where min_points <= v.lifetime_points order by min_points desc limit 1
    ) t on true
    where not v.is_blocked and not (lower(v.username) = any (ign))
      and (case when p_board = 'messages' then a.messages else a.points end) > 0
    order by 1
    limit lim
  ) x;
  return jsonb_build_object('board', p_board, 'from', r.d_from, 'to', r.d_to - 1, 'rows', rows);
end;
$$;

-- Everything !rank needs for one viewer: tier, next tier, points and place this week.
create or replace function public.lb_viewer_rank(p_user_id bigint)
returns jsonb
language plpgsql stable
set search_path = public
as $$
declare
  v public.viewers;
  cur public.lb_tiers;
  nxt public.lb_tiers;
  r record;
  ign text[] := coalesce((select ignored_usernames from public.settings where id = 1), '{}');
  wk record;
begin
  select * into v from public.viewers where kick_user_id = p_user_id;
  if not found then
    return null;
  end if;
  cur := public.lb_tier_for(v.lifetime_points);
  select * into nxt from public.lb_tiers where min_points > v.lifetime_points order by min_points limit 1;
  select * into r from public.lb_range('week');

  select x.points, x.rank into wk from (
    select a.kick_user_id, a.points,
           row_number() over (order by a.points desc, a.messages desc, a.kick_user_id) as rank
    from (
      select d.kick_user_id, sum(d.chat_points + d.bonus_points)::bigint as points, sum(d.messages)::bigint as messages
      from public.points_daily d
      where d.day >= r.d_from and d.day < r.d_to
      group by d.kick_user_id
    ) a
    join public.viewers vv on vv.kick_user_id = a.kick_user_id
    where not vv.is_blocked and not (lower(vv.username) = any (ign)) and a.points > 0
  ) x where x.kick_user_id = p_user_id;

  return jsonb_build_object(
    'username', v.username,
    'lifetime_points', v.lifetime_points,
    'tier', cur.name, 'emoji', cur.emoji,
    'next_tier', nxt.name, 'next_emoji', nxt.emoji,
    'to_next', case when nxt.min_points is null then null else nxt.min_points - v.lifetime_points end,
    'week_points', coalesce(wk.points, 0),
    'week_rank', wk.rank
  );
end;
$$;

-- ---------- rank-ups ----------

-- Compares a viewer's lifetime points with their stored rank. Returns the rank-up (once; concurrent
-- callers can't both get it) or null. Writes nothing when nothing changed.
create or replace function public.lb_check_rankup(p_user_id bigint)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v public.viewers;
  cur public.lb_tiers;
  lo bigint;
  stored bigint;
  announce boolean;
begin
  select * into v from public.viewers where kick_user_id = p_user_id;
  if not found or v.is_blocked then
    return null;
  end if;
  cur := public.lb_tier_for(v.lifetime_points);
  if cur.id is null then
    return null;
  end if;
  select coalesce(min(min_points), 0) into lo from public.lb_tiers;
  select tier_min into stored from public.lb_viewer_tier where kick_user_id = p_user_id;
  stored := coalesce(stored, lo);

  if cur.min_points = stored then
    return null;
  end if;

  if cur.min_points < stored then
    -- Ranks were edited upward: quietly move them down, no announcement.
    if cur.min_points <= lo then
      delete from public.lb_viewer_tier where kick_user_id = p_user_id;
    else
      update public.lb_viewer_tier set tier_min = cur.min_points, updated_at = now()
        where kick_user_id = p_user_id and tier_min > cur.min_points;
    end if;
    return null;
  end if;

  insert into public.lb_viewer_tier (kick_user_id, tier_min) values (p_user_id, cur.min_points)
  on conflict (kick_user_id) do update
    set tier_min = excluded.tier_min, updated_at = now()
    where public.lb_viewer_tier.tier_min < excluded.tier_min;
  if not found then
    return null;  -- someone else already recorded (and announced) it
  end if;

  select announce_rankups into announce from public.lb_settings where id = 1;
  announce := coalesce(announce, true);
  if announce then
    insert into public.lb_rankups (kick_user_id, username, tier_name, emoji, min_points)
    values (p_user_id, v.username, cur.name, cur.emoji, cur.min_points);
  end if;
  return jsonb_build_object('kick_user_id', p_user_id, 'username', v.username, 'tier', cur.name,
                            'emoji', cur.emoji, 'min_points', cur.min_points, 'announce', announce);
end;
$$;

-- Timer catch-up for viewers whose points went up without chatting (prizes, gifts, dashboard).
-- Only looks at viewers with a positive ledger row in the last p_minutes, at most p_limit of them.
create or replace function public.lb_catch_up(p_minutes int default 15, p_limit int default 100)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  uid bigint;
  res jsonb;
  acc jsonb := '[]';
begin
  for uid in
    select l.kick_user_id
    from public.points_ledger l
    where l.created_at > now() - make_interval(mins => greatest(p_minutes, 1)) and l.delta > 0
    group by l.kick_user_id
    limit greatest(p_limit, 1)
  loop
    res := public.lb_check_rankup(uid);
    if res is not null then
      acc := acc || jsonb_build_array(res);
    end if;
  end loop;
  return acc;
end;
$$;

-- Sets every viewer's stored rank to their current one, without announcements.
-- Used when the migration first runs and whenever the ranks are edited.
create or replace function public.lb_resync_tiers()
returns int
language plpgsql
set search_path = public
as $$
declare
  lo bigint;
  n int;
begin
  select coalesce(min(min_points), 0) into lo from public.lb_tiers;
  delete from public.lb_viewer_tier;
  insert into public.lb_viewer_tier (kick_user_id, tier_min)
  select v.kick_user_id, t.min_points
  from public.viewers v
  cross join lateral (
    select min_points from public.lb_tiers where min_points <= v.lifetime_points order by min_points desc limit 1
  ) t
  where t.min_points > lo;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Replaces all ranks. p_tiers = [{name, emoji, min_points}, ...]; one must start at 0.
create or replace function public.lb_set_tiers(p_tiers jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
begin
  if jsonb_typeof(p_tiers) <> 'array' or jsonb_array_length(p_tiers) = 0 then
    return jsonb_build_object('ok', false, 'error', 'empty');
  end if;
  if not exists (select 1 from jsonb_to_recordset(p_tiers) as x (min_points bigint) where x.min_points = 0) then
    return jsonb_build_object('ok', false, 'error', 'no_zero');
  end if;
  lock table public.lb_tiers in exclusive mode;
  delete from public.lb_tiers;
  insert into public.lb_tiers (name, emoji, min_points)
  select x.name, coalesce(x.emoji, ''), x.min_points
  from jsonb_to_recordset(p_tiers) as x (name text, emoji text, min_points bigint);
  perform public.lb_resync_tiers();
  return jsonb_build_object('ok', true);
end;
$$;

-- First run: everyone starts at their current rank (no flood of announcements).
do $$
begin
  if not (select tiers_synced from public.lb_settings where id = 1) then
    perform public.lb_resync_tiers();
    update public.lb_settings set tiers_synced = true where id = 1;
  end if;
end;
$$;

-- ---------- overlay ----------

-- What the overlay shows: a board (while show_until is ahead) and rank-ups from the last p_rankup_seconds.
create or replace function public.lb_overlay_state(p_rankup_seconds int default 20)
returns jsonb
language plpgsql stable
set search_path = public
as $$
declare
  s public.lb_settings;
  board jsonb;
  rk jsonb;
begin
  select * into s from public.lb_settings where id = 1;
  if s.show_board is not null and s.show_until > now() then
    board := public.lb_board(s.show_board, 10) || jsonb_build_object('until', s.show_until);
  end if;
  select jsonb_agg(jsonb_build_object('id', r.id, 'username', r.username, 'tier', r.tier_name,
                                      'emoji', r.emoji, 'at', r.created_at) order by r.id)
    into rk
  from (
    select * from public.lb_rankups
    where created_at > now() - make_interval(secs => greatest(p_rankup_seconds, 1))
    order by id desc limit 10
  ) r;
  if board is null and rk is null then
    return null;
  end if;
  return jsonb_build_object('now', now(), 'board', board, 'rankups', coalesce(rk, '[]'));
end;
$$;

-- Starts showing a board on stream for p_seconds.
create or replace function public.lb_show(p_board text, p_seconds int)
returns timestamptz
language sql
set search_path = public
as $$
  update public.lb_settings
    set show_board = p_board, show_until = now() + make_interval(secs => least(greatest(p_seconds, 5), 300))
    where id = 1
    returning show_until;
$$;

-- Auto-show while live: shows the board if it's due. Returns true for exactly one caller.
create or replace function public.lb_auto_show(p_is_live boolean)
returns boolean
language plpgsql
set search_path = public
as $$
begin
  if not p_is_live then
    return false;
  end if;
  update public.lb_settings
    set show_board = auto_show_board,
        show_until = now() + make_interval(secs => show_seconds),
        last_auto_show_at = now()
    where id = 1
      and auto_show_minutes > 0
      and (last_auto_show_at is null or last_auto_show_at <= now() - make_interval(mins => auto_show_minutes))
      and (show_until is null or show_until <= now());
  return found;
end;
$$;

-- Old rank-up rows are only needed for the overlay card.
create or replace function public.lb_cleanup()
returns void
language sql
set search_path = public
as $$
  delete from public.lb_rankups where created_at < now() - interval '1 day';
$$;

-- ---------- weekly prizes ----------

-- Pays the top 3 of LAST week (Monday..Sunday) once. Bonus points go through adjust_points (ledger)
-- and points_daily_add_bonus.
create or replace function public.lb_pay_weekly_prizes()
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  s public.lb_settings;
  ws date := public.lb_week_start() - 7;
  top jsonb;
  w jsonb;
  prize bigint;
  bal bigint;
  v_winners jsonb := '[]';
begin
  select * into s from public.lb_settings where id = 1 for update;
  if not s.prizes_enabled then
    return jsonb_build_object('ok', false, 'error', 'disabled');
  end if;
  if exists (select 1 from public.lb_prize_payouts where week_start = ws) then
    return jsonb_build_object('ok', false, 'error', 'already_paid', 'week_start', ws);
  end if;
  top := public.lb_board('last_week', 3) -> 'rows';
  if jsonb_array_length(top) = 0 then
    return jsonb_build_object('ok', false, 'error', 'nobody', 'week_start', ws);
  end if;

  insert into public.lb_prize_payouts (week_start) values (ws) on conflict (week_start) do nothing;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'already_paid', 'week_start', ws);
  end if;

  for w in select * from jsonb_array_elements(top) loop
    prize := case (w ->> 'rank')::int when 1 then s.prize_1 when 2 then s.prize_2 else s.prize_3 end;
    if prize > 0 then
      bal := public.adjust_points((w ->> 'kick_user_id')::bigint, prize,
                                  format('Weekly leaderboard prize #%s (week of %s)', w ->> 'rank', ws), false);
      -- Not added to points_daily on purpose: prizes must not count toward the new week's board.
      if bal is null then
        prize := 0;
      end if;
    end if;
    v_winners := v_winners || jsonb_build_array(jsonb_build_object(
      'place', (w ->> 'rank')::int, 'kick_user_id', (w ->> 'kick_user_id')::bigint,
      'username', w ->> 'username', 'week_points', (w ->> 'points')::bigint, 'prize', prize));
  end loop;

  update public.lb_prize_payouts set winners = v_winners where week_start = ws;
  return jsonb_build_object('ok', true, 'week_start', ws, 'winners', v_winners);
end;
$$;

-- ---------- grants ----------
revoke all on function public.lb_week_start() from public, anon, authenticated;
revoke all on function public.lb_range(text) from public, anon, authenticated;
revoke all on function public.lb_tier_for(bigint) from public, anon, authenticated;
revoke all on function public.lb_board(text, int) from public, anon, authenticated;
revoke all on function public.lb_viewer_rank(bigint) from public, anon, authenticated;
revoke all on function public.lb_check_rankup(bigint) from public, anon, authenticated;
revoke all on function public.lb_catch_up(int, int) from public, anon, authenticated;
revoke all on function public.lb_resync_tiers() from public, anon, authenticated;
revoke all on function public.lb_set_tiers(jsonb) from public, anon, authenticated;
revoke all on function public.lb_overlay_state(int) from public, anon, authenticated;
revoke all on function public.lb_show(text, int) from public, anon, authenticated;
revoke all on function public.lb_auto_show(boolean) from public, anon, authenticated;
revoke all on function public.lb_cleanup() from public, anon, authenticated;
revoke all on function public.lb_pay_weekly_prizes() from public, anon, authenticated;
grant execute on function public.lb_week_start() to service_role;
grant execute on function public.lb_range(text) to service_role;
grant execute on function public.lb_tier_for(bigint) to service_role;
grant execute on function public.lb_board(text, int) to service_role;
grant execute on function public.lb_viewer_rank(bigint) to service_role;
grant execute on function public.lb_check_rankup(bigint) to service_role;
grant execute on function public.lb_catch_up(int, int) to service_role;
grant execute on function public.lb_resync_tiers() to service_role;
grant execute on function public.lb_set_tiers(jsonb) to service_role;
grant execute on function public.lb_overlay_state(int) to service_role;
grant execute on function public.lb_show(text, int) to service_role;
grant execute on function public.lb_auto_show(boolean) to service_role;
grant execute on function public.lb_cleanup() to service_role;
grant execute on function public.lb_pay_weekly_prizes() to service_role;
