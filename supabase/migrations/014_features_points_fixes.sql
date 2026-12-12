-- 014 (tech-features audit): points correctness fixes for predictions, giveaways and games.
-- Run after 001-013: SQL Editor -> New query -> paste -> Run. Safe to run again (only CREATE OR REPLACE).
-- Changes NO existing rows: past lifetime points stay as they are; only new payouts/refunds use the fix.
--
-- 1. Lifetime points (ranks) no longer count a viewer's own stake coming back as "earned":
--    * prediction win: lifetime goes up by the profit only (payout - stake), not the whole payout;
--    * prediction refunds (cancelled, or nobody picked the winner) and giveaway entry refunds: the balance
--      comes back, lifetime points don't go up. Before this, betting/refunds inflated lifetime points and ranks.
--    Balances and the points ledger are exactly as before.
-- 2. !give and !duel can't target ignored accounts (garybot): before, "!give garybot 1000" sent the
--    points to the bot (which then showed up in !top). Now it answers "I haven't seen garybot in chat yet."

-- Pays p_amount back to a viewer like adjust_points(+p_amount), but the part of it that is their own
-- stake (p_stake) doesn't count toward lifetime points. Returns the new balance (null if no such viewer).
create or replace function public.points_return_stake(p_user_id bigint, p_amount bigint, p_stake bigint, p_reason text)
returns bigint
language plpgsql
set search_path = public
as $$
declare
  bal bigint;
begin
  bal := public.adjust_points(p_user_id, p_amount, p_reason, false);
  if bal is not null and coalesce(p_stake, 0) > 0 and coalesce(p_amount, 0) > 0 then
    update public.viewers
       set lifetime_points = lifetime_points - least(p_stake, p_amount)
     where kick_user_id = p_user_id;
  end if;
  return bal;
end;
$$;

-- Same as 005, but payouts/refunds go through points_return_stake().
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
      perform public.points_return_stake(r.kick_user_id, r.amount, r.amount, 'Prediction refund (nobody picked the winner)');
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
      perform public.points_return_stake(r.kick_user_id, r.payout, r.amount, 'Prediction win');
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

-- Same as 005, but refunds go through points_return_stake().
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
    perform public.points_return_stake(r.kick_user_id, r.amount, r.amount, 'Prediction refund (cancelled)');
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

-- Same as 006, but refunds go through points_return_stake().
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
    perform public.points_return_stake(e.kick_user_id, e.cost, e.cost, 'Giveaway cancelled: refund');
    cnt := cnt + 1;
    total := total + e.cost;
  end loop;
  return jsonb_build_object('ok', true, 'id', g.id, 'already', already, 'refunded', cnt, 'points', total,
                            'prize', g.prize);
end;
$$;

-- Same as 007, but ignored accounts (settings.ignored_usernames, e.g. the bot) are never found.
create or replace function public.games_find_viewer(p_name text)
returns public.viewers
language sql
stable
set search_path = public
as $$
  select * from public.viewers
   where lower(username) = lower(ltrim(trim(p_name), '@'))
     and not (lower(username) = any (coalesce((select ignored_usernames from public.settings where id = 1), '{}')))
   order by last_message_at desc nulls last
   limit 1;
$$;

revoke all on function public.points_return_stake(bigint, bigint, bigint, text) from public, anon, authenticated;
grant execute on function public.points_return_stake(bigint, bigint, bigint, text) to service_role;
-- CREATE OR REPLACE keeps the existing grants of the replaced functions; repeated here to be explicit.
revoke all on function public.resolve_prediction(bigint, int) from public, anon, authenticated;
revoke all on function public.cancel_prediction(bigint) from public, anon, authenticated;
revoke all on function public.giveaway_cancel(bigint) from public, anon, authenticated;
revoke all on function public.games_find_viewer(text) from public, anon, authenticated;
grant execute on function public.resolve_prediction(bigint, int) to service_role;
grant execute on function public.cancel_prediction(bigint) to service_role;
grant execute on function public.giveaway_cancel(bigint) to service_role;
grant execute on function public.games_find_viewer(text) to service_role;
