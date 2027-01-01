create sequence if not exists public.booking_queue_number_seq;

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  customer_name text not null,
  birth_date date not null,
  birth_time time,
  gender text,
  queue_number text not null,
  queue_status text not null default 'waiting',
  queue_type text not null default 'normal',
  completed_at timestamptz,
  booking_date date,
  booking_time text,
  packages text not null,
  payment_slip_path text,
  note text not null default '-',
  created_at timestamptz not null default now()
);

alter table public.bookings add column if not exists birth_date date;
alter table public.bookings add column if not exists birth_time time;
alter table public.bookings add column if not exists gender text;
alter table public.bookings add column if not exists queue_number text;
alter table public.bookings add column if not exists queue_status text;
alter table public.bookings add column if not exists queue_type text not null default 'normal';
alter table public.bookings add column if not exists completed_at timestamptz;
alter table public.bookings add column if not exists line_notified_at timestamptz;
alter table public.bookings add column if not exists line_customer_notified_at timestamptz;
alter table public.bookings add column if not exists payment_slip_path text;
update public.bookings set queue_type = 'normal' where queue_type is null;
alter table public.bookings
  alter column queue_type set default 'normal',
  alter column queue_type set not null;
alter table public.bookings alter column booking_date drop not null;
alter table public.bookings alter column booking_time drop not null;

update public.bookings
set queue_status = 'completed'
where queue_status is null;

with current_max as (
  select coalesce(max(substring(queue_number from 3)::bigint), 0) as last_number
  from public.bookings
  where queue_number ~ '^Q-[0-9]+$'
), missing_numbers as (
  select bookings.id,
         current_max.last_number + row_number() over (order by bookings.created_at, bookings.id) as queue_number
  from public.bookings
  cross join current_max
  where bookings.queue_number is null
)
update public.bookings
set queue_number = 'Q-' || lpad(missing_numbers.queue_number::text, 6, '0')
from missing_numbers
where bookings.id = missing_numbers.id;

select setval(
  'public.booking_queue_number_seq',
  greatest(
    coalesce((
      select max(substring(queue_number from 3)::bigint) + 1
      from public.bookings
      where queue_number ~ '^Q-[0-9]+$'
    ), 1),
    (select last_value + case when is_called then 1 else 0 end
     from public.booking_queue_number_seq)
  ),
  false
);

alter table public.bookings
  alter column queue_number drop default,
  alter column queue_number set not null,
  alter column queue_status set default 'waiting',
  alter column queue_status set not null;

create unique index if not exists bookings_queue_number_key
  on public.bookings (queue_number);

create table if not exists public.booking_queue_counters (
  queue_month text primary key check (queue_month ~ '^[0-9]{4}$'),
  last_number integer not null check (last_number between 1 and 999)
);

revoke all on table public.booking_queue_counters from public, anon, authenticated;

insert into public.booking_queue_counters (queue_month, last_number)
select substring(queue_number from 3 for 4),
       max(substring(queue_number from 8 for 3)::integer)
from public.bookings
where queue_number ~ '^Q-[0-9]{4}-[0-9]{3}$'
  and substring(queue_number from 8 for 3)::integer between 1 and 999
group by substring(queue_number from 3 for 4)
on conflict (queue_month) do update
set last_number = greatest(
  public.booking_queue_counters.last_number,
  excluded.last_number
);

create or replace function public.assign_monthly_booking_queue_number()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  month_code text;
  next_number integer;
begin
  month_code := pg_catalog.to_char(
    pg_catalog.clock_timestamp() at time zone 'Asia/Bangkok',
    'YYMM'
  );

  insert into public.booking_queue_counters (queue_month, last_number)
  values (month_code, 1)
  on conflict (queue_month) do update
  set last_number = public.booking_queue_counters.last_number + 1
  returning last_number into next_number;

  new.queue_number := 'Q-' || month_code || '-' ||
    pg_catalog.lpad(next_number::text, 3, '0');
  return new;
end;
$$;

revoke all on function public.assign_monthly_booking_queue_number()
  from public, anon, authenticated;
drop trigger if exists assign_monthly_booking_queue_number on public.bookings;
create trigger assign_monthly_booking_queue_number
  before insert on public.bookings
  for each row execute function public.assign_monthly_booking_queue_number();

alter table public.bookings
  drop constraint if exists bookings_queue_status_check;
alter table public.bookings
  add constraint bookings_queue_status_check
  check (queue_status in ('waiting', 'confirmed', 'in_progress', 'completed', 'cancelled'));

alter table public.bookings
  drop constraint if exists bookings_queue_type_check;
alter table public.bookings
  add constraint bookings_queue_type_check
  check (queue_type in ('normal', 'urgent'));

create or replace function public.stamp_booking_completed_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.queue_status = 'completed' and old.queue_status is distinct from 'completed' then
    new.completed_at := now();
  elsif new.queue_status <> 'completed' then
    new.completed_at := null;
  end if;
  return new;
end;
$$;

revoke all on function public.stamp_booking_completed_at() from public, anon, authenticated;
drop trigger if exists stamp_booking_completed_at on public.bookings;
create trigger stamp_booking_completed_at
  before update of queue_status on public.bookings
  for each row
  execute function public.stamp_booking_completed_at();

alter table public.bookings enable row level security;

drop policy if exists "Members can read their own bookings" on public.bookings;
create policy "Members can read their own bookings"
  on public.bookings
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Admins can read all bookings" on public.bookings;
create policy "Admins can read all bookings"
  on public.bookings
  for select
  to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

drop policy if exists "Members can create their own bookings" on public.bookings;
create policy "Members can create their own bookings"
  on public.bookings
  for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and queue_type in ('normal', 'urgent')
    and payment_slip_path is not null
    and split_part(payment_slip_path, '/', 1) = (select auth.uid()::text)
    and split_part(payment_slip_path, '/', 2) <> ''
    and split_part(payment_slip_path, '/', 3) = ''
  );

