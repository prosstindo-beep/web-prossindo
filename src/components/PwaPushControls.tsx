import React, { useEffect, useState } from 'react';
import { fetchPushConfigApi, subscribePushApi, testPushApi, unsubscribePushApi } from '../api';

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

function urlBase64ToUint8Array(value: string) {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
}

export const PwaPushControls: React.FC = () => {
  const [message, setMessage] = useState('');
  const onToast = (text: string) => setMessage(text);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(() => window.matchMedia('(display-mode: standalone)').matches);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => { setInstalled(true); setInstallPrompt(null); };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready
        .then((registration) => registration.pushManager.getSubscription())
        .then((subscription) => setSubscribed(Boolean(subscription)))
        .catch(() => undefined);
    }
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const install = async () => {
    if (!installPrompt) {
      onToast('Gunakan menu browser “Tambahkan ke layar utama” bila tombol instal belum muncul.');
      return;
    }
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === 'accepted') setInstalled(true);
    setInstallPrompt(null);
  };

  const enableNotifications = async () => {
    setBusy(true);
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        throw new Error('Perangkat/browser ini belum mendukung notifikasi web. Gunakan APK PROSS INDO Admin bila Android mendukung, atau buka dashboard berkala dan periksa antrean Persetujuan Member.');
      }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') throw new Error('Izin notifikasi belum diberikan.');
      const config = await fetchPushConfigApi();
      if (!config.configured || !config.publicKey) throw new Error('Notifikasi server belum dikonfigurasi.');
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(config.publicKey)
      });
      const result = await subscribePushApi(subscription.toJSON());
      if (!result.success) throw new Error(result.message || 'Gagal mengaktifkan notifikasi.');
      setSubscribed(true);
      onToast(result.message || 'Notifikasi aktif.');
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Gagal mengaktifkan notifikasi.');
    } finally {
      setBusy(false);
    }
  };

  const disableNotifications = async () => {
    setBusy(true);
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await unsubscribePushApi(subscription.endpoint);
        await subscription.unsubscribe();
      }
      setSubscribed(false);
      onToast('Notifikasi perangkat ini dimatikan.');
    } catch {
      onToast('Gagal mematikan notifikasi.');
    } finally {
      setBusy(false);
    }
  };

  const sendTest = async () => {
    setBusy(true);
    const result = await testPushApi();
    setBusy(false);
    onToast(result.message || (result.success ? 'Notifikasi uji dikirim.' : 'Notifikasi uji gagal.'));
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5">
      <h3 className="font-bold text-slate-900">Aplikasi & notifikasi</h3>
      <p className="mt-1 text-sm leading-relaxed text-slate-600">
        Android yang mendukung: gunakan APK PROSS INDO Admin dan izinkan notifikasi. Bila APK tidak bisa diinstal atau notifikasi tidak mendukung, website/PWA ini tetap berfungsi penuh untuk semua pekerjaan Admin Brand.
      </p>
      <p className="mt-2 text-sm leading-relaxed text-slate-600">
        Notifikasi membantu, tetapi tidak dijamin sampai di semua handphone. Antrean Persetujuan Member di dashboard selalu menjadi cadangan: buka dashboard berkala bila notifikasi tidak mendukung.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {!installed && (
          <button type="button" onClick={install} className="min-h-11 rounded-xl bg-blue-700 px-4 text-sm font-semibold text-white">
            Instal aplikasi
          </button>
        )}
        {subscribed ? (
          <>
            <button type="button" disabled={busy} onClick={sendTest} className="min-h-11 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 disabled:opacity-50">
              Kirim notifikasi uji
            </button>
            <button type="button" disabled={busy} onClick={disableNotifications} className="min-h-11 rounded-xl border border-red-200 px-4 text-sm font-semibold text-red-700 disabled:opacity-50">
              Matikan notifikasi
            </button>
          </>
        ) : (
          <button type="button" disabled={busy} onClick={enableNotifications} className="min-h-11 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white disabled:opacity-50">
            {busy ? 'Mengaktifkan...' : 'Aktifkan notifikasi'}
          </button>
        )}
      </div>
      {message && <p className="mt-3 text-sm text-slate-700" role="status">{message}</p>}
      {installed && <p className="mt-3 text-xs font-semibold text-emerald-700">Aplikasi sudah terinstal di perangkat ini.</p>}
    </div>
  );
};
