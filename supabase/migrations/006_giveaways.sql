-- Stage 3: giveaways. Viewers type !join, the streamer draws random winners.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.
--
-- Life of a giveaway: open (taking entries) -> closed (no more entries) -> drawing (winners picked)
--   -> ended. It can be cancelled at any time before it ends (paid entries get their points back).
-- Winner statuses: pending (must type in chat before claim_ends_at), claimed, won (no claim needed),
--   no_show (didn't type in time), rerolled (replaced by the streamer), void (giveaway cancelled).

create table if not exists public.giveaways (
  id bigserial primary key,
  prize text not null check (char_length(prize) between 1 and 200),
  prize_points bigint not null default 0 check (prize_points >= 0),
  entry_cost bigint not null default 0 check (entry_cost >= 0),
  subs_only boolean not null default false,
  num_winners int not null default 1 check (num_winners between 1 and 10),
  claim_seconds int not null default 60 check (claim_seconds between 0 and 3600),
  status text not null default 'open' check (status in ('open', 'closed', 'drawing', 'ended', 'cancelled')),
  ends_at timestamptz,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  ended_at timestamptz
);
-- Only one giveaway can be running at a time.
create unique index if not exists giveaways_one_active on public.giveaways ((true))
  where status in ('open', 'closed', 'drawing');

create table if not exists public.giveaway_entries (
  giveaway_id bigint not null references public.giveaways (id) on delete cascade,
  kick_user_id bigint not null,
  username text not null,
  cost bigint not null default 0 check (cost >= 0),
  refunded boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (giveaway_id, kick_user_id)
);
create index if not exists giveaway_entries_created_idx on public.giveaway_entries (giveaway_id, created_at desc);

create table if not exists public.giveaway_winners (
  id bigserial primary key,
  giveaway_id bigint not null references public.giveaways (id) on delete cascade,
  kick_user_id bigint not null,
  username text not null,
  status text not null check (status in ('pending', 'claimed', 'won', 'no_show', 'rerolled', 'void')),
  drawn_at timestamptz not null default now(),
  claim_ends_at timestamptz,
  claimed_at timestamptz,
  prize_paid boolean not null default false,
  unique (giveaway_id, kick_user_id)
);
create index if not exists giveaway_winners_pending_idx on public.giveaway_winners (kick_user_id) where status = 'pending';

alter table public.giveaways enable row level security;
alter table public.giveaway_entries enable row level security;
alter table public.giveaway_winners enable row level security;

-- Starts a giveaway. Returns {ok:true, id} or {ok:false, error:'active'}.
create or replace function public.giveaway_create(
  p_prize text,
  p_prize_points bigint,
  p_entry_cost bigint,
  p_subs_only boolean,
  p_duration_seconds int,
  p_num_winners int,
  p_claim_seconds int
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  new_id bigint;
begin
  if exists (select 1 from public.giveaways where status in ('open', 'closed', 'drawing')) then
    return jsonb_build_object('ok', false, 'error', 'active');
  end if;
  begin
    insert into public.giveaways (prize, prize_points, entry_cost, subs_only, num_winners, claim_seconds, ends_at)
    values (p_prize, coalesce(p_prize_points, 0), coalesce(p_entry_cost, 0), coalesce(p_subs_only, false),
            coalesce(p_num_winners, 1), coalesce(p_claim_seconds, 60),
            case when coalesce(p_duration_seconds, 0) > 0 then now() + make_interval(secs => p_duration_seconds) end)
    returning id into new_id;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'active');
  end;
  return jsonb_build_object('ok', true, 'id', new_id);
end;
$$;

-- A viewer enters the running giveaway, paying the entry cost in the same step.
-- Returns {ok:true, cost, points} or {ok:false, error:'none'|'closed'|'subs_only'|'already'|'broadcaster'|'funds', ...}.
create or replace function public.giveaway_join(
  p_user_id bigint,
  p_username text,
  p_is_subscriber boolean default false,
  p_is_broadcaster boolean default false
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  g public.giveaways;
  v public.viewers;
  new_balance bigint;
begin
  -- FOR SHARE: many viewers can join at once, but cancel/close wait for us (and we see their result).
  select * into g from public.giveaways where status in ('open', 'closed', 'drawing') for share;
  if not found then return jsonb_build_object('ok', false, 'error', 'none'); end if;
  if g.status <> 'open' or (g.ends_at is not null and g.ends_at <= now()) then
    return jsonb_build_object('ok', false, 'error', 'closed');
  end if;
  if p_is_broadcaster then return jsonb_build_object('ok', false, 'error', 'broadcaster'); end if;
  if g.subs_only and not coalesce(p_is_subscriber, false) then
    return jsonb_build_object('ok', false, 'error', 'subs_only');
  end if;

  insert into public.viewers (kick_user_id, username) values (p_user_id, p_username)
  on conflict (kick_user_id) do nothing;
  -- Lock the viewer so two quick !join messages can't both pay.
  select * into v from public.viewers where kick_user_id = p_user_id for update;

  if v.is_blocked then
    return jsonb_build_object('ok', false, 'error', 'blocked');
  end if;

  if exists (select 1 from public.giveaway_entries where giveaway_id = g.id and kick_user_id = p_user_id) then
    return jsonb_build_object('ok', false, 'error', 'already');
  end if;

  if v.points < g.entry_cost then
    return jsonb_build_object('ok', false, 'error', 'funds', 'points', v.points, 'price', g.entry_cost,
                              'need', g.entry_cost - v.points);
  end if;

  new_balance := v.points;
  if g.entry_cost > 0 then
    new_balance := v.points - g.entry_cost;
    update public.viewers set points = new_balance where kick_user_id = p_user_id;
    insert into public.points_ledger (kick_user_id, delta, balance_after, reason)
    values (p_user_id, -g.entry_cost, new_balance, 'Giveaway entry: ' || left(g.prize, 80));
  end if;

  insert into public.giveaway_entries (giveaway_id, kick_user_id, username, cost)
  values (g.id, p_user_id, p_username, g.entry_cost);

  return jsonb_build_object('ok', true, 'cost', g.entry_cost, 'points', new_balance, 'giveaway_id', g.id);
end;
$$;

-- Gives a winner the prize points (once).
create or replace function public.giveaway_pay_prize(p_winner_id bigint)
returns void
language plpgsql
set search_path = public
as $$
declare
  w public.giveaway_winners;
  g public.giveaways;
begin
  select * into w from public.giveaway_winners where id = p_winner_id for update;
  if not found or w.prize_paid then return; end if;
  select * into g from public.giveaways where id = w.giveaway_id;
  if g.prize_points <= 0 then return; end if;
  insert into public.viewers (kick_user_id, username) values (w.kick_user_id, w.username)
  on conflict (kick_user_id) do nothing;
  perform public.adjust_points(w.kick_user_id, g.prize_points, 'Giveaway prize: ' || left(g.prize, 80), false);
  update public.giveaway_winners set prize_paid = true where id = p_winner_id;
end;
$$;

-- Ends a drawing giveaway when every winner spot is settled. Returns true if this call ended it.
-- Caller must already hold the giveaway row lock.
create or replace function public.giveaway_maybe_finish(p_id bigint)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  g public.giveaways;
  done_count int;
begin
  select * into g from public.giveaways where id = p_id;
  if not found or g.status <> 'drawing' then return false; end if;
  if exists (select 1 from public.giveaway_winners where giveaway_id = p_id and status in ('pending', 'no_show')) then
    return false;
  end if;
  select count(*) into done_count from public.giveaway_winners where giveaway_id = p_id and status in ('claimed', 'won');
  if done_count >= g.num_winners
     or not exists (select 1 from public.giveaway_entries e where e.giveaway_id = p_id
                     and not exists (select 1 from public.giveaway_winners w
                                      where w.giveaway_id = p_id and w.kick_user_id = e.kick_user_id)) then
    update public.giveaways set status = 'ended', ended_at = now() where id = p_id;
    return true;
  end if;
  return false;
end;
$$;

-- Fills the open winner spots with random entrants who haven't won this giveaway yet.
-- Caller must already hold the giveaway row lock. Returns the new winners as a JSON array.
create or replace function public.giveaway_draw_slots(p_id bigint)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  g public.giveaways;
  slots int;
  e record;
  w public.giveaway_winners;
  out jsonb := '[]'::jsonb;
begin
  select * into g from public.giveaways where id = p_id;
  select g.num_winners - count(*) into slots from public.giveaway_winners
   where giveaway_id = p_id and status in ('pending', 'claimed', 'won', 'no_show');
  if slots <= 0 then return out; end if;
  for e in
    select en.kick_user_id, en.username from public.giveaway_entries en
     where en.giveaway_id = p_id
       and not exists (select 1 from public.giveaway_winners x
                        where x.giveaway_id = p_id and x.kick_user_id = en.kick_user_id)
     order by random()
     limit slots
  loop
    insert into public.giveaway_winners (giveaway_id, kick_user_id, username, status, claim_ends_at)
    values (p_id, e.kick_user_id, e.username,
            case when g.claim_seconds > 0 then 'pending' else 'won' end,
            case when g.claim_seconds > 0 then now() + make_interval(secs => g.claim_seconds) end)
    returning * into w;
    if w.status = 'won' then perform public.giveaway_pay_prize(w.id); end if;
    out := out || jsonb_build_array(jsonb_build_object('id', w.id, 'username', w.username, 'status', w.status,
                                                        'claim_ends_at', w.claim_ends_at));
  end loop;
  return out;
end;
$$;

-- Closes entries. Returns {closed:true, id, prize, entries} only for the call that closed it.
create or replace function public.giveaway_close(p_id bigint default null)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  g public.giveaways;
  n int;
begin
  update public.giveaways set status = 'closed', closed_at = now()
   where status = 'open' and (p_id is null or id = p_id)
  returning * into g;
  if not found then return jsonb_build_object('closed', false); end if;
  select count(*) into n from public.giveaway_entries where giveaway_id = g.id;
  return jsonb_build_object('closed', true, 'id', g.id, 'prize', g.prize, 'entries', n);
end;
$$;

-- Picks winners for the running giveaway (closing entries first if needed).
-- Returns {ok, winners:[...], ended, closed_now, entries, prize, prize_points, claim_seconds} or {ok:false, error}.
create or replace function public.giveaway_draw(p_id bigint default null)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  g public.giveaways;
  closed_now boolean := false;
  n int;
  taken int;
  winners jsonb;
  ended boolean;
begin
  select * into g from public.giveaways
   where (p_id is null and status in ('open', 'closed', 'drawing')) or id = p_id
   order by id desc limit 1
   for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'none'); end if;
  if g.status not in ('open', 'closed', 'drawing') then
    return jsonb_build_object('ok', false, 'error', 'finished');
  end if;
  if g.status = 'open' then
    update public.giveaways set status = 'closed', closed_at = now() where id = g.id;
    closed_now := true;
  end if;
  select count(*) into n from public.giveaway_entries where giveaway_id = g.id;
  if n = 0 then
    return jsonb_build_object('ok', false, 'error', 'no_entries', 'closed_now', closed_now, 'entries', 0,
                              'id', g.id, 'prize', g.prize);
  end if;
  select count(*) into taken from public.giveaway_winners
   where giveaway_id = g.id and status in ('pending', 'claimed', 'won', 'no_show');
  if taken >= g.num_winners then
    return jsonb_build_object('ok', false, 'error', 'full', 'closed_now', closed_now);
  end if;
  winners := public.giveaway_draw_slots(g.id);
  if jsonb_array_length(winners) = 0 then
    return jsonb_build_object('ok', false, 'error', 'no_one_left', 'closed_now', closed_now);
  end if;
  update public.giveaways set status = 'drawing' where id = g.id;
  ended := public.giveaway_maybe_finish(g.id);
  return jsonb_build_object('ok', true, 'id', g.id, 'winners', winners, 'ended', ended, 'closed_now', closed_now,
                            'entries', n, 'prize', g.prize, 'prize_points', g.prize_points,
                            'claim_seconds', g.claim_seconds);
end;
$$;

-- Replaces one winner (p_winner_id) or, if null, every no-show, with new random entrants.
create or replace function public.giveaway_reroll(p_id bigint default null, p_winner_id bigint default null)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  g public.giveaways;
  replaced jsonb;
  winners jsonb;
  ended boolean;
begin
  if p_id is null and p_winner_id is not null then
    select giveaway_id into p_id from public.giveaway_winners where id = p_winner_id;
  end if;
  select * into g from public.giveaways
   where (p_id is null and status in ('open', 'closed', 'drawing')) or id = p_id
   order by id desc limit 1
   for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'none'); end if;
  if g.status not in ('drawing', 'ended') then
    return jsonb_build_object('ok', false, 'error', case when g.status = 'cancelled' then 'finished' else 'not_drawn' end);
  end if;

  -- Don't remove anyone if there's nobody new to pick.
  if not exists (select 1 from public.giveaway_entries e where e.giveaway_id = g.id
                  and not exists (select 1 from public.giveaway_winners w
                                   where w.giveaway_id = g.id and w.kick_user_id = e.kick_user_id)) then
    return jsonb_build_object('ok', false, 'error', 'no_one_left');
  end if;

  with r as (
    update public.giveaway_winners set status = 'rerolled'
     where giveaway_id = g.id
       and (case when p_winner_id is null then status = 'no_show'
                 else id = p_winner_id and status in ('pending', 'no_show') end)  -- never replace someone already paid
    returning username
  ) select coalesce(jsonb_agg(username), '[]'::jsonb) into replaced from r;
  if jsonb_array_length(replaced) = 0 then
    return jsonb_build_object('ok', false, 'error', 'nothing_to_reroll');
  end if;

  update public.giveaways set status = 'drawing', ended_at = null where id = g.id;
  winners := public.giveaway_draw_slots(g.id);
  ended := public.giveaway_maybe_finish(g.id);
  return jsonb_build_object('ok', true, 'id', g.id, 'replaced', replaced, 'winners', winners, 'ended', ended,
                            'prize', g.prize, 'prize_points', g.prize_points, 'claim_seconds', g.claim_seconds);
