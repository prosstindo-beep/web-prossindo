# Web PROSS INDO

Katalog talent privat untuk member, dengan persetujuan login oleh SuperAdmin.
Production: <https://prossindo.vercel.app>

## Stack

- React, TypeScript, Vite, Tailwind CSS
- Express API di `server.js`, dijalankan Vercel melalui `api/index.js`
- Supabase PostgreSQL dan Storage privat
- Vercel untuk hosting dan cron keepalive harian

## Menjalankan lokal

Prasyarat: Node.js 22 dan npm.

```bash
npm ci
cp .env.example .env.local
npm run dev
```

Isi `.env.local` hanya di mesin sendiri. Jangan commit file itu dan jangan
menaruh nilai secret di chat, kode, issue, atau dokumentasi.

Nama environment variable:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `ADMIN_SESSION_SECRET` — acak, minimal 32 karakter
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` — opsional. Bila kosong, server menurunkan pasangan VAPID dari `ADMIN_SESSION_SECRET` kuat; jangan tampilkan private key
- `ALLOWED_ORIGINS` — opsional, origin tambahan dipisah koma
- `TENANT_SLUG` — tenant deployment ini; default `pross-indo`
- `VITE_API_BASE_URL` — opsional; kosong untuk API satu domain

Tanpa Supabase/secret yang sah, autentikasi gagal tertutup. Itu disengaja.

## Pemeriksaan sebelum rilis

```bash
npm run check
git diff --check
```

`npm run check` menjalankan pemeriksaan sintaks server, typecheck, test Node
bawaan, dan build production. Test tidak memakai secret production.

## Deploy

1. Pastikan QA dan Security/Audit lulus.
2. Backup database dan daftar objek Storage sebelum migrasi/perubahan berisiko.
3. Commit dan push branch yang disetujui; Vercel membangun deployment.
4. Periksa `/api/health`, `/api/keepalive`, login SuperAdmin, admin biasa,
   member, katalog anonim `401`, dan menu sesuai peran.
5. Catat commit production dan hasil uji.

Jangan menjalankan SQL production dari README ini. Migrasi ada di
`supabase/migrations/` dan harus direview serta dibackup dulu.

## Rollback

1. Di Vercel, promosikan kembali deployment production sebelumnya yang sehat,
   atau revert commit bermasalah lalu deploy ulang.
2. Bila migrasi database ikut berubah, jangan asal menjalankan SQL balik.
   Nilai apakah kode lama kompatibel; bila tidak, pulihkan dari backup yang
   sudah diverifikasi dengan persetujuan pemilik.
3. Uji health, login, katalog, dan persetujuan member setelah rollback.
4. Bila secret diduga bocor, rotasi secret dan cabut sesi; rollback kode saja
   tidak cukup.

## Backup

- Ekspor tabel `admins`, `admin_config`, `members`, `freelancers`, `wa_leads`,
  `member_login_requests`, dan `security_audit_log`.
- Simpan daftar serta salinan objek bucket privat `freelancer-images`.
- Simpan backup di tempat privat terpisah dari repo.
- Uji restore berkala di proyek uji; file backup yang belum pernah dipulihkan
  belum membuktikan pemulihan berhasil.

## Keepalive

Vercel Cron dan GitHub Actions memanggil `/api/keepalive` pada jam berbeda.
Endpoint melakukan query ringan dan gagal `503` bila database tidak terhubung.
Ini mengurangi risiko pause Supabase Free, tetapi bukan jaminan; hanya paket
berbayar yang tidak pause karena aktivitas rendah.


## PWA, push, dan backup

- Aplikasi dapat diinstal dari manifest PWA; service worker hanya menyimpan
  shell/aset statis dan tidak menyimpan API atau data privat.
- Admin/SuperAdmin mengaktifkan Web Push dari dashboard setelah izin perangkat.
- Backup database mencakup tabel aplikasi termasuk `push_subscriptions`;
  endpoint/kunci subscription tidak boleh masuk repo atau laporan.
- CI yang diusulkan induk: secret scan, `npm audit`, required checks, dan
  pin GitHub Actions ke commit SHA.


## Fondasi SaaS

- Tabel `tenants`, `licenses`, dan `subscriptions` mengatur masa langganan.
- Tenant `pross-indo` adalah tenant induk aktif tanpa kedaluwarsa.
- Data lama diberi `tenant_id`; isolasi query multi-tenant penuh diaktifkan
  bertahap setelah audit tiap jalur, jadi satu deployment saat ini melayani
  satu tenant melalui `TENANT_SLUG`.
- SuperAdmin tenant induk mengelola lisensi dari dashboard.
- Lisensi berakhir mengunci API tenant dengan `402 LICENSE_EXPIRED`;
  masa tenggang tetap dapat dipakai dengan peringatan.


## D-018 Multi-tenant

Owner platform adalah SuperAdmin tenant `pross-indo`. Admin pelanggan hanya
mengelola tenantnya. Login admin/member memakai kode tenant. Owner memilih
tenant aktif dari Panel Lisensi untuk melihat dan mengelola tenant pelanggan.
