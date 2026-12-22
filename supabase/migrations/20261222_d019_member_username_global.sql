-- D-019: username member unik global lintas tenant.
-- Jalankan setelah backup dan migrasi D-018. Gagal aman bila duplikat lama ada.
do $$
begin
  if exists (
    select lower(username) from public.members group by lower(username) having count(*) > 1
  ) then
    raise exception 'Username member duplikat lintas tenant harus diselesaikan sebelum migrasi D-019';
  end if;
end $$;

drop index if exists public.members_tenant_username_unique_idx;
create unique index if not exists members_username_global_unique_idx
  on public.members (lower(username));
