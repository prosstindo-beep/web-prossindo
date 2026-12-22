import { AdminAccount, AdminRole, AdminSession, AuditLogEntry, Member, MemberLoginRequest } from './types';

export function getApiBaseUrl(): string {
  if (typeof window !== 'undefined') {
    const envBase = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');

    // Cegah pengiriman request langsung ke domain Supabase jika VITE_API_BASE_URL salah dikonfigurasi
    if (!envBase || envBase.includes('supabase.co') || envBase.includes('your-project')) {
      return '';
    }

    // Jika diakses dari HTTPS (misal preview Cloud Run ais-dev-... / ais-pre-...),
    // memanggil http:// akan diblokir keras oleh browser dengan error "Failed to fetch" (Mixed Content)
    if (window.location.protocol === 'https:' && envBase.startsWith('http://')) {
      return '';
    }

    // Jika envBase mengarah ke localhost/127.0.0.1 tetapi halaman dibuka dari host remote
    if (
      (envBase.includes('localhost') || envBase.includes('127.0.0.1')) &&
      window.location.hostname !== 'localhost' &&
      window.location.hostname !== '127.0.0.1'
    ) {
      return '';
    }

    // Jika origin sama, gunakan path relatif '' agar request otomatis diarahkan ke server yang sama
    if (envBase === window.location.origin) {
      return '';
    }

    return envBase;
  }
  return '';
}

export function getApiBase(): string {
  return getApiBaseUrl();
}

const API_BASE = getApiBaseUrl();

// ==========================================
// TOKEN & AUTH HEADERS HELPER
// ==========================================

export function clearAdminSession(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  localStorage.removeItem('supabase_admin_session');
  localStorage.removeItem('admin_token');
  localStorage.removeItem('token');
  localStorage.removeItem('access_token');
  localStorage.removeItem('auth_token');
}

export function clearMemberSession(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  localStorage.removeItem('prossindo_member_session');
}

export function getAuthHeaders(): Record<string, string> {
  return {};
}
export async function logoutApi(): Promise<void> {
  try { await fetch(`${API_BASE}/api/auth/logout`, {method:'POST', credentials:'include'}); } catch {}
  clearAdminSession(); clearMemberSession();
}

// ==========================================
// TOKEN VERIFICATION API (SESSION RESTORE)
// ==========================================

export async function verifyAuthApi(): Promise<{
  authenticated: boolean;
  role?: string;
  user?: any;
  license?: any;
  message?: string;
}> {
  try {
    const res = await fetch(`${API_BASE}/api/auth/verify`, {
      method: 'POST',
        credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({})
    });

    const data = await res.json().catch(() => ({}));
    if (res.ok && data.authenticated === true) {
      return {
        authenticated: true,
        role: typeof data.role === 'string' ? data.role : undefined,
        user: data.user,
        license: data.license
      };
    }

    return {
      authenticated: false,
      message: data.message || 'Sesi otentikasi tidak valid atau telah kedaluwarsa.'
    };
  } catch (err: any) {
    return {
      authenticated: false,
      message: err.message || 'Gagal menghubungi server untuk verifikasi otentikasi.'
    };
  }
}

// ==========================================
// BACKEND DATABASE PROXY (/api/db/:table)
// ==========================================

export interface DbSelectOptions {
  select?: string;
  order?: string;
  ascending?: boolean;
  limit?: number;
  single?: boolean;
  maybeSingle?: boolean;
  filterField?: string;
  filterValue?: any;
  ilike?: boolean;
}

