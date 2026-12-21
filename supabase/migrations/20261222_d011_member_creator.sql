-- D-011: member buatan admin langsung aktif dan bertanda pembuat.
-- Jalankan setelah backup members, sebelum atau bersamaan deploy kode.
-- Kolom nullable agar member lama tetap sah dan tampil sebagai pembuat belum tercatat.

alter table public.members
  add column if not exists created_by_username text,
  add column if not exists created_by_role text;

alter table public.members
  drop constraint if exists members_created_by_role_check;

alter table public.members
  add constraint members_created_by_role_check
  check (created_by_role is null or created_by_role in ('admin', 'super_admin'));

create index if not exists members_created_by_username_idx
  on public.members (created_by_username);

alter table public.members enable row level security;
revoke all on table public.members from anon, authenticated;