end;
$$;

-- Called for chat messages: if this viewer is a winner waiting to claim, mark them claimed.
-- Returns null (nothing to do) or {username, prize, prize_points, ended, giveaway_id}.
create or replace function public.giveaway_claim(p_user_id bigint)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  gid bigint;
  g public.giveaways;
  w public.giveaway_winners;
  ended boolean;
begin
  -- Cheap check first (runs for every chat message).
  select giveaway_id into gid from public.giveaway_winners
   where kick_user_id = p_user_id and status = 'pending' and claim_ends_at > now()
   order by id desc limit 1;
  if gid is null then return null; end if;
  -- Lock order everywhere: giveaway, then winners.
  select * into g from public.giveaways where id = gid for update;
  update public.giveaway_winners set status = 'claimed', claimed_at = now()
   where giveaway_id = gid and kick_user_id = p_user_id and status = 'pending' and claim_ends_at > now()
  returning * into w;
  if not found then return null; end if;
  perform public.giveaway_pay_prize(w.id);
  ended := public.giveaway_maybe_finish(gid);
  return jsonb_build_object('giveaway_id', gid, 'username', w.username, 'prize', g.prize,
                            'prize_points', g.prize_points, 'ended', ended);
end;
$$;

-- Timer job: closes giveaways whose entry timer ran out and marks winners who didn't claim in time.
-- Returns {closed:[{id, prize, entries}], no_shows:[{giveaway_id, username}]}. Safe to run repeatedly.
create or replace function public.giveaway_tick()
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  closed jsonb;
  no_shows jsonb;
