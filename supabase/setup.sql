-- Flower Billing System: database, security and logins.
-- Paste this whole file into Supabase > SQL Editor and press Run.
-- Safe to run again: it only CREATES what is missing and refreshes the functions.
-- It never changes your settings, messages, customers or rewards.
-- (Database made before 17 Dec 2026? Run supabase/migrations/001 first. See README.)
--
-- Security idea: the browser can NOT read or write any table directly.
-- It can only call the functions below, and each one checks who is asking.

do $$ begin
  if to_regclass('public.invoices') is not null and not exists (select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'invoices' and column_name = 'pay_cash') then
    raise exception 'This database is older: run the files in supabase/migrations/ in number order, then setup.sql again.';
  end if;
end $$;

-- New functions are never public by accident.
alter default privileges revoke execute on functions from public;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

create extension if not exists pgcrypto with schema extensions;

-- ---------- Tables ----------
create table if not exists settings (
  id int primary key default 1 check (id = 1),
  shop_name text not null default 'Demo Flower Shop',
  stamps_needed int not null default 6 check (stamps_needed between 2 and 12),
  min_price numeric not null default 150 check (min_price >= 0),
  free_cap numeric not null default 500 check (free_cap >= 0),
  max_unclaimed int not null default 1 check (max_unclaimed between 1 and 10),
  stamp_months int not null default 6 check (stamp_months between 1 and 60),   -- unused: stamps never expire
  reward_days int not null default 60 check (reward_days between 1 and 730),   -- unused: free bouquets never expire
  welcome_bonus boolean not null default false,
  undo_minutes int not null default 10 check (undo_minutes between 0 and 120),
  redeem_wait_minutes int not null default 10 check (redeem_wait_minutes between 0 and 1440),   -- unused
  last_backup_at timestamptz
);
insert into settings (id) values (1) on conflict do nothing;

create table if not exists staff (
  user_id uuid primary key references auth.users(id) on delete cascade,
  name text not null default '',
  role text not null default 'admin' check (role in ('boss','admin'))
);

create table if not exists customers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text not null unique,
  pin_hash text,                       -- scrambled PIN, never the PIN itself
  must_change_pin boolean not null default false,
  fail_count int not null default 0,
  locked_until timestamptz,
  consent boolean not null default false,
  lang text not null default 'en' check (lang in ('en','hi','mr')),
  qr_code text not null unique default 'FB-' || encode(extensions.gen_random_bytes(12),'hex'),
  live_key text not null default encode(extensions.gen_random_bytes(16),'hex'),
  setup_hash text,
  setup_expires timestamptz,
  created_at timestamptz not null default now(),
  short_id text unique,                -- QR ID shown to people
  enrolled_at timestamptz default now(),  -- empty = not in the loyalty programme yet
  verified_at timestamptz default now()   -- empty = signed up online, not yet seen in the shop (there is no OTP)
);

create table if not exists sessions (
  token_hash text primary key,
  customer_id uuid not null references customers(id) on delete cascade,
  expires_at timestamptz not null default now() + interval '90 days'
);

create table if not exists purchases (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  staff_id uuid,
  prices numeric[] not null,
  earned int not null,
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  free int not null default 0,
  due numeric
);

create table if not exists rewards (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  purchase_id uuid references purchases(id),
  value_cap numeric not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz,              -- always empty: a free bouquet never expires
  redeemed_at timestamptz,
  redeemed_by uuid,
  claimed_on uuid references purchases(id)
);

create table if not exists stamps (
  id bigint generated always as identity primary key,
  customer_id uuid not null references customers(id) on delete cascade,
  purchase_id uuid references purchases(id),   -- empty for the welcome bonus
  staff_id uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_reward_id uuid references rewards(id)
);

create table if not exists occasions (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  kind text not null default 'birthday' check (kind in ('birthday','anniversary','other')),
  label text not null,
  day int,                              -- empty = only the month is known
  month int not null,
  year int,
  who text not null default 'other',
  created_at timestamptz not null default now()
);

create table if not exists templates (
  key text not null,
  lang text not null,
  body text not null,
  primary key (key, lang)
);

create table if not exists reminder_log (
  kind text not null,
  ref_id uuid not null,
  ref_date date not null,
  sent_at timestamptz not null default now(),
  sent_by uuid,
  primary key (kind, ref_id, ref_date)
);

create table if not exists catalog (
  id uuid primary key default gen_random_uuid(),
  parent_id uuid references catalog(id) on delete cascade,
  name text not null,
  price numeric,                          -- usual price, can be changed on the bill
  stamp boolean not null default false,   -- counts as a bouquet on the loyalty card
  created_at timestamptz not null default clock_timestamp()
);

-- Small thumbnails, kept apart so the catalog list stays light.
create table if not exists catalog_images (
  item_id uuid primary key references catalog(id) on delete cascade,
  data bytea not null,
  mime text not null check (mime in ('image/jpeg','image/webp')),
  updated_at timestamptz not null default clock_timestamp()
);

create table if not exists invoices (
  id uuid primary key default gen_random_uuid(),
  no bigint generated always as identity,
  customer_id uuid references customers(id) on delete set null,
  client_name text not null,
  client_phone text not null default '',
  lines jsonb not null,
  discount numeric not null default 0,    -- the free bouquet
  total numeric not null,
  staff_id uuid,
  purchase_id uuid references purchases(id),
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  payment text not null default 'Cash' check (payment in ('Cash','UPI','Pending','Split')),
  pay_cash numeric not null default 0,         -- money received in cash
  pay_upi numeric not null default 0,          -- money received by UPI
  pay_pending numeric not null default 0,      -- still to collect
  extra_discount numeric not null default 0,   -- given at the counter
  request_id uuid unique                  -- the same tap sent twice gives one bill
);

-- An order taken now and made by a deadline. Completing it makes the bill.
create table if not exists bookings (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references customers(id) on delete set null,
  client_name text not null,
  client_phone text not null default '',
  lines jsonb not null,
  note text not null default '',
  deadline date not null,
  status text not null default 'open' check (status in ('open','done','cancelled')),
  created_by uuid,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  invoice_id uuid references invoices(id)
);
-- Money taken in advance when the booking was made.
alter table bookings add column if not exists advance_cash numeric not null default 0 check (advance_cash >= 0);
alter table bookings add column if not exists advance_upi numeric not null default 0 check (advance_upi >= 0);
alter table bookings add column if not exists advance_at timestamptz;
-- Each advance on the day it was taken (a later top-up is its own row; a correction can be negative).
create table if not exists advance_log (
  id bigint generated always as identity primary key,
  booking_id uuid not null references bookings(id) on delete cascade,
  cash numeric not null default 0,
  upi numeric not null default 0,
  at timestamptz not null default now()
);
create index if not exists advance_log_b on advance_log(booking_id);
create index if not exists advance_log_at on advance_log(at);
-- The day-book rules start the first time this is run. Earlier bills and bookings stay counted the way they already were.
alter table settings add column if not exists new_rules_from timestamptz;
update settings set new_rules_from = now() where new_rules_from is null;
-- The "Loyalty Program Bill" switch on a booking: bouquets count only when it is on.
alter table bookings add column if not exists loyalty boolean not null default false;
-- Reference photos for a booking (small JPEGs, up to 6). The bill shows them too.
create table if not exists booking_photos (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references bookings(id) on delete cascade,
  data bytea not null check (length(data) <= 90000),
  pos int not null default 0,
  updated_at timestamptz not null default now()
);
-- (an earlier version allowed one photo per booking: turn that into the many-photos shape)
alter table booking_photos drop constraint if exists booking_photos_pkey;
alter table booking_photos add column if not exists id uuid not null default gen_random_uuid();
alter table booking_photos add column if not exists pos int not null default 0;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'booking_photos'::regclass and contype = 'p') then
    alter table booking_photos add primary key (id);
  end if;
end $$;
create index if not exists booking_photos_b on booking_photos(booking_id);
-- The bill remembers the advance: how much, how, and when it was taken.
alter table invoices add column if not exists advance_cash numeric not null default 0;
alter table invoices add column if not exists advance_upi numeric not null default 0;
alter table invoices add column if not exists advance_at timestamptz;
alter table invoices add column if not exists note text not null default '';   -- the booking's note, kept on its bill

create table if not exists expenses (
  id uuid primary key default gen_random_uuid(),
  on_date date not null,
  category text not null,
  amount numeric not null check (amount > 0),
  note text not null default '',
  staff_id uuid,
  created_at timestamptz not null default now()
);

create table if not exists audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  staff_id uuid,
  staff_name text not null default '',
  action text not null,
  customer_id uuid,        -- no foreign keys: the record outlives what it describes
  invoice_id uuid,
  purchase_id uuid,
  before jsonb,
  after jsonb,
  reason text not null default ''
);

insert into templates (key, lang, body) values
('birthday','en','Hi {name}! {occasion} is on {date}. Shall we keep a fresh bouquet ready? - {shop}'),
('birthday','hi','नमस्ते {name}! {date} को {occasion} है। क्या हम एक ताज़ा गुलदस्ता तैयार रखें? - {shop}'),
('birthday','mr','नमस्कार {name}! {date} रोजी {occasion} आहे. आम्ही ताजा पुष्पगुच्छ तयार ठेवू का? - {shop}'),
('anniversary','en','Hi {name}! {occasion} is on {date}. Make it special with a bouquet. - {shop}'),
('anniversary','hi','नमस्ते {name}! {date} को {occasion} है। गुलदस्ते से इसे खास बनाइए। - {shop}'),
('anniversary','mr','नमस्कार {name}! {date} रोजी {occasion} आहे. पुष्पगुच्छाने तो खास बनवा. - {shop}'),
('other','en','Hi {name}! {occasion} is on {date}. We would love to make your bouquet. - {shop}'),
('other','hi','नमस्ते {name}! {date} को {occasion} है। आपका गुलदस्ता बनाकर हमें खुशी होगी। - {shop}'),
('other','mr','नमस्कार {name}! {date} रोजी {occasion} आहे. तुमचा पुष्पगुच्छ बनवायला आम्हाला आवडेल. - {shop}'),
('reward_ready','en','Hi {name}! Your FREE bouquet is waiting. Claim it to start a new cycle. - {shop}'),
('reward_ready','hi','नमस्ते {name}! आपका मुफ़्त गुलदस्ता तैयार है। नया सफ़र शुरू करने के लिए ले जाइए। - {shop}'),
('reward_ready','mr','नमस्कार {name}! तुमचा मोफत पुष्पगुच्छ तयार आहे. नवीन प्रवास सुरू करण्यासाठी घ्या. - {shop}')
on conflict do nothing;

