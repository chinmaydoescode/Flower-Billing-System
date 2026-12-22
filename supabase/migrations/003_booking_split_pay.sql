-- 003: split payments, bookings, 6 stamps. Run ONCE (after 001 and 002), then run setup.sql.
begin;
create table if not exists schema_migrations (id text primary key, at timestamptz not null default now());
alter table schema_migrations enable row level security;
revoke all on schema_migrations from public, anon, authenticated;

alter table invoices add column if not exists pay_cash numeric not null default 0;
alter table invoices add column if not exists pay_upi numeric not null default 0;
alter table invoices add column if not exists pay_pending numeric not null default 0;
do $$ begin
  if not exists (select 1 from schema_migrations where id = '003') then
    update invoices set pay_cash = total where payment = 'Cash';
    update invoices set pay_upi = total where payment = 'UPI';
    update invoices set pay_pending = total where payment = 'Pending';
  end if;
end $$;
alter table invoices drop constraint if exists invoices_payment_check;
alter table invoices add constraint invoices_payment_check check (payment in ('Cash','UPI','Pending','Split'));

-- buy 6 bouquets, the 7th is free (cards already full keep their free bouquet)
update settings set stamps_needed = 6 where id = 1;
alter table settings alter column stamps_needed set default 6;

drop function if exists a_save_invoice(uuid, text, text, jsonb, boolean, text, numeric, uuid);

insert into schema_migrations (id) values ('003') on conflict do nothing;
commit;