begin
  with c as (
    update public.giveaways set status = 'closed', closed_at = now()
     where status = 'open' and ends_at is not null and ends_at <= now()
    returning id, prize
  ) select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'prize', c.prize, 'entries',
             (select count(*) from public.giveaway_entries e where e.giveaway_id = c.id))), '[]'::jsonb)
      into closed from c;
  with ns as (
    update public.giveaway_winners set status = 'no_show'
     where status = 'pending' and claim_ends_at <= now()
    returning giveaway_id, username
  ) select coalesce(jsonb_agg(jsonb_build_object('giveaway_id', giveaway_id, 'username', username)), '[]'::jsonb)
      into no_shows from ns;
  return jsonb_build_object('closed', closed, 'no_shows', no_shows);
end;
$$;

-- Ends the giveaway now (keeps the winners it has, no refunds).
create or replace function public.giveaway_end(p_id bigint default null)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  g public.giveaways;
begin
  select * into g from public.giveaways
   where (p_id is null and status in ('open', 'closed', 'drawing')) or id = p_id
   order by id desc limit 1
   for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'none'); end if;
  if g.status not in ('open', 'closed', 'drawing') then
    return jsonb_build_object('ok', false, 'error', 'finished');
  end if;
  update public.giveaways set status = 'ended', ended_at = now(), closed_at = coalesce(closed_at, now())
   where id = g.id;
  return jsonb_build_object('ok', true, 'id', g.id);
