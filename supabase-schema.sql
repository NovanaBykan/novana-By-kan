create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  customer_name text not null,
  birth_date date not null,
  birth_time time,
  booking_date date,
  booking_time text,
  packages text not null,
  note text not null default '-',
  created_at timestamptz not null default now()
);

alter table public.bookings add column if not exists birth_date date;
alter table public.bookings add column if not exists birth_time time;
alter table public.bookings alter column booking_date drop not null;
alter table public.bookings alter column booking_time drop not null;

alter table public.bookings enable row level security;

drop policy if exists "Members can read their own bookings" on public.bookings;
create policy "Members can read their own bookings"
  on public.bookings
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Members can create their own bookings" on public.bookings;
create policy "Members can create their own bookings"
  on public.bookings
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

grant select, insert on table public.bookings to authenticated;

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

-- After the admin has registered, run this once with their email in the SQL Editor.
-- update auth.users
-- set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"admin"}'::jsonb
-- where email = 'admin@example.com';
-- The admin must sign out and sign back in for the new role to take effect.
-- Then use the profile badge in the site header to change the public status.
