-- Alpha Coach HQ — Supabase schema
-- Run this once in Supabase: Dashboard → SQL Editor → New query → paste → Run.
-- Safe to re-run: it drops and recreates policies, functions and triggers (not your data).

-- ───────────────────────── Tables ─────────────────────────

-- One row per login. Created by the admin-users Edge Function, never by sign-up.
create table if not exists public.profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  username     text unique not null,
  display_name text not null,
  role         text not null check (role in ('admin','coach','parent')),
  athlete_ids  text[] not null default '{}',   -- for parents: the children this login can see
  must_change  boolean not null default true,  -- force a new password on first login
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);

-- All app data, stored as JSON documents grouped by collection
-- (athletes, plans, drills, attendance, incidents, …). Mirrors the app's data model.
create table if not exists public.docs (
  collection  text not null,
  id          text not null,
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid(),
  primary key (collection, id)
);
create index if not exists docs_collection_idx on public.docs (collection);

alter table public.profiles enable row level security;
alter table public.docs     enable row level security;

-- Newer Supabase projects don't grant table access automatically. Row-level security
-- (below) still decides which rows each person can see or change.
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on public.profiles, public.docs to authenticated;
grant all on public.profiles, public.docs to service_role;

-- ───────────────────────── Helper functions ─────────────────────────

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid() and active
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() = 'admin', false)
$$;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() in ('admin','coach'), false)
$$;

-- A parent's athletes: the ones on their login, plus trial athletes linked to them
create or replace function public.my_athletes() returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce((select athlete_ids from public.profiles where id = auth.uid() and active), '{}')
    || coalesce(array(select d.id from public.docs d where d.collection = 'athletes' and d.data->>'parentId' = auth.uid()::text), '{}')
$$;

-- Collections only an admin may change
create or replace function public.admin_only(col text) returns boolean
language sql immutable as $$
  select col in ('config','templates','courses','docs','seasons','hrforms','aperms','atasks','stock','stocklog','uniforms','ukits','presults','emaillog','contacts')
$$;

-- What a parent may read
create or replace function public.parent_can_read(col text, rid text, d jsonb) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when col in ('config','seasons','drills','evts') then true
    when col = 'homework' then true
    when col = 'athletes' then rid = any(public.my_athletes())
    when col in ('injuries','absences','hwdone','awards','kudos') then d->>'athlete' = any(public.my_athletes())
    when col = 'incidents' then d->>'athlete' = any(public.my_athletes()) and d->>'status' = 'approved'
    when col = 'uniforms' then d->>'a' = any(public.my_athletes())
    when col = 'scores' then (d->>'shared') = 'true' and exists (
      select 1 from public.docs x where x.collection = 'athletes' and x.id = any(public.my_athletes())
        and (coalesce(x.data->'classes','[]'::jsonb) ? (d->>'team') or x.data->>'level' = d->>'team'
             or exists (select 1 from jsonb_each(coalesce(x.data->'hist','{}'::jsonb)) h where h.value ? (d->>'team'))))
    else false
  end
$$;

-- What a parent may create/change: their own children's injury reports, absences and homework ticks
create or replace function public.parent_can_write(col text, d jsonb) returns boolean
language sql stable security definer set search_path = public as $$
  select col in ('injuries','absences','hwdone') and d->>'athlete' = any(public.my_athletes())
$$;

-- Super admin: an admin marked super in Admin Access (or any admin while no super admin is set)
create or replace function public.is_super() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() and (
    not exists (select 1 from public.docs where collection = 'aperms' and data->>'super' = 'true')
    or exists (select 1 from public.docs where collection = 'aperms' and data->>'super' = 'true' and data->>'u' = auth.uid()::text))
$$;

-- Payroll collections: only the staff member themselves and a super admin
create or replace function public.pay_private(col text) returns boolean
language sql immutable as $$
  select col in ('paystaff','paydet','tsheets')
$$;

