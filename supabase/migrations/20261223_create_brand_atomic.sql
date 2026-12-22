-- Pembuatan Brand atomik + idempotent retry.
-- Satu panggilan = satu transaksi: tenants + licenses + subscriptions +
-- admin pelanggan dibuat bersama atau tidak sama sekali.
-- Retry dengan slug sama melengkapi bagian yang belum ada (data yatim lama)
-- tanpa menggandakan lisensi/subscription/admin.
-- Hanya service_role (server) yang boleh memanggil.

create or replace function public.create_brand_with_license(
  p_slug text,
  p_name text,
  p_months integer,
  p_grace_days integer,
  p_admin_username text default null,
  p_admin_name text default null,
  p_admin_email text default null,
  p_admin_password_hash text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_expires timestamptz := now() + make_interval(days => greatest(1, least(60, p_months)) * 30);
  v_license_id bigint;
  v_admin_id bigint;
  v_created boolean := false;
  v_existing_name text;
  v_existing_owner boolean;
  v_license_status text;
  v_has_subscription boolean;
begin
  if p_slug !~ '^[a-z0-9][a-z0-9-]{1,62}$' or length(trim(p_name)) = 0 then
    raise exception 'invalid_brand' using errcode = '22023';
  end if;
  if (p_admin_username is null) <> (p_admin_password_hash is null) then
    raise exception 'admin_pair_required' using errcode = '22023';
  end if;
  -- Username admin unik global; milik Brand lain = bentrok.
  if p_admin_username is not null and exists (
    select 1 from public.admins
    where lower(username) = lower(p_admin_username) and tenant_id <> p_slug
  ) then
    raise exception 'admin_username_taken' using errcode = '23505';
  end if;

  -- P1-08: Brand induk/platform tidak pernah dibuat lewat form ini.
  if p_slug = 'pross-indo' then
    raise exception 'brand_platform_reserved' using errcode = '23505';
  end if;
  select name, is_platform_owner into v_existing_name, v_existing_owner
  from public.tenants where slug = p_slug;
  if v_existing_owner then
    raise exception 'brand_platform_reserved' using errcode = '23505';
  end if;
  if v_existing_name is not null and lower(trim(v_existing_name)) <> lower(trim(p_name)) then
    raise exception 'brand_exists' using errcode = '23505';
  end if;
  -- Admin lama di Brand sama: password baru tidak boleh diabaikan diam-diam.
  if p_admin_username is not null and exists (
    select 1 from public.admins
    where lower(username) = lower(p_admin_username) and tenant_id = p_slug
  ) then
    raise exception 'admin_exists' using errcode = '23505';
  end if;

  if v_existing_name is null then
    insert into public.tenants (slug, name, status, is_platform_owner)
    values (p_slug, trim(p_name), 'active', false);
    v_created := true;
  end if;
  -- Brand lama: nama/status tidak diubah. Hanya bagian yang kurang dilengkapi.

  select id, status, expires_at into v_license_id, v_license_status, v_expires
  from public.licenses where tenant_slug = p_slug
  order by created_at desc limit 1;
  if v_license_id is null then
    v_expires := now() + make_interval(days => greatest(1, least(60, p_months)) * 30);
    insert into public.licenses (tenant_slug, plan, status, expires_at, grace_days)
    values (p_slug, 'standard', 'active', v_expires, greatest(0, least(90, p_grace_days)))
    returning id into v_license_id;
    v_license_status := 'active';
  end if;
  -- Lisensi lama tidak diaktifkan/diperpanjang lewat form Buat Brand.

  select exists (select 1 from public.subscriptions where license_id = v_license_id)
  into v_has_subscription;
  if v_existing_name is not null and v_has_subscription
     and p_admin_username is null then
    raise exception 'brand_exists' using errcode = '23505';
  end if;
  if not v_has_subscription then
    insert into public.subscriptions (tenant_slug, license_id, plan, status, current_period_end)
    values (p_slug, v_license_id, 'standard',
            case when v_license_status = 'active' then 'active' else 'disabled' end,
            v_expires);
  end if;

  if p_admin_username is not null then
    select id into v_admin_id from public.admins
    where lower(username) = lower(p_admin_username) and tenant_id = p_slug;
    if v_admin_id is null then
      insert into public.admins (
        tenant_id, username, email, name, password_hash, role,
        is_active, session_version, failed_login_count, locked_until,
        must_change_password
      ) values (
        p_slug, lower(p_admin_username), p_admin_email,
        coalesce(nullif(trim(p_admin_name), ''), lower(p_admin_username)),
        p_admin_password_hash, 'admin', true, 1, 0, null, true
      ) returning id into v_admin_id;
    end if;
  end if;

  return jsonb_build_object(
    'slug', p_slug, 'name', trim(p_name), 'expires_at', v_expires,
    'license_id', v_license_id, 'admin_id', v_admin_id,
    'admin_username', p_admin_username, 'created', v_created
  );
end;
$$;

revoke all on function public.create_brand_with_license(text, text, integer, integer, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.create_brand_with_license(text, text, integer, integer, text, text, text, text)
  to service_role;
