import React, { useCallback, useEffect, useState } from 'react';
import { createTenantLicenseApi, fetchOwnerLicensesApi, setActiveTenantApi, updateTenantLicenseApi } from '../api';

type Item = {
  tenant: { slug: string; name: string; status: string; is_platform_owner?: boolean };
  license: { plan: string; status: string; expires_at?: string | null; grace_days?: number } | null;
  evaluated: { status: string; canUse: boolean; expiresAt?: string | null; graceEndsAt?: string | null };
  activity?: { admins: number; members: number; talents: number; leads7d: number; pendingApprovals: number; actions7d: number; failedActions7d: number; lastActivityAt?: string | null; waConfigured: boolean };
  issues?: string[];
};
const statusLabel: Record<string, string> = { active: 'Aktif', grace: 'Masa tenggang', expired: 'Berakhir', disabled: 'Nonaktif' };
const inputClass = 'mt-1 min-h-11 w-full rounded-xl border border-slate-200 px-3 font-normal';

export const LicensePanel: React.FC = () => {
  const [items, setItems] = useState<Item[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const emptyForm = { slug: '', name: '', months: 1, grace_days: 7, admin_username: '', admin_name: '', admin_email: '', admin_password: '' };
  const [form, setForm] = useState(emptyForm);

  const load = useCallback(async () => {
    const result = await fetchOwnerLicensesApi();
    if (result.success) { setItems([...(result.items || [])]); return true; }
    setMessage(result.message || 'Panel Owner belum tersedia.');
    return false;
  }, []);
  useEffect(() => { load(); }, [load]);

  const act = async (slug: string, action: 'extend' | 'disable' | 'activate') => {
    setBusy(true);
    try {
      const result = await updateTenantLicenseApi(slug, action, 1);
      const refreshed = result.success ? await load() : false;
      setMessage(result.success ? `${result.message || 'Selesai.'}${refreshed ? ' Daftar Brand sudah diperbarui.' : ''}` : result.message || 'Tindakan gagal.');
    } finally { setBusy(false); }
  };

  const customerBrands = items.filter((item) => !item.tenant.is_platform_owner);
  const issueCount = customerBrands.reduce((total, item) => total + (item.issues?.length || 0), 0);
  const pendingCount = customerBrands.reduce((total, item) => total + (item.activity?.pendingApprovals || 0), 0);

  return (
    <section id="panel-owner" className="order-8 scroll-mt-24 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-bold text-slate-900">Panel Owner — Brand & Lisensi</h3>
        <button type="button" disabled={busy} onClick={async () => { setBusy(true); await load(); setBusy(false); }} className="min-h-11 rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-700 disabled:opacity-50">Muat ulang</button>
      </div>
      <p className="mt-1 text-sm text-slate-600">Pembayaran dilakukan di luar aplikasi. Aktifkan atau perpanjang lisensi Brand setelah pelanggan membayar kepada Anda.</p>
      <div className="mt-4 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl bg-slate-50 p-3"><p className="text-xl font-bold">{customerBrands.length}</p><p className="text-xs text-slate-600">Brand pelanggan</p></div>
        <div className="rounded-xl bg-slate-50 p-3"><p className="text-xl font-bold">{customerBrands.filter((i) => i.evaluated.canUse).length}</p><p className="text-xs text-slate-600">Lisensi dapat dipakai</p></div>
        <div className="rounded-xl bg-amber-50 p-3"><p className="text-xl font-bold">{issueCount}</p><p className="text-xs text-slate-600">Kendala terdeteksi</p></div>
      </div>
      {pendingCount > 0 && <p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{pendingCount} persetujuan login member menunggu di Brand pelanggan.</p>}
      {message && <p className="mt-3 text-sm text-slate-700" role="status">{message}</p>}
      <div className="mt-4 space-y-3">
        {items.map((item) => (
          <div key={item.tenant.slug} className="rounded-xl border border-slate-200 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="font-semibold text-slate-900">{item.tenant.name} <span className="text-slate-500">@{item.tenant.slug}</span></p>
                <p className="mt-1 text-sm text-slate-600">Lisensi {statusLabel[item.evaluated.status] || item.evaluated.status}{item.evaluated.expiresAt ? ` · berakhir ${new Date(item.evaluated.expiresAt).toLocaleDateString('id-ID')}` : ' · tanpa kedaluwarsa'}</p>
                {item.activity && <p className="mt-1 text-sm text-slate-600">Admin {item.activity.admins} · Member {item.activity.members} · Talent {item.activity.talents} · Lead 7 hari {item.activity.leads7d} · Aktivitas 7 hari {item.activity.actions7d}{item.activity.lastActivityAt ? ` · terakhir ${new Date(item.activity.lastActivityAt).toLocaleString('id-ID')}` : ''}</p>}
                {!!item.issues?.length && <ul className="mt-2 list-disc pl-5 text-sm text-amber-800">{item.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={async () => { const r = await setActiveTenantApi(item.tenant.slug); if (r.success) window.location.reload(); else setMessage(r.message || 'Brand belum dapat dipilih.'); }} className="min-h-11 rounded-lg bg-slate-900 px-3 text-sm font-semibold text-white">Buka Brand</button>
                {!item.tenant.is_platform_owner && <button type="button" disabled={busy} onClick={() => act(item.tenant.slug, 'extend')} className="min-h-11 rounded-lg bg-blue-700 px-3 text-sm font-semibold text-white">Aktifkan/perpanjang 1 bulan</button>}
                {item.evaluated.canUse && !item.tenant.is_platform_owner && <button type="button" disabled={busy} onClick={() => act(item.tenant.slug, 'disable')} className="min-h-11 rounded-lg border border-red-200 px-3 text-sm font-semibold text-red-700">Nonaktifkan</button>}
                {!item.evaluated.canUse && <button type="button" disabled={busy} onClick={() => act(item.tenant.slug, 'activate')} className="min-h-11 rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-700">Aktifkan</button>}
              </div>
            </div>
          </div>
        ))}
      </div>
      <form className="mt-5 grid gap-3 sm:grid-cols-2" onSubmit={async (event) => {
        event.preventDefault(); setBusy(true);
        try {
          const result = await createTenantLicenseApi(form);
          if (result.success) {
            setForm(emptyForm);
            const refreshed = await load();
            setMessage(`${result.message || 'Brand dibuat.'}${refreshed ? ' Daftar Brand sudah diperbarui.' : ''}`);
          } else setMessage(result.message || 'Brand gagal dibuat.');
        } finally { setBusy(false); }
      }}>
        <label className="text-sm font-semibold text-slate-700">Kode Brand<input required pattern="[a-z0-9][a-z0-9-]{1,62}" value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value.toLowerCase() })} className={inputClass} placeholder="brand-satu" /></label>
        <label className="text-sm font-semibold text-slate-700">Nama Brand<input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputClass} /></label>
        <label className="text-sm font-semibold text-slate-700">Masa lisensi (bulan)<input required type="number" min="1" max="60" value={form.months} onChange={(e) => setForm({ ...form, months: Number(e.target.value) })} className={inputClass} /></label>
        <label className="text-sm font-semibold text-slate-700">Tenggang (hari)<input required type="number" min="0" max="90" value={form.grace_days} onChange={(e) => setForm({ ...form, grace_days: Number(e.target.value) })} className={inputClass} /></label>
        <label className="text-sm font-semibold text-slate-700">Username admin Brand (opsional)<input value={form.admin_username} onChange={(e) => setForm({ ...form, admin_username: e.target.value.toLowerCase() })} className={inputClass} /></label>
        <label className="text-sm font-semibold text-slate-700">Nama admin Brand<input value={form.admin_name} onChange={(e) => setForm({ ...form, admin_name: e.target.value })} className={inputClass} /></label>
        <label className="text-sm font-semibold text-slate-700">Email admin Brand (opsional)<input type="email" value={form.admin_email} onChange={(e) => setForm({ ...form, admin_email: e.target.value })} className={inputClass} /></label>
        <label className="text-sm font-semibold text-slate-700">Password sementara admin<input type="password" autoComplete="new-password" value={form.admin_password} onChange={(e) => setForm({ ...form, admin_password: e.target.value })} className={inputClass} /></label>
        <button type="submit" disabled={busy} className="min-h-11 self-end rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white">Buat Brand & aktifkan lisensi</button>
      </form>
    </section>
  );
};