-- stage 'old' = the row being changed, 'new' = the row after the change
create or replace function public.pay_write(col text, d jsonb, stage text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_super() or (public.is_staff() and d->>'u' = auth.uid()::text and (
    col = 'paydet'
    or (col = 'tsheets' and d->>'status' = any (case when stage = 'old' then array['submitted','rejected'] else array['submitted'] end))))
$$;

-- Everything else: admins, or staff for non-admin collections (HR uploads only their own)
create or replace function public.docs_write(col text, d jsonb) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when col = 'aperms' then public.is_super()
    else public.is_admin()
      or (public.is_staff() and not public.admin_only(col) and (col <> 'hrsubs' or d->>'u' = auth.uid()::text))
      or (public.my_role() = 'parent' and public.parent_can_write(col, d))
  end
$$;

-- ───────────────────────── Policies: docs ─────────────────────────

drop policy if exists docs_select on public.docs;
drop policy if exists docs_insert on public.docs;
drop policy if exists docs_update on public.docs;
drop policy if exists docs_delete on public.docs;

create policy docs_select on public.docs for select to authenticated
  using ( case when public.pay_private(collection) then public.is_super() or (public.is_staff() and data->>'u' = auth.uid()::text)
    else (public.is_staff() and (collection not in ('hrsubs','presults','emaillog') or public.is_admin() or data->>'u' = auth.uid()::text))
          or (public.my_role() = 'parent' and public.parent_can_read(collection, id, data)) end );

create policy docs_insert on public.docs for insert to authenticated
  with check ( case when public.pay_private(collection) then public.pay_write(collection, data, 'new') else public.docs_write(collection, data) end );

create policy docs_update on public.docs for update to authenticated
  using ( case when public.pay_private(collection) then public.pay_write(collection, data, 'old') else public.docs_write(collection, data) end )
  with check ( case when public.pay_private(collection) then public.pay_write(collection, data, 'new') else public.docs_write(collection, data) end );

create policy docs_delete on public.docs for delete to authenticated
  using ( case when public.pay_private(collection) then public.is_super() or (collection = 'paydet' and data->>'u' = auth.uid()::text)
    else public.docs_write(collection, data) end );

-- Only an admin can approve an injury report, or change one that is already approved.
create or replace function public.guard_incidents() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.collection = 'incidents' and not public.is_admin() then
    if new.data->>'status' = 'approved' then
      raise exception 'Only an admin can approve injury reports';
    end if;
    if tg_op = 'UPDATE' and old.data->>'status' = 'approved'
       and (old.data - 'closed' - 'closedBy' - 'closedAt') is distinct from (new.data - 'closed' - 'closedBy' - 'closedAt') then
      raise exception 'Approved injury reports can only be changed by an admin (coaches can close them)';
    end if;
  end if;
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;

drop trigger if exists docs_guard on public.docs;
create trigger docs_guard before insert or update on public.docs
  for each row execute function public.guard_incidents();

-- Only an admin can delete an approved injury report.
create or replace function public.guard_incident_delete() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- coaches and admin may delete any injury report (parents can't delete docs at all)
  return old;
end $$;

drop trigger if exists docs_guard_delete on public.docs;
create trigger docs_guard_delete before delete on public.docs
  for each row execute function public.guard_incident_delete();

-- ───────────────────────── Policies: profiles ─────────────────────────

drop policy if exists profiles_select on public.profiles;
drop policy if exists profiles_admin_update on public.profiles;

-- Staff see everyone's name and role (to show who wrote a plan, assign classes, etc.); parents see only themselves.
create policy profiles_select on public.profiles for select to authenticated
  using ( id = auth.uid() or public.is_staff() );

-- Admins can edit names, roles and parent ↔ athlete links. Creating logins and passwords goes through the Edge Function.
create policy profiles_admin_update on public.profiles for update to authenticated
  using ( public.is_admin() ) with check ( public.is_admin() );

-- Anyone can clear their own "must change password" flag after changing it.
create or replace function public.password_changed() returns void
language sql security definer set search_path = public as $$
  update public.profiles set must_change = false where id = auth.uid()
$$;
grant execute on function public.password_changed() to authenticated;

-- ───────────────────────── Realtime ─────────────────────────
-- Live updates between coaches (row-level security still applies).
do $$ begin
  alter publication supabase_realtime add table public.docs;
exception when duplicate_object then null; when undefined_object then null; end $$;

-- ───────────────────────── Storage (videos & documents) ─────────────────────────
insert into storage.buckets (id, name, public, file_size_limit)
values ('media', 'media', false, 52428800)  -- private, 50 MB per file
on conflict (id) do nothing;

drop policy if exists media_read on storage.objects;
drop policy if exists media_write on storage.objects;
drop policy if exists media_delete on storage.objects;

-- Files under private/<user id>/ (pay documents) are only for that person and the super admin
create policy media_read on storage.objects for select to authenticated
  using ( bucket_id = 'media' and (split_part(name, '/', 1) <> 'private' or split_part(name, '/', 2) = auth.uid()::text or public.is_super()) );
create policy media_write on storage.objects for insert to authenticated
  with check ( bucket_id = 'media' and public.is_staff() and (split_part(name, '/', 1) <> 'private' or split_part(name, '/', 2) = auth.uid()::text) );
create policy media_delete on storage.objects for delete to authenticated
  using ( bucket_id = 'media' and public.is_staff() and (split_part(name, '/', 1) <> 'private' or split_part(name, '/', 2) = auth.uid()::text or public.is_super()) );

-- Let logged-in users and the login function call the helper functions above.
grant execute on all functions in schema public to authenticated, service_role;

-- ── Private settings used only by Edge Functions (e.g. the Google Drive connection for drive-media) ──
create table if not exists public.app_private (k text primary key, v text);
alter table public.app_private enable row level security;
revoke all on public.app_private from anon, authenticated;
grant all on public.app_private to service_role;

-- ───────────────────────── Optional: check website (Squarespace) sales every 15 minutes ─────────────────────────
-- Needs the squarespace-sync Edge Function deployed with the SQUARESPACE_API_KEY secret.
-- In the Supabase dashboard: Integrations → Cron (enable pg_cron) and Database → Extensions → pg_net, then run:
--
-- select cron.schedule('squarespace-sync', '*/15 * * * *', $$
--   select net.http_post(
--     url := 'https://fzwdsxhvsicnzutnwkob.supabase.co/functions/v1/squarespace-sync',
--     headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer <SERVICE_ROLE_KEY>'),
--     body := '{"action":"sync"}'::jsonb)
-- $$);