end;
$$;

-- Cancels the giveaway and refunds every paid entry. Safe to call twice (second call refunds nothing new).
-- Returns {ok, id, already, refunded (count), points (total refunded), prize} or {ok:false, error}.
create or replace function public.giveaway_cancel(p_id bigint default null)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  g public.giveaways;
  already boolean;
  e record;
  cnt int := 0;
  total bigint := 0;
begin
  select * into g from public.giveaways
   where (p_id is null and status in ('open', 'closed', 'drawing')) or id = p_id
   order by id desc limit 1
   for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'none'); end if;
  if g.status = 'ended' then return jsonb_build_object('ok', false, 'error', 'finished'); end if;
  already := g.status = 'cancelled';
  if not already then
    update public.giveaways set status = 'cancelled', ended_at = now(), closed_at = coalesce(closed_at, now())
     where id = g.id;
    update public.giveaway_winners set status = 'void' where giveaway_id = g.id and status in ('pending', 'no_show');
  end if;
  for e in
    select * from public.giveaway_entries
     where giveaway_id = g.id and cost > 0 and not refunded
     for update
  loop
    update public.giveaway_entries set refunded = true
     where giveaway_id = g.id and kick_user_id = e.kick_user_id;
    insert into public.viewers (kick_user_id, username) values (e.kick_user_id, e.username)
    on conflict (kick_user_id) do nothing;
    perform public.adjust_points(e.kick_user_id, e.cost, 'Giveaway cancelled: refund', false);
    cnt := cnt + 1;
    total := total + e.cost;
  end loop;
  return jsonb_build_object('ok', true, 'id', g.id, 'already', already, 'refunded', cnt, 'points', total,
                            'prize', g.prize);