export const dbProxy = {
  async select<T = any>(
    table: string,
    options: DbSelectOptions = {}
  ): Promise<{ data: T[] | T | null; error: { message: string; status?: number } | null }> {
    try {
      const params = new URLSearchParams();
      if (options.select) params.append('select', options.select);
      if (options.order) params.append('order', options.order);
      if (options.ascending !== undefined) params.append('ascending', String(options.ascending));
      if (options.limit !== undefined) params.append('limit', String(options.limit));
      if (options.single) params.append('single', 'true');
      if (options.maybeSingle) params.append('maybeSingle', 'true');
      if (options.filterField && options.filterValue !== undefined) {
        params.append('filterField', options.filterField);
        params.append('filterValue', String(options.filterValue));
      }
      if (options.ilike) params.append('ilike', 'true');

      const queryString = params.toString();
      const url = `${API_BASE}/api/db/${encodeURIComponent(table)}${queryString ? `?${queryString}` : ''}`;

      const res = await fetch(url, {
        method: 'GET',
      credentials: 'include',
        headers: {
          'Accept': 'application/json',
          ...getAuthHeaders()
        }
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok && !json.data && json.error) {
        return { data: null, error: { ...json.error, status: res.status } };
      }
      return {
        data: json.data !== undefined ? json.data : null,
        error: json.error ? { ...json.error, status: res.status } : null
      };
    } catch (err: any) {
      console.error(`[dbProxy.select] Error query ke tabel ${table}:`, err);
      return { data: null, error: { message: err.message || 'Network error' } };
    }
  },

  async insert<T = any>(
    table: string,
    records: any | any[]
  ): Promise<{ data: T | T[] | null; error: { message: string; status?: number } | null }> {
    try {
      const url = `${API_BASE}/api/db/${encodeURIComponent(table)}`;
      const res = await fetch(url, {
        method: 'POST',
      credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          ...getAuthHeaders()
        },
        body: JSON.stringify({ data: records })
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok && json.error) {
        return { data: null, error: { ...json.error, status: res.status } };
      }
      return {
        data: json.data !== undefined ? json.data : null,
        error: json.error ? { ...json.error, status: res.status } : null
      };
    } catch (err: any) {
      console.error(`[dbProxy.insert] Error insert ke tabel ${table}:`, err);
      return { data: null, error: { message: err.message || 'Network error' } };
    }
  },

  async update<T = any>(
    table: string,
    data: any,
    match: Record<string, any>,
    options: { ilike?: boolean; upsert?: boolean } = {}
  ): Promise<{ data: T | T[] | null; error: { message: string; status?: number } | null }> {
    try {
      const url = `${API_BASE}/api/db/${encodeURIComponent(table)}`;
      const res = await fetch(url, {
        method: 'PUT',
      credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          ...getAuthHeaders()
        },
        body: JSON.stringify({
          data,
          match,
          ilike: options.ilike === true,
          upsert: options.upsert === true
        })
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok && json.error) {
        return { data: null, error: { ...json.error, status: res.status } };
      }
      return {
        data: json.data !== undefined ? json.data : null,
        error: json.error ? { ...json.error, status: res.status } : null
      };
    } catch (err: any) {
      console.error(`[dbProxy.update] Error update ke tabel ${table}:`, err);
      return { data: null, error: { message: err.message || 'Network error' } };
    }
  },

  async delete(
    table: string,
    match: Record<string, any>
  ): Promise<{ success: boolean; error: { message: string; status?: number } | null }> {
    try {
      let url = `${API_BASE}/api/db/${encodeURIComponent(table)}`;
      if (match.id !== undefined) {
        url += `?id=${encodeURIComponent(match.id)}`;
      }
      if (match.username !== undefined) {
        url += `${url.includes('?') ? '&' : '?'}username=${encodeURIComponent(match.username)}`;
      }

      const res = await fetch(url, {
        method: 'DELETE',
      credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          ...getAuthHeaders()
        },
        body: JSON.stringify({ match })
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok && json.error) {
        return { success: false, error: { ...json.error, status: res.status } };
      }
      return {
        success: json.success !== false,
        error: json.error ? { ...json.error, status: res.status } : null
      };
    } catch (err: any) {
      console.error(`[dbProxy.delete] Error delete di tabel ${table}:`, err);
      return { success: false, error: { message: err.message || 'Network error' } };
    }
  }
};

// ==========================================
// WHATSAPP CONFIG API (/api/config/wa)
// ==========================================

export async function getWaConfig(): Promise<string> {
  try {
    const res = await fetch(`${API_BASE}/api/config/wa`, {
      method: 'GET',
        credentials: 'include',
      headers: {
        'Accept': 'application/json',
        ...getAuthHeaders()
      }
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.wa_number) {
        return String(data.wa_number).trim();
      }
    }
  } catch (err) {
    console.error('[CONFIG WA] Gagal memuat nomor WhatsApp dari backend:', err);
  }
  return '';
}

export async function testWaConnectionApi(): Promise<{ success: boolean; wa_number: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/config/wa`, {
      method: 'GET',
        credentials: 'include',
      headers: {
        'Accept': 'application/json',
        ...getAuthHeaders()
      }
    });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      return { success: true, wa_number: data.wa_number || '' };
    }
  } catch (err) {
    console.error('[CONFIG WA] Gagal tes koneksi WhatsApp:', err);
  }
  return { success: false, wa_number: '' };
}

export async function saveWaConfig(waNumber: string): Promise<boolean> {
  const clean = String(waNumber).replace(/[^0-9]/g, '');
  if (clean.length < 8) return false;

  try {
    const res = await fetch(`${API_BASE}/api/config/wa`, {
      method: 'POST',
        credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({ wa_number: clean })
    });

    const data = await res.json().catch(() => ({}));
    return res.ok && data.success === true;
  } catch (err) {
    console.error('[CONFIG WA] Gagal menyimpan nomor WhatsApp ke backend:', err);
    return false;
  }
}

// ==========================================
// UPLOAD GAMBAR FREELANCER (/api/upload/freelancer-image)
// ==========================================

export async function uploadFreelancerImagesToStorage(
  images: Array<{ image: string; name?: string }>
): Promise<{ success: boolean; urls: string[]; message?: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/upload/freelancer-image`, {
      method: 'POST',
        credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({ images })
    });

    const data = await res.json().catch(() => ({}));
    if (res.ok && data.success) {
      return {
        success: true,
        urls: data.urls || (data.url ? [data.url] : []),
        message: data.message
      };
    }

    return {
      success: false,
      urls: [],
      message: data.message || 'Gagal mengunggah gambar ke server.'
    };
  } catch (err: any) {
    console.error('[UPLOAD] Error upload freelancer images:', err);
    return {
      success: false,
      urls: [],
      message: err.message || 'Terjadi kesalahan jaringan saat mengunggah gambar.'
    };
  }
}

