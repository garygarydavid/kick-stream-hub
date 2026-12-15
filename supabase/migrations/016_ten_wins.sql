-- 016: channel points for winning a TEN match (POST /api/ten/win from the ten-arena Worker, see src/tenwin.ts).
-- Run after 001-015: SQL Editor -> New query -> paste -> Run. Safe to run again.
--
-- * settings.ten_win_points: points per TEN win (default 500; 0 = no points, the bot still congratulates).
-- * ten_wins: one row per TEN match (match_id from TEN), so a retried report never pays twice.
-- * ten_win_award(): dedupe + farming cap + payout in one atomic step. Points go through adjust_points()
--   (same as every other payout), so the ledger gets a "TEN win" row.

alter table public.settings add column if not exists ten_win_points int not null default 500
  check (ten_win_points >= 0 and ten_win_points <= 1000000);

create table if not exists public.ten_wins (
  match_id text primary key check (char_length(match_id) between 1 and 100),
  kick_user_id bigint not null,
  username text not null,
  points int not null default 0,
  awarded boolean not null default false,
  reason text,
  created_at timestamptz not null default now()
);
create index if not exists ten_wins_user_idx on public.ten_wins (kick_user_id, created_at desc);
alter table public.ten_wins enable row level security;

-- Returns {duplicate} | {duplicate:false, awarded, reason, points, balance, username}.
-- reason when not awarded: points_disabled | zero | blocked | ignored | capped.
create or replace function public.ten_win_award(
  p_match_id text,
  p_user_id bigint,
  p_username text,
  p_max_per_hour int default 20
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  s public.settings;
  v public.viewers;
  pts int;
  recent int;
  why text := null;
  bal bigint := null;
begin
  insert into public.ten_wins (match_id, kick_user_id, username)
  values (p_match_id, p_user_id, p_username)
  on conflict (match_id) do nothing;
  if not found then
    return jsonb_build_object('duplicate', true);
  end if;

  select * into s from public.settings where id = 1;
  pts := coalesce(s.ten_win_points, 500);

  -- Same key as chat points: the Kick user id. A winner who never chatted gets a viewer row now.
  insert into public.viewers (kick_user_id, username) values (p_user_id, p_username)
  on conflict (kick_user_id) do nothing;
  select * into v from public.viewers where kick_user_id = p_user_id for update;

  select count(*) into recent from public.ten_wins
   where kick_user_id = p_user_id and awarded and created_at > now() - interval '1 hour';

  if not s.points_enabled then why := 'points_disabled';
  elsif pts <= 0 then why := 'zero';
  elsif v.is_blocked then why := 'blocked';
  elsif lower(v.username) = any (s.ignored_usernames) or lower(p_username) = any (s.ignored_usernames) then why := 'ignored';
  elsif recent >= p_max_per_hour then why := 'capped';
  end if;

  if why is null then
    bal := public.adjust_points(p_user_id, pts, 'TEN win', false);
    update public.ten_wins set awarded = true, points = pts where match_id = p_match_id;
  else
    update public.ten_wins set reason = why where match_id = p_match_id;
  end if;

  return jsonb_build_object(
    'duplicate', false,
    'awarded', why is null,
    'reason', why,
    'points', case when why is null then pts else 0 end,
    'balance', bal,
    'username', v.username
  );
end;
$$;

revoke all on function public.ten_win_award(text, bigint, text, int) from public, anon, authenticated;
grant execute on function public.ten_win_award(text, bigint, text, int) to service_role;
