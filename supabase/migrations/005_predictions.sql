-- Stage 3: Predictions (like Twitch channel-point predictions, using this hub's points).
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.
--
-- Lifecycle: open -> locked -> resolved | cancelled.
-- Payout (parimutuel): every winner gets their stake back plus a share of the losing pool in
-- proportion to their stake, rounded down. The few points left over from rounding go to the
-- biggest winning bettor (ties: whoever bet first). If nobody backed the winning outcome,
-- everyone gets their points back.

-- One row of prediction settings.
create table if not exists public.prediction_settings (
  id int primary key default 1 check (id = 1),
  min_bet bigint not null default 10 check (min_bet >= 1),
  max_bet bigint not null default 0 check (max_bet >= 0),   -- 0 = no maximum
  updated_at timestamptz not null default now()
);
insert into public.prediction_settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.predictions (
  id bigserial primary key,
  question text not null check (length(question) between 1 and 200),
  outcomes text[] not null check (cardinality(outcomes) between 2 and 6),
  -- open -> locked -> resolved | cancelled
  status text not null default 'open' check (status in ('open', 'locked', 'resolved', 'cancelled')),
  window_seconds int not null check (window_seconds between 10 and 3600),
  created_at timestamptz not null default now(),
  ends_at timestamptz not null,
  locked_at timestamptz,
  ended_at timestamptz,
  winning_outcome int,
  -- summary written when it ends: {total, winners, refunded_all, biggest:{username, profit}}
  result jsonb
);
create index if not exists predictions_created_idx on public.predictions (id desc);
-- Only one prediction can be open or locked at a time.
create unique index if not exists predictions_one_active_idx on public.predictions ((true))
  where status in ('open', 'locked');

create table if not exists public.prediction_bets (
  prediction_id bigint not null references public.predictions (id) on delete cascade,
  kick_user_id bigint not null,
  username text not null,
  outcome int not null check (outcome between 1 and 6),
  amount bigint not null check (amount > 0),
  payout bigint,                 -- set when resolved (0 for losers)
  refunded boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (prediction_id, kick_user_id)
);
create index if not exists prediction_bets_outcome_idx on public.prediction_bets (prediction_id, outcome);

alter table public.prediction_settings enable row level security;
alter table public.predictions enable row level security;
alter table public.prediction_bets enable row level security;

-- Starts a new prediction. Returns {ok:true, id} or {ok:false, error:'active'|'invalid'}.
create or replace function public.create_prediction(
  p_question text,
  p_outcomes text[],
  p_seconds int
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  new_id bigint;
  q text := btrim(coalesce(p_question, ''));
begin
  if q = '' or length(q) > 200
     or p_outcomes is null or cardinality(p_outcomes) not between 2 and 6
     or exists (select 1 from unnest(p_outcomes) o where btrim(coalesce(o, '')) = '' or length(o) > 60)
     or p_seconds is null or p_seconds not between 10 and 3600 then
    return jsonb_build_object('ok', false, 'error', 'invalid');
  end if;
  if exists (select 1 from public.predictions where status in ('open', 'locked')) then
    return jsonb_build_object('ok', false, 'error', 'active');
  end if;
  begin
    insert into public.predictions (question, outcomes, window_seconds, ends_at)
    values (q, (select array_agg(btrim(o) order by n) from unnest(p_outcomes) with ordinality as t(o, n)),
            p_seconds, now() + make_interval(secs => p_seconds))
    returning id into new_id;
  exception when unique_violation then
    -- someone else started one at the same moment
    return jsonb_build_object('ok', false, 'error', 'active');
  end;
  return jsonb_build_object('ok', true, 'id', new_id);
end;
$$;

-- A viewer bets on the open prediction. Points are taken right away.
-- p_kind: 'amount' (use p_amount), 'all' or 'half'.
-- Returns {ok:true, prediction_id, outcome, amount, stake, points}
--      or {ok:false, error:'none'|'closed'|'outcome'|'other_outcome'|'min'|'max'|'funds'|'blocked'|'amount', ...}
create or replace function public.place_prediction_bet(
  p_user_id bigint,
  p_username text,
  p_outcome int,
  p_kind text,
  p_amount bigint
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  p public.predictions;
  s public.prediction_settings;
  v public.viewers;
  b public.prediction_bets;
  have_bet boolean;
  existing bigint := 0;
  amt bigint;
  new_balance bigint;
begin
  -- FOR SHARE: many bets can run together, but lock/resolve/cancel wait for them (and vice versa).
  select * into p from public.predictions where status in ('open', 'locked') order by id desc limit 1 for share;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'none');
  end if;
  if p.status <> 'open' or now() >= p.ends_at then
    return jsonb_build_object('ok', false, 'error', 'closed', 'prediction_id', p.id);
  end if;
  if p_outcome is null or p_outcome < 1 or p_outcome > cardinality(p.outcomes) then
    return jsonb_build_object('ok', false, 'error', 'outcome', 'count', cardinality(p.outcomes));
  end if;
  select * into s from public.prediction_settings where id = 1;

  insert into public.viewers (kick_user_id, username) values (p_user_id, p_username)
  on conflict (kick_user_id) do nothing;
  -- Lock the viewer first: their bets are handled one at a time.
  select * into v from public.viewers where kick_user_id = p_user_id for update;
  if v.is_blocked then
    return jsonb_build_object('ok', false, 'error', 'blocked');
  end if;

  select * into b from public.prediction_bets where prediction_id = p.id and kick_user_id = p_user_id;
  have_bet := found;
  if have_bet then
    existing := b.amount;
    if b.outcome <> p_outcome then
      return jsonb_build_object('ok', false, 'error', 'other_outcome', 'outcome', b.outcome,
        'title', p.outcomes[b.outcome], 'stake', b.amount);
    end if;
  end if;

  if p_kind = 'all' then
    amt := v.points;
  elsif p_kind = 'half' then
    amt := v.points / 2;
  elsif p_kind = 'amount' then
    amt := p_amount;
  else
    return jsonb_build_object('ok', false, 'error', 'amount');
  end if;
  -- all/half are trimmed to the max bet instead of refused.
  if s.max_bet > 0 and p_kind in ('all', 'half') and existing + amt > s.max_bet then
    amt := s.max_bet - existing;
  end if;

  if amt is null or amt <= 0 then
    if s.max_bet > 0 and existing >= s.max_bet then
      return jsonb_build_object('ok', false, 'error', 'max', 'max', s.max_bet, 'stake', existing);
    end if;
    if p_kind in ('all', 'half') then
      return jsonb_build_object('ok', false, 'error', 'funds', 'points', v.points, 'min', s.min_bet);
    end if;
    return jsonb_build_object('ok', false, 'error', 'amount');
  end if;
  if existing + amt < s.min_bet then
    return jsonb_build_object('ok', false, 'error', 'min', 'min', s.min_bet, 'points', v.points);
  end if;
  if s.max_bet > 0 and existing + amt > s.max_bet then
    return jsonb_build_object('ok', false, 'error', 'max', 'max', s.max_bet, 'stake', existing);
  end if;
  if v.points < amt then
    return jsonb_build_object('ok', false, 'error', 'funds', 'points', v.points, 'min', s.min_bet);
  end if;

  new_balance := public.adjust_points(p_user_id, -amt, 'Prediction bet', true);
  if new_balance is null then
    return jsonb_build_object('ok', false, 'error', 'funds', 'points', v.points, 'min', s.min_bet);
  end if;

  insert into public.prediction_bets (prediction_id, kick_user_id, username, outcome, amount)
  values (p.id, p_user_id, p_username, p_outcome, amt)
  on conflict (prediction_id, kick_user_id) do update
    set amount = public.prediction_bets.amount + excluded.amount,
        username = excluded.username,
        updated_at = now();

  return jsonb_build_object('ok', true, 'prediction_id', p.id, 'outcome', p_outcome,
    'title', p.outcomes[p_outcome], 'amount', amt, 'stake', existing + amt, 'points', new_balance);
end;
$$;

-- Locks the open prediction (no more bets). p_only_expired = true: only if its time ran out (used by the timer).
-- Returns the locked prediction id, or null if nothing was locked (so only one caller announces it).
create or replace function public.lock_prediction(p_only_expired boolean default false)
returns bigint
language plpgsql
set search_path = public
as $$
declare
  locked_id bigint;
begin
  update public.predictions
    set status = 'locked', locked_at = now()
    where status = 'open' and (not p_only_expired or ends_at <= now())
    returning id into locked_id;
  return locked_id;
end;
$$;

-- Picks the winning outcome and pays everyone, in one step. Can never pay twice:
-- a second call sees status 'resolved' and returns {ok:false, error:'not_active'}.
-- Returns {ok:true, id, winning_outcome, total, winners, refunded_all, biggest:{username, profit}}.
create or replace function public.resolve_prediction(p_id bigint, p_outcome int)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  p public.predictions;
  total bigint;
  win_pool bigint;
  lose_pool bigint;
  paid_out bigint := 0;
  leftover bigint;
  lucky bigint;
  r record;
  pay bigint;
  winners int := 0;
  biggest jsonb := null;
  summary jsonb;
begin
  select * into p from public.predictions where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if p.status not in ('open', 'locked') then
    return jsonb_build_object('ok', false, 'error', 'not_active', 'status', p.status);
  end if;
  if p_outcome is null or p_outcome < 1 or p_outcome > cardinality(p.outcomes) then
    return jsonb_build_object('ok', false, 'error', 'outcome');
  end if;

  select coalesce(sum(amount), 0), coalesce(sum(amount) filter (where outcome = p_outcome), 0)
    into total, win_pool
    from public.prediction_bets where prediction_id = p_id;
  lose_pool := total - win_pool;

  if win_pool = 0 then
    -- Nobody backed the winner (or nobody bet at all): everyone gets their points back.
    for r in select * from public.prediction_bets where prediction_id = p_id order by kick_user_id loop
      perform public.adjust_points(r.kick_user_id, r.amount, 'Prediction refund (nobody picked the winner)', false);
      update public.prediction_bets set refunded = true, payout = r.amount
        where prediction_id = p_id and kick_user_id = r.kick_user_id;
    end loop;
    summary := jsonb_build_object('total', total, 'winners', 0, 'refunded_all', true, 'biggest', null);
  else
    -- The biggest winning bettor (first to bet wins ties) gets the rounding leftovers.
    select kick_user_id into lucky from public.prediction_bets
      where prediction_id = p_id and outcome = p_outcome
      order by amount desc, created_at, kick_user_id limit 1;
    -- Shares of the losing pool, rounded down.
    update public.prediction_bets
      set payout = case when outcome = p_outcome
                        then amount + floor(amount::numeric * lose_pool / win_pool)::bigint
                        else 0 end
      where prediction_id = p_id;
    select coalesce(sum(payout), 0) into paid_out from public.prediction_bets where prediction_id = p_id;
    leftover := total - paid_out;
    if leftover > 0 then
      update public.prediction_bets set payout = payout + leftover
        where prediction_id = p_id and kick_user_id = lucky;
    end if;
    for r in select * from public.prediction_bets
             where prediction_id = p_id and outcome = p_outcome order by kick_user_id loop
      perform public.adjust_points(r.kick_user_id, r.payout, 'Prediction win', false);
      winners := winners + 1;
    end loop;
    select jsonb_build_object('username', username, 'profit', payout - amount, 'payout', payout)
      into biggest
      from public.prediction_bets where prediction_id = p_id and outcome = p_outcome
      order by payout - amount desc, created_at limit 1;
    summary := jsonb_build_object('total', total, 'winners', winners, 'refunded_all', false, 'biggest', biggest);
  end if;

  update public.predictions
    set status = 'resolved', winning_outcome = p_outcome, ended_at = now(),
        locked_at = coalesce(locked_at, now()), result = summary
    where id = p_id;
  return summary || jsonb_build_object('ok', true, 'id', p_id, 'winning_outcome', p_outcome);
end;
$$;

-- Cancels the prediction and gives everyone their points back. Safe to call twice
-- (the second call returns {ok:false, error:'not_active'} and refunds nothing).
create or replace function public.cancel_prediction(p_id bigint)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  p public.predictions;
  r record;
  n int := 0;
  total bigint := 0;
begin
  select * into p from public.predictions where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if p.status not in ('open', 'locked') then
    return jsonb_build_object('ok', false, 'error', 'not_active', 'status', p.status);
  end if;
  for r in select * from public.prediction_bets
           where prediction_id = p_id and not refunded order by kick_user_id loop
    perform public.adjust_points(r.kick_user_id, r.amount, 'Prediction refund (cancelled)', false);
    update public.prediction_bets set refunded = true, payout = r.amount
      where prediction_id = p_id and kick_user_id = r.kick_user_id;
    n := n + 1;
    total := total + r.amount;
  end loop;
  update public.predictions
    set status = 'cancelled', ended_at = now(), locked_at = coalesce(locked_at, now()),
        result = jsonb_build_object('total', total, 'winners', 0, 'refunded_all', true, 'refunded', n, 'biggest', null)
    where id = p_id;
  return jsonb_build_object('ok', true, 'id', p_id, 'refunded', n, 'total', total);
end;
$$;

-- Everything the overlay and dashboard need about one prediction (null if it doesn't exist).
create or replace function public.prediction_state(p_id bigint)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  p public.predictions;
  outs jsonb;
  top jsonb;
  total bigint;
  bettors int;
begin
  select * into p from public.predictions where id = p_id;
  if not found then
    return null;
  end if;
  select coalesce(sum(amount), 0), count(*) into total, bettors
    from public.prediction_bets where prediction_id = p_id;
  select coalesce(jsonb_agg(jsonb_build_object(
           'n', o.n, 'title', o.title, 'total', coalesce(b.total, 0), 'bettors', coalesce(b.cnt, 0))
           order by o.n), '[]'::jsonb)
    into outs
    from unnest(p.outcomes) with ordinality as o(title, n)
    left join (select outcome, sum(amount) as total, count(*) as cnt
               from public.prediction_bets where prediction_id = p_id group by outcome) b
      on b.outcome = o.n;
  top := '[]'::jsonb;
  if p.status = 'resolved' and not coalesce((p.result ->> 'refunded_all')::boolean, false) then
    select coalesce(jsonb_agg(jsonb_build_object('username', username, 'payout', payout, 'profit', payout - amount)
             order by payout - amount desc, created_at), '[]'::jsonb)
      into top
      from (select * from public.prediction_bets
            where prediction_id = p_id and outcome = p.winning_outcome
            order by payout - amount desc, created_at limit 3) w;
  end if;
  return jsonb_build_object(
    'id', p.id, 'question', p.question, 'status', p.status,
    'created_at', p.created_at, 'ends_at', p.ends_at, 'locked_at', p.locked_at, 'ended_at', p.ended_at,
    'window_seconds', p.window_seconds, 'winning_outcome', p.winning_outcome, 'result', p.result,
    'total', total, 'bettors', bettors, 'outcomes', outs, 'top', top);
end;
$$;

-- Only the server (secret key) may call these.
revoke all on function public.create_prediction(text, text[], int) from public, anon, authenticated;
revoke all on function public.place_prediction_bet(bigint, text, int, text, bigint) from public, anon, authenticated;
revoke all on function public.lock_prediction(boolean) from public, anon, authenticated;
revoke all on function public.resolve_prediction(bigint, int) from public, anon, authenticated;
revoke all on function public.cancel_prediction(bigint) from public, anon, authenticated;
revoke all on function public.prediction_state(bigint) from public, anon, authenticated;
grant execute on function public.create_prediction(text, text[], int) to service_role;
grant execute on function public.place_prediction_bet(bigint, text, int, text, bigint) to service_role;
grant execute on function public.lock_prediction(boolean) to service_role;
grant execute on function public.resolve_prediction(bigint, int) to service_role;
grant execute on function public.cancel_prediction(bigint) to service_role;
grant execute on function public.prediction_state(bigint) to service_role;
