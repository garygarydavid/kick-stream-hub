-- Stage 3: chat polls (one open poll at a time).
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

create table if not exists public.polls (
  id bigserial primary key,
  question text not null check (char_length(question) between 1 and 200),
  options text[] not null check (cardinality(options) between 2 and 6),
  duration_seconds int check (duration_seconds is null or duration_seconds between 10 and 3600),
  -- open -> ended | canceled
  status text not null default 'open' check (status in ('open', 'ended', 'canceled')),
  created_by text not null default 'dashboard',
  created_at timestamptz not null default now(),
  ends_at timestamptz,                 -- null = runs until ended
  ended_at timestamptz,
  results int[],                       -- votes per option, saved when the poll closes
  total_votes int,
  winners int[]                        -- 1-based option numbers with the most votes (more than one = tie)
);
-- Only one open poll at a time.
create unique index if not exists polls_one_open_idx on public.polls ((true)) where status = 'open';
create index if not exists polls_created_idx on public.polls (id desc);

create table if not exists public.poll_votes (
  poll_id bigint not null references public.polls (id) on delete cascade,
  kick_user_id bigint not null,
  username text not null,
  option int not null check (option between 1 and 6),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (poll_id, kick_user_id)
);
create index if not exists poll_votes_option_idx on public.poll_votes (poll_id, option);

alter table public.polls enable row level security;
alter table public.poll_votes enable row level security;

-- Votes per option (array, one entry per option) for a poll, counted live from the votes table.
create or replace function public.poll_counts(p_poll_id bigint)
returns int[]
language sql
stable
set search_path = public
as $$
  select coalesce(array_agg(coalesce(c.n, 0) order by o.i), '{}')
  from public.polls p
  cross join lateral generate_subscripts(p.options, 1) as o(i)
  left join (
    select option, count(*)::int as n from public.poll_votes where poll_id = p_poll_id group by option
  ) c on c.option = o.i
  where p.id = p_poll_id;
$$;

-- Poll as JSON for the overlay / dashboard: live counts while open, saved results after.
create or replace function public.poll_json(p public.polls)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  counts int[];
begin
  counts := case when p.status = 'open' then public.poll_counts(p.id) else coalesce(p.results, public.poll_counts(p.id)) end;
  return jsonb_build_object(
    'id', p.id,
    'question', p.question,
    'options', to_jsonb(p.options),
    'counts', to_jsonb(counts),
    'total', (select coalesce(sum(x), 0) from unnest(counts) x),
    'status', p.status,
    'duration_seconds', p.duration_seconds,
    'created_by', p.created_by,
    'created_at', p.created_at,
    'ends_at', p.ends_at,
    'ended_at', p.ended_at,
    'winners', to_jsonb(coalesce(p.winners, '{}'::int[])),
    'now', now()
  );
end;
$$;

-- The open poll, or else the most recently closed one (null if there are no polls).
create or replace function public.poll_current()
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  p public.polls;
begin
  select * into p from public.polls where status = 'open' limit 1;
  if not found then
    select * into p from public.polls where status <> 'open' order by ended_at desc nulls last, id desc limit 1;
    if not found then return null; end if;
  end if;
  return public.poll_json(p);
end;
$$;

