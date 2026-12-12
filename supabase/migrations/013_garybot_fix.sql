-- 013: the bot's Kick name arrives as "@garybot". The worker now drops the @ before
-- saving, so the 'garybot' ignore entry from 012 matches. This clears the bot's
-- points by its Kick user id and renames its row.
delete from public.points_daily where kick_user_id = 112190725;

update public.viewers
   set username = 'garybot', points = 0, lifetime_points = 0
 where kick_user_id = 112190725;
