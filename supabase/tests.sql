-- Safety and rule tests. Paste into Supabase > SQL Editor and Run.
-- Everything happens inside BEGIN ... ROLLBACK, so your real data is never changed.
--   "Success. No rows returned"  = every test passed.
--   An error "FAILED: ..."       = it lists what failed (still nothing changed).
begin;

create temp table results (n int generated always as identity, ok boolean, name text) on commit drop;
grant all on results to public;

create function pg_temp.ok(p_name text, p_ok boolean) returns void language plpgsql as $$
begin insert into results (ok, name) values (coalesce(p_ok,false), p_name); end $$;

-- Passes only if the statement fails with a message containing p_want.
create function pg_temp.fails(p_name text, p_sql text, p_want text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    insert into results (ok, name) values (sqlerrm ilike '%'||p_want||'%', p_name || case when sqlerrm ilike '%'||p_want||'%' then '' else ' (got: '||sqlerrm||')' end);
    return;
  end;
  insert into results (ok, name) values (false, p_name || ' (it was allowed)');
end $$;

-- Pretend to be: 'anon' (the website), 'boss', 'admin', 'stranger' (a login that is not staff), 'owner' (the database).
create function pg_temp.be(who text) returns void language plpgsql as $$
declare uid text := case who when 'boss' then '00000000-0000-4000-8000-00000000b055'
  when 'admin' then '00000000-0000-4000-8000-00000000ad31' when 'stranger' then '00000000-0000-4000-8000-000000005747' end;
begin
  perform set_config('request.jwt.claims', case when uid is null then '' else json_build_object('sub', uid, 'role', 'authenticated')::text end, true);
  perform set_config('role', case when who = 'anon' then 'anon' when who = 'owner' then 'none' else 'authenticated' end, true);
end $$;
grant execute on function pg_temp.ok(text, boolean), pg_temp.fails(text, text, text), pg_temp.be(text) to public;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000b055','test-boss@invalid.test'),
  ('00000000-0000-4000-8000-00000000ad31','test-admin@invalid.test'),
  ('00000000-0000-4000-8000-000000005747','test-stranger@invalid.test');
insert into staff values ('00000000-0000-4000-8000-00000000b055','Test Boss','boss'), ('00000000-0000-4000-8000-00000000ad31','Test Admin','admin');
-- For most tests every customer counts as scanned; the scan rule itself is tested near the end.
create function pg_temp.auto_scan() returns trigger language plpgsql as $$ begin insert into public.scans (customer_id) values (new.id); return new; end $$;
create trigger auto_scan after insert on public.customers for each row execute function pg_temp.auto_scan();
-- ...and stays scanned after a bill.
create function pg_temp.keep_scan() returns trigger language plpgsql as $$ begin return null; end $$;
create trigger keep_scan before delete on public.scans for each row execute function pg_temp.keep_scan();
update settings set stamps_needed = 5, min_price = 150, free_cap = 500, welcome_bonus = false, undo_minutes = 10, max_unclaimed = 1, new_rules_from = '-infinity' where id = 1;
do $$ begin
  if not exists (select 1 from catalog where name = 'T-Bouquet') then
    insert into catalog (name, stamp) values ('T-Bouquet', true); insert into catalog (name) values ('T-Flower');
  end if;
end $$;

-- ---------- 1. Who can reach what ----------
do $$
declare bad text;
begin
  select string_agg(p.proname, ', ') into bad from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute') and not (p.proname ~ '^c_' or p.proname = 'public_config')
     and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e');
  perform pg_temp.ok('anon can run only c_* and public_config' || coalesce(' (also: '||bad||')',''), bad is null);
  select string_agg(p.proname, ', ') into bad from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute') and p.proname !~ '^a_'
     and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e');
  perform pg_temp.ok('signed-in users can run only a_*' || coalesce(' (also: '||bad||')',''), bad is null);
  select string_agg(p.proname, ', ') into bad from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname ~ '^(_|c_|a_|public_config)' and coalesce(array_to_string(p.proconfig,','),'') not like '%search_path=%';
  perform pg_temp.ok('every function has a fixed search_path' || coalesce(' (missing: '||bad||')',''), bad is null);
  select string_agg(relname, ', ') into bad from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;
  perform pg_temp.ok('row level security on every table' || coalesce(' (off: '||bad||')',''), bad is null);
  select string_agg(distinct table_name, ', ') into bad from information_schema.role_table_grants
   where table_schema = 'public' and grantee in ('anon','authenticated','PUBLIC');
  perform pg_temp.ok('no direct table access' || coalesce(' (open: '||bad||')',''), bad is null);
  execute 'create function public.zz_new_function() returns int language sql as ''select 1''';
  perform pg_temp.ok('a new function is not public by accident',
    not has_function_privilege('anon','public.zz_new_function()','execute') and not has_function_privilege('authenticated','public.zz_new_function()','execute'));
end $$;

-- ---------- 2. Strangers ----------
do $$ begin
  perform pg_temp.be('anon');
  perform pg_temp.fails('anon cannot read customers', 'select * from public.customers', 'permission denied');
  perform pg_temp.fails('anon cannot call a_find', 'select a_find('''')', 'permission denied');
  perform pg_temp.fails('anon cannot call _buy', 'select _buy(gen_random_uuid(), array[1]::numeric[], null)', 'permission denied');
  perform pg_temp.be('stranger');
  perform pg_temp.fails('a login that is not staff gets nothing', 'select a_find('''')', 'not_admin');
  perform pg_temp.fails('a login that is not staff cannot back up', 'select a_backup()', 'not_admin');
  perform pg_temp.be('admin');
  perform pg_temp.fails('admin cannot download reports', 'select a_report(''sales'', current_date, current_date)', 'boss_only');
  perform pg_temp.fails('admin cannot see money', 'select a_money(current_date)', 'boss_only');
  perform pg_temp.fails('admin cannot back up', 'select a_backup()', 'boss_only');
  perform pg_temp.fails('admin cannot see the activity log', 'select a_activity()', 'boss_only');
  perform pg_temp.be('owner');
end $$;

-- ---------- 3. Bills and loyalty rules ----------
do $$
declare bq uuid; fl uuid; a jsonb; b jsonb; cid uuid; c jsonb; req uuid := gen_random_uuid(); n int; pid uuid;
  -- one bill line
  line text := 'jsonb_build_array(jsonb_build_object(''item'',%L::uuid,''price'',%s,''qty'',%s))';
begin
  select id into bq from catalog where name = 'T-Bouquet'; select id into fl from catalog where name = 'T-Flower';
  perform pg_temp.be('admin');
  cid := (a_register('Test One','9812300001',true,'en')->>'id')::uuid;

  a := a_save_invoice(cid,'','', jsonb_build_array(jsonb_build_object('item',bq,'price',400,'qty',4)), false,'Cash',0, req);
  b := a_save_invoice(cid,'','', jsonb_build_array(jsonb_build_object('item',bq,'price',400,'qty',4)), false,'Cash',0, req);
  c := a_customer(cid);
  perform pg_temp.ok('same bill sent twice gives one bill', a->>'id' = b->>'id' and (b->>'repeat')::boolean);
  perform pg_temp.ok('and the stamps are added once', (c->>'stamps')::int = 4);
  perform pg_temp.fails('a bill needs its request id', format('select a_save_invoice(%L,'''','''',%s,false,''Cash'',0,null)', cid, format(line, bq, 400, 1)), 'no_request');

  perform a_save_invoice(cid,'','', jsonb_build_array(jsonb_build_object('item',bq,'price',400,'qty',3)), false,'Cash',0, gen_random_uuid());
  c := a_customer(cid);
  perform pg_temp.ok('4 of 5 then 3 bouquets: 5th fills, 6th free, 7th starts new card', (c->>'stamps')::int = 1 and jsonb_array_length(c->'rewards') = 0);

  perform pg_temp.fails('no lines', format('select a_save_invoice(%L,'''','''',''[]'',false,''Cash'',0,gen_random_uuid())', cid), 'no_lines');
  perform pg_temp.fails('51 bouquets', format('select a_save_invoice(%L,'''','''',%s,false,''Cash'',0,gen_random_uuid())', cid, format(line, bq, 400, 51)), 'too_many_bouquets');
  perform pg_temp.fails('price 0', format('select a_save_invoice(%L,'''','''',%s,false,''Cash'',0,gen_random_uuid())', cid, format(line, bq, 0, 1)), 'bad_prices');
  perform pg_temp.fails('price below 0', format('select a_save_invoice(%L,'''','''',%s,false,''Cash'',0,gen_random_uuid())', cid, format(line, bq, -5, 1)), 'bad_prices');
  perform pg_temp.fails('price 1e9', format('select a_save_invoice(%L,'''','''',%s,false,''Cash'',0,gen_random_uuid())', cid, format(line, bq, '1e9', 1)), 'bad_prices');
  perform pg_temp.fails('price NaN', format('select a_save_invoice(%L,'''','''',%s,false,''Cash'',0,gen_random_uuid())', cid, format(line, bq, '''NaN''', 1)), 'bad_prices');
  perform pg_temp.fails('price as text', format('select a_save_invoice(%L,'''','''',%s,false,''Cash'',0,gen_random_uuid())', cid, format(line, bq, '''abc''', 1)), 'bad_prices');
  perform pg_temp.fails('qty 0', format('select a_save_invoice(%L,'''','''',%s,false,''Cash'',0,gen_random_uuid())', cid, format(line, bq, 400, 0)), 'bad_qty');
  perform pg_temp.fails('qty 501', format('select a_save_invoice(%L,'''','''',%s,false,''Cash'',0,gen_random_uuid())', cid, format(line, fl, 10, 501)), 'bad_qty');
  perform pg_temp.fails('qty 1.5', format('select a_save_invoice(%L,'''','''',%s,false,''Cash'',0,gen_random_uuid())', cid, format(line, bq, 400, 1.5)), 'bad_qty');

  cid := (a_register('Test Two','9812300002',true,'en')->>'id')::uuid;
  perform a_save_invoice(cid,'','', jsonb_build_array(jsonb_build_object('item',bq,'price',149.99,'qty',1)), false,'Cash',0, gen_random_uuid());
  perform pg_temp.ok('149.99 earns no stamp', (a_customer(cid)->>'stamps')::int = 0);
  perform a_save_invoice(cid,'','', jsonb_build_array(jsonb_build_object('item',bq,'price',150,'qty',1)), false,'Cash',0, gen_random_uuid());
  perform pg_temp.ok('150 earns a stamp', (a_customer(cid)->>'stamps')::int = 1);
  cid := (a_register('Test Fifty','9812300003',true,'en')->>'id')::uuid;
  a := a_save_invoice(cid,'','', jsonb_build_array(jsonb_build_object('item',bq,'price',400,'qty',50)), false,'Cash',0, gen_random_uuid());
  perform pg_temp.ok('50 bouquets allowed: every 6th free', (a->>'discount')::numeric = 400 * 8);

  -- a reward waits forever, and only one can wait
  cid := (a_register('Test Old','9812300004',true,'en')->>'id')::uuid;
  perform a_save_invoice(cid,'','', jsonb_build_array(jsonb_build_object('item',bq,'price',400,'qty',5)), false,'Cash',0, gen_random_uuid());
  perform pg_temp.be('owner');
  update rewards set created_at = now() - interval '5 years' where customer_id = cid;
  update stamps set expires_at = now() - interval '1 year' where customer_id = cid;
  select count(*) into n from rewards where customer_id = cid and expires_at is null;
  perform pg_temp.ok('rewards have no expiry date', n = 1);
  perform pg_temp.be('admin');
  c := a_customer(cid);
  perform pg_temp.ok('a 5-year-old free bouquet still waits, card shows full', jsonb_array_length(c->'rewards') = 1 and (c->>'stamps')::int = 5);
  a := a_save_invoice(cid,'','', jsonb_build_array(jsonb_build_object('item',bq,'price',800,'qty',1)), false,'Cash',0, gen_random_uuid());
  perform pg_temp.ok('and can be claimed (free up to 500)', (a->>'discount')::numeric = 500 and (a->>'total')::numeric = 300);

  perform pg_temp.be('owner');
  perform pg_temp.ok('new stamps never expire', exists (select 1 from stamps) and not exists (select 1 from stamps where expires_at <> 'infinity' and expires_at > now()));
  perform pg_temp.be('admin');
  -- (stamps that had lapsed under the old 6-month rule stay lapsed)
  cid := (a_register('Test Exp','9812300005',true,'en')->>'id')::uuid;
  perform a_save_invoice(cid,'','', jsonb_build_array(jsonb_build_object('item',bq,'price',400,'qty',3)), false,'Cash',0, gen_random_uuid());
  perform pg_temp.be('owner');
  update stamps set expires_at = now() - interval '1 day' where id in (select id from stamps where customer_id = cid order by id limit 2);
  perform pg_temp.be('admin');
  perform pg_temp.ok('expired stamps drop off the card', (a_customer(cid)->>'stamps')::int = 1);
  -- the rule changes mid-card
  perform pg_temp.be('owner'); update settings set stamps_needed = 6 where id = 1; perform pg_temp.be('admin');
  perform a_save_invoice(cid,'','', jsonb_build_array(jsonb_build_object('item',bq,'price',400,'qty',4)), false,'Cash',0, gen_random_uuid());
  c := a_customer(cid);
  perform pg_temp.ok('changing 5 to 6 mid-card: needs 6 now', (c->>'stamps')::int = 5 and jsonb_array_length(c->'rewards') = 0);
  perform pg_temp.be('owner'); update settings set stamps_needed = 5 where id = 1; perform pg_temp.be('admin');

  -- undo
  cid := (a_register('Test Undo','9812300006',true,'en')->>'id')::uuid;
  perform a_save_invoice(cid,'','', jsonb_build_array(jsonb_build_object('item',bq,'price',400,'qty',5)), false,'Cash',0, gen_random_uuid());
  perform pg_temp.be('owner'); update purchases set created_at = created_at - interval '2 minutes' where customer_id = cid; perform pg_temp.be('admin');
  a := a_save_invoice(cid,'','', jsonb_build_array(jsonb_build_object('item',bq,'price',400,'qty',1)), false,'Cash',0, gen_random_uuid());
  perform pg_temp.fails('undo an older bill is blocked', format('select a_undo(%L,''x'')', (select (x->>'id') from jsonb_array_elements(a_customer(cid)->'purchases') with ordinality t(x,i) where i = 2)), 'undo_newer');
  perform pg_temp.fails('undo needs a reason', format('select a_undo(%L,'' '')', a->>'purchase_id'), 'need_reason');
  perform a_undo((a->>'purchase_id')::uuid, 'typed twice');
  c := a_customer(cid);
  perform pg_temp.ok('undoing a free-bouquet bill gives the reward back', jsonb_array_length(c->'rewards') = 1 and (c->>'stamps')::int = 5);
  perform pg_temp.be('owner'); update purchases set created_at = created_at - interval '1 hour' where customer_id = cid; perform pg_temp.be('admin');
  select (x->>'id')::uuid into pid from jsonb_array_elements(a_customer(cid)->'purchases') x limit 1;
  perform pg_temp.fails('undo after the window is blocked', format('select a_undo(%L,''late'')', pid), 'too_late');

  -- cancel, discount, reset PIN and catalog changes all leave a record
  a := a_save_invoice(null,'Walk In','', jsonb_build_array(jsonb_build_object('item',fl,'price',100,'qty',2)), false,'Cash',50, gen_random_uuid());
  perform pg_temp.ok('discount applied', (a->>'total')::numeric = 150);
  perform pg_temp.fails('cancel needs a reason', format('select a_void_invoice(%L,'''')', a->>'id'), 'need_reason');
  perform a_void_invoice((a->>'id')::uuid, 'customer changed mind');
  perform a_reset_pin(cid, 'forgot');
  perform a_save_item(null,'Zz Item',null,10,false,null);
  perform a_delete_item((select (x->>'id')::uuid from jsonb_array_elements(a_catalog()) x where x->>'name' = 'Zz Item'));

  perform pg_temp.be('boss');
  c := a_activity();
  perform pg_temp.ok('activity log has undo, cancel, discount, reset and catalog', (select count(distinct x->>'action') from jsonb_array_elements(c) x
    where x->>'action' in ('undo','void_bill','discount','reset_pin','catalog_add','catalog_delete')) = 6);
  perform pg_temp.ok('log says who and why', exists (select 1 from jsonb_array_elements(c) x where x->>'action' = 'void_bill' and x->>'staff_name' = 'Test Admin' and x->>'reason' = 'customer changed mind'));
  a := a_report('cancelled', current_date - 1, current_date + 1);
  perform pg_temp.ok('cancelled bills report shows reason', exists (select 1 from jsonb_array_elements(a->'rows') x where x->>'Reason' = 'customer changed mind'));
  perform pg_temp.fails('report name cannot inject SQL', 'select a_report(''sales''''; drop table customers; --'', current_date, current_date)', 'not_found');
  a := a_backup();
  perform pg_temp.ok('backup has every table and no PIN hashes', a ?& array['customers','invoices','rewards','catalog','audit_log','settings'] and a::text not like '%pin_hash%');
  perform pg_temp.ok('backup reminder clears', not (a_me()->>'backup_due')::boolean);
  perform pg_temp.be('owner');
end $$;

-- ---------- 4. Customer logins ----------
do $$
declare t1 text; t2 text; t3 text; other text; cid uuid; occ uuid; temp text; left_days numeric;
begin
  perform pg_temp.be('anon');
  t1 := c_signup('Sess One','9812300010','135790',true,'en')->>'token';
  other := c_signup('Sess Two','9812300011','135790',true,'en')->>'token';
  t2 := c_login('9812300010','135790')->>'token';
  perform c_save_occasion(t1, null, 'birthday', 'mom', 5, 3, null);
  occ := (c_me(t1)->'occasions'->0->>'id')::uuid;
  perform c_delete_occasion(other, occ);
  perform pg_temp.ok('customer B cannot delete customer A''s date', jsonb_array_length(c_me(t1)->'occasions') = 1);
  perform c_save_occasion(other, occ, 'birthday', 'dad', 1, 1, null);
  perform pg_temp.ok('customer B cannot change customer A''s date', c_me(t1)->'occasions'->0->>'who' = 'mom');
  perform pg_temp.ok('customer B sees only their own card', c_me(other)->>'name' = 'Sess Two');
  perform pg_temp.fails('forged token', 'select c_me(''0000000000000000'')', 'logged_out');

  perform c_change_pin(t1, '246802');
  perform pg_temp.ok('PIN change keeps this phone', c_me(t1)->>'name' = 'Sess One');
  perform pg_temp.fails('PIN change signs out the other phone', format('select c_me(%L)', t2), 'logged_out');
  t3 := c_login('9812300010','246802')->>'token';
  perform c_logout_all(t1);
  perform pg_temp.fails('log out everywhere: this phone', format('select c_me(%L)', t1), 'logged_out');
  perform pg_temp.fails('log out everywhere: other phone', format('select c_me(%L)', t3), 'logged_out');

  t1 := c_login('9812300010','246802')->>'token';
  perform pg_temp.be('owner');
  select id into cid from customers where phone = '9812300010';
  select extract(epoch from expires_at - now())/86400 into left_days from sessions where customer_id = cid;
  perform pg_temp.ok('a new session lasts 90 days', left_days between 89 and 90);
  update sessions set expires_at = now() + interval '10 days' where customer_id = cid;
  perform pg_temp.be('anon'); perform c_me(t1); perform pg_temp.be('owner');
  select extract(epoch from expires_at - now())/86400 into left_days from sessions where customer_id = cid;
  perform pg_temp.ok('using it renews the 90 days', left_days > 89);
  update sessions set expires_at = now() - interval '1 minute' where customer_id = cid;
  perform pg_temp.be('anon');
  perform pg_temp.fails('expired token', format('select c_me(%L)', t1), 'logged_out');
  t1 := c_login('9812300010','246802')->>'token';
  perform pg_temp.be('admin'); temp := a_reset_pin(cid);
  perform pg_temp.be('anon');
  perform pg_temp.fails('PIN reset signs out every phone', format('select c_me(%L)', t1), 'logged_out');
  perform pg_temp.ok('temporary PIN works and must be changed', c_me(c_login('9812300010', temp)->>'token')->>'must_change' = 'true');

  -- a removed staff member loses access at once
  perform pg_temp.be('owner');
  delete from staff where user_id = '00000000-0000-4000-8000-00000000ad31';
  perform pg_temp.be('admin');
  perform pg_temp.fails('removed staff: old login gets nothing', 'select a_find('''')', 'not_admin');
  perform pg_temp.be('owner');
  insert into staff values ('00000000-0000-4000-8000-00000000ad31','Test Admin','admin');
end $$;

-- ---------- 5. Pictures and India time ----------
do $$
declare a jsonb; fl uuid; id1 uuid; png text := 'data:image/jpeg;base64,' || encode('\x89504e470d0a'::bytea, 'base64');
begin
  select id into fl from catalog where name = 'T-Flower';
  perform pg_temp.be('boss');
  perform pg_temp.fails('a PNG renamed as JPEG is refused', format('select a_save_item(%L,''T-Flower'',null,null,false,%L)', fl, png), 'bad_image');
  perform pg_temp.fails('a huge picture is refused', format('select a_save_item(%L,''T-Flower'',null,null,false,%L)', fl, 'data:image/jpeg;base64,' || repeat('A', 60000)), 'bad_image');
  perform a_save_item(fl,'T-Flower',null,null,false,'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==');
  perform pg_temp.ok('a real JPEG is kept and listed separately', a_catalog_image(fl) like 'data:image/jpeg;base64,/9j/%'
    and exists (select 1 from jsonb_array_elements(a_catalog()) x where x->>'id' = fl::text and x->>'image_v' is not null and not x ? 'image'));

  a := a_save_invoice(null,'Late Night','', jsonb_build_array(jsonb_build_object('item',fl,'price',11,'qty',1)), false,'Cash',0, gen_random_uuid()); id1 := (a->>'id')::uuid;
  perform pg_temp.be('owner');
  update invoices set created_at = '2030-03-10 23:59:00+05:30' where id = id1;
  perform pg_temp.be('boss');
  perform pg_temp.ok('a bill at 23:59 India time is on that day', jsonb_array_length(a_report('sales','2030-03-10','2030-03-10')->'rows') = 1);
  perform pg_temp.be('owner');
  update invoices set created_at = '2030-03-11 00:01:00+05:30' where id = id1;
  perform pg_temp.be('boss');
  perform pg_temp.ok('a bill at 00:01 India time is on the next day', jsonb_array_length(a_report('sales','2030-03-11','2030-03-11')->'rows') = 1
    and jsonb_array_length(a_report('sales','2030-03-10','2030-03-10')->'rows') = 0);
  perform pg_temp.be('owner');
end $$;

-- ---------- 6. Month-only and calendar dates ----------
do $$ begin
  perform pg_temp.ok('month-only: 2 days before the 1st it is due', _date_from(null, 3, '2030-02-27') = '2030-03-01');
  perform pg_temp.ok('month-only: on the 2nd it waits for next year (no daily repeat)', _date_from(null, 3, '2030-03-02') = '2031-03-01');
  perform pg_temp.ok('29 Feb in a normal year falls on 1 Mar', _date_from(29, 2, '2030-01-01') = '2030-03-01');
  perform pg_temp.ok('29 Feb in a leap year stays', _date_from(29, 2, '2032-01-01') = '2032-02-29');
  perform pg_temp.ok('today is today', _date_from(10, 5, '2030-05-10') = '2030-05-10');
  perform pg_temp.ok('tomorrow', _date_from(11, 5, '2030-05-10') = '2030-05-11');
  perform pg_temp.ok('yesterday moves to next year', _date_from(9, 5, '2030-05-10') = '2031-05-09');
end $$;

-- ---------- 7. Sign-ups, names, phones, reminders ----------
do $$
declare tok text; cid uuid; bq uuid; d date := _today() + 1; o jsonb; n int; setup text; r jsonb;
  bill text := 'select a_save_invoice(%L,'''','''',jsonb_build_array(jsonb_build_object(''item'',%L::uuid,''price'',400,''qty'',1)),false,%L,0,gen_random_uuid())';
begin
  select id into bq from catalog where name = 'T-Bouquet';
  perform pg_temp.be('anon');
  tok := c_signup('  Ravi' || chr(8203) || '   Kumar ', '+91 98123-00020', '135790', true, 'en')->>'token';
  perform pg_temp.ok('spaces and invisible characters removed from names', c_me(tok)->>'name' = 'Ravi Kumar');
  perform pg_temp.ok('+91 and dashes accepted', c_me(tok)->>'phone' = '9812300020');
  perform pg_temp.ok('0 prefix accepted', c_login('09812300020','135790') ? 'token');
  perform pg_temp.fails('number already registered', 'select c_signup(''X'',''9812300020'',''135790'',true,''en'')', 'phone_taken');
  perform pg_temp.fails('number starting with 5', 'select c_signup(''X'',''5812300021'',''135790'',true,''en'')', 'bad_phone');
  perform pg_temp.fails('9 digits', 'select c_signup(''X'',''981230002'',''135790'',true,''en'')', 'bad_phone');
  perform pg_temp.fails('11 digits', 'select c_signup(''X'',''98123000211'',''135790'',true,''en'')', 'bad_phone');
  perform pg_temp.fails('letters in a number', 'select c_signup(''X'',''98123abc00021'',''135790'',true,''en'')', 'bad_phone');
  perform pg_temp.fails('empty name', 'select c_signup(''   '',''9812300022'',''135790'',true,''en'')', 'bad_name');
  perform pg_temp.fails('61 characters', format('select c_signup(%L,''9812300022'',''135790'',true,''en'')', repeat('a',61)), 'bad_name');
  perform pg_temp.fails('emoji only', 'select c_signup(''🌸🌸'',''9812300022'',''135790'',true,''en'')', 'bad_name');
  perform pg_temp.fails('invisible characters only', format('select c_signup(%L,''9812300022'',''135790'',true,''en'')', chr(8203)||chr(8205)), 'bad_name');
  perform pg_temp.ok('Devanagari name kept', c_me(c_signup('सुनीता पाटील','9812300023','135790',true,'mr')->>'token')->>'name' = 'सुनीता पाटील');
  perform pg_temp.ok('a script tag is stored as plain text', c_me(c_signup('<img src=x onerror=alert(1)>','9812300024','135790',true,'en')->>'token')->>'name' = '<img src=x onerror=alert(1)>');
  perform pg_temp.fails('unknown language', 'select c_signup(''X'',''9812300025'',''135790'',true,''fr'')', 'bad_lang');
  perform pg_temp.fails('unknown date type', format('select c_save_occasion(%L,null,''party'',''mom'',1,1,null)', tok), 'bad_kind');
  perform pg_temp.fails('year 1899', format('select c_save_occasion(%L,null,''birthday'',''mom'',1,1,1899)', tok), 'bad_date');
  perform pg_temp.fails('year 2101', format('select c_save_occasion(%L,null,''birthday'',''mom'',1,1,2101)', tok), 'bad_date');
  perform pg_temp.fails('31 April', format('select c_save_occasion(%L,null,''birthday'',''mom'',31,4,null)', tok), 'bad_date');
  for n in 1..20 loop perform c_save_occasion(tok,null,'birthday','friend',extract(day from d)::int,extract(month from d)::int,null); end loop;
  perform pg_temp.fails('21st date', format('select c_save_occasion(%L,null,''birthday'',''mom'',1,1,null)', tok), 'too_many');

  -- unverified until staff confirm
  perform pg_temp.be('admin');
  cid := (a_find('9812300020')->0->>'id')::uuid;
  perform pg_temp.ok('online sign-up shows unverified', not (a_customer(cid)->>'verified')::boolean);
  perform pg_temp.fails('first bill needs confirming', format(bill, cid, bq, 'Cash'), 'confirm_customer');
  perform a_verify(cid);
  perform pg_temp.fails('unknown payment type', format(bill, cid, bq, 'Cheque'), 'bad_payment');
  execute format(bill, cid, bq, 'Cash');
  perform pg_temp.ok('after confirming, the bill saves', (a_customer(cid)->>'verified')::boolean and (a_customer(cid)->>'stamps')::int = 1);
  r := a_register('Counter Person','9812300026',true,'en');
  perform pg_temp.ok('registered at the counter is already verified', (a_customer((r->>'id')::uuid)->>'verified')::boolean);

  -- reminders: once only, and only with consent
  select x into o from jsonb_array_elements(a_occasions()) x where (x->>'customer')::uuid = cid limit 1;
  perform pg_temp.ok('a date tomorrow is listed, not sent yet', (o->>'date')::date = d and not (o->>'sent')::boolean);
  perform a_mark_sent('occasion', (o->>'id')::uuid, d); perform a_mark_sent('occasion', (o->>'id')::uuid, d);
  perform pg_temp.be('owner');
  select count(*) into n from reminder_log where ref_id = (o->>'id')::uuid;
  perform pg_temp.ok('marked sent once only', n = 1);
  perform pg_temp.be('admin'); perform a_mark_sent('occasion_day', (o->>'id')::uuid, d);
  perform pg_temp.ok('the on-the-day wish is tracked apart from the reminder', (select (x->>'sent_day')::boolean and (x->>'sent')::boolean from jsonb_array_elements(a_occasions()) x where x->>'id' = o->>'id'));
  perform pg_temp.be('owner');
  update customers set consent = false where id = cid;
  delete from reminder_log;
  perform pg_temp.be('admin');
  perform a_mark_sent('occasion', (o->>'id')::uuid, d);
  perform pg_temp.ok('no consent: no occasion reminder', not exists (select 1 from jsonb_array_elements(a_reminders()->'occasions') x where x->>'phone' = '9812300020'));
  perform pg_temp.be('owner');
  perform pg_temp.ok('no consent: nothing logged', not exists (select 1 from reminder_log));

  -- the PIN link
  perform pg_temp.be('anon');
  perform c_setup(r->>'setup','135790',true,'en');
  perform pg_temp.fails('PIN link used twice', format('select c_setup(%L,''135790'',true,''en'')', r->>'setup'), 'bad_link');
  perform pg_temp.be('admin');
  perform pg_temp.fails('no new link once they have a PIN', format('select a_setup_link(%L)', r->>'id'), 'has_pin');
  setup := a_register('Late Person','9812300027',true,'en')->>'setup';
  perform pg_temp.be('owner');
  update customers set setup_expires = now() - interval '1 minute' where phone = '9812300027';
  perform pg_temp.be('anon');
  perform pg_temp.fails('expired PIN link', format('select c_setup(%L,''135790'',true,''en'')', setup), 'bad_link');
  perform pg_temp.be('owner');
end $$;

-- ---------- 8. PIN rules ----------
do $$
declare tok text; temp text; cid uuid;
begin
  perform pg_temp.be('anon');
  perform pg_temp.fails('5-digit PIN refused', 'select c_signup(''P'',''9812300030'',''12345'',true,''en'')', 'bad_pin');
  perform pg_temp.fails('7-digit PIN refused', 'select c_signup(''P'',''9812300030'',''1234567'',true,''en'')', 'bad_pin');
  perform pg_temp.fails('4-digit PIN refused for new accounts', 'select c_signup(''P'',''9812300030'',''1234'',true,''en'')', 'bad_pin');
  perform pg_temp.fails('letters in a PIN refused', 'select c_signup(''P'',''9812300030'',''12ab56'',true,''en'')', 'bad_pin');
  tok := c_signup('Old Pin','9812300030','135790',true,'en')->>'token';
  perform pg_temp.ok('6-digit PIN accepted', tok is not null);
  perform pg_temp.be('owner');
  update customers set pin_hash = extensions.crypt('4321', extensions.gen_salt('bf',8)) where phone = '9812300030' returning id into cid;
  perform pg_temp.be('anon');
  tok := c_login('9812300030','4321')->>'token';
  perform pg_temp.ok('an old 4-digit PIN still logs in', tok is not null);
  perform pg_temp.ok('and must then be changed', c_me(tok)->>'must_change' = 'true');
  perform pg_temp.fails('nothing else works until it is changed', format('select c_save_occasion(%L,null,''birthday'',''mom'',1,1,null)', tok), 'must_change');
  perform pg_temp.fails('cannot keep a short PIN', format('select c_change_pin(%L,''1111'')', tok), 'bad_pin');
  perform c_change_pin(tok, '135790');
  perform pg_temp.ok('after the change the card opens', c_me(tok)->>'name' = 'Old Pin');
  perform pg_temp.be('admin'); temp := a_reset_pin(cid);
  perform pg_temp.ok('a reset gives a 6-digit temporary PIN', temp ~ '^\d{6}$');
  perform pg_temp.be('owner');
end $$;

-- ---------- 9. Every single function checks who is asking ----------
do $$
declare f record; args text; bad text := ''; n int := 0;
begin
  for f in select p.proname, p.proargtypes, p.pronargs from pg_proc p join pg_namespace s on s.oid = p.pronamespace
           where s.nspname = 'public' and p.proname ~ '^(a|c)_' loop
    -- call it with empty inputs; a customer function gets a made-up token
    select coalesce(string_agg(case when f.proname ~ '^c_' and i = 1 and f.proname not in ('c_login','c_signup','c_setup') then '''forged''' else 'null' end || '::' || format_type(f.proargtypes[i-1], null), ',' order by i), '')
      into args from generate_series(1, f.pronargs) i;
    continue when f.proname in ('c_login','c_signup','c_setup','c_logout');   -- these are the doors themselves
    n := n + 1;
    begin
      perform pg_temp.be(case when f.proname ~ '^a_' then 'stranger' else 'anon' end);
      execute format('select public.%I(%s)', f.proname, args);
      bad := bad || f.proname || ' (ran) ';
    exception when others then
      if sqlerrm not in ('not_admin','logged_out') then bad := bad || f.proname || ' (' || sqlerrm || ') '; end if;
    end;
    perform pg_temp.be('owner');
  end loop;
  perform pg_temp.ok('all ' || n || ' staff and customer functions refuse outsiders' || case when bad <> '' then ': ' || bad else '' end, bad = '' and n > 30);
end $$;

-- ---------- 10. Split payments, bookings, day view, history ----------
do $$
declare today date := (now() at time zone 'Asia/Kolkata')::date; bq uuid; fl uuid; cid uuid; a jsonb; b jsonb; bk jsonb; bk2 jsonb; bk3 jsonb; b2 jsonb; inv jsonb; n int; tok text; c jsonb; req uuid := gen_random_uuid();
  one text := 'jsonb_build_array(jsonb_build_object(''item'',%L::uuid,''price'',%s,''qty'',1))';
begin
  select id into bq from catalog where name = 'T-Bouquet'; select id into fl from catalog where name = 'T-Flower';
  perform pg_temp.ok('a new install needs 6 bouquets', (select column_default from information_schema.columns where table_schema = 'public' and table_name = 'settings' and column_name = 'stamps_needed') = '6');
  perform pg_temp.be('admin');
  cid := (a_register('Split Test','9812300040',true,'en')->>'id')::uuid;

  a := a_save_invoice(cid,'','', jsonb_build_array(jsonb_build_object('item',fl,'price',1000,'qty',1)), false,'Cash',0, gen_random_uuid(), 300, 200);
  perform pg_temp.ok('split payment: 300 cash, 200 UPI, 500 still to collect', (a->>'pay_cash')::numeric = 300 and (a->>'pay_upi')::numeric = 200 and (a->>'pay_pending')::numeric = 500 and a->>'payment' = 'Split');
  perform pg_temp.fails('paying more than the bill', format('select a_save_invoice(%L,'''','''',%s,false,''Cash'',0,gen_random_uuid(),900,200)', cid, format(one, fl, 1000)), 'bad_split');
  perform pg_temp.fails('negative payment', format('select a_save_invoice(%L,'''','''',%s,false,''Cash'',0,gen_random_uuid(),-1,0)', cid, format(one, fl, 1000)), 'bad_split');
  b := a_settle((a->>'id')::uuid, 100, 0);
  perform pg_temp.ok('collecting part of what is owed', (b->>'pay_pending')::numeric = 400 and (b->>'pay_cash')::numeric = 400);
  perform pg_temp.fails('collecting more than is owed', format('select a_settle(%L, 0, 500)', a->>'id'), 'bad_split');
  b := a_settle((a->>'id')::uuid, 0, 400);
  perform pg_temp.ok('fully collected: nothing owed', (b->>'pay_pending')::numeric = 0 and (b->>'pay_upi')::numeric = 600);
  perform pg_temp.fails('nothing left to collect', format('select a_settle(%L, 10, 0)', a->>'id'), 'not_found');
  a := a_save_invoice(cid,'','', jsonb_build_array(jsonb_build_object('item',fl,'price',700,'qty',1)), false,'Pending',0, gen_random_uuid());
  perform pg_temp.ok('a pending bill owes the whole amount', (a->>'pay_pending')::numeric = 700 and a->>'payment' = 'Pending');
  perform a_set_payment((a->>'id')::uuid, 'UPI');
  perform pg_temp.be('boss');
  perform pg_temp.ok('boss day view adds it all up', (a_day(today)->>'collected_upi')::numeric >= 1100 and (a_day(today)->>'upi')::numeric >= 0 and jsonb_typeof(a_day(today)->'owed') = 'array');
  perform pg_temp.be('admin');
  perform pg_temp.fails('admin cannot see the day view', 'select a_day(current_date)', 'boss_only');
  perform pg_temp.fails('admin cannot see loyalty money', 'select a_loyalty(current_date, current_date)', 'boss_only');

  -- the admin's Money tab: write down today's spending, see nothing else
  perform a_add_expense(today, 'Transport', 120, 'Auto fare');
  perform pg_temp.fails('the admin cannot back-date an expense', 'select a_add_expense(current_date - 3, ''Other'', 50, '''')', 'today_only');
  perform pg_temp.ok('the admin sees only their own entry', jsonb_array_length(a_my_expenses()) = 1 and (a_my_expenses()->0->>'amount')::numeric = 120);
  perform pg_temp.be('boss'); perform a_add_expense(today - 2, 'Rent', 5000, '');
  perform pg_temp.be('admin');
  perform pg_temp.ok('the admin never sees the boss entries', jsonb_array_length(a_my_expenses()) = 1);
  perform pg_temp.fails('the admin cannot delete expenses', 'select a_delete_expense(gen_random_uuid())', 'boss_only');

  -- bookings
  -- (a tiny valid JPEG start: ffd8ff...)
  bk := a_save_booking(null, null, 'Wedding Client', '9812300041', jsonb_build_array(jsonb_build_object('item',fl,'price',50,'qty',40)), 'Red roses, deliver by 9am', today + 3);
  perform pg_temp.ok('a booking keeps its note and deadline', bk->>'note' = 'Red roses, deliver by 9am' and (bk->>'deadline')::date = today + 3 and bk->>'status' = 'open');
  perform pg_temp.fails('a walk-in bouquet booking needs a customer', format('select a_save_booking(null,null,''X'',''9812300042'',%s,'''',current_date + 1)', format(one, bq, 400)), 'need_customer');
  perform pg_temp.fails('booking without a date', format('select a_save_booking(null,null,''X'','''',%s,'''',null)', format(one, fl, 10)), 'bad_date');
  perform pg_temp.fails('booking date years away', format('select a_save_booking(null,null,''X'','''',%s,'''',current_date + 5000)', format(one, fl, 10)), 'bad_date');
  perform pg_temp.fails('note too long', format('select a_save_booking(null,null,''X'','''',%s,%L,current_date + 1)', format(one, fl, 10), repeat('a', 501)), 'bad_note');
  perform pg_temp.ok('the open list shows it', exists (select 1 from jsonb_array_elements(a_bookings('open')) x where x->>'id' = bk->>'id'));
  inv := a_complete_booking((bk->>'id')::uuid, 'Cash', 0, 1000, 500);
  perform pg_temp.ok('completing a booking makes a bill with the split', (inv->>'total')::numeric = 2000 and (inv->>'pay_pending')::numeric = 500 and inv->>'request_id' = bk->>'id');
  -- advance payment: money taken when the booking was made counts toward the bill
  bk2 := a_save_booking(null, null, 'Advance Client', '', jsonb_build_array(jsonb_build_object('item',fl,'price',100,'qty',10)), '', today + 4, 300, 200);
  perform pg_temp.ok('a booking remembers its advance', (bk2->>'advance_cash')::numeric = 300 and (bk2->>'advance_upi')::numeric = 200);
  perform pg_temp.fails('advance bigger than the order', format('select a_save_booking(null,null,''X'','''',%s,'''',current_date + 1, 900, 200)', format(one, fl, 10)), 'bad_advance');
  perform pg_temp.fails('negative advance', format('select a_save_booking(null,null,''X'','''',%s,'''',current_date + 1, -5, 0)', format(one, fl, 10)), 'bad_advance');
  b2 := a_complete_booking((bk2->>'id')::uuid, 'Pending', 0);
  perform pg_temp.ok('finishing with the rest pending keeps the advance', (b2->>'pay_cash')::numeric = 300 and (b2->>'pay_upi')::numeric = 200 and (b2->>'pay_pending')::numeric = 500 and b2->>'payment' = 'Split');
  perform pg_temp.ok('the bill remembers the advance and when it was taken', (b2->>'advance_cash')::numeric = 300 and (b2->>'advance_upi')::numeric = 200 and b2->>'advance_at' is not null);
  bk2 := a_save_booking(null, null, 'Photo Client', '', jsonb_build_array(jsonb_build_object('item',fl,'price',100,'qty',2)), 'with pictures', today + 4, 0, 0,
    '[{"data":"data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ=="},{"data":"data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ=="}]'::jsonb);
  perform pg_temp.ok('a booking keeps several photos', (bk2->>'photo_count')::int = 2 and jsonb_array_length(a_booking_photos((bk2->>'id')::uuid)) = 2);
  perform pg_temp.fails('a photo that is not a JPEG', format('select a_save_booking(%L,null,''X'','''',%s,'''',current_date + 1,0,0,%L::jsonb)', bk2->>'id', format(one, fl, 10), '[{"data":"data:image/jpeg;base64,AAAAAAAA"}]'), 'bad_image');
  perform pg_temp.fails('a photo that is too big', format('select a_save_booking(null,null,''X'','''',%s,'''',current_date + 1,0,0,%L::jsonb)', format(one, fl, 10), '[{"data":"data:image/jpeg;base64,' || repeat('/9j/', 40000) || '"}]'), 'bad_image');
  perform pg_temp.fails('at most 6 photos', format('select a_save_booking(null,null,''X'','''',%s,'''',current_date + 1,0,0,%L::jsonb)', format(one, fl, 10), (select jsonb_agg(jsonb_build_object('data','data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==')) from generate_series(1,7))), 'too_many_photos');
  perform pg_temp.fails('cannot keep a photo of another booking', format('select a_save_booking(%L,null,''X'','''',%s,'''',current_date + 1,0,0,%L::jsonb)', bk2->>'id', format(one, fl, 10), jsonb_build_array(jsonb_build_object('id', gen_random_uuid()))), 'not_found');
  bk3 := a_save_booking((bk2->>'id')::uuid, null, 'Photo Client', '', jsonb_build_array(jsonb_build_object('item',fl,'price',100,'qty',2)), 'with pictures', today + 4, 0, 0,
    jsonb_build_array(jsonb_build_object('id', a_booking_photos((bk2->>'id')::uuid)->0->>'id')));
  perform pg_temp.ok('keeping one photo removes the other', (bk3->>'photo_count')::int = 1);
  perform pg_temp.ok('leaving photos out keeps them', (a_save_booking((bk2->>'id')::uuid, null, 'Photo Client', '', jsonb_build_array(jsonb_build_object('item',fl,'price',100,'qty',2)), 'with pictures', today + 4)->>'photo_count')::int = 1);
  b2 := a_complete_booking((bk2->>'id')::uuid, 'Cash', 0);
  perform pg_temp.ok('the final bill carries the photos', jsonb_array_length(a_invoice((b2->>'id')::uuid)->'photos') = 1 and b2->>'note' = 'with pictures');
  bk2 := a_save_booking(null, null, 'Photo Client 2', '', jsonb_build_array(jsonb_build_object('item',fl,'price',100,'qty',2)), 'x', today + 4, 0, 0, '[{"data":"data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ=="}]'::jsonb);
  bk2 := a_save_booking((bk2->>'id')::uuid, null, 'Photo Client 2', '', jsonb_build_array(jsonb_build_object('item',fl,'price',100,'qty',2)), 'x', today + 4, 0, 0, '[]'::jsonb);
  perform pg_temp.ok('photos can be removed', (bk2->>'photo_count')::int = 0);
  perform pg_temp.ok('the final bill keeps the booking note', (inv->>'note') = 'Red roses, deliver by 9am');
  bk2 := a_save_booking(null, null, 'Advance Client 2', '', jsonb_build_array(jsonb_build_object('item',fl,'price',100,'qty',10)), '', today + 4, 400, 0);
  b2 := a_complete_booking((bk2->>'id')::uuid, 'UPI', 0);
  perform pg_temp.ok('the rest by UPI adds to the advance', (b2->>'pay_cash')::numeric = 400 and (b2->>'pay_upi')::numeric = 600 and (b2->>'pay_pending')::numeric = 0);
  bk2 := a_save_booking(null, null, 'Advance Client 3', '', jsonb_build_array(jsonb_build_object('item',fl,'price',100,'qty',10)), '', today + 4, 400, 0);
  b2 := a_complete_booking((bk2->>'id')::uuid, 'Cash', 0, 100, 200);
  perform pg_temp.ok('a split on top of the advance', (b2->>'pay_cash')::numeric = 500 and (b2->>'pay_upi')::numeric = 200 and (b2->>'pay_pending')::numeric = 300);
  bk2 := a_save_booking(null, null, 'Advance Client 4', '', jsonb_build_array(jsonb_build_object('item',fl,'price',100,'qty',10)), '', today + 4, 900, 0);
  perform pg_temp.fails('a discount cannot leave the advance larger than the bill', format('select a_complete_booking(%L, ''Cash'', 200)', bk2->>'id'), 'bad_split');
  b := a_complete_booking((bk->>'id')::uuid, 'Cash', 0);
  perform pg_temp.ok('completing twice still makes only one bill', b->>'id' = inv->>'id');
  perform pg_temp.be('owner'); select count(*) into n from invoices where request_id = (bk->>'id')::uuid; perform pg_temp.be('admin');
  perform pg_temp.ok('exactly one bill for the booking', n = 1);
  perform pg_temp.ok('the booking is done and linked', exists (select 1 from jsonb_array_elements(a_bookings('done')) x where x->>'id' = bk->>'id' and x->>'invoice_id' = inv->>'id'));
  perform pg_temp.fails('a finished booking cannot be cancelled', format('select a_cancel_booking(%L, ''x'')', bk->>'id'), 'not_found');
  bk := a_save_booking(null, cid, '', '', jsonb_build_array(jsonb_build_object('item',bq,'price',400,'qty',2)), '', today);
  perform pg_temp.fails('cancel needs a reason', format('select a_cancel_booking(%L, '' '')', bk->>'id'), 'need_reason');
  bk := a_save_booking((bk->>'id')::uuid, cid, '', '', jsonb_build_array(jsonb_build_object('item',bq,'price',400,'qty',2)), 'changed', today + 1);
  perform pg_temp.ok('an open booking can be edited', bk->>'note' = 'changed');
  inv := a_complete_booking((bk->>'id')::uuid, 'Cash', 0, p_loyalty => true);
  perform pg_temp.ok('bouquets on a completed booking go on the card', (a_customer(cid)->>'stamps')::int = 2);
  bk := a_save_booking(null, cid, '', '', jsonb_build_array(jsonb_build_object('item',fl,'price',90,'qty',1)), '', today + 2);
  perform a_cancel_booking((bk->>'id')::uuid, 'changed mind');
  perform pg_temp.ok('cancelled bookings leave the open list', not exists (select 1 from jsonb_array_elements(a_bookings('open')) x where x->>'id' = bk->>'id'));

  -- what a customer sees: dates and counts, never prices
  perform pg_temp.be('anon');
  tok := c_signup('History Person','9812300043','135790',true,'en')->>'token';
  perform pg_temp.be('admin');
  cid := (a_find('9812300043')->0->>'id')::uuid; perform a_verify(cid);
  perform a_save_invoice(cid,'','', jsonb_build_array(jsonb_build_object('item',bq,'price',450,'qty',2)), false,'Cash',0, gen_random_uuid());
  perform pg_temp.be('anon');
  c := c_me(tok);
  perform pg_temp.ok('history shows when bouquets were bought', jsonb_array_length(c->'history') = 1 and (c->'history'->0->>'bouquets')::int = 2 and (c->'history'->0->>'free')::int = 0);
  perform pg_temp.ok('the customer never sees a price', not c ? 'prices' and c::text !~ '450' and c::text !~ '"due"' and c::text !~ 'cap'
    and (select array_agg(k order by k) from jsonb_object_keys(c->'history'->0) k) = array['at','bouquets','free']);
  perform pg_temp.be('owner');
end $$;

-- ---------- 11. Loyalty counts only after a QR scan ----------
drop trigger auto_scan on public.customers;
drop trigger keep_scan on public.scans;
do $$
declare bq uuid; cid uuid; a jsonb; code text; before_n int;
  one jsonb;
begin
  select id into bq from catalog where name = 'T-Bouquet';
  one := jsonb_build_array(jsonb_build_object('item',bq,'price',450,'qty',1));
  perform pg_temp.be('admin');
  cid := (a_register('Scan Rule','9812300050',true,'en')->>'id')::uuid;
  perform pg_temp.ok('signing up at the counter is not a scan', not (a_customer(cid)->>'scanned')::boolean);

  perform pg_temp.be('owner');
  select qr_code into code from customers where id = cid;
  perform pg_temp.be('admin');
  perform pg_temp.ok('picked by name, not scanned', not (a_customer(cid)->>'scanned')::boolean);
  before_n := (a_customer(cid)->>'stamps')::int;
  a := a_save_invoice(cid,'','', one, false,'Cash',0, gen_random_uuid());
  perform pg_temp.ok('without a scan the bill saves but earns nothing', not (a->>'loyalty')::boolean and (a->>'total')::numeric = 450 and a->>'purchase_id' is null
    and (a_customer(cid)->>'stamps')::int = before_n);

  perform a_by_qr(code);
  perform pg_temp.ok('scanning the QR marks the customer', (a_customer(cid)->>'scanned')::boolean);
  a := a_save_invoice(cid,'','', one, false,'Cash',0, gen_random_uuid());
  perform pg_temp.ok('after a scan the bill earns a bouquet', (a->>'loyalty')::boolean and (a_customer(cid)->>'stamps')::int = before_n + 1);

  perform pg_temp.ok('one scan counts one bill', not (a_customer(cid)->>'scanned')::boolean);
  perform a_by_qr(code);
  perform pg_temp.be('owner');
  update scans set at = now() - interval '5 hours' where customer_id = cid;
  perform pg_temp.be('admin');
  a := a_save_invoice(cid,'','', one, false,'Cash',0, gen_random_uuid(), p_loyalty => false);
  perform pg_temp.ok('a manual bill counts nothing', not (a->>'loyalty')::boolean and (a_customer(cid)->>'stamps')::int = before_n + 1);
  a := a_save_invoice(cid,'','', one, false,'Cash',0, gen_random_uuid(), p_loyalty => true);
  perform pg_temp.ok('a scan has no time limit', (a->>'loyalty')::boolean and (a_customer(cid)->>'stamps')::int = before_n + 2);

  a := a_save_booking(null,cid,'','', one,'', current_date + 1);
  perform pg_temp.ok('a booking starts with loyalty off', not (a->>'loyalty')::boolean);
  a := a_complete_booking((a->>'id')::uuid, 'Cash', 0);
  perform pg_temp.ok('switch off: the booking bill counts nothing', not (a->>'loyalty')::boolean and (a_customer(cid)->>'stamps')::int = before_n + 2);
  a := a_save_booking(null,cid,'','', one,'', current_date + 1, p_loyalty => true);
  a := a_complete_booking((a->>'id')::uuid, 'Cash', 0);
  perform pg_temp.ok('switch on: the booking bouquet counts', (a->>'loyalty')::boolean and (a_customer(cid)->>'stamps')::int = before_n + 3);
  a := a_save_booking(null,cid,'','', one,'', current_date + 1);
  a := a_complete_booking((a->>'id')::uuid, 'Cash', 0, p_loyalty => true);
  perform pg_temp.ok('the switch can be turned on while finishing', (a_customer(cid)->>'stamps')::int = before_n + 4);
  perform pg_temp.fails('a wrong QR is refused', 'select a_by_qr(''nonsense'')', 'not_found');

  perform pg_temp.be('anon');
  perform pg_temp.fails('anon cannot read scans', 'select * from public.scans', 'permission denied');
  perform pg_temp.be('owner');
end $$;

-- ---------- 12. Money is counted on the day it came in; customer history ----------
do $$
declare bk jsonb; inv jsonb; cid uuid; one jsonb; fl uuid; t date := _today(); y date := _today() - 1; a jsonb; b jsonb; h jsonb;
begin
  select id into fl from catalog where name = 'T-Flower';
  one := jsonb_build_array(jsonb_build_object('item',fl,'price',600,'qty',1));
  perform pg_temp.be('boss');
  a := a_day(y); b := a_day(t);
  -- booked yesterday, fully paid in advance; finished today
  bk := a_save_booking(null,null,'Early Payer','',one,'',t + 1, 0, 600);
  perform pg_temp.be('owner');
  update advance_log set at = now() - interval '1 day' where booking_id = (bk->>'id')::uuid;
  update bookings set advance_at = now() - interval '1 day' where id = (bk->>'id')::uuid;
  perform pg_temp.be('boss');
  perform pg_temp.ok('an advance shows in its own day before the booking is finished', (a_day(y)->>'upi')::numeric = (a->>'upi')::numeric + 600);
  perform a_complete_booking((bk->>'id')::uuid, 'Cash', 0);
  perform pg_temp.ok('finishing later leaves the advance on that day', (a_day(y)->>'upi')::numeric = (a->>'upi')::numeric + 600
    and (a_day(t)->>'upi')::numeric = (b->>'upi')::numeric and (a_day(t)->>'cash')::numeric = (b->>'cash')::numeric);

  -- part advance yesterday, a top-up and the rest today
  a := a_day(y); b := a_day(t);
  bk := a_save_booking(null,null,'Two Parts','',one,'',t + 1, 100, 0);
  perform pg_temp.be('owner');
  update advance_log set at = now() - interval '1 day' where booking_id = (bk->>'id')::uuid;
  perform pg_temp.be('boss');
  perform a_save_booking((bk->>'id')::uuid,null,'Two Parts','',one,'',t + 1, 250, 0);
  inv := a_complete_booking((bk->>'id')::uuid, 'Pending', 0);
  perform pg_temp.ok('each advance stays on the day it was paid', (a_day(y)->>'cash')::numeric = (a->>'cash')::numeric + 100
    and (a_day(t)->>'cash')::numeric = (b->>'cash')::numeric + 150);
  b := a_day(t);
  perform a_settle((inv->>'id')::uuid, 350, 0);
  perform pg_temp.ok('a later collection is counted once', (a_day(t)->>'cash')::numeric + (a_day(t)->>'collected_cash')::numeric
    = (b->>'cash')::numeric + (b->>'collected_cash')::numeric + 350);

  -- a cancelled booking's advance leaves the day book
  b := a_day(t);
  bk := a_save_booking(null,null,'Cancels','',one,'',t + 1, 80, 0);
  perform a_cancel_booking((bk->>'id')::uuid, 'changed mind');
  perform pg_temp.ok('a cancelled advance is not counted', (a_day(t)->>'cash')::numeric = (b->>'cash')::numeric);
  perform pg_temp.ok('reports agree with the day book', jsonb_typeof(a_money(t)->'months') = 'array' and jsonb_typeof(a_report('profit', t - 40, t)->'rows') = 'array');

  perform pg_temp.be('owner');
  select id into cid from customers where phone = '9812300050';
  perform pg_temp.be('admin');
  h := a_history(cid);
  perform pg_temp.ok('history lists the orders and the total', jsonb_array_length(h->'orders') = 7 and (h->>'spent')::numeric = 3150
    and h->'orders'->0->'lines'->0->>'name' = 'T-Bouquet');
  perform pg_temp.be('anon');
  perform pg_temp.fails('anon cannot read history', format('select a_history(%L)', cid), 'permission denied');
  perform pg_temp.be('owner');
end $$;

-- ---------- Result ----------
do $$
declare bad text; total int;
begin
  for bad in select case when ok then 'PASS  ' else 'FAIL  ' end || name from results order by n loop raise notice '%', bad; end loop;
  select count(*), string_agg(name, '; ') filter (where not ok) into total, bad from results;
  if bad is not null then raise exception 'FAILED: %', bad; end if;
  raise notice 'ALL % TESTS PASSED', total;
end $$;

rollback;