do $$ declare f uuid; begin
  if not exists (select 1 from catalog) then
    insert into catalog (name) values ('Flowers') returning id into f;
    insert into catalog (parent_id, name) select f, x from unnest(array['Rose','Jasmine (Mogra)','Marigold','Lily','Orchid','Gerbera','Tuberose']) x;
    insert into catalog (name) values ('Varmala');
    insert into catalog (name, stamp) values ('Bouquet', true);
    insert into catalog (name, stamp) values ('Custom bouquet', true);
  end if;
end $$;

-- Indexes: every link between tables, and everything searched by.
create index if not exists sessions_c on sessions(customer_id);
-- A customer's QR was scanned at the counter (or a booking was marked Loyalty): lets one bill count for the loyalty card.
create table if not exists scans (
  customer_id uuid not null references customers(id) on delete cascade,
  at timestamptz not null default now()
);
create index if not exists scans_c on scans(customer_id, at desc);

create index if not exists stamps_c on stamps(customer_id);
-- Stamps never expire. The ones on a card today are kept for good; any that had already lapsed stay lapsed.
update stamps set expires_at = 'infinity' where expires_at > now() and expires_at <> 'infinity';
create index if not exists stamps_p on stamps(purchase_id);
create index if not exists stamps_r on stamps(used_reward_id);
create index if not exists rewards_c on rewards(customer_id);
create index if not exists rewards_p on rewards(purchase_id);
create index if not exists rewards_cl on rewards(claimed_on);
create index if not exists purchases_c on purchases(customer_id);
create index if not exists purchases_at on purchases(created_at);
create index if not exists occasions_c on occasions(customer_id);
create index if not exists catalog_parent on catalog(parent_id);
create index if not exists invoices_c on invoices(customer_id);
create index if not exists invoices_p on invoices(purchase_id);
create index if not exists invoices_at on invoices(created_at);
create index if not exists customers_at on customers(created_at);
create index if not exists audit_at on audit_log(at);
create index if not exists bookings_deadline on bookings(status, deadline);
create index if not exists bookings_c on bookings(customer_id);
create index if not exists bookings_inv on bookings(invoice_id);

