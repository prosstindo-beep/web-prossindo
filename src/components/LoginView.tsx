import React, { useEffect, useRef, useState } from 'react';
import { ShieldCheck, ArrowRight, Loader2, Users, Lock, AlertCircle, UserRound, KeyRound, Clock3 } from 'lucide-react';

interface LoginViewProps {
  onRequestMemberLogin: (username: string) => Promise<{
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
  const [requestToken, setRequestToken] = useState('');
  const [matchingCode, setMatchingCode] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const pollingRef = useRef(false);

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
          return;
        }
        if (result.status === 'rejected' || result.status === 'expired' || result.status === 'consumed') {
          setErrorMessage(result.message || 'Permintaan masuk sudah tidak berlaku. Minta persetujuan baru.');
          setStep('username');
          setRequestToken('');
          setMatchingCode('');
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
    const result = await onRequestMemberLogin(cleanUsername);
    if (result.success && result.requestToken && result.matchingCode) {
      setUsername(cleanUsername);
      setRequestToken(result.requestToken);
      setMatchingCode(result.matchingCode);
      setExpiresAt(result.expiresAt || new Date(Date.now() + 10 * 60 * 1000).toISOString());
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
    setErrorMessage(null);
    setInfoMessage(null);
  };

  const minutes = Math.floor(secondsLeft / 60);
  const seconds = String(secondsLeft % 60).padStart(2, '0');

  return (
    <main className="min-h-screen flex items-center justify-center p-4 sm:p-6 bg-gradient-to-br from-slate-100 via-slate-50 to-blue-50/40">
      <div className="max-w-md w-full my-auto">
        <div className="text-center mb-8">
          <h1 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
            PROSS INDO
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 font-medium mt-1">
            Portal Talent & Partner Terbaik
          </p>
        </div>

        <div className="bg-white rounded-3xl p-6 sm:p-8 shadow-xl shadow-slate-200/60 border border-slate-100 relative overflow-hidden">
          <div className="flex items-center justify-between gap-2 mb-6">
            <div>
              <h2 className="text-lg font-extrabold text-slate-900 tracking-tight">
                Portal Member
              </h2>
              <p className="text-xs text-slate-500">
                Masuk dengan username dan persetujuan SuperAdmin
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
                  Username Member
                </label>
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
                    className={`w-full pl-11 pr-4 py-3.5 rounded-2xl border ${
                      errorMessage ? 'border-red-300 focus:border-red-500 focus:ring-red-100' : 'border-slate-200 focus:border-blue-600 focus:ring-blue-100'
                    } focus:ring-3 outline-none text-sm font-medium transition-all`}
                  />
                </div>
                <p className="text-xs text-slate-500 mt-2 leading-relaxed">
                  Setelah username dikirim, SuperAdmin harus menyetujui permintaan masuk ini sebelum katalog terbuka.
                </p>
              </div>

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
                className="w-full py-3.5 px-6 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm shadow-lg shadow-blue-500/25 flex items-center justify-center gap-2 transition-all active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed"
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
                  Sampaikan kode pencocokan ini kepada SuperAdmin. Katalog akan terbuka otomatis setelah permintaan disetujui.
                </p>
              </div>

              <div className="rounded-3xl bg-slate-900 text-white px-6 py-5">
                <div className="text-[11px] font-bold uppercase tracking-widest text-slate-300">
                  Kode pencocokan
                </div>
                <div className="text-4xl font-black tracking-[0.25em] mt-2" aria-label={`Kode pencocokan ${matchingCode.split('').join(' ')}`}>
                  {matchingCode}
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
                Jangan tutup halaman ini sebelum disetujui. Bila kode di dashboard berbeda, jangan setujui permintaan tersebut.
              </p>

              <button
                type="button"
                onClick={handleCancelPending}
                className="text-xs font-bold text-slate-600 hover:text-slate-900"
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
              Khusus Pengelola Sistem
            </span>
          </div>

          <button
            id="btnOpenAdminLoginModal"
            type="button"
            onClick={onOpenAdminModal}
            className="w-full py-3 px-4 rounded-2xl bg-slate-900 hover:bg-slate-800 text-slate-200 hover:text-white font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-sm active:scale-[0.99]"
          >
            <ShieldCheck className="w-4 h-4 text-blue-400" />
            <span>Masuk sebagai Admin / SuperAdmin</span>
          </button>
        </div>

        <div className="mt-6 flex items-center justify-center gap-2 text-slate-400 text-xs font-medium">
          <Lock className="w-3.5 h-3.5 text-slate-400" />
          <span>Koneksi Aman & Terenkripsi</span>
        </div>
      </div>
    </main>
  );
};
