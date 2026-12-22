-- 001: brings a database made before 17 Dec 2026 up to date. Run ONCE, then run setup.sql.
-- A brand new database does not need this file.
begin;
create table if not exists schema_migrations (id text primary key, at timestamptz not null default now());
alter table schema_migrations enable row level security;
revoke all on schema_migrations from public, anon, authenticated;

-- columns added over time
alter table customers add column if not exists short_id text unique;
alter table customers add column if not exists enrolled_at timestamptz default now();
alter table occasions add column if not exists who text not null default 'other';
alter table occasions add column if not exists year int;
alter table occasions alter column day drop not null;
alter table rewards add column if not exists claimed_on uuid references purchases(id);
alter table purchases add column if not exists free int not null default 0;
alter table purchases add column if not exists due numeric;
alter table invoices add column if not exists payment text not null default 'Cash' check (payment in ('Cash','UPI','Pending'));
alter table invoices add column if not exists extra_discount numeric not null default 0;
alter table invoices add column if not exists request_id uuid unique;
alter table settings add column if not exists last_backup_at timestamptz;

-- roles
alter table staff drop constraint if exists staff_role_check;
update staff set role = 'admin' where role in ('owner','staff');
alter table staff add constraint staff_role_check check (role in ('boss','admin'));
alter table staff alter column role set default 'admin';

-- free bouquets never expire
alter table rewards alter column expires_at drop not null;
update rewards set expires_at = null;
delete from templates where key = 'reward_expiring';
update templates set body = replace(replace(replace(body, ' Use it before {date}.', ''), ' {date} से पहले ले जाइए।', ''), ' {date} पूर्वी घ्या.', '')
 where key = 'reward_ready';

-- 90-day sessions
alter table sessions alter column expires_at set default now() + interval '90 days';
update sessions set expires_at = least(expires_at, now() + interval '90 days');

-- pictures move to their own table. Old large ones cannot be shrunk here: upload those again.
create table if not exists catalog_images (
  item_id uuid primary key references catalog(id) on delete cascade,
  data bytea not null,
  mime text not null check (mime in ('image/jpeg','image/webp')),
  updated_at timestamptz not null default clock_timestamp()
);
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'catalog' and column_name = 'image') then
    execute $m$ insert into catalog_images (item_id, data, mime)
      select id, decode(split_part(image, ',', 2), 'base64'), 'image/jpeg' from catalog where image like 'data:image/jpeg;base64,%'
      on conflict do nothing $m$;
    alter table catalog drop column image;
  end if;
end $$;

-- functions whose inputs changed or that are gone
drop function if exists a_register(text, text, numeric[], boolean, text);
drop function if exists a_add_bouquets(uuid, numeric[]);
drop function if exists a_undo(uuid);
drop function if exists a_void_invoice(uuid);
drop function if exists a_reset_pin(uuid);
drop function if exists a_save_invoice(uuid, text, text, jsonb, boolean, text, numeric);
drop function if exists a_save_invoice(uuid, text, text, jsonb, boolean);
drop function if exists a_save_item(uuid, text, uuid, numeric, boolean);
drop function if exists c_save_occasion(text, uuid, text, text, int, int);
drop function if exists a_expenses(date, date);
drop function if exists a_redeem(uuid);
drop function if exists a_undo_redeem(uuid);
drop function if exists a_save_template(text, text, text);
drop function if exists a_get_settings();
drop function if exists a_save_settings(jsonb);
drop function if exists _owner();

insert into schema_migrations (id) values ('001') on conflict do nothing;
commit;