-- Lock every table: no direct access from the browser.
do $$ declare t text; begin
  foreach t in array array['settings','staff','customers','sessions','purchases','rewards','stamps','occasions','templates',
                           'reminder_log','catalog','catalog_images','invoices','bookings','booking_photos','expenses','audit_log','scans','advance_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
  end loop;
end $$;

-- ---------- Functions ----------
create or replace function _short_id(p_name text, p_phone text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare n text; base text; code text; i int := 2;
begin
  n := upper(left(regexp_replace(p_name, '[[:space:][:digit:][:punct:]]', '', 'g'), 4));
  if n = '' then n := 'FB'; end if;
  code := n || right(p_phone, 4);
  if not exists (select 1 from customers where short_id = code) then return code; end if;
  base := n || left(p_phone, 4);
  code := base;
  while exists (select 1 from customers where short_id = code) loop
    code := base || '-' || i; i := i + 1;
  end loop;
  return code;
end $$;

create or replace function _set_short_id() returns trigger language plpgsql security definer set search_path = public, extensions as $$
begin
  perform pg_advisory_xact_lock(hashtext('short_id'));   -- one new ID at a time
  new.short_id := _short_id(new.name, new.phone);
  return new;
end $$;

create or replace function _today() returns date language sql stable set search_path = public, extensions as
$$ select (now() at time zone 'Asia/Kolkata')::date $$;

create or replace function _phone(p text) returns text language plpgsql immutable set search_path = public, extensions as $$
declare d text := regexp_replace(coalesce(p,''), '\D', '', 'g');
begin
  if coalesce(p,'') ~ '[^0-9+() .-]' then raise exception 'bad_phone'; end if;
  if length(d) = 12 and left(d,2) = '91' then d := right(d,10); end if;
  if length(d) = 11 and left(d,1) = '0' then d := right(d,10); end if;
  if d !~ '^[6-9]\d{9}$' then raise exception 'bad_phone'; end if;   -- Indian mobiles only
  return d;
end $$;

create or replace function _hash(t text) returns text language sql immutable set search_path = public, extensions as
$$ select encode(digest(coalesce(t,''), 'sha256'), 'hex') $$;

create or replace function _pin(p text) returns text language plpgsql set search_path = public, extensions as $$
begin
  if p is null or p !~ '^\d{6}$' then raise exception 'bad_pin'; end if;
  return crypt(p, gen_salt('bf', 8));
end $$;

create or replace function _staff() returns staff language plpgsql security definer set search_path = public, extensions as $$
declare s staff;
begin
  select * into s from staff where user_id = auth.uid();
  if s.user_id is null then raise exception 'not_admin'; end if;
  return s;
end $$;

create or replace function _boss() returns staff language plpgsql security definer set search_path = public, extensions as $$
declare s staff := _staff();
begin
  if s.role <> 'boss' then raise exception 'boss_only'; end if;
  return s;
end $$;

create or replace function _ping(cid uuid) returns void language plpgsql security definer set search_path = public, extensions as $$
declare k text;
begin
  select live_key into k from customers where id = cid;
  begin
    perform realtime.send('{}'::jsonb, 'changed', 'card:' || k, false);
  exception when others then null;  -- live update is a bonus, never block a sale
  end;
end $$;

create or replace function _bonus(cid uuid) returns void language sql security definer set search_path = public, extensions as $$
  insert into stamps (customer_id, expires_at)
  select cid, 'infinity' from settings s where s.welcome_bonus
$$;

-- ---------- Input checks ----------
-- A name: no control or invisible characters, 1 to 60 characters, at least one letter or number.
-- The invisible joiner is kept only after a Devanagari virama, where Marathi needs it.
create or replace function _name(p text) returns text language plpgsql immutable set search_path = public, extensions as $$
declare n text := coalesce(p,'');
begin
  n := regexp_replace(n, '[\u0001-\u001F\u007F-\u009F\u00AD\u200B\u200E\u200F\u2028-\u202E\u2060-\u2064\uFEFF]', '', 'g');
  n := regexp_replace(n, '([^\u094D]|^)[\u200C\u200D]+', '\1', 'g');
  n := trim(regexp_replace(n, '\s+', ' ', 'g'));
  if char_length(n) not between 1 and 60 or n !~ '[[:alnum:]]' then raise exception 'bad_name'; end if;
  return n;
end $$;

create or replace function _lang(p text) returns text language plpgsql immutable set search_path = public, extensions as $$
begin
  if p is null or p not in ('en','hi','mr') then raise exception 'bad_lang'; end if;
  return p;
end $$;

-- A number that came in the bill as a real number (never text, NaN or Infinity), rounded to paise.
create or replace function _money(j jsonb) returns numeric language plpgsql immutable set search_path = public, extensions as $$
declare v numeric;
begin
  if jsonb_typeof(j) is distinct from 'number' then raise exception 'bad_prices'; end if;
  v := round((j #>> '{}')::numeric, 2);
  if v <= 0 or v > 1000000 then raise exception 'bad_prices'; end if;
  return v;
end $$;

-- The next time a date comes round, counted from day t. With no day it is the 1st of that month,
-- so a month-only date is reminded once a year, 2 days before that month begins.
create or replace function _date_from(d int, m int, t date) returns date language plpgsql immutable set search_path = public, extensions as $$
declare x date;
begin
  for i in 0..1 loop
    x := make_date(extract(year from t)::int + i, m, 1) + (coalesce(d,1) - 1);   -- 29 Feb falls on 1 Mar in other years
    if x >= t then return x; end if;
  end loop;
  return x;
end $$;

create or replace function _next_date(d int, m int) returns date language sql stable set search_path = public, extensions as $$
  select _date_from(d, m, _today())
$$;

create or replace function public_config() returns jsonb language sql security definer set search_path = public, extensions as $$
  select jsonb_build_object('shop', shop_name, 'needed', stamps_needed) from settings
$$;

create or replace function c_signup(p_name text, p_phone text, p_pin text, p_consent boolean, p_lang text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare ph text := _phone(p_phone); cid uuid; nm text := _name(p_name);
begin
  if exists (select 1 from customers where phone = ph) then raise exception 'phone_taken'; end if;
  insert into customers (name, phone, pin_hash, consent, lang, enrolled_at, verified_at)
    values (nm, ph, _pin(p_pin), coalesce(p_consent,false), _lang(p_lang), null, null) returning id into cid;
  perform _bonus(cid);
  return jsonb_build_object('token', _session(cid));
end $$;

create or replace function c_login(p_phone text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c customers;
begin
  select * into c from customers where phone = _phone(p_phone) for update;
  if c.id is null or c.pin_hash is null then return '{"error":"wrong_login"}'; end if;
  if c.locked_until > now() then return '{"error":"locked"}'; end if;
  if crypt(coalesce(p_pin,''), c.pin_hash) <> c.pin_hash then
    update customers set
      fail_count = case when c.fail_count >= 4 then 0 else c.fail_count + 1 end,
      locked_until = case when c.fail_count >= 4 then now() + interval '15 minutes' end
    where id = c.id;
    return '{"error":"wrong_login"}';
  end if;
  -- an older, shorter PIN still opens the door once, and must then be replaced
  update customers set fail_count = 0, locked_until = null, must_change_pin = must_change_pin or p_pin !~ '^\d{6}$' where id = c.id;
  return jsonb_build_object('token', _session(c.id));
end $$;

create or replace function c_me(p_token text) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare c customers := _cust(p_token);
begin
  if c.must_change_pin then return jsonb_build_object('must_change', true); end if;
  return _card(c) || jsonb_build_object('qr', c.qr_code, 'live', c.live_key,
    -- when bouquets were bought, never the price
    'history', coalesce((select jsonb_agg(x order by x.at desc) from (
      select created_at as at, array_length(prices,1) - free as bouquets, free from purchases
      where customer_id = c.id and undone_at is null order by created_at desc limit 30) x), '[]'));
end $$;

create or replace function c_set_lang(p_token text, p_lang text) returns void language plpgsql security definer set search_path = public, extensions as $$
declare c customers := _ready(p_token);
begin
  update customers set lang = _lang(p_lang) where id = c.id;
end $$;

create or replace function c_delete_occasion(p_token text, p_id uuid) returns void language plpgsql security definer set search_path = public, extensions as $$
declare c customers := _ready(p_token);
begin
  delete from occasions where id = p_id and customer_id = c.id;
end $$;

create or replace function c_logout(p_token text) returns void language sql security definer set search_path = public, extensions as $$
  delete from sessions where token_hash = _hash(p_token)
$$;

create or replace function a_setup_link(p_id uuid) returns text language plpgsql security definer set search_path = public, extensions as $$
declare t text := encode(gen_random_bytes(16), 'hex');
begin
  perform _staff();
  update customers set setup_hash = _hash(t), setup_expires = now() + interval '7 days' where id = p_id and pin_hash is null;
  if not found then raise exception 'has_pin'; end if;
  return t;
end $$;

create or replace function a_find(p_q text) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare q text := trim(coalesce(p_q,''));
begin
  perform _staff();
  return coalesce((select jsonb_agg(x) from (
    select id, name, phone, short_id as code, verified_at is not null as verified from customers
    where q = '' or qr_code = q or strpos(short_id, upper(q)) > 0 or strpos(phone, q) > 0 or strpos(lower(name), lower(q)) > 0
    order by created_at desc limit 50) x), '[]');
end $$;

-- Loyalty counts only for a customer who was scanned (or signed up) at the counter in the last hour.
create or replace function _scanned(cid uuid) returns boolean language sql security definer set search_path = public, extensions as $$
  select exists (select 1 from scans where customer_id = cid);
$$;

create or replace function a_by_qr(p_code text) returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare cid uuid;
begin
  perform _staff();
  select id into cid from customers where qr_code = p_code;
  if cid is null then raise exception 'not_found'; end if;
  delete from scans where at < now() - interval '1 day';
  insert into scans (customer_id) values (cid);
  return cid;
end $$;

create or replace function a_customer(p_id uuid) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare c customers; s settings;
begin
  perform _staff();
  select * into c from customers where id = p_id;
  if c.id is null then raise exception 'not_found'; end if;
  select * into s from settings;
  return _card(c) || jsonb_build_object(
    'scanned', _scanned(c.id),
    'has_pin', c.pin_hash is not null,
    'visits', (select count(*) from purchases where customer_id = c.id and undone_at is null),
    'purchases', coalesce((select jsonb_agg(x) from (
       select p.id, p.earned, p.free, p.due, p.prices, p.created_at, coalesce(st.name,'') as by_name,
              p.created_at > now() - make_interval(mins => s.undo_minutes) as can_undo
       from purchases p left join staff st on st.user_id = p.staff_id
       where p.customer_id = c.id and p.undone_at is null order by p.created_at desc limit 5) x), '[]'),
    'upcoming', coalesce((select jsonb_agg(jsonb_build_object('label', o.label, 'date', _next_date(o.day, o.month)))
       from occasions o where o.customer_id = c.id and _next_date(o.day, o.month) - _today() <= 2), '[]'));
end $$;

-- Logged once per occasion per year, and only for customers who agreed to offers.
create or replace function a_mark_sent(p_kind text, p_ref uuid, p_date date) returns void language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff();
begin
  insert into reminder_log (kind, ref_id, ref_date, sent_by)
    select p_kind, o.id, p_date, st.user_id from occasions o join customers c on c.id = o.customer_id
    where p_kind in ('occasion', 'occasion_day') and o.id = p_ref and c.consent and _next_date(o.day, o.month) = p_date
    on conflict do nothing;
end $$;

create or replace function a_templates() returns jsonb language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _staff();
  return (select jsonb_agg(t order by key, lang) from templates t);
end $$;

create or replace function a_invoices(p_from date, p_to date) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff(); f date := p_from; t date := p_to;
begin
  if st.role <> 'boss' then f := _today(); t := _today(); end if;
  return coalesce((select jsonb_agg(i order by i.no desc) from invoices i
    where (i.created_at at time zone 'Asia/Kolkata')::date between f and t or (i.pay_pending > 0 and i.voided_at is null)), '[]');
end $$;

-- Collect some or all of what a customer still owes, in cash and/or UPI.
create or replace function a_settle(p_id uuid, p_cash numeric, p_upi numeric) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff(); i invoices; c numeric := round(coalesce(p_cash,0), 2); u numeric := round(coalesce(p_upi,0), 2); parts int;
begin
  select * into i from invoices where id = p_id for update;
  if i.id is null or i.voided_at is not null or i.pay_pending <= 0 then raise exception 'not_found'; end if;
  if c::text in ('NaN','Infinity') or u::text in ('NaN','Infinity') or c < 0 or u < 0 or c + u <= 0 or c + u > i.pay_pending then raise exception 'bad_split'; end if;
  update invoices set pay_cash = pay_cash + c, pay_upi = pay_upi + u, pay_pending = pay_pending - c - u where id = i.id returning * into i;
  parts := (i.pay_cash > 0)::int + (i.pay_upi > 0)::int + (i.pay_pending > 0)::int;
  update invoices set payment = case when parts > 1 then 'Split' when i.pay_upi > 0 then 'UPI' when i.pay_pending > 0 then 'Pending' else 'Cash' end where id = i.id returning * into i;
  perform _audit(st, 'settle', i.customer_id, i.id, null, null, jsonb_build_object('cash', c, 'upi', u), '');
  return to_jsonb(i);
end $$;

-- Older shortcut: the whole balance in one method.
create or replace function a_set_payment(p_id uuid, p_payment text) returns void language plpgsql security definer set search_path = public, extensions as $$
declare owed numeric;
begin
  perform _staff();
  if coalesce(p_payment,'') not in ('Cash','UPI') then raise exception 'bad_payment'; end if;
  select pay_pending into owed from invoices where id = p_id;
  perform a_settle(p_id, case when p_payment = 'Cash' then owed else 0 end, case when p_payment = 'UPI' then owed else 0 end);
end $$;

create or replace function a_customers() returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff();
begin
  return coalesce((select jsonb_agg(x order by lower(x.name), x.created_at) from (
    select id, name, phone, short_id as code, consent, created_at, verified_at is not null as verified,
      (select coalesce(sum(earned),0) from purchases p where p.customer_id = c.id and p.undone_at is null) as bouquets,
      case when st.role = 'boss' then (select coalesce(sum(total),0) from invoices i where i.customer_id = c.id and i.voided_at is null) end as spent
    from customers c) x), '[]');
end $$;

create or replace function a_occasions() returns jsonb language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _staff();
  return coalesce((select jsonb_agg(x order by x.date, lower(x.name)) from (
    select o.id, o.kind, o.label, o.who, (o.day is null) as month_only, _next_date(o.day,o.month) as date, c.id as customer, c.name, c.phone, c.lang, c.consent,
      exists (select 1 from reminder_log l where l.kind = 'occasion' and l.ref_id = o.id and l.ref_date = _next_date(o.day,o.month)) as sent,
      exists (select 1 from reminder_log l where l.kind = 'occasion_day' and l.ref_id = o.id and l.ref_date = _next_date(o.day,o.month)) as sent_day
    from occasions o join customers c on c.id = o.customer_id) x), '[]');
end $$;

create or replace function a_add_expense(p_date date, p_category text, p_amount numeric, p_note text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff();
begin
  if st.role <> 'boss' and p_date is distinct from _today() then raise exception 'today_only'; end if;   -- admin can only note today's spending
  if p_amount is null or p_amount::text in ('NaN','Infinity','-Infinity') or p_amount <= 0 or p_amount > 10000000 then raise exception 'bad_prices'; end if;
  insert into expenses (on_date, category, amount, note, staff_id)
    values (p_date, left(coalesce(p_category,'Other'),40), p_amount, left(coalesce(p_note,''),200), st.user_id);
end $$;

-- What the signed-in person themselves wrote down today (no totals, nothing about sales).
create or replace function a_my_expenses() returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('category', e.category, 'amount', e.amount, 'note', e.note, 'at', e.created_at) order by e.created_at desc)
    from expenses e where e.staff_id = st.user_id and e.on_date = _today()), '[]');
end $$;

create or replace function a_delete_expense(p_id uuid) returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _boss();
  delete from expenses where id = p_id;
end $$;

-- Money by the day it actually came in (India time): advances when taken, the rest on the bill's day,
-- and later collections on the day they were collected.
create or replace function _money() returns table(d date, cash numeric, upi numeric, kind text, who text)
language sql security definer set search_path = public, extensions as $$
  select (a.at at time zone 'Asia/Kolkata')::date, a.cash, a.upi, 'advance', b.client_name
    from advance_log a join bookings b on b.id = a.booking_id left join invoices i on i.id = b.invoice_id
    where b.status <> 'cancelled' and i.voided_at is null
  union all
  select (i.created_at at time zone 'Asia/Kolkata')::date,
      i.pay_cash - case when l.logged then i.advance_cash else 0 end - s.c, i.pay_upi - case when l.logged then i.advance_upi else 0 end - s.u, 'bill', i.client_name
    from invoices i
    -- an advance is taken off the bill only when it is already counted on its own day (new bookings)
    cross join lateral (select exists (select 1 from bookings b join advance_log a on a.booking_id = b.id where b.invoice_id = i.id) logged) l
    cross join lateral (select coalesce(sum((after->>'cash')::numeric),0) c, coalesce(sum((after->>'upi')::numeric),0) u
      from audit_log where action = 'settle' and invoice_id = i.id and at >= coalesce((select new_rules_from from settings), '-infinity')) s
    where i.voided_at is null
  union all
  select (l.at at time zone 'Asia/Kolkata')::date, (l.after->>'cash')::numeric, (l.after->>'upi')::numeric, 'collected', i.client_name
    from audit_log l join invoices i on i.id = l.invoice_id where l.action = 'settle' and i.voided_at is null
      and l.at >= coalesce((select new_rules_from from settings), '-infinity')
$$;

-- A customer's past orders and what they have spent in all.
create or replace function a_history(p_id uuid) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _staff();
  return jsonb_build_object(
    'spent', (select coalesce(sum(total),0) from invoices where customer_id = p_id),
    'orders', coalesce((select jsonb_agg(x order by x.no desc) from (select id, no, created_at, lines, total, pay_pending
        from invoices where customer_id = p_id and voided_at is null) x), '[]'));
end $$;

create or replace function a_report(p_kind text, p_from date, p_to date) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare q text; cols text[]; rows jsonb;
begin
  perform _boss();
  if p_kind = 'sales' then
    cols := array['Bill','Date','Client','Phone','Free bouquet','Discount','Total','Cash','UPI','Still to collect','Payment','Status'];
    q := $q$select 'FB-' || lpad(no::text,4,'0') "Bill", to_char(created_at at time zone 'Asia/Kolkata','YYYY-MM-DD HH24:MI') "Date", client_name "Client", client_phone "Phone",
      discount "Free bouquet", extra_discount "Discount", total "Total", pay_cash "Cash", pay_upi "UPI", pay_pending "Still to collect", payment "Payment",
      case when voided_at is not null then 'Cancelled' when pay_pending > 0 and pay_cash + pay_upi > 0 then 'Part paid' when pay_pending > 0 then 'Unpaid' else 'Paid' end "Status" from invoices
      where (created_at at time zone 'Asia/Kolkata')::date between $1 and $2 order by no$q$;
  elsif p_kind = 'items' then
    cols := array['Item','Quantity','Amount'];
    q := $q$select l->>'name' "Item", sum((l->>'qty')::int) "Quantity", sum((l->>'qty')::int * (l->>'price')::numeric) "Amount"
      from invoices, jsonb_array_elements(lines) l where voided_at is null and (created_at at time zone 'Asia/Kolkata')::date between $1 and $2
      group by 1 order by 3 desc$q$;
  elsif p_kind = 'customers' then
    cols := array['Name','Phone','QR ID','Joined','Bouquets','Bills','Spent','Offers OK'];
    q := $q$select name "Name", phone "Phone", short_id "QR ID", to_char(created_at at time zone 'Asia/Kolkata','YYYY-MM-DD') "Joined",
      (select coalesce(sum(earned),0) from purchases p where p.customer_id = c.id and p.undone_at is null) "Bouquets",
      (select count(*) from invoices i where i.customer_id = c.id and voided_at is null and (i.created_at at time zone 'Asia/Kolkata')::date between $1 and $2) "Bills",
      (select coalesce(sum(total),0) from invoices i where i.customer_id = c.id and voided_at is null and (i.created_at at time zone 'Asia/Kolkata')::date between $1 and $2) "Spent",
      case when consent then 'Yes' else 'No' end "Offers OK" from customers c order by lower(name)$q$;
  elsif p_kind = 'occasions' then
    cols := array['Next date','Occasion','Type','Name','Phone'];
    q := $q$select _next_date(o.day,o.month) "Next date", o.label "Occasion", o.kind "Type", c.name "Name", c.phone "Phone"
      from occasions o join customers c on c.id = o.customer_id order by 1$q$;
  elsif p_kind = 'free' then
    cols := array['Earned on','Given on','Name','Phone'];
    q := $q$select to_char(r.created_at at time zone 'Asia/Kolkata','YYYY-MM-DD') "Earned on", coalesce(to_char(r.redeemed_at at time zone 'Asia/Kolkata','YYYY-MM-DD'),'Waiting') "Given on",
      c.name "Name", c.phone "Phone" from rewards r join customers c on c.id = r.customer_id
      where (r.created_at at time zone 'Asia/Kolkata')::date between $1 and $2 order by r.created_at$q$;
  elsif p_kind = 'expenses' then
    cols := array['Date','Category','Amount','Note'];
    q := $q$select on_date "Date", category "Category", amount "Amount", note "Note" from expenses where on_date between $1 and $2 order by on_date$q$;
  elsif p_kind = 'profit' then
    cols := array['Month','Earned','Spent','Profit'];
    q := $q$select m "Month", sum(e) "Earned", sum(x) "Spent", sum(e) - sum(x) "Profit" from (
      select to_char(d,'YYYY-MM') m, cash + upi e, 0 x from _money() where d between $1 and $2
      union all select to_char(on_date,'YYYY-MM'), 0, amount from expenses where on_date between $1 and $2) z group by m order by m$q$;
  elsif p_kind = 'cancelled' then
    cols := array['Bill','Date','Client','Total','Cancelled on','By','Reason'];
    q := $q$select 'FB-' || lpad(i.no::text,4,'0') "Bill", to_char(i.created_at at time zone 'Asia/Kolkata','YYYY-MM-DD HH24:MI') "Date", i.client_name "Client", i.total "Total",
      to_char(i.voided_at at time zone 'Asia/Kolkata','YYYY-MM-DD HH24:MI') "Cancelled on", coalesce(a.staff_name,'') "By", coalesce(a.reason,'') "Reason"
      from invoices i left join lateral (select staff_name, reason from audit_log where invoice_id = i.id and action in ('void_bill','undo') order by id desc limit 1) a on true
      where i.voided_at is not null and (i.voided_at at time zone 'Asia/Kolkata')::date between $1 and $2 order by i.no$q$;
  else raise exception 'not_found'; end if;
  execute format('select coalesce(jsonb_agg(t), ''[]'') from (%s) t', q) into rows using p_from, p_to;
  return jsonb_build_object('cols', to_jsonb(cols), 'rows', rows);
end $$;

create or replace function _occasion(cid uuid, p_id uuid, p_kind text, p_who text, p_day int, p_month int, p_year int) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare lbl text;
begin
  if p_who is null or p_who not in ('mom','dad','wife','husband','self','parents','son','daughter','brother','sister','friend','other') then raise exception 'bad_name'; end if;
  if p_kind is null or p_kind not in ('birthday','anniversary','other') then raise exception 'bad_kind'; end if;
  if p_month is null or p_month not between 1 and 12 or (p_year is not null and p_year not between 1900 and 2100) then raise exception 'bad_date'; end if;
  begin perform make_date(2024, p_month, coalesce(p_day,1));
  exception when others then raise exception 'bad_date'; end;
  lbl := initcap(case p_kind when 'other' then 'occasion' else p_kind end) || ' ' || initcap(p_who);
  if p_id is null then
    if (select count(*) from occasions where customer_id = cid) >= 20 then raise exception 'too_many'; end if;
    insert into occasions (customer_id, kind, label, who, day, month, year) values (cid, p_kind, lbl, p_who, p_day, p_month, p_year);
  else
    update occasions set kind = p_kind, label = lbl, who = p_who, day = p_day, month = p_month, year = p_year where id = p_id and customer_id = cid;
  end if;
end $$;

create or replace function c_save_occasion(p_token text, p_id uuid, p_kind text, p_who text, p_day int, p_month int, p_year int) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare c customers := _ready(p_token);
begin
  perform _occasion(c.id, p_id, p_kind, p_who, p_day, p_month, p_year);
end $$;

create or replace function c_join(p_token text, p_dates jsonb) returns void language plpgsql security definer set search_path = public, extensions as $$
declare c customers := _ready(p_token); d jsonb;
begin
  if jsonb_typeof(p_dates) is distinct from 'array' or jsonb_array_length(p_dates) not between 1 and 10 then raise exception 'need_date'; end if;
  for d in select * from jsonb_array_elements(p_dates) loop
    perform _occasion(c.id, null, d->>'kind', d->>'who', (d->>'day')::int, (d->>'month')::int, (d->>'year')::int);
  end loop;
  update customers set enrolled_at = coalesce(enrolled_at, now()) where id = c.id;
  perform _ping(c.id);
end $$;

create or replace function a_loyalty(p_from date, p_to date) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _boss(); s settings; out jsonb;
begin
  select * into s from settings;
  with m as (select * from customers where enrolled_at is not null),
  pu as (select p.*, (p.created_at at time zone 'Asia/Kolkata')::date as d from purchases p where undone_at is null and customer_id in (select id from m)),
  card as (select m.id, case when exists (select 1 from rewards r where r.customer_id = m.id and r.redeemed_at is null) then s.stamps_needed
      else (select count(*) from stamps x where x.customer_id = m.id and x.used_reward_id is null and x.expires_at > now()) end as n from m)
  select jsonb_build_object(
    'members', (select count(*) from m),
    'joined', (select count(*) from m where (enrolled_at at time zone 'Asia/Kolkata')::date between p_from and p_to),
    'active', (select count(distinct customer_id) from pu where d between p_from and p_to),
    'repeat', (select count(*) from (select customer_id from pu group by 1 having count(*) > 1) x),
    'bouquets', (select coalesce(sum(earned),0) from pu where d between p_from and p_to),
    'completed', (select count(*) from rewards where (created_at at time zone 'Asia/Kolkata')::date between p_from and p_to),
    'given', (select count(*) from rewards where (redeemed_at at time zone 'Asia/Kolkata')::date between p_from and p_to),
    'needed', s.stamps_needed,
    'cards', (select jsonb_agg((select count(*) from card where least(card.n, s.stamps_needed) = i) order by i) from generate_series(0, s.stamps_needed) i),
    'months', (select jsonb_agg(jsonb_build_object('key', to_char(g,'YYYY-MM'),
        'bouquets', (select coalesce(sum(earned),0) from pu where to_char(d,'YYYY-MM') = to_char(g,'YYYY-MM')),
        'joined', (select count(*) from m where to_char(enrolled_at at time zone 'Asia/Kolkata','YYYY-MM') = to_char(g,'YYYY-MM'))) order by g)
      from generate_series(date_trunc('month', _today()) - interval '5 months', date_trunc('month', _today()), interval '1 month') g),
    'waiting', coalesce((select jsonb_agg(x order by x.since) from (select m.id, m.name, m.phone, r.created_at as since from rewards r join m on m.id = r.customer_id where r.redeemed_at is null) x), '[]'),
    'top', coalesce((select jsonb_agg(x order by x.bouquets desc) from (select m.id, m.name, m.phone, sum(pu.earned) as bouquets, count(*) as visits
        from pu join m on m.id = pu.customer_id where pu.d between p_from and p_to group by m.id, m.name, m.phone order by 4 desc limit 8) x), '[]')
  ) into out;
  if st.role = 'boss' then
    out := out || (select jsonb_build_object(
      'member_sales', coalesce(sum(pay_cash + pay_upi) filter (where customer_id is not null),0),
      'other_sales', coalesce(sum(pay_cash + pay_upi) filter (where customer_id is null),0),
      'free_value', coalesce(sum(discount),0),
      'discounts', coalesce(sum(extra_discount),0))
      from invoices where voided_at is null and (created_at at time zone 'Asia/Kolkata')::date between p_from and p_to);
  end if;
  return out;
end $$;

create or replace function a_money(p_month date) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a date := date_trunc('month', p_month)::date; z date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
begin
  perform _boss();
  return jsonb_build_object(
    'months', (select jsonb_agg(jsonb_build_object('key', to_char(m,'YYYY-MM'),
        'earned', (select coalesce(sum(cash + upi),0) from _money() where to_char(d,'YYYY-MM') = to_char(m,'YYYY-MM')),
        'bills', (select count(*) from invoices where voided_at is null and to_char(created_at at time zone 'Asia/Kolkata','YYYY-MM') = to_char(m,'YYYY-MM')),
        'spent', (select coalesce(sum(amount),0) from expenses where to_char(on_date,'YYYY-MM') = to_char(m,'YYYY-MM'))) order by m)
      from generate_series(a - interval '5 months', a, interval '1 month') m),
    'pending', (select coalesce(sum(pay_pending),0) from invoices where voided_at is null),
    'payments', (select jsonb_build_object('Cash', coalesce(sum(cash),0), 'UPI', coalesce(sum(upi),0), 'Pending',
        (select coalesce(sum(pay_pending),0) from invoices where voided_at is null and (created_at at time zone 'Asia/Kolkata')::date between a and z))
        from _money() where d between a and z),
    'items', coalesce((select jsonb_agg(x order by x.amount desc) from (select l->>'name' as name, sum((l->>'qty')::int) as qty, sum((l->>'qty')::int * (l->>'price')::numeric) as amount
        from invoices, jsonb_array_elements(lines) l where voided_at is null and (created_at at time zone 'Asia/Kolkata')::date between a and z group by 1 order by 3 desc limit 6) x), '[]'),
    'list', coalesce((select jsonb_agg(e order by on_date desc, created_at desc) from expenses e where on_date between a and z), '[]'));
end $$;

create or replace function _session(cid uuid) returns text language plpgsql security definer set search_path = public, extensions as $$
declare t text := encode(gen_random_bytes(24), 'hex');
begin
  delete from sessions where expires_at < now();
  insert into sessions (token_hash, customer_id) values (_hash(t), cid);
  return t;
end $$;

-- A session lasts 90 days, counted again from the last use.
create or replace function _cust(tok text) returns customers language plpgsql security definer set search_path = public, extensions as $$
declare c customers;
begin
  select cu.* into c from sessions s join customers cu on cu.id = s.customer_id
   where s.token_hash = _hash(tok) and s.expires_at > now();
  if c.id is null then raise exception 'logged_out'; end if;
  update sessions set expires_at = now() + interval '90 days'
   where token_hash = _hash(tok) and expires_at < now() + interval '89 days';
  return c;
end $$;

-- Turn full cards into rewards (oldest stamps first). Rewards never expire.
create or replace function _convert(cid uuid, pid uuid) returns void language plpgsql security definer set search_path = public, extensions as $$
declare s settings; rid uuid;
begin
  select * into s from settings;
  loop
    exit when (select count(*) from stamps where customer_id = cid and used_reward_id is null and expires_at > now()) < s.stamps_needed;
    exit when (select count(*) from rewards where customer_id = cid and redeemed_at is null) >= s.max_unclaimed;
    insert into rewards (customer_id, purchase_id, value_cap, expires_at)
      values (cid, pid, s.free_cap, null) returning id into rid;
    update stamps set used_reward_id = rid where id in (
      select id from stamps where customer_id = cid and used_reward_id is null and expires_at > now()
      order by created_at, id limit s.stamps_needed);
  end loop;
end $$;

-- One bill. If the card is full, the next bouquet is free (up to the value limit)
-- and a new cycle starts. The free bouquet earns no stamp.
create or replace function _buy(cid uuid, p_prices numeric[], sid uuid) returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare s settings; pid uuid; price numeric; rid uuid; n int := 0; f int := 0; total numeric := 0;
begin
  select * into s from settings;
  if coalesce(array_length(p_prices,1),0) not between 1 and 50 then raise exception 'bad_prices'; end if;
  if exists (select 1 from unnest(p_prices) p where p is null or p <= 0 or p > 1000000) then raise exception 'bad_prices'; end if;
  perform 1 from customers where id = cid for update;   -- two phones at once wait their turn
  if not found then raise exception 'not_found'; end if;
  insert into purchases (customer_id, staff_id, prices, earned) values (cid, sid, p_prices, 0) returning id into pid;
  foreach price in array p_prices loop
    select id into rid from rewards where customer_id = cid and redeemed_at is null order by created_at limit 1;
    if rid is not null then
      update rewards set redeemed_at = now(), redeemed_by = sid, claimed_on = pid where id = rid;
      f := f + 1;
      total := total + greatest(price - s.free_cap, 0);
    else
      total := total + price;
      if price >= s.min_price then
        insert into stamps (customer_id, purchase_id, staff_id, expires_at)
          values (cid, pid, sid, 'infinity');
        n := n + 1;
        perform _convert(cid, pid);
      end if;
    end if;
  end loop;
  update purchases set earned = n, free = f, due = total where id = pid;
  update customers set enrolled_at = coalesce(enrolled_at, now()) where id = cid;   -- a bouquet enrols them
  perform _ping(cid);
  return pid;
end $$;

-- Everything a screen needs to draw one customer's card.
create or replace function _card(c customers) returns jsonb language sql security definer set search_path = public, extensions as $$
  select jsonb_build_object(
    'id', c.id, 'verified', c.verified_at is not null, 'enrolled', c.enrolled_at is not null, 'code', c.short_id, 'name', c.name, 'phone', c.phone, 'lang', c.lang, 'consent', c.consent,
    'needed', s.stamps_needed,
    -- a full card stays full until the free bouquet is claimed
    'stamps', case when exists (select 1 from rewards where customer_id = c.id and redeemed_at is null)
        then s.stamps_needed
        else (select count(*) from stamps where customer_id = c.id and used_reward_id is null and expires_at > now()) end,
    'total_stamps', (select count(*) from stamps where customer_id = c.id),
    'lifetime', (select coalesce(sum(earned),0) from purchases where customer_id = c.id and undone_at is null),
    'rewards', coalesce((select jsonb_agg(jsonb_build_object('id', r.id) order by r.created_at)
        from rewards r where r.customer_id = c.id and r.redeemed_at is null), '[]'),
    'occasions', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'kind', o.kind, 'label', o.label, 'who', o.who, 'year', o.year, 'day', o.day, 'month', o.month) order by o.month, o.day)
        from occasions o where o.customer_id = c.id), '[]'))
  from settings s
