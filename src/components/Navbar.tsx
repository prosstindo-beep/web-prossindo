import React from 'react';
import { CurrentUser } from '../types';
import { Shield, LogOut, LayoutGrid } from 'lucide-react';

interface NavbarProps {
  currentUser: CurrentUser | null;
  currentView: 'loading' | 'login' | 'catalog' | 'detail' | 'admin' | 'password-change';
  onChangeView: (view: 'catalog' | 'admin') => void;
  onLogout: () => void;
  tenantName?: string;
}

export const Navbar: React.FC<NavbarProps> = ({
  currentUser,
  currentView,
  onChangeView,
  onLogout,
  tenantName = 'PROSS INDO'
}) => {
  if (currentView === 'login' || currentView === 'loading') return null;

  const isAdmin = currentUser?.role === 'admin' || currentUser?.role === 'super_admin';
  const mustChangePassword = currentUser?.must_change_password === true;
  const roleLabel = currentUser?.role === 'super_admin'
    ? 'SuperAdmin Owner'
    : currentUser?.role === 'admin'
      ? 'Admin'
      : 'Member';
  const displayName = currentUser?.name || currentUser?.username || '';

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200 bg-white">
      <div className="mx-auto flex min-h-16 max-w-7xl items-center gap-2 px-3 py-2 sm:gap-4 sm:px-6 lg:px-8">
        <button
          type="button"
          onClick={() => { if (!mustChangePassword) onChangeView('catalog'); }}
          disabled={mustChangePassword}
          className="min-h-11 shrink-0 rounded-lg px-1 text-left disabled:cursor-default"
          aria-label={mustChangePassword ? tenantName : `${tenantName}, buka katalog`}
        >
          <span className="block text-base font-bold tracking-tight text-slate-900 sm:text-lg">
            {tenantName}
          </span>
          <span className="hidden text-xs text-slate-500 sm:block">
            Katalog talent privat
          </span>
        </button>

        <div className="ml-auto flex min-w-0 items-center gap-1.5 sm:gap-3">
          {currentUser && (
            <div className="min-w-0 text-right" title={`${displayName} — ${roleLabel}`}>
              <span className="block max-w-[92px] truncate text-xs font-semibold text-slate-800 min-[430px]:max-w-[150px] sm:max-w-[220px]">
                {displayName}
              </span>
              <span className="block text-[11px] font-semibold text-blue-700">
                {roleLabel}
              </span>
            </div>
          )}

          {isAdmin && !mustChangePassword && currentView !== 'admin' && (
            <button
              type="button"
              onClick={() => onChangeView('admin')}
              className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-2.5 text-xs font-semibold text-white hover:bg-slate-800 sm:px-3.5"
              title="Dashboard"
              aria-label="Buka dashboard"
            >
              <Shield className="h-4 w-4 shrink-0" />
              <span className="hidden sm:inline">Dashboard</span>
            </button>
          )}

          {isAdmin && !mustChangePassword && currentView === 'admin' && (
            <button
              type="button"
              onClick={() => onChangeView('catalog')}
              className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 sm:px-3.5"
              title="Katalog"
              aria-label="Buka katalog talent"
            >
              <LayoutGrid className="h-4 w-4 shrink-0" />
              <span className="hidden sm:inline">Katalog</span>
            </button>
          )}

          <button
            type="button"
            onClick={onLogout}
            className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-slate-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700 sm:px-3.5"
            title="Keluar"
            aria-label="Keluar"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            <span className="hidden sm:inline">Keluar</span>
          </button>
        </div>
      </div>
    </header>
  );
};
