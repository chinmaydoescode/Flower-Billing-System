-- Puts a backup back into an EMPTY database. Steps are in README ("Backups").
-- 1. New Supabase project: run setup.sql, add the two users, run make-owner.sql.
-- 2. Open backup.json from the backup zip, copy ALL of it, paste it between the two $backup$ marks below.
-- 3. Run this file. Customers then get a new PIN link from the admin screen (PINs are not in backups).
begin;
do $$ begin
  if exists (select 1 from customers) then raise exception 'This database already has customers. Restore only into an empty one.'; end if;
end $$;
alter table customers disable trigger customers_short_id;   -- keep the old QR IDs
delete from catalog; delete from templates; delete from settings;
do $$
declare
  data jsonb := $backup$
PASTE-backup.json-HERE
$backup$;
  t text; cols text;
begin
  -- staff logins are made with make-owner.sql, so that table is not restored
  foreach t in array array['settings','customers','purchases','rewards','stamps','catalog','catalog_images','invoices','bookings','booking_photos','occasions',
                           'templates','reminder_log','expenses','audit_log'] loop
    select string_agg(quote_ident(column_name), ',' order by ordinal_position) into cols
      from information_schema.columns where table_schema = 'public' and table_name = t;
    execute format('insert into public.%1$I (%2$s) overriding system value select %2$s from jsonb_populate_recordset(null::public.%1$I, $1) %3$s',
      t, cols, case when t = 'catalog' then 'order by parent_id is not null' else '' end) using coalesce(data->t, '[]');
  end loop;
  -- advances keep the days they were really taken
  if data ? 'advance_log' then
    delete from advance_log;
    insert into advance_log overriding system value select * from jsonb_populate_recordset(null::advance_log, data->'advance_log');
    perform setval(pg_get_serial_sequence('public.advance_log','id'), coalesce((select max(id) from advance_log),0) + 1, false);
  end if;
  perform setval(pg_get_serial_sequence('public.invoices','no'), coalesce((select max(no) from invoices),0) + 1, false);
  perform setval(pg_get_serial_sequence('public.stamps','id'), coalesce((select max(id) from stamps),0) + 1, false);
  perform setval(pg_get_serial_sequence('public.audit_log','id'), coalesce((select max(id) from audit_log),0) + 1, false);
end $$;
alter table customers enable trigger customers_short_id;
commit;