end;
$$;

-- What the overlay / dashboard shows: the running giveaway, or one that ended in the last
-- p_linger_seconds. null when there's nothing to show.
create or replace function public.giveaway_state(p_linger_seconds int default 20)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  g public.giveaways;
  n int;
  winners jsonb;
  names jsonb := '[]'::jsonb;
begin
  select * into g from public.giveaways where status in ('open', 'closed', 'drawing') order by id desc limit 1;
  if not found then
    select * into g from public.giveaways
     where status = 'ended' and ended_at > now() - make_interval(secs => greatest(p_linger_seconds, 0))
     order by ended_at desc limit 1;
    if not found then return null; end if;
  end if;
  select count(*) into n from public.giveaway_entries where giveaway_id = g.id;
  select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'username', w.username, 'status', w.status,
           'drawn_at', w.drawn_at, 'claim_ends_at', w.claim_ends_at, 'claimed_at', w.claimed_at) order by w.id), '[]'::jsonb)
    into winners
    from public.giveaway_winners w where w.giveaway_id = g.id and w.status not in ('rerolled', 'void');
  if g.status in ('drawing', 'ended') and jsonb_array_length(winners) > 0 then
    -- A handful of random entrant names so the overlay can "spin" through them.
    select coalesce(jsonb_agg(username), '[]'::jsonb) into names
      from (select username from public.giveaway_entries where giveaway_id = g.id order by random() limit 30) s;
  end if;
  return jsonb_build_object(
    'id', g.id, 'status', g.status, 'prize', g.prize, 'prize_points', g.prize_points,
    'entry_cost', g.entry_cost, 'subs_only', g.subs_only, 'num_winners', g.num_winners,
    'claim_seconds', g.claim_seconds, 'ends_at', g.ends_at, 'created_at', g.created_at,
    'ended_at', g.ended_at, 'entries', n, 'winners', winners, 'names', names);
end;
$$;

-- Only the server (secret key) may call these.
revoke all on function public.giveaway_create(text, bigint, bigint, boolean, int, int, int) from public, anon, authenticated;
revoke all on function public.giveaway_join(bigint, text, boolean, boolean) from public, anon, authenticated;
revoke all on function public.giveaway_pay_prize(bigint) from public, anon, authenticated;
revoke all on function public.giveaway_maybe_finish(bigint) from public, anon, authenticated;
revoke all on function public.giveaway_draw_slots(bigint) from public, anon, authenticated;
revoke all on function public.giveaway_close(bigint) from public, anon, authenticated;
revoke all on function public.giveaway_draw(bigint) from public, anon, authenticated;
revoke all on function public.giveaway_reroll(bigint, bigint) from public, anon, authenticated;
revoke all on function public.giveaway_claim(bigint) from public, anon, authenticated;
revoke all on function public.giveaway_tick() from public, anon, authenticated;
revoke all on function public.giveaway_end(bigint) from public, anon, authenticated;
revoke all on function public.giveaway_cancel(bigint) from public, anon, authenticated;
revoke all on function public.giveaway_state(int) from public, anon, authenticated;
grant execute on function public.giveaway_create(text, bigint, bigint, boolean, int, int, int) to service_role;
grant execute on function public.giveaway_join(bigint, text, boolean, boolean) to service_role;
grant execute on function public.giveaway_pay_prize(bigint) to service_role;
grant execute on function public.giveaway_maybe_finish(bigint) to service_role;
grant execute on function public.giveaway_draw_slots(bigint) to service_role;
grant execute on function public.giveaway_close(bigint) to service_role;
grant execute on function public.giveaway_draw(bigint) to service_role;
grant execute on function public.giveaway_reroll(bigint, bigint) to service_role;
grant execute on function public.giveaway_claim(bigint) to service_role;
grant execute on function public.giveaway_tick() to service_role;
grant execute on function public.giveaway_end(bigint) to service_role;
grant execute on function public.giveaway_cancel(bigint) to service_role;
grant execute on function public.giveaway_state(int) to service_role;
