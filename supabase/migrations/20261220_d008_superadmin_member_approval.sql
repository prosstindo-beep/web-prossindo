-- D-008 Web PROSS INDO
-- SuperAdmin/admin username + password dan login member username dengan
-- persetujuan SuperAdmin.
--
-- Jalankan oleh induk setelah backup admins/members dan sebelum deploy kode
-- G1-J. File ini tidak dijalankan oleh Ruang B ke production.

begin;

create extension if not exists pgcrypto;

-- ============================================================
-- ADMINS: role eksplisit, status, lockout, dan pencabutan sesi
-- ============================================================

alter table public.admins
  add column if not exists name text,
  add column if not exists is_active boolean not null default true,
  add column if not exists session_version bigint not null default 1,
  add column if not exists failed_login_count integer not null default 0,
  add column if not exists locked_until timestamptz;

update public.admins
set
  username = lower(btrim(username)),
  name = coalesce(nullif(btrim(name), ''), lower(btrim(username))),
  is_active = coalesce(is_active, true),
  session_version = greatest(coalesce(session_version, 1), 1),
  failed_login_count = greatest(coalesce(failed_login_count, 0), 0),
  role = case
    when lower(btrim(coalesce(role, ''))) in ('super_admin', 'superadmin', 'super admin')
      then 'super_admin'
    else 'admin'
  end;

-- Bila belum ada SuperAdmin, akun admin lama dengan id terkecil menjadi
-- SuperAdmin. Admin lama lain tetap admin biasa.
with candidate as (
  select id
  from public.admins
  where role = 'admin'
    and not exists (
      select 1
      from public.admins existing
      where existing.role = 'super_admin'
    )
  order by id asc
  limit 1
)
update public.admins admins
set role = 'super_admin'
from candidate
where admins.id = candidate.id;

alter table public.admins
  alter column role set default 'admin',
  alter column role set not null,
  alter column is_active set default true,
  alter column is_active set not null,
  alter column session_version set default 1,
  alter column session_version set not null,
  alter column failed_login_count set default 0,
  alter column failed_login_count set not null;

-- Email admin opsional untuk login username + password.
alter table public.admins
  alter column email drop not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'admins_role_check'
      and conrelid = 'public.admins'::regclass
  ) then
    alter table public.admins
      add constraint admins_role_check
      check (role in ('super_admin', 'admin'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'admins_session_version_check'
      and conrelid = 'public.admins'::regclass
  ) then
    alter table public.admins
      add constraint admins_session_version_check
      check (session_version >= 1);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'admins_failed_login_count_check'
      and conrelid = 'public.admins'::regclass
  ) then
    alter table public.admins
      add constraint admins_failed_login_count_check
      check (failed_login_count >= 0);
  end if;
end $$;

create unique index if not exists admins_username_lower_unique_idx
  on public.admins (lower(btrim(username)))
  where username is not null and btrim(username) <> '';

create unique index if not exists admins_email_lower_unique_idx
  on public.admins (lower(btrim(email)))
  where email is not null and btrim(email) <> '';

-- ============================================================
-- MEMBERS: email opsional, status, dan pencabutan sesi
-- ============================================================

alter table public.members
  add column if not exists email text,
  add column if not exists auth_user_id uuid,
  add column if not exists is_active boolean not null default true,
  add column if not exists session_version bigint not null default 1;

update public.members
set
  username = lower(btrim(username)),
  email = nullif(lower(btrim(coalesce(email, ''))), ''),
  is_active = coalesce(is_active, true),
  session_version = greatest(coalesce(session_version, 1), 1);

alter table public.members
  alter column email drop not null,
  alter column auth_user_id drop not null,
  alter column is_active set default true,
  alter column is_active set not null,
  alter column session_version set default 1,
  alter column session_version set not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'members_session_version_check'
      and conrelid = 'public.members'::regclass
  ) then
    alter table public.members
      add constraint members_session_version_check
      check (session_version >= 1);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'members_email_format_check'
      and conrelid = 'public.members'::regclass
  ) then
    alter table public.members
      add constraint members_email_format_check
      check (
        email is null
        or email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      );
  end if;
end $$;

create unique index if not exists members_username_lower_unique_idx
  on public.members (lower(btrim(username)))
  where username is not null and btrim(username) <> '';

create unique index if not exists members_email_lower_unique_idx
  on public.members (lower(btrim(email)))
  where email is not null and btrim(email) <> '';

create unique index if not exists members_auth_user_id_unique_idx
  on public.members (auth_user_id)
  where auth_user_id is not null;

-- ============================================================
-- MEMBER LOGIN REQUESTS
-- member_id/decided_by_admin_id disimpan text agar migrasi tidak bergantung
-- pada tipe id lama admins/members. Server selalu mencocokkan id + username
-- + status aktif sebelum menyetujui atau menerbitkan sesi.
-- ============================================================

create table if not exists public.member_login_requests (
  id uuid primary key default gen_random_uuid(),
  member_id text not null,
  username text not null,
  request_token_hash text not null,
  matching_code text not null,
  status text not null default 'pending',
  device_id_hash text not null,
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  decided_at timestamptz,
  decided_by_admin_id text,
  consumed_at timestamptz,
  constraint member_login_requests_status_check
    check (status in ('pending', 'approved', 'rejected', 'expired', 'consumed')),
  constraint member_login_requests_matching_code_check
    check (matching_code ~ '^[0-9]{6}$'),
  constraint member_login_requests_token_hash_check
    check (request_token_hash ~ '^[0-9a-f]{64}$'),
  constraint member_login_requests_device_hash_check
    check (device_id_hash ~ '^[0-9a-f]{64}$'),
  constraint member_login_requests_expiry_check
    check (expires_at > created_at)
);

create unique index if not exists member_login_requests_token_hash_unique_idx
  on public.member_login_requests (request_token_hash);

create unique index if not exists member_login_requests_one_pending_device_idx
  on public.member_login_requests (member_id, device_id_hash)
  where status = 'pending';

create index if not exists member_login_requests_pending_expiry_idx
  on public.member_login_requests (status, expires_at, created_at);

create index if not exists member_login_requests_member_status_idx
  on public.member_login_requests (member_id, status, created_at desc);

-- ============================================================
-- RLS deny-by-default
-- Tidak ada policy anon/authenticated untuk tabel akses ini. Server memakai
-- service role dan tetap melakukan otorisasi role di aplikasi.
-- ============================================================

alter table public.admins enable row level security;
alter table public.members enable row level security;
alter table public.member_login_requests enable row level security;

revoke all on table public.admins from anon, authenticated;
revoke all on table public.members from anon, authenticated;
revoke all on table public.member_login_requests from anon, authenticated;

commit;

-- Verifikasi manual setelah migrasi (tidak mengubah data):
-- select id, username, role, is_active, session_version from public.admins order by id;
-- select id, username, email, is_active, session_version from public.members order by id;
-- select status, count(*) from public.member_login_requests group by status;
