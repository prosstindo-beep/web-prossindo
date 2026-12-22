import React, { useCallback, useEffect, useState } from 'react';
import { createTenantLicenseApi, fetchOwnerLicensesApi, fetchOwnerMonitorApi, renameBrandApi, setActiveTenantApi, updateTenantLicenseApi } from '../api';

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
  const [formMessage, setFormMessage] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [monitor, setMonitor] = useState<any>(null);
  const [rename, setRename] = useState<{ slug: string; name: string } | null>(null);
  const [confirm, setConfirm] = useState<{ slug: string; name: string; months: number; expired: boolean; currentExpiry?: string | null } | null>(null);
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

  const act = async (slug: string, action: 'extend' | 'disable' | 'activate', months = 1) => {
    setBusy(true);
    try {
      const result = await updateTenantLicenseApi(slug, action, months);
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
      <p className="mt-3 text-sm text-slate-700">{customerBrands.length} Brand pelanggan · {customerBrands.filter((i) => i.evaluated.canUse).length} lisensi dapat dipakai{issueCount ? ` · ${issueCount} kendala perlu dilihat` : ' · tidak ada kendala terdeteksi'}.</p>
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
                <button type="button" disabled={busy} onClick={async () => { setBusy(true); const r = await fetchOwnerMonitorApi(item.tenant.slug); setBusy(false); if (r.success) setMonitor(r); else setMessage(r.message || 'Pantauan belum dapat dimuat.'); }} className="min-h-11 rounded-lg bg-slate-900 px-3 text-sm font-semibold text-white">Pantau Katalog & Member</button>
                {!item.tenant.is_platform_owner && <button type="button" disabled={busy} onClick={() => setRename({ slug: item.tenant.slug, name: item.tenant.name })} className="min-h-11 rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-700">Ubah Nama Brand</button>}
                {!item.tenant.is_platform_owner && <button type="button" disabled={busy} onClick={() => setConfirm({ slug: item.tenant.slug, name: item.tenant.name, months: 1, expired: item.evaluated.status === 'expired' || item.evaluated.status === 'grace', currentExpiry: item.evaluated.expiresAt })} className="min-h-11 rounded-lg bg-blue-700 px-3 text-sm font-semibold text-white">Perpanjang lisensi</button>}
                {item.evaluated.canUse && !item.tenant.is_platform_owner && <button type="button" disabled={busy} onClick={() => act(item.tenant.slug, 'disable')} className="min-h-11 rounded-lg border border-red-200 px-3 text-sm font-semibold text-red-700">Nonaktifkan</button>}
                {!item.evaluated.canUse && item.evaluated.status === 'disabled' && item.evaluated.expiresAt && new Date(item.evaluated.expiresAt).getTime() > Date.now() && <button type="button" disabled={busy} onClick={() => act(item.tenant.slug, 'activate')} className="min-h-11 rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-700">Aktifkan kembali (tanggal tetap)</button>}
              </div>
            </div>
          </div>
        ))}
      </div>
      {rename && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
          <label className="block text-sm font-semibold text-slate-700">Nama Brand baru
            <input value={rename.name} onChange={(e) => setRename({ ...rename, name: e.target.value })} className={inputClass} />
          </label>
          <p className="mt-2 text-sm text-slate-600">Kode Brand tetap <strong>{rename.slug}</strong> karena terikat data, lisensi, dan sesi; kode tidak diubah agar tidak merusak Brand.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={busy || !rename.name.trim()} onClick={async () => { setBusy(true); const r = await renameBrandApi(rename.slug, rename.name.trim()); if (r.success) await load(); setMessage(r.message || 'Nama Brand belum dapat diubah.'); setBusy(false); if (r.success) setRename(null); }} className="min-h-11 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white disabled:opacity-50">Simpan Nama Brand</button>
            <button type="button" disabled={busy} onClick={() => setRename(null)} className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700">Batal</button>
          </div>
        </div>
      )}
      {monitor && (
        <div className="mt-4 space-y-4">
          <section aria-label="Pantau Katalog Brand" className="rounded-xl border border-slate-200 p-4"><p className="sticky top-16 z-10 -mx-1 bg-white px-1 py-1 text-xs font-semibold text-slate-600">Sedang memantau Brand: {monitor.tenant?.name} (@{monitor.tenant?.slug}) · Lihat saja</p>
            <h4 className="font-bold text-slate-900">Pantau Katalog — {monitor.tenant?.name} · Lihat saja</h4>
            {monitor.catalog.length === 0 ? <p className="mt-2 text-sm text-slate-600">Katalog Brand ini kosong.</p> : (
              <ul className="mt-3 grid gap-3 sm:grid-cols-2">{monitor.catalog.map((t: any) => (
                <li key={t.id} className="rounded-lg bg-slate-50 p-3 text-sm">
                  {t.images?.[0] && <img loading="lazy" src={t.images[0]} alt={t.name} className="mb-2 h-32 w-full rounded-lg object-cover" />}
                  <strong>{t.name}</strong> · {t.service} · {t.location} · {t.archived_at ? 'Arsip' : t.status}
                </li>))}</ul>)}
          </section>
          <section aria-label="Pantau Member Brand" className="rounded-xl border border-slate-200 p-4">
            <h4 className="font-bold text-slate-900">Pantau Member — {monitor.tenant?.name} · Lihat saja</h4>
            {monitor.members.length === 0 ? <p className="mt-2 text-sm text-slate-600">Belum ada member di Brand ini.</p> : (
              <ul className="mt-3 space-y-2 text-sm">{monitor.members.map((m: any) => (
                <li key={m.id} className="flex flex-wrap justify-between gap-2 rounded-lg bg-slate-50 p-3"><span><strong>{m.name}</strong> @{m.username}</span><span>{m.is_active ? 'Aktif' : 'Nonaktif'}</span></li>))}</ul>)}
            <p className="mt-2 text-xs text-slate-600">Email member tidak ditampilkan di pantauan Owner.</p>
          </section>
        </div>
      )}
      {confirm && (
        <div role="alertdialog" aria-label="Konfirmasi perpanjangan lisensi" className="mt-4 rounded-xl border border-blue-200 bg-blue-50 p-4">
          <p className="text-sm font-semibold text-slate-900">Perpanjang lisensi {confirm.name}?</p>
          <label className="mt-3 block text-sm font-semibold text-slate-700">Lama perpanjangan
            <select value={confirm.months} onChange={(e) => setConfirm({ ...confirm, months: Number(e.target.value) })} className={inputClass}>
              {[1, 3, 6, 12].map((m) => <option key={m} value={m}>{m} bulan</option>)}
            </select>
          </label>
          <p className="mt-2 text-sm text-slate-700">Tanggal berakhir baru: <strong>{new Date(Math.max(Date.now(), confirm.currentExpiry ? new Date(confirm.currentExpiry).getTime() : Date.now()) + confirm.months * 30 * 86400000).toLocaleDateString('id-ID')}</strong>. Status dan tanggal berubah bersama setelah Anda konfirmasi.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={async () => { await act(confirm.slug, confirm.expired ? 'activate' : 'extend', confirm.months); setConfirm(null); }} className="min-h-11 rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white disabled:opacity-50">Ya, perpanjang & aktifkan</button>
            <button type="button" disabled={busy} onClick={() => setConfirm(null)} className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700">Batal</button>
          </div>
        </div>
      )}
      <form noValidate className="mt-5 grid gap-3 sm:grid-cols-2" onSubmit={async (event) => {
        event.preventDefault();
        const slug = form.slug.trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '');
        const fail = (text: string) => { setFormMessage(text); setMessage(text); };
        if (!form.name.trim()) return fail('Nama Brand wajib diisi.');
        if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(slug)) return fail('Kode Brand wajib minimal 2 karakter: huruf kecil, angka, atau strip. Contoh: brand-satu.');
        if (!Number.isFinite(form.months) || form.months < 1 || form.months > 60) return fail('Masa lisensi wajib 1 sampai 60 bulan.');
        if (Boolean(form.admin_username.trim()) !== Boolean(form.admin_password)) return fail('Username dan password sementara admin Brand wajib diisi berpasangan, atau kosongkan keduanya.');
        if (form.admin_password && (form.admin_password.length < 12 || [ /[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/ ].filter((r) => r.test(form.admin_password)).length < 3)) return fail('Password sementara admin wajib minimal 12 karakter dan memakai minimal tiga jenis: huruf kecil, huruf besar, angka, atau simbol.');
        if (form.admin_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.admin_email.trim())) return fail('Format email admin Brand tidak valid.');
        setBusy(true); setFormMessage('Membuat Brand dan mengaktifkan lisensi...');
        try {
          const result = await createTenantLicenseApi({ ...form, slug });
          if (result.success) {
            setForm(emptyForm); setSlugTouched(false);
            const refreshed = await load();
            const text = `${result.message || 'Brand dibuat dan lisensi aktif.'}${refreshed ? ' Daftar Brand sudah diperbarui.' : ''}`;
            setFormMessage(text); setMessage(text);
          } else fail(result.message || 'Brand gagal dibuat. Periksa isian lalu coba lagi.');
        } finally { setBusy(false); }
      }}>
        <label className="text-sm font-semibold text-slate-700">Nama Brand<input required value={form.name} onChange={(e) => { const name = e.target.value; setForm((f) => ({ ...f, name, slug: slugTouched ? f.slug : name.trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '') })); }} className={inputClass} placeholder="Contoh: Brand Satu" /></label>
        <label className="text-sm font-semibold text-slate-700">Kode Brand<input required autoCapitalize="none" autoCorrect="off" value={form.slug} onChange={(e) => { setSlugTouched(true); setForm({ ...form, slug: e.target.value.toLowerCase().replace(/[\s_]+/g, '-') }); }} className={inputClass} placeholder="brand-satu" /><span className="mt-1 block text-xs font-normal text-slate-500">Terisi otomatis dari nama. Hanya huruf kecil, angka, dan strip.</span></label>
        <label className="text-sm font-semibold text-slate-700">Masa lisensi (bulan)<input required type="number" min="1" max="60" value={form.months} onChange={(e) => setForm({ ...form, months: Number(e.target.value) })} className={inputClass} /></label>
        <label className="text-sm font-semibold text-slate-700">Tenggang (hari)<input required type="number" min="0" max="90" value={form.grace_days} onChange={(e) => setForm({ ...form, grace_days: Number(e.target.value) })} className={inputClass} /></label>
        <div className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600 sm:col-span-2"><strong className="text-slate-800">Admin Pelanggan:</strong> isi username + password sementara berpasangan agar pelanggan langsung bisa masuk, atau kosongkan keduanya bila akun dibuat nanti. Username unik untuk semua Brand, huruf kecil/angka/titik/strip.</div>
        <label className="text-sm font-semibold text-slate-700">Username admin Brand<input value={form.admin_username} onChange={(e) => setForm({ ...form, admin_username: e.target.value.toLowerCase() })} className={inputClass} /></label>
        <label className="text-sm font-semibold text-slate-700">Nama admin Brand<input value={form.admin_name} onChange={(e) => setForm({ ...form, admin_name: e.target.value })} className={inputClass} /></label>
        <label className="text-sm font-semibold text-slate-700">Email admin Brand (opsional)<input type="email" value={form.admin_email} onChange={(e) => setForm({ ...form, admin_email: e.target.value })} className={inputClass} /></label>
        <label className="text-sm font-semibold text-slate-700">Password sementara admin<input type="password" autoComplete="new-password" value={form.admin_password} onChange={(e) => setForm({ ...form, admin_password: e.target.value })} className={inputClass} /><span className="mt-1 block text-xs font-normal text-slate-500">Minimal 12 karakter, tiga jenis karakter. Wajib berpasangan dengan username.</span></label>
        {formMessage && <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm font-medium text-amber-900 sm:col-span-2">{formMessage}</p>}
        <button type="submit" disabled={busy} className="min-h-12 w-full self-end rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white disabled:opacity-50 sm:col-span-2">{busy ? 'Memproses...' : 'Buat Brand & aktifkan lisensi'}</button>
      </form>
    </section>
  );
};
