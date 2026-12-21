-- D-016: admin baru wajib mengganti password sementara saat login pertama.
-- Jalankan setelah backup admins, sebelum deploy kode.
-- Admin lama termasuk SuperAdmin existing default false agar tidak terkunci.

alter table public.admins
  add column if not exists must_change_password boolean not null default false;

alter table public.admins enable row level security;
revoke all on table public.admins from anon, authenticated;
