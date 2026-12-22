# API_CONTRACT — Web PROSS INDO

Terakhir diselaraskan: 22 Desember 2026, keputusan D-008 sampai D-017.
Perubahan kontrak wajib dicatat di sini dan keputusan proyek sebelum
frontend/backend berubah.

## Prinsip keamanan

- Katalog privat khusus member, admin, atau SuperAdmin dengan sesi sah.
- Sesi hanya cookie `HttpOnly`, `SameSite=Lax`, dan `Secure` di production.
  Token sesi tidak dikembalikan ke JavaScript; bearer lama tidak diterima.
- Sesi admin/SuperAdmin 24 jam; sesi member 12 jam. Logout menaikkan
  `session_version`, sehingga sesi server lama dicabut.
- Mutasi cookie memeriksa `Origin`; CORS hanya origin yang diizinkan.
- Respons API `Cache-Control: no-store`; error database dibuat umum.
- RLS Supabase deny-by-default. Browser tidak mengakses tabel sensitif langsung.
- Secret, password/hash, token, endpoint/kunci push, IP audit, dan user-agent
  audit tidak dikembalikan ke pihak yang tidak memerlukannya.
- Database tidak terkonfigurasi berarti gagal tertutup `503`; tidak ada mock,
  data contoh, atau nomor WhatsApp cadangan.

## Peran

- `super_admin`: persetujuan login member, Kelola Admin, hapus member,
  ubah username/email member, ubah nomor WhatsApp lead, hapus permanen
  talent/lead, Riwayat Tindakan, notifikasi push.
- `admin`: Kelola Member tanpa hapus dan tanpa ubah username/email member,
  Kelola Talent, Lead WhatsApp, arsip/pulihkan talent/lead, Akun Saya,
  notifikasi push. Email member tampil tersamar. Admin tidak dapat
  menyetujui login, mengelola admin, mengubah nomor WhatsApp, menghapus
  permanen, atau membaca Riwayat Tindakan.
- `member`: katalog privat dan membuat satu lead WhatsApp dari sesinya.

## Autentikasi

### Admin/SuperAdmin — D-008 dan D-016

- `POST /api/admin/login` — `{ username, password }`; sukses memasang cookie.
- `POST /api/auth/verify` — membaca cookie dan mengembalikan profil/peran.
- `POST /api/auth/logout` — mencabut sesi server dan menghapus cookie.
- `POST /api/admin/me/credentials` — ubah username/password sendiri;
  password lama wajib; sesi lain dicabut.
- Admin baru wajib mengganti password sementara saat login pertama.
  Sebelum diganti, sesi hanya boleh verify, logout, dan ganti password;
  endpoint dashboard/data lain menolak `403 MUST_CHANGE_PASSWORD`.

### Member — D-008 dan D-015

- `POST /api/member/login-request` — `{ username, device_id }`.
  Permintaan member aktif berlaku 10 menit dan masuk antrean SuperAdmin.
  Username tidak ada/nonaktif menerima bentuk pending yang sama agar daftar
  member tidak mudah ditebak, tetapi tidak masuk antrean.
- `POST /api/member/login-request/status` — `{ request_token, device_id }`.
  Cookie member hanya diterbitkan setelah SuperAdmin menyetujui dan token
  ditukar sekali. Kode pencocokan bukan bukti identitas.
- Jalur email OTP/magic link dan login member lama tidak ada.

### Persetujuan dan akun

- `GET /api/admin/member-login-requests` — SuperAdmin.
- `POST /api/admin/member-login-requests/:id/approve` — SuperAdmin.
- `POST /api/admin/member-login-requests/:id/reject` — SuperAdmin.
- `GET /api/admin/list` — SuperAdmin.
- `POST /api/admin/create-admin` — SuperAdmin membuat admin biasa.
- `POST /api/admin/:id/status` — SuperAdmin; SuperAdmin aktif terakhir dilindungi.
- `DELETE /api/admin/:id` — SuperAdmin; diri sendiri/terakhir dilindungi.
- `POST /api/admin/members/:id/status` — admin/SuperAdmin.
- `POST /api/admin/members/:id/revoke-sessions` — admin/SuperAdmin.

## Data proxy dan keputusan D-009, D-010, D-011, D-012, D-013, D-014

- `GET|POST|PUT|DELETE /api/db/:table`
- Tabel: `freelancers`, `members`, `wa_leads`, `admin_config`, `admins`.
- Allowlist field/filter/order/limit per tabel; kolom tak dikenal ditolak.
- Update/delete wajib match `id` unik dan tepat satu record.
- `freelancers`: baca member/admin/SuperAdmin; mutasi admin/SuperAdmin.
  Talent arsip tidak dikembalikan ke katalog member.
- `members`: baca/mutasi admin/SuperAdmin. Member buatan admin langsung
  aktif, bertanda pembuat, dan tercatat audit. Admin yang mengubah
  `username`/`email` menerima `403`; email untuk admin tersamar dari server.
  Hapus member khusus SuperAdmin.
- `wa_leads`: baca admin/SuperAdmin; member/admin/SuperAdmin membuat tepat
  satu lead; `member_name` member diturunkan dari sesi.
- Admin hanya mengarsipkan/memulihkan talent dan lead. Hapus permanen
  talent/lead khusus SuperAdmin dan ditolak `403` untuk admin biasa.
- `admin_config` dan `admins` tidak dibuka sebagai data umum member.
- Foto talent privat disimpan sebagai `storage://freelancer-images/<path>`.
  Respons katalog sesi sah mengubahnya menjadi signed URL 1 jam.
  Signed URL dapat dipakai siapa pun yang memperolehnya sampai kedaluwarsa.

## Upload dan konfigurasi

