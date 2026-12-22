# APK Prototype Admin Pelanggan PROSS INDO

Satu APK WebView untuk semua admin pelanggan. Aplikasi hanya membuka
`https://prossindo.vercel.app/`; tidak ada secret, tenant, lisensi, atau
logika Panel Owner di APK. Admin login username + password (D-020), lalu
server menentukan tenant, lisensi, dashboard, dan hak akses. Admin pelanggan
tidak menerima Panel Owner karena server dan UI membatasinya ke Owner.

## Keamanan prototype

- HTTPS saja, cleartext dan mixed content dimatikan.
- Hanya host production yang dibuka di WebView; WhatsApp/tautan luar dibuka
  aplikasi eksternal.
- Tidak ada JavaScript bridge/native bridge.
- File access WebView dimatikan; pemilih foto hanya `image/*`.
- Backup aplikasi dimatikan agar sesi cookie tidak ikut backup.
- Cookie pihak ketiga dimatikan.

## Status build

JDK 17, Android SDK 35, dan Gradle dipasang lokal di
`~/workspace/tools` setelah persetujuan Angga. APK debug prototype
berhasil dibangun dan diverifikasi tanda tangannya. Karena daemon Gradle
di mesin ini terganggu proxy loopback, APK prototype pertama dibangun
langsung dengan aapt2/javac/d8/zipalign/apksigner dari Android SDK;
scaffold Gradle tetap tersedia untuk Android Studio/mesin normal.

Di mesin normal dengan JDK 17 + Android SDK 35 + Gradle:

```bash
cd android-prototype
gradle :app:assembleDebug
```

APK debug yang diharapkan:
`app/build/outputs/apk/debug/app-debug.apk`

Instal uji di handphone dengan USB debugging:

```bash
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

APK release prototype 0.2.0 (versionCode 2) sudah dibangun dan
ditandatangani keystore rilis lokal di folder rahasia workspace
(bukan di repo; password tidak dicatat di dokumen ini). Gradle membaca
keystore dari environment `PROSSINDO_KEYSTORE`,
`PROSSINDO_KEYSTORE_PASSWORD`, `PROSSINDO_KEY_ALIAS`,
`PROSSINDO_KEY_PASSWORD`. Kehilangan keystore/password berarti APK
update tidak dapat menimpa instalasi lama: backup folder rahasia itu
secara aman di luar mesin ini. versionCode wajib naik setiap rilis dan
checksum SHA-256 diterbitkan bersama file.

## Notifikasi

Web Push PWA tidak dijamin bekerja di WebView. Integrasi FCM sudah
disiapkan tetapi NONAKTIF sampai kredensial asli dipasang:
- Server: `POST /api/push/fcm/register|unregister` (token terikat
  admin+tenant dari sesi), tabel `fcm_tokens` (migrasi
  `20261223_fcm_tokens.sql`, RLS, publik ditolak), pengiriman FCM HTTP v1
  hanya bila env `FIREBASE_SERVICE_ACCOUNT_JSON` terisi.
- APK: sumber `app/src/fcm/java` + dependensi Firebase hanya ikut build
  bila `app/google-services.json` asli ada (file itu di-gitignore).
- Token didaftarkan native memakai cookie sesi admin; APK tidak mengirim
  tenant. Klik notifikasi membuka dashboard persetujuan/lead.
- Payload minim tanpa data sensitif; token UNREGISTERED dihapus server.
Yang masih dibutuhkan dari pemilik: proyek Firebase, google-services.json,
service account JSON untuk env server, lalu migrasi + deploy oleh induk.

## Update

Konten dashboard mengikuti web production sehingga perbaikan web langsung
terpakai tanpa APK baru. APK baru hanya untuk perubahan native, izin,
ikon, FCM, atau kebijakan Android. Server tetap sumber kebenaran lisensi;
APK lama tidak dapat memperpanjang langganan.
