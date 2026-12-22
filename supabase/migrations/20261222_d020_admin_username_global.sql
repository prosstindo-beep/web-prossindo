-- D-020: username admin unik global lintas tenant.
-- Jalankan setelah backup dan migrasi D-018/D-019. Gagal aman bila duplikat lama ada.
do $$
begin
  if exists (
    select lower(username) from public.admins group by lower(username) having count(*) > 1
  ) then
    raise exception 'Username admin duplikat lintas tenant harus diselesaikan sebelum migrasi D-020';
  end if;
end $$;

drop index if exists public.admins_tenant_username_unique_idx;
create unique index if not exists admins_username_global_unique_idx
  on public.admins (lower(username));
