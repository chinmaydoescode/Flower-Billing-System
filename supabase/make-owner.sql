-- Run AFTER adding the two users in Supabase (Authentication > Users > Add user, tick auto-confirm):
--   admin@shop.local  (signs in as "admin")
--   boss@shop.local  (signs in as "boss", the BOSS)
-- Type each PIN there as the password. PINs are never written in the app's files.
insert into staff (user_id, name, role)
-- Put the real names here: the admin screen greets each person by this name.
select id, case email when 'boss@shop.local' then 'Boss' else 'Admin' end,
           case email when 'boss@shop.local' then 'boss' else 'admin' end
from auth.users where email in ('admin@shop.local', 'boss@shop.local')
on conflict (user_id) do update set role = excluded.role, name = excluded.name
returning name, role;
