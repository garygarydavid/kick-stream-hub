-- Stage 2: Fish Audio TTS voices, queue and OBS overlay.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run.

alter table public.settings
  add column if not exists tts_enabled boolean not null default true,
  add column if not exists tts_paused boolean not null default false,
  add column if not exists tts_max_chars int not null default 200 check (tts_max_chars between 1 and 1000),
  add column if not exists tts_user_cooldown_seconds int not null default 60 check (tts_user_cooldown_seconds >= 0),
  add column if not exists tts_daily_cap int not null default 100 check (tts_daily_cap >= 0),
  add column if not exists tts_max_queue int not null default 10 check (tts_max_queue >= 1),
  add column if not exists tts_blocked_words text[] not null default '{}',
  add column if not exists tts_volume int not null default 80 check (tts_volume between 0 and 100),
  add column if not exists tts_timezone text not null default 'America/New_York',
  add column if not exists fish_model text not null default '',
  -- secret part of the OBS overlay link
  add column if not exists overlay_key text not null default replace(gen_random_uuid()::text, '-', '');

-- Your Fish Audio voices. Each one gets its own chat command, e.g. !gary
create table if not exists public.tts_voices (
  id bigserial primary key,
  name text not null,
  command text not null unique check (command ~ '^[a-z0-9_]{1,25}$'),
  fish_voice_id text not null,
  enabled boolean not null default true,
  cost int check (cost is null or cost >= 0),          -- null = use the normal TTS price
  speed numeric not null default 1 check (speed between 0.5 and 2),
  created_at timestamptz not null default now()
);

create table if not exists public.tts_requests (
  id bigserial primary key,
  kick_user_id bigint,
  username text not null,
  voice_id bigint references public.tts_voices (id) on delete set null,
  voice_name text not null,
  fish_voice_id text not null,
  speed numeric not null default 1,
  text text not null,
  cost int not null default 0,
  -- queued -> playing -> done | skipped | failed
  status text not null default 'queued',
  refunded boolean not null default false,
  error text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index if not exists tts_requests_status_idx on public.tts_requests (status, id);
create index if not exists tts_requests_created_idx on public.tts_requests (created_at desc);
create index if not exists tts_requests_user_idx on public.tts_requests (kick_user_id, created_at desc);

alter table public.tts_voices enable row level security;
alter table public.tts_requests enable row level security;

-- Charges points and puts a TTS message in the queue, all in one step.
-- Returns {ok:true, points, position} or {ok:false, error:'<code>', ...}.
create or replace function public.request_tts(
  p_user_id bigint,
  p_username text,
  p_voice_id bigint,
  p_text text,
  p_is_broadcaster boolean default false
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  s public.settings;
  vo public.tts_voices;
  v public.viewers;
  price int;
  today_count int;
  queue_len int;
  last_at timestamptz;
  new_balance bigint;
  req_id bigint;
begin
  select * into s from public.settings where id = 1;
  if not s.tts_enabled then return jsonb_build_object('ok', false, 'error', 'disabled'); end if;

  select * into vo from public.tts_voices where id = p_voice_id and enabled;
  if not found then return jsonb_build_object('ok', false, 'error', 'no_voice'); end if;

  -- Serialize TTS requests so the cap and queue checks can't be raced.
  perform pg_advisory_xact_lock(424242);

  select count(*) into queue_len from public.tts_requests where status in ('queued', 'playing');
  if queue_len >= s.tts_max_queue then return jsonb_build_object('ok', false, 'error', 'queue_full'); end if;

  if s.tts_daily_cap > 0 then
    select count(*) into today_count from public.tts_requests
     where created_at >= (date_trunc('day', now() at time zone s.tts_timezone) at time zone s.tts_timezone)
       and status <> 'failed';
    if today_count >= s.tts_daily_cap then return jsonb_build_object('ok', false, 'error', 'daily_cap'); end if;
  end if;

  price := case when p_is_broadcaster then 0 else coalesce(vo.cost, s.tts_cost) end;

  insert into public.viewers (kick_user_id, username) values (p_user_id, p_username)
  on conflict (kick_user_id) do nothing;
  select * into v from public.viewers where kick_user_id = p_user_id for update;
  if v.is_blocked and not p_is_broadcaster then return jsonb_build_object('ok', false, 'error', 'blocked'); end if;

  if not p_is_broadcaster and s.tts_user_cooldown_seconds > 0 then
    select max(created_at) into last_at from public.tts_requests
     where kick_user_id = p_user_id and status <> 'failed';
    if last_at is not null and last_at > now() - make_interval(secs => s.tts_user_cooldown_seconds) then
      return jsonb_build_object('ok', false, 'error', 'cooldown',
        'wait', ceil(extract(epoch from (last_at + make_interval(secs => s.tts_user_cooldown_seconds) - now()))));
    end if;
  end if;

  if v.points < price then
    return jsonb_build_object('ok', false, 'error', 'funds', 'points', v.points, 'price', price);
  end if;

  if price > 0 then
    new_balance := v.points - price;
    update public.viewers set points = new_balance where kick_user_id = p_user_id;
    insert into public.points_ledger (kick_user_id, delta, balance_after, reason)
    values (p_user_id, -price, new_balance, 'TTS (' || vo.name || ')');
  else
    new_balance := v.points;
  end if;

  insert into public.tts_requests (kick_user_id, username, voice_id, voice_name, fish_voice_id, speed, text, cost)
  values (p_user_id, p_username, vo.id, vo.name, vo.fish_voice_id, vo.speed, p_text, price)
  returning id into req_id;

  return jsonb_build_object('ok', true, 'id', req_id, 'points', new_balance, 'price', price, 'position', queue_len + 1);
end;
$$;

-- Gives points back for a TTS that failed or was cleared. Safe to call twice.
create or replace function public.refund_tts(p_request_id bigint, p_reason text)
returns bigint
language plpgsql
set search_path = public
as $$
declare
  r public.tts_requests;
begin
  select * into r from public.tts_requests where id = p_request_id for update;
  if not found or r.refunded or r.cost <= 0 or r.kick_user_id is null then return null; end if;
  update public.tts_requests set refunded = true where id = p_request_id;
  return public.adjust_points(r.kick_user_id, r.cost, p_reason, false);
end;
$$;

revoke all on function public.request_tts(bigint, text, bigint, text, boolean) from public, anon, authenticated;
revoke all on function public.refund_tts(bigint, text) from public, anon, authenticated;
grant execute on function public.request_tts(bigint, text, bigint, text, boolean) to service_role;
grant execute on function public.refund_tts(bigint, text) to service_role;