$$;

create or replace function c_setup(p_setup text, p_pin text, p_consent boolean, p_lang text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare cid uuid;
begin
  update customers set pin_hash = _pin(p_pin), consent = coalesce(p_consent,false), lang = _lang(p_lang),
    setup_hash = null, setup_expires = null, must_change_pin = false, fail_count = 0, locked_until = null
  where setup_hash = _hash(p_setup) and setup_expires > now() returning id into cid;
  if cid is null then raise exception 'bad_link'; end if;
  delete from sessions where customer_id = cid;
  return jsonb_build_object('token', _session(cid));
end $$;

create or replace function c_change_pin(p_token text, p_pin text) returns void language plpgsql security definer set search_path = public, extensions as $$
declare c customers := _cust(p_token);
begin
  update customers set pin_hash = _pin(p_pin), must_change_pin = false where id = c.id;
  delete from sessions where customer_id = c.id and token_hash <> _hash(p_token);   -- sign out other phones
end $$;

create or replace function c_logout_all(p_token text) returns void language plpgsql security definer set search_path = public, extensions as $$
declare c customers := _cust(p_token);
begin
  delete from sessions where customer_id = c.id;
end $$;

create or replace function a_me() returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff(); s settings;
begin
  select * into s from settings;
  return jsonb_build_object('name', st.name, 'role', st.role, 'shop', s.shop_name, 'min_price', s.min_price, 'free_cap', s.free_cap,
    'undo_minutes', s.undo_minutes,
    'backup_due', st.role = 'boss' and (s.last_backup_at is null or s.last_backup_at < now() - interval '30 days'));
end $$;

create or replace function a_register(p_name text, p_phone text, p_consent boolean, p_lang text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff(); ph text := _phone(p_phone); cid uuid; nm text := _name(p_name);
begin
  if exists (select 1 from customers where phone = ph) then raise exception 'phone_taken'; end if;
  insert into customers (name, phone, consent, lang) values (nm, ph, coalesce(p_consent,false), _lang(p_lang)) returning id into cid;
  perform _bonus(cid);
  return jsonb_build_object('id', cid, 'setup', a_setup_link(cid));
end $$;

-- Staff confirm, at the counter, that an online sign-up really is the person with that number.
create or replace function a_verify(p_id uuid) returns void language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff();
begin
  update customers set verified_at = now() where id = p_id and verified_at is null;
  if found then perform _audit(st, 'verify', p_id, null, null, null, null, ''); end if;
end $$;

-- A customer who still has to choose a new PIN can do nothing else first.
create or replace function _ready(tok text) returns customers language plpgsql security definer set search_path = public, extensions as $$
declare c customers := _cust(tok);
begin
  if c.must_change_pin then raise exception 'must_change'; end if;
  return c;
end $$;

-- ---------- Activity log ----------
create or replace function _audit(st staff, p_action text, p_customer uuid, p_invoice uuid, p_purchase uuid, p_before jsonb, p_after jsonb, p_reason text)
returns void language sql security definer set search_path = public, extensions as $$
  insert into audit_log (staff_id, staff_name, action, customer_id, invoice_id, purchase_id, before, after, reason)
  values (st.user_id, st.name, p_action, p_customer, p_invoice, p_purchase, p_before, p_after, left(trim(coalesce(p_reason,'')), 200))
$$;

-- Takes a bill's stamps back (and gives back a free bouquet used on it). Only the newest, only for a few minutes.
create or replace function _undo(p_purchase uuid) returns purchases language plpgsql security definer set search_path = public, extensions as $$
declare p purchases; s settings; ids uuid[];
begin
  select * into s from settings;
  select * into p from purchases where id = p_purchase;
  if p.id is null then raise exception 'not_found'; end if;
  perform 1 from customers where id = p.customer_id for update;
  select * into p from purchases where id = p_purchase;
  if p.undone_at is not null or p.created_at <= now() - make_interval(mins => s.undo_minutes) then raise exception 'too_late'; end if;
  if exists (select 1 from purchases where customer_id = p.customer_id and undone_at is null and created_at > p.created_at) then
    raise exception 'undo_newer'; end if;
  update rewards set redeemed_at = null, redeemed_by = null, claimed_on = null where claimed_on = p.id;
  select coalesce(array_agg(id), '{}') into ids from rewards
    where redeemed_at is null and (purchase_id = p.id or id in (select used_reward_id from stamps where purchase_id = p.id));
  update stamps set used_reward_id = null where used_reward_id = any(ids);
  delete from rewards where id = any(ids);
  delete from stamps where purchase_id = p.id;
  update purchases set undone_at = now() where id = p.id;
  update invoices set voided_at = coalesce(voided_at, now()) where purchase_id = p.id;
  perform _ping(p.customer_id);
  return p;
end $$;

create or replace function a_undo(p_purchase uuid, p_reason text) returns void language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff(); p purchases; inv uuid;
begin
  if length(trim(coalesce(p_reason,''))) = 0 then raise exception 'need_reason'; end if;
  p := _undo(p_purchase);
  select id into inv from invoices where purchase_id = p.id limit 1;
  perform _audit(st, 'undo', p.customer_id, inv, p.id, to_jsonb(p), null, p_reason);
end $$;

create or replace function a_void_invoice(p_id uuid, p_reason text) returns void language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff(); i invoices; mins int; reversed boolean := false;
begin
  if length(trim(coalesce(p_reason,''))) = 0 then raise exception 'need_reason'; end if;
  select undo_minutes into mins from settings;
  select * into i from invoices where id = p_id for update;
  if i.id is null or i.voided_at is not null then raise exception 'not_found'; end if;
  if st.role <> 'boss' and i.created_at <= now() - make_interval(mins => mins) then raise exception 'too_late'; end if;
  -- take the stamps back when that is still possible; an old bill only leaves the money records
  if i.purchase_id is not null then
    begin perform _undo(i.purchase_id); reversed := true; exception when others then null; end;
  end if;
  update invoices set voided_at = now() where id = i.id;
  perform _audit(st, 'void_bill', i.customer_id, i.id, i.purchase_id, to_jsonb(i), jsonb_build_object('stamps_taken_back', reversed), p_reason);
end $$;

drop function if exists a_reset_pin(uuid);
create or replace function a_reset_pin(p_id uuid, p_reason text default '') returns text language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff(); t text; b bytea := gen_random_bytes(3);
begin
  t := lpad(((get_byte(b,0) * 65536 + get_byte(b,1) * 256 + get_byte(b,2)) % 1000000)::text, 6, '0');
  update customers set pin_hash = _pin(t), must_change_pin = true, fail_count = 0, locked_until = null,
    setup_hash = null where id = p_id;
  if not found then raise exception 'not_found'; end if;
  delete from sessions where customer_id = p_id;
  perform _audit(st, 'reset_pin', p_id, null, null, null, null, p_reason);
  return t;
end $$;

create or replace function a_reminders() returns jsonb language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _staff();
  return jsonb_build_object('occasions', coalesce((select jsonb_agg(x order by x.date) from (
      select o.id as ref, o.kind, o.label, _next_date(o.day,o.month) as date, c.name, c.phone, c.lang,
        exists (select 1 from reminder_log l where l.kind='occasion' and l.ref_id=o.id and l.ref_date=_next_date(o.day,o.month)) as sent
      from occasions o join customers c on c.id = o.customer_id
      where c.consent and _next_date(o.day,o.month) - _today() between 0 and 2) x), '[]'));
end $$;

-- ---------- Catalog ----------
create or replace function a_catalog() returns jsonb language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _staff();
  return coalesce((select jsonb_agg(to_jsonb(c) || jsonb_build_object('image_v',
      (select extract(epoch from updated_at)::text from catalog_images i where i.item_id = c.id)) order by c.created_at, c.name) from catalog c), '[]');
end $$;

create or replace function a_catalog_image(p_id uuid) returns text language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _staff();
  return (select 'data:' || mime || ';base64,' || replace(encode(data,'base64'), E'\n', '') from catalog_images where item_id = p_id);
end $$;

-- A thumbnail must really be a JPEG or WebP picture, not just be named one.
create or replace function _image(p text, out data bytea, out mime text) language plpgsql set search_path = public, extensions as $$
begin
  if length(p) > 45000 or p !~ '^data:image/(jpeg|webp);base64,[A-Za-z0-9+/=]+$' then raise exception 'bad_image'; end if;
  data := decode(split_part(p, ',', 2), 'base64');
  if length(data) > 30000 then raise exception 'bad_image'; end if;
  if substring(data from 1 for 3) = '\xffd8ff'::bytea then mime := 'image/jpeg';
  elsif substring(data from 1 for 4) = '\x52494646'::bytea and substring(data from 9 for 4) = '\x57454250'::bytea then mime := 'image/webp';
  else raise exception 'bad_image'; end if;
end $$;

-- A booking photo must really be a JPEG, and a small one.
create or replace function _photo(p text) returns bytea language plpgsql set search_path = public, extensions as $$
declare d bytea;
begin
  if length(p) > 125000 or p !~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$' then raise exception 'bad_image'; end if;
  d := decode(split_part(p, ',', 2), 'base64');
  if length(d) > 90000 or substring(d from 1 for 3) <> '\xffd8ff'::bytea then raise exception 'bad_image'; end if;
  return d;
end $$;

-- Save the photo list of a booking. Each entry is {"id": an existing photo to keep} or {"data": a new picture}.
-- Photos not listed are removed.
create or replace function _save_photos(p_booking uuid, p_list jsonb) returns void language plpgsql set search_path = public, extensions as $$
declare x jsonb; i int; keep uuid[] := '{}'; nid uuid;
begin
  if jsonb_typeof(p_list) is distinct from 'array' then raise exception 'bad_image'; end if;
  if jsonb_array_length(p_list) > 6 then raise exception 'too_many_photos'; end if;
  for x, i in select value, ordinality from jsonb_array_elements(p_list) with ordinality loop
    if x ? 'id' then
      update booking_photos set pos = i where id = (x->>'id')::uuid and booking_id = p_booking returning id into nid;
      if nid is null then raise exception 'not_found'; end if;
    else
      if x->>'data' is null then raise exception 'bad_image'; end if;
      insert into booking_photos (booking_id, data, pos) values (p_booking, _photo(x->>'data'), i) returning id into nid;
    end if;
    keep := keep || nid; nid := null;
  end loop;
  delete from booking_photos where booking_id = p_booking and not (id = any(keep));
end $$;

create or replace function a_save_item(p_id uuid, p_name text, p_parent uuid, p_price numeric, p_stamp boolean, p_image text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff(); old jsonb; it catalog;
begin
  p_name := _name(p_name);
  if p_price is not null then p_price := _money(to_jsonb(p_price)); end if;
  if p_parent is not null and not exists (select 1 from catalog where id = p_parent and parent_id is null) then raise exception 'not_found'; end if;
  if p_id is null then
    insert into catalog (parent_id, name, price, stamp) values (p_parent, p_name, p_price, coalesce(p_stamp,false)) returning * into it;
  else
    select to_jsonb(c) into old from catalog c where id = p_id;
    update catalog set name = p_name, price = p_price, stamp = coalesce(p_stamp,false) where id = p_id returning * into it;
    if it.id is null then raise exception 'not_found'; end if;
  end if;
  -- picture: null keeps it, '' removes it
  if p_image = '' then delete from catalog_images where item_id = it.id;
  elsif p_image is not null then
    insert into catalog_images (item_id, data, mime) select it.id, x.data, x.mime from _image(p_image) x
      on conflict (item_id) do update set data = excluded.data, mime = excluded.mime, updated_at = clock_timestamp();
  end if;
  perform _audit(st, case when p_id is null then 'catalog_add' else 'catalog_edit' end, null, null, null, old,
    to_jsonb(it) || jsonb_build_object('picture_changed', p_image is not null), '');
end $$;

create or replace function a_delete_item(p_id uuid) returns void language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff(); old jsonb;
begin
  select jsonb_agg(to_jsonb(c)) into old from catalog c where id = p_id or parent_id = p_id;
  delete from catalog where id = p_id;
  if old is not null then perform _audit(st, 'catalog_delete', null, null, null, old, null, ''); end if;
end $$;

-- Checks the lines of a bill or booking. Gives back clean lines, the total, and the price of each bouquet.
create or replace function _parse_lines(p_lines jsonb, out o_lines jsonb, out o_gross numeric, out o_bqs numeric[])
language plpgsql set search_path = public, extensions as $$
declare l jsonb; it catalog; par catalog; qty int; price numeric;
begin
  o_lines := '[]'; o_gross := 0; o_bqs := '{}';
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 100 then raise exception 'no_lines'; end if;
  for l in select * from jsonb_array_elements(p_lines) loop
    select * into it from catalog where id = (l->>'item')::uuid;
    if it.id is null then raise exception 'item_gone'; end if;
    select * into par from catalog where id = it.parent_id;
    if jsonb_typeof(l->'qty') is distinct from 'number' or (l->>'qty')::numeric <> trunc((l->>'qty')::numeric)
       or (l->>'qty')::numeric not between 1 and 500 then raise exception 'bad_qty'; end if;
    qty := (l->>'qty')::numeric; price := _money(l->'price');
    o_gross := o_gross + qty * price;
    if it.stamp or coalesce(par.stamp, false) then
      if coalesce(array_length(o_bqs,1),0) + qty > 50 then raise exception 'too_many_bouquets'; end if;
      o_bqs := o_bqs || array_fill(price, array[qty]);
    end if;
    o_lines := o_lines || jsonb_build_object('item', it.id, 'name', case when par.id is null then it.name else par.name || ' · ' || it.name end, 'qty', qty, 'price', price);
  end loop;
end $$;

-- One invoice. Bouquet lines also go on the customer's loyalty card.
-- p_request is made once by the phone for each bill, so a retry never saves it twice.
drop function if exists a_save_invoice(uuid, text, text, jsonb, boolean, text, numeric, uuid, numeric, numeric);
drop function if exists a_save_invoice(uuid, text, text, jsonb, boolean, text, numeric, uuid, numeric, numeric, numeric, numeric);
drop function if exists a_save_invoice(uuid, text, text, jsonb, boolean, text, numeric, uuid, numeric, numeric, numeric, numeric, timestamptz);
drop function if exists a_save_invoice(uuid, text, text, jsonb, boolean, text, numeric, uuid, numeric, numeric, numeric, numeric, timestamptz, text);
create or replace function a_save_invoice(p_customer uuid, p_name text, p_phone text, p_lines jsonb, p_register boolean, p_payment text, p_discount numeric, p_request uuid,
  p_cash numeric default null, p_upi numeric default null, p_adv_cash numeric default 0, p_adv_upi numeric default 0, p_adv_at timestamptz default null, p_note text default '', p_loyalty boolean default true) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  a_c numeric := round(coalesce(p_adv_cash,0), 2); a_u numeric := round(coalesce(p_adv_upi,0), 2);
  st staff := _staff(); cid uuid := p_customer; c customers; pl record; lines jsonb; bqs numeric[]; gross numeric; disc numeric := 0;
  nm text := ''; ph text := ''; pid uuid; inv invoices; setup text; counted boolean := false; cut numeric := 0; total numeric; v_cash numeric := 0; v_upi numeric := 0; v_pend numeric; parts int; label text;
begin
  if p_request is null then raise exception 'no_request'; end if;
  perform pg_advisory_xact_lock(hashtext(p_request::text));
  select * into inv from invoices where request_id = p_request;
  if inv.id is not null then return to_jsonb(inv) || jsonb_build_object('repeat', true); end if;
  if p_cash is null and p_upi is null and coalesce(p_payment,'') not in ('Cash','UPI','Pending') then raise exception 'bad_payment'; end if;
  if length(trim(coalesce(p_name,''))) > 0 then nm := _name(p_name); end if;
  select * into pl from _parse_lines(p_lines); lines := pl.o_lines; gross := pl.o_gross; bqs := pl.o_bqs;

  if length(trim(coalesce(p_phone,''))) > 0 then ph := _phone(p_phone); end if;
  if cid is null and ph <> '' then select id into cid from customers where phone = ph; end if;
  if cid is null and p_register and ph <> '' then
    nm := _name(nm);
    insert into customers (name, phone) values (nm, ph) returning id into cid;
    perform _bonus(cid);
    setup := a_setup_link(cid);
  end if;
  if cid is not null then
    select * into c from customers where id = cid;
    if c.id is null then raise exception 'not_found'; end if;
    if c.verified_at is null then raise exception 'confirm_customer'; end if;
    nm := c.name; ph := c.phone;
    counted := coalesce(p_loyalty, false) and _scanned(cid);
    if array_length(bqs,1) > 0 and counted then
      pid := _buy(cid, bqs, st.user_id);
      delete from scans where customer_id = cid;   -- one scan counts one bill
      select (select sum(x) from unnest(bqs) x) - due into disc from purchases where id = pid;
    end if;
  end if;
  if nm = '' then raise exception 'bad_name'; end if;
  if cid is null and array_length(bqs,1) > 0 then raise exception 'need_customer'; end if;
  cut := round(coalesce(p_discount,0), 2);
  if cut <> 0 then
    if cut::text in ('NaN','Infinity','-Infinity') or cut < 0 or cut > gross - disc then raise exception 'bad_discount'; end if;
  end if;
  total := gross - disc - cut;

  -- how it was paid: all cash, all UPI, still to collect, or a mix (the rest is still to collect)
  -- (money already taken in advance counts first; the payment chosen now covers the rest)
  if a_c < 0 or a_u < 0 or a_c + a_u > total then raise exception 'bad_split'; end if;
  if p_cash is null and p_upi is null then
    v_cash := a_c; v_upi := a_u;
    if p_payment = 'Cash' then v_cash := v_cash + (total - a_c - a_u); elsif p_payment = 'UPI' then v_upi := v_upi + (total - a_c - a_u); end if;
  else
    v_cash := round(coalesce(p_cash,0), 2); v_upi := round(coalesce(p_upi,0), 2);
    if v_cash::text in ('NaN','Infinity') or v_upi::text in ('NaN','Infinity') or v_cash < 0 or v_upi < 0 or v_cash + v_upi + a_c + a_u > total then raise exception 'bad_split'; end if;
    v_cash := v_cash + a_c; v_upi := v_upi + a_u;
  end if;
  v_pend := total - v_cash - v_upi;
  parts := (v_cash > 0)::int + (v_upi > 0)::int + (v_pend > 0)::int;
  label := case when parts > 1 then 'Split' when v_upi > 0 then 'UPI' when v_pend > 0 then 'Pending' else 'Cash' end;

  insert into invoices (customer_id, client_name, client_phone, lines, discount, extra_discount, total, payment, pay_cash, pay_upi, pay_pending, staff_id, purchase_id, request_id, advance_cash, advance_upi, advance_at, note)
    values (cid, nm, ph, lines, disc, cut, total, label, v_cash, v_upi, v_pend, st.user_id, pid, p_request, a_c, a_u, case when a_c + a_u > 0 then coalesce(p_adv_at, now()) end, left(trim(coalesce(p_note,'')), 500)) returning * into inv;
  if inv.extra_discount > 0 then
    perform _audit(st, 'discount', cid, inv.id, pid, jsonb_build_object('total', gross - disc), jsonb_build_object('discount', inv.extra_discount, 'total', inv.total), '');
  end if;
  return to_jsonb(inv) || jsonb_build_object('setup', setup, 'loyalty', counted);
end $$;

create or replace function a_activity() returns jsonb language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _boss();
  return coalesce((select jsonb_agg(x order by x.id desc) from (
    select a.id, a.at, a.staff_name, a.action, a.reason, c.name as customer, 'FB-' || lpad(i.no::text,4,'0') as bill, a.before, a.after
    from audit_log a left join customers c on c.id = a.customer_id left join invoices i on i.id = a.invoice_id
    order by a.id desc limit 200) x), '[]');
end $$;

-- One day for the boss: what came in, what went out, and who still owes.
create or replace function a_day(p_day date) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
<<a_day>>
declare d date := coalesce(p_day, _today());
begin
  perform _boss();
  return jsonb_build_object('day', d,
    'bills', (select count(*) from invoices where voided_at is null and (created_at at time zone 'Asia/Kolkata')::date = d),
    'billed', (select coalesce(sum(total),0) from invoices where voided_at is null and (created_at at time zone 'Asia/Kolkata')::date = d),
    'cash', (select coalesce(sum(cash),0) from _money() m where m.d = a_day.d and m.kind <> 'collected'),
    'upi', (select coalesce(sum(upi),0) from _money() m where m.d = a_day.d and m.kind <> 'collected'),
    'advances', coalesce((select jsonb_agg(jsonb_build_object('who', who, 'cash', cash, 'upi', upi)) from _money() m where m.d = a_day.d and m.kind = 'advance'), '[]'),
    'collected_cash', (select coalesce(sum((after->>'cash')::numeric),0) from audit_log where action = 'settle' and (at at time zone 'Asia/Kolkata')::date = d),
    'collected_upi', (select coalesce(sum((after->>'upi')::numeric),0) from audit_log where action = 'settle' and (at at time zone 'Asia/Kolkata')::date = d),
    'pending_today', (select coalesce(sum(pay_pending),0) from invoices where voided_at is null and (created_at at time zone 'Asia/Kolkata')::date = d),
    'expenses', coalesce((select jsonb_agg(e order by created_at) from expenses e where on_date = d), '[]'),
    'invoices', coalesce((select jsonb_agg(i order by i.no desc) from invoices i where (i.created_at at time zone 'Asia/Kolkata')::date = d), '[]'),
    'owed', coalesce((select jsonb_agg(x order by x.created_at) from (select id, no, client_name, client_phone, pay_pending as pending, total, created_at
        from invoices where voided_at is null and pay_pending > 0) x), '[]'),
    'owed_total', (select coalesce(sum(pay_pending),0) from invoices where voided_at is null));
end $$;

create or replace function a_invoice(p_id uuid) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare i invoices;
begin
  perform _staff();
  select * into i from invoices where id = p_id;
  if i.id is null then raise exception 'not_found'; end if;
  return to_jsonb(i) || jsonb_build_object('photos', coalesce((select jsonb_agg('data:image/jpeg;base64,' || replace(encode(p.data,'base64'), E'\n', '') order by p.pos) from booking_photos p where p.booking_id = i.request_id), '[]'));
end $$;

-- ---------- Bookings ----------
create or replace function a_bookings(p_status text default 'open') returns jsonb language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _staff();
  if p_status not in ('open','done','cancelled') then raise exception 'not_found'; end if;
  return coalesce((select jsonb_agg(x order by x.deadline, x.created_at) from (
    select b.id, b.customer_id, b.client_name, b.client_phone, b.loyalty, b.lines, b.note, b.deadline, b.status, b.created_by_name, b.created_at, b.completed_at, b.invoice_id, b.advance_cash, b.advance_upi, b.advance_at, (select count(*) from booking_photos p where p.booking_id = b.id)::int as photo_count,
      c.short_id as code, coalesce(c.verified_at is not null, true) as verified,
      (select coalesce(sum((l->>'qty')::numeric * (l->>'price')::numeric),0) from jsonb_array_elements(b.lines) l) as gross
    from bookings b left join customers c on c.id = b.customer_id where b.status = p_status
      and (p_status = 'open' or b.completed_at > now() - interval '60 days' or b.created_at > now() - interval '60 days')) x), '[]');
end $$;

drop function if exists a_save_booking(uuid, uuid, text, text, jsonb, text, date);
drop function if exists a_save_booking(uuid, uuid, text, text, jsonb, text, date, numeric, numeric);
drop function if exists a_save_booking(uuid, uuid, text, text, jsonb, text, date, numeric, numeric, text);
drop function if exists a_booking_photo(uuid);
drop function if exists a_save_booking(uuid, uuid, text, text, jsonb, text, date, numeric, numeric, jsonb);
drop function if exists a_complete_booking(uuid, text, numeric, numeric, numeric);
create or replace function a_save_booking(p_id uuid, p_customer uuid, p_name text, p_phone text, p_lines jsonb, p_note text, p_deadline date,
  p_adv_cash numeric default 0, p_adv_upi numeric default 0, p_photos jsonb default null, p_loyalty boolean default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff(); pl record; c customers; nm text := ''; ph text := ''; b bookings;
  a_c numeric := round(coalesce(p_adv_cash,0), 2); a_u numeric := round(coalesce(p_adv_upi,0), 2);
begin
  select * into pl from _parse_lines(p_lines);
  if a_c::text in ('NaN','Infinity') or a_u::text in ('NaN','Infinity') or a_c < 0 or a_u < 0 or a_c + a_u > pl.o_gross then raise exception 'bad_advance'; end if;
  if p_deadline is null or p_deadline < _today() - 1 or p_deadline > _today() + 730 then raise exception 'bad_date'; end if;
  if char_length(coalesce(p_note,'')) > 500 then raise exception 'bad_note'; end if;
  if p_customer is not null then
    select * into c from customers where id = p_customer;
    if c.id is null then raise exception 'not_found'; end if;
    if c.verified_at is null then raise exception 'confirm_customer'; end if;
    nm := c.name; ph := c.phone;
  else
    if array_length(pl.o_bqs,1) > 0 then raise exception 'need_customer'; end if;
    nm := _name(p_name);
    if length(trim(coalesce(p_phone,''))) > 0 then ph := _phone(p_phone); end if;
  end if;
  if p_id is null then
    insert into bookings (customer_id, client_name, client_phone, lines, note, deadline, advance_cash, advance_upi, advance_at, created_by, created_by_name, loyalty)
      values (p_customer, nm, ph, pl.o_lines, trim(coalesce(p_note,'')), p_deadline, a_c, a_u, case when a_c + a_u > 0 then now() end, st.user_id, st.name, coalesce(p_loyalty, false)) returning * into b;
  else
    update bookings set customer_id = p_customer, client_name = nm, client_phone = ph, lines = pl.o_lines, note = trim(coalesce(p_note,'')), deadline = p_deadline, loyalty = coalesce(p_loyalty, loyalty), advance_at = case when a_c + a_u = 0 then null when a_c = advance_cash and a_u = advance_upi then advance_at else now() end, advance_cash = a_c, advance_upi = a_u
      where id = p_id and status = 'open' returning * into b;
    if b.id is null then raise exception 'not_found'; end if;
  end if;
  -- photos: null keeps what is there; a list replaces it
  if p_photos is not null then perform _save_photos(b.id, p_photos); end if;
  return to_jsonb(b) || jsonb_build_object('photo_count', (select count(*) from booking_photos where booking_id = b.id));
end $$;

create or replace function a_booking_photos(p_id uuid) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _staff();
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'src', 'data:image/jpeg;base64,' || replace(encode(p.data,'base64'), E'\n', '')) order by p.pos)
    from booking_photos p where p.booking_id = p_id), '[]');
