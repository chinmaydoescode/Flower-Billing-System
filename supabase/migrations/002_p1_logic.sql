-- 002: online sign-ups are marked unverified until staff confirm them. Run ONCE after 001, then setup.sql.
begin;
create table if not exists schema_migrations (id text primary key, at timestamptz not null default now());
alter table schema_migrations enable row level security;
revoke all on schema_migrations from public, anon, authenticated;

do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'customers' and column_name = 'verified_at') then
    alter table customers add column verified_at timestamptz default now();
    -- anyone with a PIN who has never bought in the shop has not been seen yet
    update customers c set verified_at = null where pin_hash is not null and not exists (select 1 from purchases p where p.customer_id = c.id)
      and not exists (select 1 from invoices i where i.customer_id = c.id);
  end if;
end $$;

insert into schema_migrations (id) values ('002') on conflict do nothing;
commit;