// ==========================================
// ADMIN AUTH & MANAGEMENT API (/api/admin/*)
// ==========================================

function storeAdminSessionFromResponse(data: any): AdminSession | null {
  const userPayload = data?.admin || data?.user || {};
  const token = 'cookie';
  const role = userPayload.role as AdminRole;

  if (
    !data?.success ||
    !token ||
    typeof token !== 'string' ||
    !['super_admin', 'admin'].includes(role) ||
    !userPayload.username
  ) {
    return null;
  }

  const session: AdminSession = {
    access_token: token,
    token,
    user: {
      id: userPayload.id,
      email: userPayload.email || '',
      username: userPayload.username,
      name: userPayload.name || userPayload.username,
      role,
      tenant_id: userPayload.tenant_id,
      is_owner: Boolean(userPayload.is_owner),
      must_change_password: userPayload.must_change_password === true,
      is_active: userPayload.is_active
    }
  };

  clearMemberSession(); clearAdminSession();
  return session;
}

export async function loginAdminApi(
  username: string,
  password: string,
): Promise<{
  success: boolean;
  session?: AdminSession;
  message?: string;
}> {
  try {
    const res = await fetch(`${API_BASE}/api/admin/login`, {
      method: 'POST',
        credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify({ username: username.trim().toLowerCase(), password })
    });

    const data = await res.json().catch(() => ({}));
    const session = res.ok ? storeAdminSessionFromResponse(data) : null;
    if (session) {
      return { success: true, session };
    }

    return {
      success: false,
      message: data.message || 'Username atau password tidak cocok.'
    };
  } catch (err: any) {
    console.error('[ADMIN LOGIN] Error login admin API:', err);
    return {
      success: false,
      message: 'Gagal menghubungi server untuk autentikasi admin.'
    };
  }
}

export async function changeAdminCredentialsApi(data: {
  currentPassword: string;
  newUsername?: string;
  newPassword?: string;
}): Promise<{
  success: boolean;
  session?: AdminSession;
  message?: string;
}> {
  try {
    const res = await fetch(`${API_BASE}/api/admin/me/credentials`, {
      method: 'POST',
        credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({
        current_password: data.currentPassword,
        new_username: data.newUsername?.trim().toLowerCase() || undefined,
        new_password: data.newPassword || undefined
      })
    });
    const resData = await res.json().catch(() => ({}));
    const session = res.ok ? storeAdminSessionFromResponse(resData) : null;
    if (session) {
      return { success: true, session, message: resData.message };
    }
    return {
      success: false,
      message: resData.message || 'Gagal mengubah kredensial admin.'
    };
  } catch (err: any) {
    console.error('[ADMIN CREDENTIALS] Error mengubah kredensial:', err);
    return { success: false, message: 'Terjadi kesalahan jaringan saat mengubah kredensial.' };
  }
}

