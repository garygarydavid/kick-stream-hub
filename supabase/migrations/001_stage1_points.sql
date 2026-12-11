-- Stage 1: chat points, settings and the Kick connection.
-- Run this once in Supabase: SQL Editor -> New query -> paste -> Run.
-- Every table has Row Level Security ON with no policies, so only the
-- website's server (using the secret key) can read or write them.

-- One row of settings that the dashboard edits.
create table if not exists public.settings (
  id int primary key default 1 check (id = 1),
  points_enabled boolean not null default true,
  points_per_message int not null default 10 check (points_per_message >= 0),
  message_cooldown_seconds int not null default 30 check (message_cooldown_seconds >= 0),
  tts_cost int not null default 100 check (tts_cost >= 0),
  bot_enabled boolean not null default true,
  award_broadcaster boolean not null default false,
  -- lowercase usernames that never earn points (put your bot account here)
  ignored_usernames text[] not null default '{}',
  command_cooldown_seconds int not null default 10 check (command_cooldown_seconds >= 0),
  updated_at timestamptz not null default now()
);
insert into public.settings (id) values (1) on conflict (id) do nothing;

-- Everyone who has chatted.
create table if not exists public.viewers (
  kick_user_id bigint primary key,
  username text not null,
  points bigint not null default 0 check (points >= 0),
  lifetime_points bigint not null default 0,
  message_count int not null default 0,
  is_blocked boolean not null default false,
  last_award_at timestamptz,
  last_message_at timestamptz,
  last_command_at timestamptz,
  first_seen_at timestamptz not null default now()
);
create index if not exists viewers_points_idx on public.viewers (points desc);
create index if not exists viewers_username_idx on public.viewers (lower(username));

-- History of manual changes and spending (chat awards are not logged here,
-- there would be far too many).
create table if not exists public.points_ledger (
  id bigserial primary key,
  kick_user_id bigint not null references public.viewers (kick_user_id) on delete cascade,
  delta bigint not null,
  balance_after bigint not null,
  reason text not null,
  created_at timestamptz not null default now()
);
create index if not exists points_ledger_created_idx on public.points_ledger (created_at desc);

-- Kick can send the same webhook more than once; this stops double points.
create table if not exists public.kick_events (
  message_id text primary key,
  event_type text not null,
  received_at timestamptz not null default now()
);

-- The streamer's Kick login (tokens). Only the server can read this.
create table if not exists public.kick_connection (
  id int primary key default 1 check (id = 1),
  broadcaster_user_id bigint,
  broadcaster_name text,
  access_token text,
  refresh_token text,
  expires_at timestamptz,
  scope text,
  updated_at timestamptz not null default now()
);

-- Short-lived values used while connecting the Kick account.
create table if not exists public.oauth_states (
  state text primary key,
  code_verifier text not null,
  created_at timestamptz not null default now()
);

alter table public.settings enable row level security;
alter table public.viewers enable row level security;
alter table public.points_ledger enable row level security;
alter table public.kick_events enable row level security;
alter table public.kick_connection enable row level security;
alter table public.oauth_states enable row level security;

-- Handles one chat message: ignores repeats, records the viewer, and awards
-- points if their cooldown has passed. Runs as one atomic step.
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
    update public.viewers
      set points = points + s.points_per_message,
          lifetime_points = lifetime_points + s.points_per_message,
          last_award_at = now()
      where kick_user_id = p_user_id
      returning * into v;
  end if;

  return jsonb_build_object('duplicate', false, 'awarded', can_award, 'points', v.points);
end;
$$;

-- Add or remove points by hand (or spend them). Never goes below zero.
-- With p_require_funds = true it refuses (returns null) if they can't afford it.
create or replace function public.adjust_points(
  p_user_id bigint,
  p_delta bigint,
  p_reason text,
  p_require_funds boolean default false
) returns bigint
language plpgsql
set search_path = public
as $$
declare
  v public.viewers;
  new_balance bigint;
begin
  select * into v from public.viewers where kick_user_id = p_user_id for update;
  if not found then
    return null;
  end if;
  if p_require_funds and v.points + p_delta < 0 then
    return null;
  end if;
  new_balance := greatest(0, v.points + p_delta);
  update public.viewers
    set points = new_balance,
        lifetime_points = lifetime_points + greatest(0, p_delta)
    where kick_user_id = p_user_id;
  insert into public.points_ledger (kick_user_id, delta, balance_after, reason)
  values (p_user_id, new_balance - v.points, new_balance, p_reason);
  return new_balance;
end;
$$;

-- Lets a viewer use a chat command only once per cooldown. Returns true if allowed.
create or replace function public.try_use_command(p_user_id bigint, p_username text)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  cd int;
begin
  select command_cooldown_seconds into cd from public.settings where id = 1;
  insert into public.viewers (kick_user_id, username) values (p_user_id, p_username)
  on conflict (kick_user_id) do nothing;
  update public.viewers
    set last_command_at = now()
    where kick_user_id = p_user_id
      and (last_command_at is null or last_command_at <= now() - make_interval(secs => cd));
  return found;
end;
$$;

-- Only the server (secret key) may call these.
revoke all on function public.handle_chat_message(text, bigint, text, boolean) from public, anon, authenticated;
revoke all on function public.adjust_points(bigint, bigint, text, boolean) from public, anon, authenticated;
revoke all on function public.try_use_command(bigint, text) from public, anon, authenticated;
grant execute on function public.handle_chat_message(text, bigint, text, boolean) to service_role;
grant execute on function public.adjust_points(bigint, bigint, text, boolean) to service_role;
grant execute on function public.try_use_command(bigint, text) to service_role;
