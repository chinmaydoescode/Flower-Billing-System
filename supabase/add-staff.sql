-- After adding the person in Authentication > Users (name@shop.local, PIN as password),
-- change the two words marked CHANGE and run this. Role: 'admin' or 'boss'.
insert into staff (user_id, name, role)
select id, 'CHANGE-NAME', 'admin' from auth.users where email = 'CHANGE@shop.local'
on conflict (user_id) do update set name = excluded.name, role = excluded.role
returning name, role;