end $$;

-- The booking is finished: it becomes a bill (one booking can only ever make one bill).
create or replace function a_complete_booking(p_id uuid, p_payment text, p_discount numeric, p_cash numeric default null, p_upi numeric default null, p_loyalty boolean default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare b bookings; inv jsonb; loyal boolean;
begin
  perform _staff();
  select * into b from bookings where id = p_id for update;
  if b.id is null or b.status = 'cancelled' then raise exception 'not_found'; end if;
  loyal := coalesce(p_loyalty, b.loyalty) and b.customer_id is not null;
  if loyal then insert into scans (customer_id) values (b.customer_id); end if;
  inv := a_save_invoice(b.customer_id, b.client_name, case when b.customer_id is null then b.client_phone else '' end, b.lines, false,
    coalesce(p_payment, 'Cash'), p_discount, b.id, p_cash, p_upi, b.advance_cash, b.advance_upi, b.advance_at, b.note, loyal);
  update bookings set status = 'done', loyalty = loyal, completed_at = coalesce(completed_at, now()), invoice_id = (inv->>'id')::uuid where id = b.id;
  return inv;
end $$;

create or replace function a_cancel_booking(p_id uuid, p_reason text) returns void language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _staff(); b bookings;
begin
  if length(trim(coalesce(p_reason,''))) = 0 then raise exception 'need_reason'; end if;
  update bookings set status = 'cancelled' where id = p_id and status = 'open' returning * into b;
  if b.id is null then raise exception 'not_found'; end if;
  perform _audit(st, 'booking_cancel', b.customer_id, null, null, to_jsonb(b), null, p_reason);
end $$;

-- Every table as data, for the boss's backup file. PIN and link secrets are left out on purpose.
create or replace function a_backup() returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare st staff := _boss(); t text; one jsonb; out jsonb := '{}';
begin
  foreach t in array array['settings','staff','customers','purchases','rewards','stamps','catalog','catalog_images','invoices','bookings','booking_photos',
                           'occasions','templates','reminder_log','expenses','audit_log','advance_log'] loop
    execute format('select coalesce(jsonb_agg(to_jsonb(x) - ''pin_hash'' - ''setup_hash'' - ''setup_expires''), ''[]'') from public.%I x', t) into one;
    out := out || jsonb_build_object(t, one);
  end loop;
  update settings set last_backup_at = now() where id = 1;
  perform _audit(st, 'backup', null, null, null, null, null, '');
  return out;
end $$;


drop trigger if exists customers_short_id on customers;
create trigger customers_short_id before insert on customers for each row execute function _set_short_id();

create or replace function _log_advance() returns trigger language plpgsql security definer set search_path = public, extensions as $$
declare c numeric := new.advance_cash; u numeric := new.advance_upi;
begin
  if new.created_at < coalesce((select new_rules_from from settings), '-infinity') then return new; end if;   -- old booking, old rule
  if tg_op = 'UPDATE' then c := c - old.advance_cash; u := u - old.advance_upi; end if;
  if c <> 0 or u <> 0 then insert into advance_log (booking_id, cash, upi) values (new.id, c, u); end if;
  return new;
end $$;
drop trigger if exists bookings_advance on bookings;
create trigger bookings_advance after insert or update of advance_cash, advance_upi on bookings for each row execute function _log_advance();

-- ---------- Who may call what ----------
-- c_* and public_config: the customer website. a_*: signed-in staff (each checks the staff list). _*: nobody.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname as name from pg_proc p
           join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname ~ '^(_|c_|a_|public_config)'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.name ~ '^c_' or f.name = 'public_config' then
      execute format('grant execute on function %s to anon', f.sig);
    elsif f.name ~ '^a_' then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;
