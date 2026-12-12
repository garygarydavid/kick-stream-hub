-- 015: custom chat commands (!addcom / !editcom / !delcom and the dashboard "Commands" tab).
-- Safe to re-run.
create table if not exists public.custom_commands (
  name text primary key check (name ~ '^[a-z0-9_]{1,30}$'),
  response text not null check (char_length(response) between 1 and 450),
  mod_only boolean not null default false,
  cooldown_seconds int not null default 5 check (cooldown_seconds between 0 and 3600),
  enabled boolean not null default true,
  uses bigint not null default 0,
  last_used_at timestamptz,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.custom_commands enable row level security;

-- Uses a command if it exists, is on, the caller may use it, and its cooldown has passed.
-- Returns {response, uses} or null. One statement, so two viewers can't both slip past the cooldown.
create or replace function public.custom_command_use(p_name text, p_is_mod boolean)
returns jsonb
language sql
set search_path = public
as $$
  update public.custom_commands
     set uses = uses + 1, last_used_at = now()
   where name = p_name
     and enabled
     and (not mod_only or p_is_mod)
     and (last_used_at is null or last_used_at <= now() - make_interval(secs => cooldown_seconds))
  returning jsonb_build_object('response', response, 'uses', uses);
$$;

revoke all on function public.custom_command_use(text, boolean) from public, anon, authenticated;
grant execute on function public.custom_command_use(text, boolean) to service_role;
