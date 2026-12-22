import React, { useEffect, useRef, useState } from 'react';
import { ShieldCheck, ArrowRight, Loader2, Users, Lock, AlertCircle, UserRound, KeyRound, Clock3 } from 'lucide-react';

interface LoginViewProps {
  onRequestMemberLogin: (username: string, tenantId: string) => Promise<{
    success: boolean;
    requestToken?: string;
    matchingCode?: string;
    expiresAt?: string;
    message: string;
  }>;
  onPollMemberLogin: (requestToken: string) => Promise<{
    success: boolean;
    status: 'pending' | 'approved' | 'rejected' | 'expired' | 'consumed';
    message?: string;
  }>;
  onOpenAdminModal: () => void;
  loading: boolean;
}

export const LoginView: React.FC<LoginViewProps> = ({
  onRequestMemberLogin,
  onPollMemberLogin,
  onOpenAdminModal,
  loading
}) => {
  const [step, setStep] = useState<'username' | 'pending'>('username');
  const [username, setUsername] = useState('');
  const [tenantId, setTenantId] = useState('pross-indo');
  const [requestToken, setRequestToken] = useState('');
  const [matchingCode, setMatchingCode] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const pollingRef = useRef(false);
  const [recoveredPending, setRecoveredPending] = useState<{
    username: string;
    matchingCode: string;
    expiresAt: string;
  } | null>(null);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('prossindo_pending_login');
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved?.username && saved?.matchingCode && new Date(saved.expiresAt).getTime() > Date.now()) {
        setRecoveredPending(saved);
        setUsername(saved.username);
      } else {
        sessionStorage.removeItem('prossindo_pending_login');
      }
    } catch {
      sessionStorage.removeItem('prossindo_pending_login');
    }
  }, []);

  useEffect(() => {
    if (step !== 'pending' || !expiresAt) return;

    const updateCountdown = () => {
      const remaining = Math.max(
        0,
        Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 1000)
      );
      setSecondsLeft(remaining);
      if (remaining <= 0) {
        setErrorMessage('Permintaan masuk sudah kedaluwarsa. Minta persetujuan baru.');
        setStep('username');
        setRequestToken('');
        setMatchingCode('');
        sessionStorage.removeItem('prossindo_pending_login');
      }
    };

    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timer);
  }, [step, expiresAt]);

  useEffect(() => {
    if (step !== 'pending' || !requestToken) return;

    let cancelled = false;

    const poll = async () => {
      if (pollingRef.current) return;
      pollingRef.current = true;
      try {
        const result = await onPollMemberLogin(requestToken);
        if (cancelled) return;

        if (result.status === 'approved') {
          sessionStorage.removeItem('prossindo_pending_login');
          return;
        }
        if (result.status === 'rejected' || result.status === 'expired' || result.status === 'consumed') {
          setErrorMessage(result.message || 'Permintaan masuk sudah tidak berlaku. Minta persetujuan baru.');
          setStep('username');
          setRequestToken('');
          setMatchingCode('');
          sessionStorage.removeItem('prossindo_pending_login');
          return;
        }
        if (result.message) {
          setInfoMessage(result.message);
        }
      } finally {
        pollingRef.current = false;
      }
    };

    poll();
    const timer = window.setInterval(poll, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [step, requestToken, onPollMemberLogin]);

  const handleUsernameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUsername = username.trim().toLowerCase();
    if (!cleanUsername) {
      setErrorMessage('Isi username member terlebih dahulu.');
      return;
    }

    setErrorMessage(null);
    setInfoMessage(null);
    const result = await onRequestMemberLogin(cleanUsername, tenantId.trim().toLowerCase() || 'pross-indo');
    if (result.success && result.requestToken && result.matchingCode) {
      setUsername(cleanUsername);
      setRequestToken(result.requestToken);
      setMatchingCode(result.matchingCode);
      const nextExpiresAt = result.expiresAt || new Date(Date.now() + 10 * 60 * 1000).toISOString();
      setExpiresAt(nextExpiresAt);
      setRecoveredPending(null);
      sessionStorage.setItem('prossindo_pending_login', JSON.stringify({
        username: cleanUsername,
        matchingCode: result.matchingCode,
        expiresAt: nextExpiresAt
      }));
      setInfoMessage(result.message);
      setStep('pending');
    } else {
      setErrorMessage(result.message);
    }
  };

  const handleCancelPending = () => {
    setStep('username');
    setRequestToken('');
    setMatchingCode('');
    setExpiresAt('');
    sessionStorage.removeItem('prossindo_pending_login');
    setErrorMessage(null);
    setInfoMessage(null);
  };

  const minutes = Math.floor(secondsLeft / 60);
  const seconds = String(secondsLeft % 60).padStart(2, '0');

  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-100 p-4 sm:p-6">
      <div className="max-w-md w-full my-auto">
        <div className="text-center mb-8">
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight">
            PROSS INDO
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 font-medium mt-1">
            Katalog talent privat untuk member
          </p>
        </div>

        <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8">
          <div className="flex items-center justify-between gap-2 mb-6">
            <div>
              <h2 className="text-lg font-extrabold text-slate-900 tracking-tight">
                Masuk sebagai member
              </h2>
              <p className="text-xs text-slate-500">
                Masukkan username, lalu tunggu persetujuan admin tenant.
              </p>
            </div>
            <span className="p-2 rounded-xl bg-blue-50 text-blue-600">
              <Users className="w-5 h-5" />
            </span>
          </div>

          {step === 'username' ? (
            <form onSubmit={handleUsernameSubmit} className="space-y-4">
              <div>
                <label htmlFor="memberUsernameInput" className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                  Username
                </label>
                <div>
                    <label htmlFor="member-tenant" className="mb-1.5 block text-sm font-semibold text-slate-700">Kode tenant</label>
                    <input id="member-tenant" value={tenantId} onChange={(e) => setTenantId(e.target.value.toLowerCase())} placeholder="pross-indo" autoCapitalize="none" autoCorrect="off" className="min-h-11 w-full rounded-xl border border-slate-200 px-4 text-sm outline-none focus:border-blue-600" />
                  </div>
                  <div className="relative">
                  <UserRound className="w-4 h-4 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="memberUsernameInput"
                    type="text"
                    required
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      if (errorMessage) setErrorMessage(null);
                    }}
                    placeholder="username-member"
                    aria-describedby={errorMessage ? 'memberLoginErrorAlert' : undefined}
                    className={`w-full pl-11 pr-4 py-3.5 rounded-xl border ${
                      errorMessage ? 'border-red-300 focus:border-red-500 focus:ring-red-100' : 'border-slate-200 focus:border-blue-600 focus:ring-blue-100'
                    } focus:ring-3 outline-none text-sm font-medium transition-all`}
                  />
                </div>
                <p className="text-xs text-slate-500 mt-2 leading-relaxed">
                  Katalog terbuka setelah SuperAdmin menyetujui permintaan ini.
                </p>
              </div>

              {recoveredPending && (
                <div role="status" className="rounded-2xl border border-amber-200 bg-amber-50 p-3.5 text-xs leading-relaxed text-amber-900">
                  Halaman sempat dimuat ulang saat permintaan <strong>@{recoveredPending.username}</strong> dengan kode <strong>{recoveredPending.matchingCode.slice(0, 3)} {recoveredPending.matchingCode.slice(3)}</strong> menunggu. Demi keamanan, token permintaan tidak disimpan, jadi persetujuan lama tidak dapat membuka katalog di halaman ini. Tekan tombol di bawah untuk membuat permintaan dan kode baru, lalu sebutkan kode baru kepada SuperAdmin.
                </div>
              )}

              {errorMessage && (
                <div id="memberLoginErrorAlert" role="alert" className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <div className="flex-1 leading-relaxed">{errorMessage}</div>
                </div>
              )}

              <button
                id="btnMemberRequestLogin"
                type="submit"
                disabled={loading || !username.trim()}
                className="w-full min-h-12 rounded-xl bg-blue-600 px-6 py-3.5 text-sm font-semibold text-white hover:bg-blue-700 flex items-center justify-center gap-2 transition-all active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Mengirim permintaan...</span>
                  </>
                ) : (
                  <>
                    <span>Minta persetujuan masuk</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </form>
          ) : (
            <div className="space-y-4 text-center">
              <span className="inline-flex p-3 rounded-2xl bg-blue-50 text-blue-600">
                <KeyRound className="w-6 h-6" />
              </span>
              <div>
                <h3 className="text-base font-extrabold text-slate-900">Menunggu persetujuan SuperAdmin</h3>
                <p className="text-xs text-slate-500 leading-relaxed mt-1">
                  Sebutkan kode ini kepada SuperAdmin. Katalog terbuka otomatis setelah disetujui.
                </p>
              </div>

              <div className="rounded-2xl bg-slate-900 text-white px-6 py-5">
                <div className="text-[11px] font-bold uppercase tracking-widest text-slate-300">
                  Kode pencocokan
                </div>
                <div className="text-4xl font-bold tracking-[0.25em] mt-2" aria-label={`Kode pencocokan ${matchingCode.split('').join(' ')}`}>
                  {matchingCode.slice(0, 3)} {matchingCode.slice(3)}
                </div>
                <div className="text-xs text-slate-300 mt-2">
                  Username: <span className="font-bold text-white">{username}</span>
                </div>
              </div>

              <div role="status" aria-live="polite" className="p-3.5 rounded-2xl bg-blue-50 border border-blue-200 text-blue-700 text-xs font-semibold leading-relaxed flex items-center justify-center gap-2">
                <Clock3 className="w-4 h-4 shrink-0" />
                <span>
                  {infoMessage || 'Menunggu persetujuan SuperAdmin.'} Berlaku {minutes}:{seconds} lagi.
                </span>
              </div>

              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-2xl p-3 leading-relaxed">
                Jangan tutup atau muat ulang halaman ini sebelum disetujui. Bila terlanjur, buat permintaan baru agar kode dan sesi tetap terhubung.
              </p>

              <button
                type="button"
                onClick={handleCancelPending}
                className="min-h-11 px-3 text-sm font-semibold text-slate-600 hover:text-slate-900"
              >
                Batalkan dan ganti username
              </button>
            </div>
          )}

          <div className="relative my-6 text-center">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-slate-100"></div>
            </div>
            <span className="relative bg-white px-3 text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
              Pengelola
            </span>
          </div>

          <button
            id="btnOpenAdminLoginModal"
            type="button"
            onClick={onOpenAdminModal}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-100 hover:text-slate-900"
          >
            <ShieldCheck className="w-4 h-4 text-blue-400" />
            <span>Masuk sebagai admin</span>
          </button>
        </div>

        <div className="mt-6 flex items-center justify-center gap-2 text-slate-400 text-xs font-medium">
          <Lock className="w-3.5 h-3.5 text-slate-400" />
          <span>Belum punya username? Hubungi admin PROSS INDO.</span>
        </div>
      </div>
    </main>
  );
};