export async function fetchAdminsApi(): Promise<AdminAccount[]> {
  try {
    const res = await fetch(`${API_BASE}/api/admin/list`, {
      method: 'GET',
        credentials: 'include',
      headers: {
        'Accept': 'application/json',
        ...getAuthHeaders()
      }
    });

    const data = await res.json().catch(() => ({}));
    if (res.ok && data.success && Array.isArray(data.admins)) {
      return data.admins;
    }
    return [];
  } catch (err) {
    console.error('[ADMIN LIST] Error memuat daftar admin dari server:', err);
    return [];
  }
}

export async function fetchAuditLogApi(): Promise<{
  entries: AuditLogEntry[];
  error?: string;
}> {
  try {
    const res = await fetch(`${API_BASE}/api/admin/audit-log`, {
      method: 'GET',
      credentials: 'include',
      headers: { 'Accept': 'application/json', ...getAuthHeaders() }
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.success && Array.isArray(data.entries)) {
      return { entries: data.entries };
    }
    return { entries: [], error: data.message || 'Riwayat tindakan gagal dimuat.' };
  } catch {
    return { entries: [], error: 'Riwayat tindakan gagal dimuat. Periksa koneksi lalu coba lagi.' };
  }
}

export async function createAdminApi(data: {
  email?: string;
  password: string;
  name: string;
  username: string;
  tenant_id?: string;
}): Promise<{
  success: boolean;
  message?: string;
}> {
  try {
    const res = await fetch(`${API_BASE}/api/admin/create-admin`, {
      method: 'POST',
        credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({
        username: data.username.trim().toLowerCase(),
        name: data.name.trim(),
        password: data.password,
        email: data.email?.trim().toLowerCase() || undefined,
        tenant_id: data.tenant_id || 'pross-indo'
      })
    });

    const resData = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && resData.success),
      message: resData.message || (res.ok ? 'Admin baru berhasil dibuat.' : 'Gagal membuat admin baru.')
    };
  } catch (err: any) {
    console.error('[CREATE ADMIN] Error membuat admin:', err);
    return { success: false, message: 'Terjadi kesalahan jaringan saat membuat admin.' };
  }
}

