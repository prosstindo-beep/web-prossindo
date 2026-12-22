-- D-018: Angga SuperAdmin+Owner platform; admin adalah pelanggan dan
-- tiap admin terikat satu tenant. Jalankan setelah backup dan fondasi SaaS.
-- Username/email unik per tenant, bukan global.

drop index if exists public.admins_username_lower_unique_idx;
drop index if exists public.admins_email_lower_unique_idx;
drop index if exists public.members_username_lower_unique_idx;
drop index if exists public.members_email_lower_unique_idx;

create unique index if not exists admins_tenant_username_unique_idx
  on public.admins (tenant_id, lower(username));
create unique index if not exists admins_tenant_email_unique_idx
  on public.admins (tenant_id, lower(email)) where email is not null;
create unique index if not exists members_tenant_username_unique_idx
  on public.members (tenant_id, lower(username));
create unique index if not exists members_tenant_email_unique_idx
  on public.members (tenant_id, lower(email)) where email is not null;

-- Satu konfigurasi WhatsApp per tenant.
create unique index if not exists admin_config_tenant_unique_idx
  on public.admin_config (tenant_id);

-- admin_config lama memakai id=1. Pastikan insert tenant baru tanpa id
-- memperoleh id otomatis bila kolom belum identity/default.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'admin_config'
      and column_name = 'id' and (is_identity = 'YES' or column_default is not null)
  ) then
    create sequence if not exists public.admin_config_id_seq;
    perform setval(
      'public.admin_config_id_seq',
      greatest((select coalesce(max(id), 1) from public.admin_config), 1)
    );
    alter table public.admin_config
      alter column id set default nextval('public.admin_config_id_seq');
  end if;
end $$;

create index if not exists member_login_requests_tenant_status_idx
  on public.member_login_requests (tenant_id, status, expires_at);
create index if not exists push_subscriptions_tenant_admin_idx
  on public.push_subscriptions (tenant_id, admin_id);
create index if not exists security_audit_log_tenant_created_idx
  on public.security_audit_log (tenant_id, created_at desc);
create index if not exists freelancers_tenant_archived_idx
  on public.freelancers (tenant_id, archived_at);
create index if not exists wa_leads_tenant_archived_idx
  on public.wa_leads (tenant_id, archived_at);
