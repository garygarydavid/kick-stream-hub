-- 012: the bot's own chat messages should never earn points or trigger commands.
-- Adds garybot to the ignored list and clears the points it picked up.
update public.settings
   set ignored_usernames = array_append(ignored_usernames, 'garybot')
 where id = 1 and not ('garybot' = any (ignored_usernames));

delete from public.points_daily
 where kick_user_id in (select kick_user_id from public.viewers where lower(username) = 'garybot');

update public.viewers
   set points = 0, lifetime_points = 0
 where lower(username) = 'garybot';
