-- Run once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- Safe to rerun: it never drops or overwrites rows.
create table if not exists public.addresses (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name       text not null check (length(trim(name))     between 1 and 200),
  -- Null only for households the admins add without an email (see RSVPs below).
  email      text check (length(email) <= 254 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  address1   text not null check (length(trim(address1)) between 1 and 300),
  address2   text not null default '' check (length(address2) <= 300),
  city       text not null check (length(trim(city))     between 1 and 100),
  state      text not null check (length(trim(state))    between 1 and 100),
  zip        text not null check (length(trim(zip))      between 1 and 32),
  country    text not null check (length(trim(country))  between 1 and 100),
  -- Format only: US ZIP must be 5 digits or ZIP+4. Other countries are free text.
  check (country <> 'United States' or zip ~ '^\d{5}(-\d{4})?$')
);

-- The site is public, so the browser may only INSERT. Reading rows needs the
-- dashboard (Table Editor) or the secret key; anon can never select/update/delete.
alter table public.addresses enable row level security;
revoke all on public.addresses from anon, authenticated;
grant insert on public.addresses to anon;
drop policy if exists "anyone can submit an address" on public.addresses;
create policy "anyone can submit an address" on public.addresses
  for insert to anon with check (true);

-- Admin page (/admin): signed-in users (you and your partner, created by hand in
-- Authentication -> Users) can read, edit and delete addresses. Public signups
-- MUST stay off (Authentication -> Sign In / Providers -> "Allow new users to
-- sign up"), otherwise any visitor could create an account and read everything.
grant select, update, delete on public.addresses to authenticated;
drop policy if exists "admins read addresses" on public.addresses;
create policy "admins read addresses" on public.addresses
  for select to authenticated using (true);
drop policy if exists "admins edit addresses" on public.addresses;
create policy "admins edit addresses" on public.addresses
  for update to authenticated using (true) with check (true);
drop policy if exists "admins delete addresses" on public.addresses;
create policy "admins delete addresses" on public.addresses
  for delete to authenticated using (true);

-- ===========================================================================
-- RSVPs. Guests reply on /rsvp/ after their household is found in addresses,
-- by email or by last name + ZIP. Until launch only signed-in admins can look
-- up households or reply; the LAUNCH block at the end opens both to guests.
-- Check the rules without saving anything: supabase/rsvp-selfcheck.sql.
-- ===========================================================================

-- Households the admins add from /admin may have no email; the public
-- save-the-date form must still send one, and cannot set the invited count.
alter table public.addresses alter column email drop not null;
alter table public.addresses add column if not exists invited int not null default 2
  check (invited between 1 and 10);
revoke insert on public.addresses from anon;
grant insert (name, email, address1, address2, city, state, zip, country) on public.addresses to anon;
drop policy if exists "anyone can submit an address" on public.addresses;
create policy "anyone can submit an address" on public.addresses
  for insert to anon with check (email is not null);
grant insert on public.addresses to authenticated;
drop policy if exists "admins add addresses" on public.addresses;
create policy "admins add addresses" on public.addresses
  for insert to authenticated with check (true);

-- Lets the rsvps check below read a household's invited count without
-- giving callers read access to addresses.
create or replace function public.household_invited(household uuid) returns int
  language sql stable security definer set search_path = public
  as $$ select invited from public.addresses where id = household $$;

create table if not exists public.rsvps (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  -- restrict: deleting a household with replies fails instead of losing them.
  address_id  uuid not null references public.addresses(id) on delete restrict,
  name        text not null check (length(trim(name)) between 1 and 200),
  email       text not null check (length(email) <= 254 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  attending   boolean not null,
  party       int not null check (party between 0 and 10),
  guest_names text not null default '' check (length(guest_names) <= 500),
  dietary     text not null default '' check (length(dietary) <= 500),
  note        text not null default '' check (length(note) <= 2000),
  check (attending = (party > 0)),
  -- ponytail: checked when a reply is saved, not when invited is lowered later.
  check (party <= public.household_invited(address_id))
);

-- Finds households for the RSVP page. Returns only the envelope name, id and
-- invited count, never the street, city or email. Matching:
--   email: case and surrounding spaces ignored;
--   last name + ZIP: the last name is a whole word of the envelope name
--   (accents ignored, so "Vo" finds "Võ"), and ZIPs match ignoring case,
--   spaces and any "-1234" suffix.
create extension if not exists unaccent with schema extensions;
create or replace function public.find_invitation(p_email text default '', p_last_name text default '', p_zip text default '')
  returns table (id uuid, name text, invited int)
  language sql stable security definer set search_path = public
as $$
  select distinct on (lower(a.name)) a.id, a.name, a.invited
  from public.addresses a
  where (trim(p_email) <> '' and lower(trim(a.email)) = lower(trim(p_email)))
     or (trim(p_last_name) <> '' and trim(p_zip) <> ''
         and lower(extensions.unaccent(trim(p_last_name))) =
             any(regexp_split_to_array(lower(extensions.unaccent(a.name)), '[^[:alpha:]''-]+'))
         and split_part(upper(replace(a.zip, ' ', '')), '-', 1) =
             split_part(upper(replace(p_zip, ' ', '')), '-', 1))
  order by lower(a.name), a.created_at  -- duplicate rows for one household show once
  limit 10
$$;
revoke execute on function public.find_invitation(text, text, text) from public, anon;
grant execute on function public.find_invitation(text, text, text) to authenticated;

alter table public.rsvps enable row level security;
revoke all on public.rsvps from anon, authenticated;
grant select, insert, update, delete on public.rsvps to authenticated;
drop policy if exists "admins read rsvps" on public.rsvps;
create policy "admins read rsvps" on public.rsvps for select to authenticated using (true);
drop policy if exists "admins add rsvps" on public.rsvps;
create policy "admins add rsvps" on public.rsvps for insert to authenticated with check (true);
drop policy if exists "admins edit rsvps" on public.rsvps;
create policy "admins edit rsvps" on public.rsvps for update to authenticated using (true) with check (true);
drop policy if exists "admins delete rsvps" on public.rsvps;
create policy "admins delete rsvps" on public.rsvps for delete to authenticated using (true);

-- LAUNCH: run these three lines when RSVPs open to guests, in the same change
-- that removes the admin-only gate from /rsvp/ (see script.js).
-- grant execute on function public.find_invitation(text, text, text) to anon;
-- grant insert (address_id, name, email, attending, party, guest_names, dietary, note) on public.rsvps to anon;
-- create policy "guests reply" on public.rsvps for insert to anon with check (true);