- `POST /api/upload/freelancer-image` — admin/SuperAdmin.
  Maksimal 5 foto, 5 MB per foto, hanya JPEG/PNG/WebP dengan magic bytes cocok.
- `GET /api/config/wa` — hanya sesi member/admin/SuperAdmin sah.
- `POST /api/config/wa` — khusus SuperAdmin.
- `GET /api/config` — informasi publik minimal tanpa status secret/database.

## PWA dan Web Push — D-017

- `GET /manifest.webmanifest` dan `GET /sw.js` adalah aset PWA publik.
  Service worker hanya menyimpan shell/aset statis; tidak menyimpan `/api/`,
  katalog, atau data privat.
- `GET /api/push/config` — admin/SuperAdmin; hanya status dan public key.
- `POST /api/push/subscribe` — admin/SuperAdmin menyimpan langganan perangkat.
- `POST /api/push/unsubscribe` — admin/SuperAdmin menghapus langganan sendiri.
- `POST /api/push/test` — admin/SuperAdmin mengirim notifikasi uji.
- Push dikirim ke admin/SuperAdmin aktif berlangganan saat permintaan login
  member sah masuk antrean dan lead WhatsApp berhasil dibuat.
- Payload minim tanpa email, token, kode pencocokan, nomor WhatsApp, atau isi
  catatan lead. Klik membuka bagian Persetujuan Member atau Lead WhatsApp.
- Langganan kedaluwarsa `404/410` dihapus. Kegagalan push tidak menggagalkan
  permintaan login atau pencatatan lead.
- Env VAPID eksplisit didukung. Bila kosong, server menurunkan pasangan
  VAPID dari `ADMIN_SESSION_SECRET` kuat; private key tidak keluar server.

## Audit, health, dan keepalive

- `GET /api/admin/audit-log` — khusus SuperAdmin; admin biasa `403`.
  Maksimal 100 entri terbaru tanpa IP, user-agent, nomor WhatsApp, atau token.
- `GET /api/health` — status layanan minimal.
- `GET /api/keepalive` — query database ringan nyata; `503` bila Supabase
  tidak terhubung/error; cooldown query sukses 60 menit per instance.
  Keepalive mengurangi risiko pause Supabase Free, bukan jaminan.

## Status error umum

- `400` input tidak valid.
- `401` belum login/sesi tidak sah.
- `403` login sah tetapi peran tidak berhak.
- `404` record/endpoint tidak ada.
- `409` konflik unik/perlindungan akun terakhir.
- `429` batas percobaan.
- `503` konfigurasi/layanan database belum tersedia.


## Fondasi SaaS

- `GET /api/license/status` — sesi sah; status aktif/tenggang/berakhir/nonaktif.
- `GET /api/owner/licenses` — SuperAdmin tenant induk.
- `POST /api/owner/tenants` — SuperAdmin tenant induk membuat tenant,
  lisensi, dan subscription.
- `POST /api/owner/licenses/:tenantSlug/extend|disable|activate` —
  SuperAdmin tenant induk; tenant induk tidak dapat dinonaktifkan.
- API tenant terkunci `402 LICENSE_EXPIRED` setelah masa tenggang.
  Health, keepalive, verify, logout, login, status lisensi, panel pemilik,
  dan ganti kredensial tetap dapat diakses untuk pemulihan.
- Fondasi `tenant_id` belum berarti isolasi query multi-tenant penuh;
  deployment saat ini melayani satu tenant melalui `TENANT_SLUG`.


## D-018 Isolasi multi-tenant

- Angga adalah SuperAdmin + Owner platform tenant `pross-indo`, otoritas tertinggi.
- Admin adalah pelanggan dan terikat tepat satu tenant.
- Sesi admin/member membawa `tenant_id` dari database dan diverifikasi ulang.
- Katalog, talent, member, lead, konfigurasi WA, persetujuan login, audit,
  push, upload, dan signed URL foto disaring tenant.
- Username/email admin dan member unik per tenant; login memakai kode tenant
  (default `pross-indo`).
- Owner dapat memilih tenant aktif, melihat/mengelola semua tenant, membuat
  tenant dan admin pelanggan, serta mengelola lisensi.
- Admin pelanggan tidak dapat mengakses tenant lain atau Panel Lisensi.
- Lisensi kedaluwarsa mengunci tenant itu saja; Owner tetap dapat memulihkan.


## D-019 Login member tanpa kode tenant

Username member unik global lintas tenant. Membuat/mengedit username yang sudah dipakai ditolak dengan pesan membuat username berbeda, tanpa menyebut tenant pemiliknya. Form member hanya username dan server menemukan satu tenant cocok.


## D-020 Login admin tanpa kode tenant

Username admin unik global lintas tenant. Membuat/mengedit username yang sudah dipakai ditolak dengan pesan membuat username berbeda, tanpa menyebut tenant pemiliknya. Login admin/Owner hanya username + password; tenant sesi berasal dari database.

## D-021 — Satu paket, Brand, transaksi luar aplikasi

- Istilah tampilan produk adalah **Brand**; `tenant_id`/`tenant_slug` tetap nama teknis internal/API lama.
- Harga ditentukan Owner sendiri dan tidak tetap; dashboard tidak menampilkan pilihan paket atau harga. Kolom teknis lama `plan` selalu diisi server dengan nilai internal yang sama.
- Tidak ada pembayaran/checkout di aplikasi. Owner mengaktifkan/perpanjang lisensi manual setelah pelanggan membayar di luar aplikasi.
- `GET /api/owner/licenses` khusus Owner mengembalikan ringkasan agregat per Brand: jumlah admin/member/talent, lead dan aktivitas 7 hari, persetujuan menunggu, aktivitas terakhir, status WhatsApp, dan daftar kendala. Isi data pelanggan tidak dikembalikan.
