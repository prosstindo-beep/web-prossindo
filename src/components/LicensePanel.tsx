import React, { useCallback, useEffect, useState } from 'react';
import { createTenantLicenseApi, fetchOwnerLicensesApi, setActiveTenantApi, updateTenantLicenseApi } from '../api';

type Item = {
  tenant: { slug: string; name: string; status: string; is_platform_owner?: boolean };
  license: { plan: string; status: string; expires_at?: string | null; grace_days?: number } | null;
  evaluated: { status: string; canUse: boolean; expiresAt?: string | null; graceEndsAt?: string | null };
};

export const LicensePanel: React.FC = () => {
  const [items, setItems] = useState<Item[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ slug: '', name: '', plan: 'standard', months: 1, grace_days: 7, admin_username: '', admin_name: '', admin_email: '', admin_password: '' });

  const load = useCallback(async () => {
    const result = await fetchOwnerLicensesApi();
    if (result.success) {
      setItems([...(result.items || [])]);
      return true;
    }
    setMessage(result.message || 'Panel lisensi belum tersedia.');
    return false;
  }, []);

  useEffect(() => { load(); }, [load]);

  const act = async (slug: string, action: 'extend' | 'disable' | 'activate') => {
    setBusy(true);
    try {
      const result = await updateTenantLicenseApi(slug, action, 1);
      const refreshed = result.success ? await load() : false;
      setMessage(result.success
        ? `${result.message || 'Selesai.'}${refreshed ? ' Daftar tenant sudah diperbarui.' : ''}`
        : result.message || 'Tindakan gagal.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="lisensi-tenant" className="order-8 scroll-mt-24 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-bold text-slate-900">Panel Lisensi</h3><button type="button" disabled={busy} onClick={async () => { setBusy(true); await load(); setBusy(false); }} className="min-h-11 rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-700 disabled:opacity-50">Muat ulang daftar</button></div>
      <p className="mt-1 text-sm text-slate-600">Buat tenant pelanggan, perpanjang, aktifkan, atau nonaktifkan lisensi. Tenant induk PROSS INDO tidak dapat dinonaktifkan.</p>
      {message && <p className="mt-3 text-sm text-slate-700" role="status">{message}</p>}
      <div className="mt-4 space-y-3">
        {items.map((item) => (
          <div key={item.tenant.slug} className="rounded-xl border border-slate-200 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="font-semibold text-slate-900">{item.tenant.name} <span className="text-slate-500">@{item.tenant.slug}</span></p>
                <p className="mt-1 text-sm text-slate-600">
                  {item.license?.plan || '-'} · {item.evaluated.status}
                  {item.evaluated.expiresAt ? ` · berakhir ${new Date(item.evaluated.expiresAt).toLocaleDateString('id-ID')}` : ' · tanpa kedaluwarsa'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={async () => { const r = await setActiveTenantApi(item.tenant.slug); if (r.success) window.location.reload(); else setMessage(r.message || 'Tenant belum dapat dipilih.'); }} className="min-h-11 rounded-lg bg-slate-900 px-3 text-sm font-semibold text-white">Kelola tenant</button>
                <button type="button" disabled={busy} onClick={() => act(item.tenant.slug, 'extend')} className="min-h-11 rounded-lg bg-blue-700 px-3 text-sm font-semibold text-white">Perpanjang 1 bulan</button>
                {item.evaluated.canUse && !item.tenant.is_platform_owner && (
                  <button type="button" disabled={busy} onClick={() => act(item.tenant.slug, 'disable')} className="min-h-11 rounded-lg border border-red-200 px-3 text-sm font-semibold text-red-700">Nonaktifkan</button>
                )}
                {!item.evaluated.canUse && (
                  <button type="button" disabled={busy} onClick={() => act(item.tenant.slug, 'activate')} className="min-h-11 rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-700">Aktifkan</button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
      <form
        className="mt-5 grid gap-3 sm:grid-cols-2"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          try {
            const result = await createTenantLicenseApi(form);
            if (result.success) {
              setForm({ slug: '', name: '', plan: 'standard', months: 1, grace_days: 7, admin_username: '', admin_name: '', admin_email: '', admin_password: '' });
              const refreshed = await load();
              setMessage(`${result.message || 'Tenant dibuat.'}${refreshed ? ' Daftar tenant sudah diperbarui.' : ''}`);
            } else {
              setMessage(result.message || 'Tenant gagal dibuat.');
            }
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="text-sm font-semibold text-slate-700">Slug tenant
          <input required pattern="[a-z0-9][a-z0-9-]{1,62}" value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value.toLowerCase() })} className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 px-3 font-normal" placeholder="pelanggan-satu" />
        </label>
        <label className="text-sm font-semibold text-slate-700">Nama tenant
          <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 px-3 font-normal" />
        </label>
        <label className="text-sm font-semibold text-slate-700">Paket
          <input required value={form.plan} onChange={(e) => setForm({ ...form, plan: e.target.value })} className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 px-3 font-normal" />
        </label>
        <label className="text-sm font-semibold text-slate-700">Masa bulan
          <input required type="number" min="1" max="60" value={form.months} onChange={(e) => setForm({ ...form, months: Number(e.target.value) })} className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 px-3 font-normal" />
        </label>
        <label className="text-sm font-semibold text-slate-700">Tenggang hari
          <input required type="number" min="0" max="90" value={form.grace_days} onChange={(e) => setForm({ ...form, grace_days: Number(e.target.value) })} className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 px-3 font-normal" />
        </label>
        <label className="text-sm font-semibold text-slate-700">Username admin pelanggan (opsional)
          <input value={form.admin_username} onChange={(e) => setForm({ ...form, admin_username: e.target.value.toLowerCase() })} className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 px-3 font-normal" />
        </label>
        <label className="text-sm font-semibold text-slate-700">Nama admin pelanggan
          <input value={form.admin_name} onChange={(e) => setForm({ ...form, admin_name: e.target.value })} className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 px-3 font-normal" />
        </label>
        <label className="text-sm font-semibold text-slate-700">Email admin pelanggan (opsional)
          <input type="email" value={form.admin_email} onChange={(e) => setForm({ ...form, admin_email: e.target.value })} className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 px-3 font-normal" />
        </label>
        <label className="text-sm font-semibold text-slate-700">Password sementara admin
          <input type="password" autoComplete="new-password" value={form.admin_password} onChange={(e) => setForm({ ...form, admin_password: e.target.value })} className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 px-3 font-normal" />
        </label>
        <button type="submit" disabled={busy} className="min-h-11 self-end rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white">Buat tenant & lisensi</button>
      </form>
    </section>
  );
};
