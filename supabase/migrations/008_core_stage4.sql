-- Stage 4 core: daily stats per viewer, timed point boosts (e.g. hype "double points"),
-- live status, and a log of follows/subs/gifts from Kick. Run after 001-007.

alter table public.settings
  add column if not exists points_multiplier numeric not null default 1 check (points_multiplier between 1 and 10),
  add column if not exists multiplier_until timestamptz,
  add column if not exists multiplier_reason text,
  add column if not exists is_live boolean not null default false,
  add column if not exists live_since timestamptz;

-- Per viewer per day (in the channel's time zone, settings.tts_timezone).
-- chat_points = points from chatting; bonus_points = points from daily claims, hype rewards etc.
-- Features add to bonus_points with points_daily_add_bonus(). Gambling/predictions are NOT counted,
-- so leaderboards built on this table reward being active, not gambling.
create table if not exists public.points_daily (
  kick_user_id bigint not null references public.viewers (kick_user_id) on delete cascade,
  day date not null,
  messages int not null default 0,
  chat_points bigint not null default 0,
  bonus_points bigint not null default 0,
  primary key (kick_user_id, day)
);
create index if not exists points_daily_day_idx on public.points_daily (day);
alter table public.points_daily enable row level security;

-- Follows, subs, gifts and kicks from Kick webhooks (for hype and history).
create table if not exists public.kick_activity (
  id bigserial primary key,
  event_type text not null,
  kick_user_id bigint,
  username text,
  amount int not null default 1,      -- e.g. number of gifted subs or kicks
  created_at timestamptz not null default now()
);
create index if not exists kick_activity_created_idx on public.kick_activity (created_at desc);
alter table public.kick_activity enable row level security;

-- Today's date in the channel time zone.
create or replace function public.channel_today()
returns date
language sql stable
set search_path = public
as $$
  select (now() at time zone coalesce((select tts_timezone from public.settings where id = 1), 'America/New_York'))::date;
$$;

-- The multiplier in effect right now (1 when no boost is running).
create or replace function public.current_multiplier()
returns numeric
language sql stable
set search_path = public
as $$
  select case when s.multiplier_until is not null and s.multiplier_until > now() then s.points_multiplier else 1 end
  from public.settings s where s.id = 1;
$$;

-- Adds bonus points to today's stats (call this after giving bonus points, inside your own transaction).
create or replace function public.points_daily_add_bonus(p_user_id bigint, p_amount bigint)
returns void
language sql
set search_path = public
as $$
  insert into public.points_daily (kick_user_id, day, bonus_points)
  values (p_user_id, public.channel_today(), greatest(p_amount, 0))
  on conflict (kick_user_id, day) do update
    set bonus_points = public.points_daily.bonus_points + greatest(excluded.bonus_points, 0);
$$;

-- Same as stage 1, plus: boost multiplier and daily stats.
create or replace function public.handle_chat_message(
  p_event_id text,
  p_user_id bigint,
  p_username text,
  p_is_broadcaster boolean default false
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  s public.settings;
  v public.viewers;
  can_award boolean;
  award bigint := 0;
begin
  insert into public.kick_events (message_id, event_type)
  values (p_event_id, 'chat.message.sent')
  on conflict (message_id) do nothing;
  if not found then
    return jsonb_build_object('duplicate', true);
  end if;

  select * into s from public.settings where id = 1;

  insert into public.viewers (kick_user_id, username, message_count, last_message_at)
  values (p_user_id, p_username, 1, now())
  on conflict (kick_user_id) do update
    set username = excluded.username,
        message_count = public.viewers.message_count + 1,
        last_message_at = now();

  select * into v from public.viewers where kick_user_id = p_user_id for update;

  can_award := s.points_enabled
    and s.points_per_message > 0
    and not v.is_blocked
    and not (lower(p_username) = any (s.ignored_usernames))
    and (s.award_broadcaster or not p_is_broadcaster)
    and (v.last_award_at is null
         or v.last_award_at <= now() - make_interval(secs => s.message_cooldown_seconds));

  if can_award then
    award := floor(s.points_per_message * public.current_multiplier());
    update public.viewers
      set points = points + award,
          lifetime_points = lifetime_points + award,
          last_award_at = now()
      where kick_user_id = p_user_id
      returning * into v;
  end if;

  -- The streamer is left out of daily stats so they never top their own leaderboards.
  if not p_is_broadcaster then
    insert into public.points_daily (kick_user_id, day, messages, chat_points)
    values (p_user_id, public.channel_today(), 1, award)
    on conflict (kick_user_id, day) do update
      set messages = public.points_daily.messages + 1,
          chat_points = public.points_daily.chat_points + excluded.chat_points;
  end if;

  return jsonb_build_object('duplicate', false, 'awarded', can_award, 'award', award, 'points', v.points);
end;
$$;

revoke all on function public.channel_today() from public, anon, authenticated;
revoke all on function public.current_multiplier() from public, anon, authenticated;
revoke all on function public.points_daily_add_bonus(bigint, bigint) from public, anon, authenticated;
revoke all on function public.handle_chat_message(text, bigint, text, boolean) from public, anon, authenticated;
grant execute on function public.channel_today() to service_role;
grant execute on function public.current_multiplier() to service_role;
grant execute on function public.points_daily_add_bonus(bigint, bigint) to service_role;
grant execute on function public.handle_chat_message(text, bigint, text, boolean) to service_role;
