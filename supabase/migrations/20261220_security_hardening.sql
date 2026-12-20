-- Jalankan setelah backup. Jangan jalankan dari Ruang B ke production.
create table if not exists public.security_audit_log (
  id bigint generated always as identity primary key,
  actor_id text,
  actor_username text,
  actor_role text,
  action text not null,
  target_type text,
  target_id text,
  result text not null default 'success',
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now()
);
alter table public.security_audit_log enable row level security;
revoke all on table public.security_audit_log from anon, authenticated;

create or replace function public.prevent_last_superadmin_loss()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.role = 'super_admin' and old.is_active and
       (select count(*) from public.admins where role='super_admin' and is_active and id <> old.id) = 0 then
      raise exception 'SuperAdmin aktif terakhir tidak dapat dihapus';
    end if;
    return old;
  end if;
  if old.role = 'super_admin' and old.is_active and
     (new.role <> 'super_admin' or not new.is_active) and
     (select count(*) from public.admins where role='super_admin' and is_active and id <> old.id) = 0 then
    raise exception 'SuperAdmin aktif terakhir tidak dapat dinonaktifkan/diturunkan';
  end if;
  return new;
end $$;
drop trigger if exists admins_prevent_last_superadmin_loss on public.admins;
create trigger admins_prevent_last_superadmin_loss
before update or delete on public.admins
for each row execute function public.prevent_last_superadmin_loss();

-- Foto katalog privat; server service-role membuat signed URL 1 jam.
update storage.buckets
set public = false,
    file_size_limit = 5242880,
    allowed_mime_types = array['image/jpeg','image/png','image/webp']
where id = 'freelancer-images';