export async function setAdminStatusApi(
  id: string | number,
  isActive: boolean
): Promise<{ success: boolean; message?: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/admin/${encodeURIComponent(id)}/status`, {
      method: 'POST',
        credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({ is_active: isActive })
    });
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data.success),
      message: data.message || 'Gagal mengubah status admin.'
    };
  } catch (err) {
    console.error('[ADMIN STATUS] Error mengubah status admin:', err);
    return { success: false, message: 'Terjadi kesalahan jaringan saat mengubah status admin.' };
  }
}

export async function deleteAdminApi(id: string | number): Promise<{
  success: boolean;
  message?: string;
}> {
  try {
    const res = await fetch(`${API_BASE}/api/admin/${encodeURIComponent(id)}`, {
      method: 'DELETE',
        credentials: 'include',
      headers: {
        'Accept': 'application/json',
        ...getAuthHeaders()
      }
    });

    const resData = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && resData.success),
      message: resData.message || 'Gagal menghapus admin.'
    };
  } catch (err: any) {
    console.error('[DELETE ADMIN] Error menghapus admin:', err);
    return { success: false, message: 'Terjadi kesalahan jaringan saat menghapus admin.' };
  }
}

// ==========================================
// MEMBER USERNAME + SUPERADMIN APPROVAL API
// ==========================================

export type MemberIdentity = Member & {
  role: 'member';
  is_active?: boolean;
};

export interface MemberSession {
  access_token: string;
  token: string;
  expires_at?: string;
  user: MemberIdentity;
}

export interface MemberLoginPollResult {
  success: boolean;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'consumed';
  member?: MemberIdentity;
  session?: MemberSession;
  token?: string;
  expiresAt?: string;
  message?: string;
}

function getOrCreateDeviceId(): string {
  const key = 'prossindo_device_id';
  let deviceId = localStorage.getItem(key) || '';
  if (deviceId.length < 16) {
    deviceId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(key, deviceId);
  }
  return deviceId;
}

export async function requestMemberLoginApi(username: string): Promise<{
  success: boolean;
  status?: string;
  requestToken?: string;
  matchingCode?: string;
  expiresAt?: string;
  message: string;
}> {
  const cleanUsername = username.trim().toLowerCase();
  if (!cleanUsername) {
    return { success: false, message: 'Isi username member terlebih dahulu.' };
  }

  try {
    const res = await fetch(`${API_BASE}/api/member/login-request`, {
      method: 'POST',
        credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify({
        username: cleanUsername,
        device_id: getOrCreateDeviceId()
      })
    });
    const data = await res.json().catch(() => ({}));

    if (res.ok && data.success && data.request_token && data.matching_code) {
      return {
        success: true,
        status: data.status,
        requestToken: data.request_token,
        matchingCode: data.matching_code,
        expiresAt: data.expires_at,
        message: data.message || 'Permintaan masuk diterima. Tunggu persetujuan SuperAdmin.'
      };
    }

    return {
      success: false,
      message: data.message || 'Permintaan masuk belum dapat dibuat. Coba lagi sebentar lagi.'
    };
  } catch (err) {
    console.error('[MEMBER LOGIN] Error membuat permintaan masuk:', err);
    return {
      success: false,
      message: 'Koneksi bermasalah. Permintaan masuk belum tentu terkirim. Periksa internet lalu coba lagi.'
    };
  }
}

function storeMemberSessionFromResponse(data: any): MemberLoginPollResult | null {
  const memberPayload = data?.member || data?.user || {};
  const token = 'cookie';
  const expiresAt = data?.session?.expires_at || data?.expires_at;

  if (
    !data?.success ||
    data.status !== 'approved' ||
    memberPayload.role !== 'member' ||
    !memberPayload.username ||
    typeof token !== 'string' ||
    !token.trim()
  ) {
    return null;
  }

  const member: MemberIdentity = {
    id: memberPayload.id,
    username: memberPayload.username,
    name: memberPayload.name || memberPayload.username,
    email: memberPayload.email || null,
    is_active: memberPayload.is_active,
    created_at: memberPayload.created_at,
    role: 'member'
  };
  const session: MemberSession = {
    access_token: token,
    token,
    expires_at: expiresAt,
    user: member
  };

  clearAdminSession(); clearMemberSession();

  return {
    success: true,
    status: 'approved',
    member,
    session,
    token,
    expiresAt,
    message: data.message
  };
}

export async function pollMemberLoginApi(requestToken: string): Promise<MemberLoginPollResult> {
  try {
    const res = await fetch(`${API_BASE}/api/member/login-request/status`, {
      method: 'POST',
        credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify({ request_token: requestToken, device_id: getOrCreateDeviceId() })
    });
    const data = await res.json().catch(() => ({}));
    const stored = res.ok ? storeMemberSessionFromResponse(data) : null;
    if (stored) return stored;

    const status = ['pending', 'rejected', 'expired', 'consumed'].includes(data.status)
      ? data.status
      : 'pending';
    return {
      success: Boolean(res.ok && data.success),
      status,
      message: data.message || 'Menunggu persetujuan SuperAdmin.'
    };
  } catch (err) {
    console.error('[MEMBER LOGIN] Error memeriksa status persetujuan:', err);
    return {
      success: false,
      status: 'pending',
      message: 'Koneksi bermasalah. Status persetujuan belum dapat diperiksa.'
    };
  }
}

export async function fetchMemberLoginRequestsApi(): Promise<MemberLoginRequest[]> {
  try {
    const res = await fetch(`${API_BASE}/api/admin/member-login-requests`, {
      method: 'GET',
        credentials: 'include',
      headers: {
        'Accept': 'application/json',
        ...getAuthHeaders()
      }
    });
    const data = await res.json().catch(() => ({}));
    return res.ok && data.success && Array.isArray(data.requests) ? data.requests : [];
  } catch (err) {
    console.error('[MEMBER LOGIN] Error memuat antrean persetujuan:', err);
    return [];
  }
}

export async function decideMemberLoginRequestApi(
  id: string,
  decision: 'approve' | 'reject'
): Promise<{ success: boolean; message?: string }> {
  try {
    const res = await fetch(
      `${API_BASE}/api/admin/member-login-requests/${encodeURIComponent(id)}/${decision}`,
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Accept': 'application/json',
          ...getAuthHeaders()
        }
      }
    );
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data.success),
      message: data.message || 'Gagal memutuskan permintaan masuk.'
    };
  } catch (err) {
    console.error('[MEMBER LOGIN] Error memutuskan permintaan:', err);
    return { success: false, message: 'Terjadi kesalahan jaringan saat memutuskan permintaan.' };
  }
}

export async function revokeMemberSessionsApi(
  id: string | number
): Promise<{ success: boolean; message?: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/admin/members/${encodeURIComponent(id)}/revoke-sessions`, {
      method: 'POST',
        credentials: 'include',
      headers: {
        'Accept': 'application/json',
        ...getAuthHeaders()
      }
    });
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data.success),
      message: data.message || 'Gagal mencabut sesi member.'
    };
  } catch (err) {
    console.error('[MEMBER LOGIN] Error mencabut sesi member:', err);
    return { success: false, message: 'Terjadi kesalahan jaringan saat mencabut sesi member.' };
  }
}