drop policy if exists "Admins can update booking status" on public.bookings;
create policy "Admins can update booking status"
  on public.bookings
  for update
  to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin')
  with check ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

drop policy if exists "Admins can delete bookings" on public.bookings;
create policy "Admins can delete bookings"
  on public.bookings
  for delete
  to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

revoke all on table public.bookings from public, anon;
revoke insert, update on table public.bookings from authenticated;
grant select on table public.bookings to authenticated;
grant insert (user_id, customer_name, birth_date, birth_time, gender, queue_type, packages, payment_slip_path, note)
  on table public.bookings to authenticated;
grant update (queue_status) on table public.bookings to authenticated;
revoke delete on table public.bookings from authenticated;
grant delete on table public.bookings to authenticated;
revoke all on sequence public.booking_queue_number_seq from public, anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'payment-slips',
  'payment-slips',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']::text[]
)
on conflict (id) do update
set name = excluded.name,
    public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Members can upload their own payment slips" on storage.objects;
create policy "Members can upload their own payment slips"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'payment-slips'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "Admins can read payment slips" on storage.objects;
create policy "Admins can read payment slips"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'payment-slips'
    and (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
  );

create table if not exists public.line_user_links (
  user_id uuid primary key references auth.users (id) on delete cascade,
  line_user_id text not null unique,
  linked_at timestamptz not null default now()
);

alter table public.line_user_links enable row level security;
revoke all on table public.line_user_links from public, anon, authenticated;
grant select, insert, update, delete on table public.line_user_links to service_role;

create table if not exists public.line_inbound_messages (
  line_event_id text primary key,
  source_type text not null,
  source_id text,
  message_type text not null,
  message_text text not null,
  queue_number text,
  received_at timestamptz not null default now(),
  admin_notified_at timestamptz,
  customer_replied_at timestamptz
);

alter table public.line_inbound_messages enable row level security;

drop policy if exists "Admins can read LINE messages" on public.line_inbound_messages;
create policy "Admins can read LINE messages"
  on public.line_inbound_messages
  for select
  to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

revoke all on table public.line_inbound_messages from public, anon, authenticated;
grant select on table public.line_inbound_messages to authenticated;
grant select, insert, update on table public.line_inbound_messages to service_role;
grant select on table public.bookings to service_role;
grant update (line_notified_at, line_customer_notified_at) on table public.bookings to service_role;

do $$
begin
  if exists (
    select 1
    from pg_publication
    where pubname = 'supabase_realtime'
      and not puballtables
  ) and not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'bookings'
  ) then
    execute 'alter publication supabase_realtime add table public.bookings';
  end if;
end
$$;

create or replace view public.queue_board as
  select queue_number, queue_status, queue_type
  from public.bookings
  where queue_status in ('waiting', 'confirmed', 'in_progress')
     or (queue_status = 'completed' and completed_at >= now() - interval '1 day');

revoke all on table public.queue_board from public, anon, authenticated;
grant select on table public.queue_board to anon, authenticated;

create table if not exists public.site_status (
  id smallint primary key check (id = 1),
  is_online boolean not null default false,
  updated_at timestamptz not null default now()
);

insert into public.site_status (id, is_online)
values (1, false)
on conflict (id) do nothing;

alter table public.site_status enable row level security;

drop policy if exists "Anyone can read site status" on public.site_status;
create policy "Anyone can read site status"
  on public.site_status
  for select
  to anon, authenticated
  using (true);

drop policy if exists "Admins can update site status" on public.site_status;
create policy "Admins can update site status"
  on public.site_status
  for update
  to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin')
  with check ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

grant select on table public.site_status to anon, authenticated;
grant update on table public.site_status to authenticated;

create table if not exists public.reviews (
  id uuid primary key default gen_random_uuid(),
  display_name text not null check (
    length(btrim(display_name)) between 1 and 60 and length(display_name) <= 60
  ),
  rating smallint not null check (rating between 1 and 5),
  comment text not null check (
    length(btrim(comment)) between 1 and 2000 and length(comment) <= 2000
  ),
  is_visible boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.reviews enable row level security;

drop policy if exists "Anyone can read visible reviews" on public.reviews;
create policy "Anyone can read visible reviews"
  on public.reviews
  for select
  to anon, authenticated
  using (is_visible = true);

drop policy if exists "Admins can read all reviews" on public.reviews;
create policy "Admins can read all reviews"
  on public.reviews
  for select
  to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

drop policy if exists "Anyone can submit visible reviews" on public.reviews;
create policy "Anyone can submit visible reviews"
  on public.reviews
  for insert
  to anon, authenticated
  with check (is_visible = true);

drop policy if exists "Admins can update review visibility" on public.reviews;
create policy "Admins can update review visibility"
  on public.reviews
  for update
  to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin')
  with check ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

drop policy if exists "Admins can delete reviews" on public.reviews;
create policy "Admins can delete reviews"
  on public.reviews
  for delete
  to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

revoke all on table public.reviews from public, anon, authenticated;
grant select on table public.reviews to anon, authenticated;
grant insert (display_name, rating, comment) on table public.reviews to anon, authenticated;
grant update (is_visible) on table public.reviews to authenticated;
grant delete on table public.reviews to authenticated;

notify pgrst, 'reload schema';

-- After the admin has registered, run this once with their email in the SQL Editor.
-- update auth.users
-- set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"admin"}'::jsonb
-- where email = 'admin@example.com';
-- The admin must sign out and sign back in for the new role to take effect.
-- Then use the profile badge in the site header to change the public status.