-- Starts a poll. Returns {ok:true, poll} or {ok:false, error:'already_open'|'bad_question'|'bad_options'|'bad_duration'}.
create or replace function public.poll_start(
  p_question text,
  p_options text[],
  p_duration_seconds int default null,
  p_created_by text default 'dashboard'
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  p public.polls;
begin
  p_question := btrim(coalesce(p_question, ''));
  if char_length(p_question) not between 1 and 200 then
    return jsonb_build_object('ok', false, 'error', 'bad_question');
  end if;
  if p_options is null or cardinality(p_options) not between 2 and 6
     or exists (select 1 from unnest(p_options) o where o is null or char_length(btrim(o)) not between 1 and 80) then
    return jsonb_build_object('ok', false, 'error', 'bad_options');
  end if;
  if p_duration_seconds is not null and p_duration_seconds not between 10 and 3600 then
    return jsonb_build_object('ok', false, 'error', 'bad_duration');
  end if;
  if exists (select 1 from public.polls where status = 'open') then
    return jsonb_build_object('ok', false, 'error', 'already_open');
  end if;
  begin
    insert into public.polls (question, options, duration_seconds, created_by, ends_at)
    values (p_question, (select array_agg(btrim(o) order by i) from unnest(p_options) with ordinality t(o, i)),
            p_duration_seconds, coalesce(nullif(btrim(p_created_by), ''), 'dashboard'),
            case when p_duration_seconds is null then null else now() + make_interval(secs => p_duration_seconds) end)
    returning * into p;
  exception when unique_violation then
    -- Someone else started a poll at the same moment.
    return jsonb_build_object('ok', false, 'error', 'already_open');
  end;
  return jsonb_build_object('ok', true, 'poll', public.poll_json(p));
end;
$$;

-- Casts or changes a viewer's vote in the open poll (option is 1-based).
-- Returns {ok:true, poll_id, changed, previous} or {ok:false, error:'no_poll'|'closed'|'bad_option', options}.
create or replace function public.poll_vote(p_user_id bigint, p_username text, p_option int)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  p public.polls;
  prev int;
begin
  -- FOR SHARE: many votes can run together, but ending the poll waits for them (and they wait for it),
  -- so a vote is either counted in the final result or rejected.
  select * into p from public.polls where status = 'open' limit 1 for share;
  if not found then return jsonb_build_object('ok', false, 'error', 'no_poll'); end if;
  if p.ends_at is not null and p.ends_at <= now() then
    return jsonb_build_object('ok', false, 'error', 'closed', 'poll_id', p.id);
  end if;
  if p_option is null or p_option < 1 or p_option > cardinality(p.options) then
    return jsonb_build_object('ok', false, 'error', 'bad_option', 'poll_id', p.id, 'options', cardinality(p.options));
  end if;

  select option into prev from public.poll_votes where poll_id = p.id and kick_user_id = p_user_id;
  insert into public.poll_votes (poll_id, kick_user_id, username, option)
  values (p.id, p_user_id, coalesce(p_username, ''), p_option)
  on conflict (poll_id, kick_user_id) do update
    set option = excluded.option, username = excluded.username, updated_at = now();

  return jsonb_build_object('ok', true, 'poll_id', p.id, 'changed', prev is distinct from p_option, 'previous', prev);
end;
$$;

-- Closes the open poll. p_poll_id null = whichever poll is open. p_cancel = close without a winner.
-- p_only_expired = only close it if its timer ran out (for the timer).
-- Returns the closed poll as JSON, or null if nothing was closed (so only one caller announces it).
create or replace function public.poll_end(
  p_poll_id bigint default null,
  p_cancel boolean default false,
  p_only_expired boolean default false
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  p public.polls;
  counts int[];
  top int;
  win int[];
begin
  select * into p from public.polls
   where status = 'open'
     and (p_poll_id is null or id = p_poll_id)
     and (not p_only_expired or (ends_at is not null and ends_at <= now()))
   limit 1
   for update;
  if not found then return null; end if;

  counts := public.poll_counts(p.id);
  select max(x) into top from unnest(counts) x;
  if p_cancel or coalesce(top, 0) = 0 then
    win := '{}';
  else
    select coalesce(array_agg(i order by i), '{}') into win
      from unnest(counts) with ordinality t(x, i) where x = top;
  end if;

  update public.polls
     set status = case when p_cancel then 'canceled' else 'ended' end,
         ended_at = now(),
         results = counts,
         total_votes = (select coalesce(sum(x), 0) from unnest(counts) x),
         winners = win
   where id = p.id
   returning * into p;
  return public.poll_json(p);
end;
$$;

revoke all on function public.poll_counts(bigint) from public, anon, authenticated;
revoke all on function public.poll_json(public.polls) from public, anon, authenticated;
revoke all on function public.poll_current() from public, anon, authenticated;
revoke all on function public.poll_start(text, text[], int, text) from public, anon, authenticated;
revoke all on function public.poll_vote(bigint, text, int) from public, anon, authenticated;
revoke all on function public.poll_end(bigint, boolean, boolean) from public, anon, authenticated;
grant execute on function public.poll_counts(bigint) to service_role;
grant execute on function public.poll_json(public.polls) to service_role;
grant execute on function public.poll_current() to service_role;
grant execute on function public.poll_start(text, text[], int, text) to service_role;
grant execute on function public.poll_vote(bigint, text, int) to service_role;
grant execute on function public.poll_end(bigint, boolean, boolean) to service_role;