export async function setMemberStatusApi(
  id: string | number,
  isActive: boolean
): Promise<{ success: boolean; message?: string; member?: Member }> {
  try {
    const res = await fetch(`${API_BASE}/api/admin/members/${encodeURIComponent(id)}/status`, {
      method: 'POST',
        credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({ is_active: isActive })
    });
    const data = await res.json().catch(() => ({}));
    return {
      success: Boolean(res.ok && data.success),
      message: data.message || 'Gagal mengubah status member.',
      member: data.member
    };
  } catch (err) {
    console.error('[MEMBER LOGIN] Error mengubah status member:', err);
    return { success: false, message: 'Terjadi kesalahan jaringan saat mengubah status member.' };
  }
}


export async function fetchPushConfigApi(): Promise<{ configured: boolean; publicKey: string | null }> {
  const res = await fetch(`${API_BASE}/api/push/config`, { credentials: 'include', headers: { Accept: 'application/json' } });
  const data = await res.json().catch(() => ({}));
  return { configured: Boolean(res.ok && data.configured), publicKey: data.publicKey || null };
}

async function pushMutation(path: string, body?: unknown): Promise<{ success: boolean; message?: string }> {
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({}));
    return { success: Boolean(res.ok && data.success), message: data.message };
  } catch {
    return { success: false, message: 'Terjadi kesalahan jaringan.' };
  }
}

export const subscribePushApi = (subscription: PushSubscriptionJSON) => pushMutation('/api/push/subscribe', { subscription });
export const unsubscribePushApi = (endpoint: string) => pushMutation('/api/push/unsubscribe', { endpoint });
export const testPushApi = () => pushMutation('/api/push/test');


export async function fetchLicenseStatusApi(): Promise<any | null> {
  try {
    const res = await fetch(`${API_BASE}/api/license/status`, { credentials: 'include', headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    return res.ok && data.success ? data.license : null;
  } catch { return null; }
}

async function ownerMutation(path: string, body?: unknown): Promise<any> {
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({}));
    return { success: Boolean(res.ok && data.success), message: data.message, items: data.items };
  } catch { return { success: false, message: 'Terjadi kesalahan jaringan.' }; }
}

export async function fetchOwnerLicensesApi(): Promise<any> {
  try {
    const res = await fetch(`${API_BASE}/api/owner/licenses`, { credentials: 'include', headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    return { success: Boolean(res.ok && data.success), message: data.message, items: data.items || [] };
  } catch { return { success: false, message: 'Terjadi kesalahan jaringan.', items: [] }; }
}
export const createTenantLicenseApi = (body: unknown) => ownerMutation('/api/owner/tenants', body);
export const updateTenantLicenseApi = (slug: string, action: string, months = 1) =>
  ownerMutation(`/api/owner/licenses/${encodeURIComponent(slug)}/${action}`, { months });

export async function fetchOwnerMonitorApi(slug: string): Promise<any> {
  try {
    const res = await fetch(`${API_BASE}/api/owner/monitor?tenant_id=${encodeURIComponent(slug)}`, { credentials: 'include', headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    return { success: Boolean(res.ok && data.success), message: data.message, tenant: data.tenant, catalog: data.catalog || [], members: data.members || [] };
  } catch { return { success: false, message: 'Terjadi kesalahan jaringan.', catalog: [], members: [] }; }
}
export const renameBrandApi = (slug: string, name: string) => ownerMutation(`/api/owner/tenants/${encodeURIComponent(slug)}/rename`, { name });
export const setActiveTenantApi = (tenantId: string) => ownerMutation('/api/owner/active-tenant', { tenant_id: tenantId });
