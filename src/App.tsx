import React, { useState, useEffect, useCallback, Suspense } from 'react';
import { 
  AdminAccount,
  AuditLogEntry,
  CurrentUser, 
  Freelancer, 
  Member, 
  MemberLoginRequest,
  ToastMessage, 
  WaLead,
  LicenseStatus
} from './types';
import { 
  dbProxy, 
  getWaConfig, 
  saveWaConfig, 
  loginAdminApi, 
  changeAdminCredentialsApi,
  requestMemberLoginApi,
  pollMemberLoginApi,
  fetchMemberLoginRequestsApi,
  decideMemberLoginRequestApi,
  revokeMemberSessionsApi,
  setMemberStatusApi,
  fetchAdminsApi,
  fetchAuditLogApi,
  createAdminApi, 
  setAdminStatusApi,
  deleteAdminApi, 
  uploadFreelancerImagesToStorage,
  logoutApi,
  verifyAuthApi,
  fetchLicenseStatusApi,
  setActiveTenantApi,
  clearAdminSession,
  clearMemberSession,
} from './api';
import { ToastContainer } from './components/Toast';
import { Navbar } from './components/Navbar';
import { LoginView } from './components/LoginView';
import { CatalogView } from './components/CatalogView';
import { DetailView } from './components/DetailView';
const AdminView = React.lazy(() => import('./components/AdminView').then((module) => ({ default: module.AdminView })));
import { 
  AdminLoginModal, 
  ContactWaModal, 
  EditWaModal, 
  LightboxModal 
} from './components/Modals';

export default function App() {
  // Navigation & User State
  const [license, setLicense] = useState<LicenseStatus | null>(null);
  const [currentView, setCurrentView] = useState<'loading' | 'login' | 'catalog' | 'detail' | 'admin' | 'password-change'>('loading');
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);

  // Data Collections
  const [freelancers, setFreelancers] = useState<Freelancer[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [admins, setAdmins] = useState<AdminAccount[]>([]);
  const [memberLoginRequests, setMemberLoginRequests] = useState<MemberLoginRequest[]>([]);
  const [waLeads, setWaLeads] = useState<WaLead[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [adminWa, setAdminWa] = useState<string>('');

  // Interactive Selection
  const [selectedTalent, setSelectedTalent] = useState<Freelancer | null>(null);

  // Loading States
  const [catalogLoading, setCatalogLoading] = useState<boolean>(false);
  const [dashboardLoading, setDashboardLoading] = useState<boolean>(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [adminLoginLoading, setAdminLoginLoading] = useState<boolean>(false);
  const [temporaryPassword, setTemporaryPassword] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [confirmAdminPassword, setConfirmAdminPassword] = useState('');
  const [changingFirstPassword, setChangingFirstPassword] = useState(false);
  const [memberLoginLoading, setMemberLoginLoading] = useState<boolean>(false);

  // Modals
  const [isAdminModalOpen, setIsAdminModalOpen] = useState<boolean>(false);
  const [isContactWaModalOpen, setIsContactWaModalOpen] = useState<boolean>(false);
  const [isEditWaModalOpen, setIsEditWaModalOpen] = useState<boolean>(false);
  const [lightbox, setLightbox] = useState<{
    isOpen: boolean;
    images: string[];
    currentIndex: number;
  }>({
    isOpen: false,
    images: [],
    currentIndex: 0
  });

  // Toasts
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const addToast = useCallback((message: string, type: 'success' | 'error' | 'info' = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const clearSessionAndRequireLogin = useCallback(() => {
    clearAdminSession();
    clearMemberSession();
    localStorage.removeItem('currentUser');
    setCurrentUser(null);
    setFreelancers([]);
    setMembers([]);
    setAdmins([]);
    setMemberLoginRequests([]);
    setWaLeads([]);
    setAuditLogs([]);
    setCatalogError(null);
    setDashboardError(null);
    setSelectedTalent(null);
    setCurrentView('login');
  }, []);

  // Fetch Freelancers from DB Proxy. Katalog privat: hanya dipanggil
  // setelah sesi member/admin terverifikasi atau login berhasil.
  const loadFreelancers = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const res = await dbProxy.select<Freelancer>('freelancers');
      if (res.data && Array.isArray(res.data)) {
        setFreelancers(res.data);
      } else if (res.error?.status === 401) {
        clearSessionAndRequireLogin();
      } else if (res.error?.status === 403) {
        // Owner memang tidak memakai katalog/talent Brand.
        setFreelancers([]);
      } else {
        setCatalogError('Katalog gagal dimuat. Data kosong ini bukan berarti belum ada talent.');
      }
    } catch {
      setCatalogError('Katalog gagal dimuat. Periksa koneksi lalu coba lagi.');
    } finally {
      setCatalogLoading(false);
    }
  }, [clearSessionAndRequireLogin]);

  const loadMemberLoginRequests = useCallback(async () => {
    const requests = await fetchMemberLoginRequestsApi();
    setMemberLoginRequests(requests);
  }, []);

  // Fetch Admin-only Data Collections. Admin dan SuperAdmin mengelola
  // member; daftar admin dan antrean persetujuan hanya untuk SuperAdmin.
  const loadAdminData = useCallback(async (roleOverride?: CurrentUser['role']) => {
    setDashboardLoading(true);
    setDashboardError(null);
    try {
      const role = roleOverride || currentUser?.role;
      const isSuperAdmin = role === 'super_admin';
      const isOwner = isSuperAdmin;

      const [adminList, membersRes, leadsRes, loginRequests, auditRes] = await Promise.all([
        isOwner ? fetchAdminsApi() : Promise.resolve([] as AdminAccount[]),
        isOwner ? Promise.resolve({ data: [] as Member[], error: null }) : dbProxy.select<Member>('members'),
        isOwner ? Promise.resolve({ data: [] as WaLead[], error: null }) : dbProxy.select<WaLead>('wa_leads', { order: 'created_at', ascending: false }),
        isOwner ? Promise.resolve([]) : fetchMemberLoginRequestsApi(),
        fetchAuditLogApi()
      ]);

      if (membersRes.error?.status === 401 || leadsRes.error?.status === 401) {
        clearSessionAndRequireLogin();
        return;
      }

      setAdmins(adminList);
      setMemberLoginRequests(loginRequests);
      setAuditLogs(auditRes.entries);
      const loadErrors = [
        membersRes.error ? 'data member' : '',
        leadsRes.error ? 'lead WhatsApp' : '',
        auditRes.error ? 'riwayat tindakan' : ''
      ].filter(Boolean);
      if (loadErrors.length) {
        setDashboardError(`Sebagian dashboard gagal dimuat: ${loadErrors.join(', ')}. Angka atau daftar kosong belum tentu berarti data memang kosong.`);
      }
      if (membersRes.data && Array.isArray(membersRes.data)) {
        setMembers(membersRes.data);
      }
      if (leadsRes.data && Array.isArray(leadsRes.data)) {
        setWaLeads(leadsRes.data);
      }
    } catch {
      setDashboardError('Dashboard gagal dimuat. Periksa koneksi lalu coba lagi.');
    } finally {
      setDashboardLoading(false);
    }
  }, [clearSessionAndRequireLogin, currentUser?.role]);

  // Initial Load: WhatsApp config dan pemulihan sesi.
  // Katalog sengaja tidak dimuat sebelum sesi sah terverifikasi.
  useEffect(() => {
    if (currentView !== 'admin') return;
    const target = new URLSearchParams(window.location.search).get('dashboard');
    const id = target === 'leads' ? 'lead-whatsapp' : target === 'approval' ? 'persetujuan-member' : null;
    if (!id) return;
    const timer = window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 350);
    return () => window.clearTimeout(timer);
  }, [currentView]);

  useEffect(() => {
    if (!currentUser) return;
    fetchLicenseStatusApi().then((status) => { if (status) setLicense(status); });
  }, [currentUser?.username, currentUser?.role]);

  useEffect(() => {
    const restoreSession = async () => {
      try {
        // Cookie HttpOnly adalah sumber sesi utama. localStorage hanya
        // menyimpan profil tampilan dan tidak pernah menentukan role.
        const verifyRes = await verifyAuthApi();
        if (verifyRes.authenticated && verifyRes.user &&
            ['super_admin','admin','member'].includes(String(verifyRes.role))) {
          const serverUser = verifyRes.user;
          const restoredUser: CurrentUser = {
            role: verifyRes.role as CurrentUser['role'],
            email: serverUser.email || '',
            username: serverUser.username || '',
            name: serverUser.name || serverUser.username || 'Pengguna',
            tenant_id: serverUser.tenant_id || 'pross-indo',
            active_tenant_id: serverUser.active_tenant_id || serverUser.tenant_id || 'pross-indo',
            is_owner: Boolean(serverUser.is_owner),
            must_change_password: (serverUser as CurrentUser).must_change_password === true
          };
          clearAdminSession();
          clearMemberSession();
          setCurrentUser(restoredUser);
          setLicense(verifyRes.license || null);
          localStorage.setItem('currentUser', JSON.stringify(restoredUser));
          setCurrentView(restoredUser.must_change_password ? 'password-change' : restoredUser.role === 'member' ? 'catalog' : 'admin');
          if (restoredUser.must_change_password) return;
          getWaConfig().then((num) => { if (num) setAdminWa(num); });
          await loadFreelancers();
          if (restoredUser.role !== 'member') loadAdminData(restoredUser.role);
          return;
        }

        clearAdminSession();
        clearMemberSession();
        localStorage.removeItem('currentUser');
        setFreelancers([]);
        setCurrentUser(null);
        setCurrentView('login');
      } catch (e) {
        console.warn('Error restoring cookie session:', e);
        setFreelancers([]);
        setCurrentUser(null);
        setCurrentView('login');
      }
    };

    restoreSession();
  }, [loadFreelancers, loadAdminData, clearSessionAndRequireLogin]);

  // Handle Member Username + SuperAdmin Approval
  const handleRequestMemberLogin = useCallback(async (username: string) => {
    setMemberLoginLoading(true);
    const res = await requestMemberLoginApi(username);
    setMemberLoginLoading(false);
    return res;
  }, []);

  const handlePollMemberLogin = useCallback(async (requestToken: string) => {
    const res = await pollMemberLoginApi(requestToken);

    if (res.status === 'approved' && res.member && res.token) {
      const userObj: CurrentUser = {
        role: 'member',
        username: res.member.username,
        email: res.member.email || '',
        name: res.member.name || res.member.username,
        tenant_id: (res.member as any).tenant_id || 'pross-indo'
      };
      setCurrentUser(userObj);
      localStorage.setItem('currentUser', JSON.stringify(userObj));
      setCurrentView('catalog');
      getWaConfig().then((num) => { if (num) setAdminWa(num); });
      addToast(`Selamat datang, ${userObj.name}!`, 'success');
      await loadFreelancers();
    }

    return {
      success: res.success,
      status: res.status,
      message: res.message
    };
  }, [addToast, loadFreelancers]);

  // Handle Admin / SuperAdmin Login
  const handleAdminLogin = async (username: string, pass: string): Promise<boolean> => {
    setAdminLoginLoading(true);
    const res = await loginAdminApi(username, pass);
    setAdminLoginLoading(false);

    if (
      res.success &&
      res.session &&
      (res.session.user.role === 'super_admin' || res.session.user.role === 'admin')
    ) {
      const user = res.session.user;
      const adminUser: CurrentUser = {
        role: user.role,
        email: user.email || '',
        username: user.username,
        name: user.name || user.username,
        tenant_id: user.tenant_id || 'pross-indo',
        active_tenant_id: user.tenant_id || 'pross-indo',
        is_owner: Boolean(user.is_owner),
        must_change_password: user.must_change_password === true
      };
      setCurrentUser(adminUser);
      localStorage.setItem('currentUser', JSON.stringify(adminUser));
      localStorage.removeItem('supabase_admin_session');

      setIsAdminModalOpen(false);
      if (adminUser.must_change_password) {
        setCurrentView('password-change');
        addToast('Ganti password sementara terlebih dahulu sebelum memakai dashboard.', 'info');
        return true;
      }
      setCurrentView('admin');
      getWaConfig().then((num) => { if (num) setAdminWa(num); });
      addToast(
        user.role === 'super_admin'
          ? 'Autentikasi SuperAdmin berhasil. Selamat bekerja!'
          : 'Autentikasi admin berhasil. Selamat bekerja!',
        'success'
      );
      await loadFreelancers();
      loadAdminData(adminUser.role);
      return true;
    }

    addToast(res.message || 'Username atau password tidak cocok.', 'error');
    return false;
  };

  const handleChangeAdminCredentials = async (data: {
    currentPassword: string;
    newUsername?: string;
    newPassword?: string;
  }): Promise<boolean> => {
    const res = await changeAdminCredentialsApi(data);
    if (res.success && res.session) {
      const user = res.session.user;
      const adminUser: CurrentUser = {
        role: user.role,
        email: user.email || '',
        username: user.username,
        name: user.name || user.username
      };
      setCurrentUser(adminUser);
      localStorage.setItem('currentUser', JSON.stringify(adminUser));
      localStorage.removeItem('supabase_admin_session');
      addToast(res.message || 'Kredensial berhasil diubah. Sesi lain telah dicabut.', 'success');
      setCurrentView('admin');
      getWaConfig().then((num) => { if (num) setAdminWa(num); });
      await loadFreelancers();
      loadAdminData(adminUser.role);
      return true;
    }
    addToast(res.message || 'Gagal mengubah kredensial.', 'error');
    return false;
  };

  // Handle Logout
  const handleLogout = async () => {
    await logoutApi();
    clearSessionAndRequireLogin();
    addToast('Anda telah berhasil keluar.', 'info');
  };

  // Handle Save Freelancer (Uploads images to Supabase Storage bucket 'freelancer-images')
  const handleSaveFreelancer = async (data: {
    id?: number | string;
    name: string;
    location: string;
    status: string;
    service: string;
    description: string;
    existingImages: string[];
    newImageFiles: Array<{ image: string; name?: string }>;
  }): Promise<boolean> => {
    try {
      let finalImages: string[] = [...data.existingImages];

      // Upload new images to Supabase Storage bucket 'freelancer-images'
      if (data.newImageFiles && data.newImageFiles.length > 0) {
        addToast('Mengunggah gambar ke Supabase Storage...', 'info');
        const uploadRes = await uploadFreelancerImagesToStorage(data.newImageFiles);
        if (!uploadRes.success) {
          addToast(`Gagal unggah foto: ${uploadRes.message}`, 'error');
          return false;
        }
        finalImages = [...finalImages, ...uploadRes.urls];
      }

      const payload = {
        name: data.name,
        location: data.location,
        status: data.status,
        service: data.service,
        description: data.description,
        images: finalImages
      };

      if (data.id) {
        // Update existing freelancer
        const res = await dbProxy.update('freelancers', payload, { id: data.id });
        if (res.error) {
          addToast(`Gagal memperbarui talenta: ${res.error.message}`, 'error');
          return false;
        }
        addToast(`Data talenta "${data.name}" berhasil diperbarui!`, 'success');
      } else {
        // Insert new freelancer
        const res = await dbProxy.insert('freelancers', payload);
        if (res.error) {
          addToast(`Gagal menyimpan talenta: ${res.error.message}`, 'error');
          return false;
        }
        addToast(`Talenta baru "${data.name}" berhasil ditambahkan ke katalog!`, 'success');
      }

      await loadFreelancers();
      return true;
    } catch (err: any) {
      addToast(`Terjadi kesalahan: ${err.message}`, 'error');
      return false;
    }
  };

  // Handle Delete Freelancer
  const handleDeleteFreelancer = async (id: number | string): Promise<boolean> => {
    const res = await dbProxy.delete('freelancers', { id });
    if (res.success || !res.error) {
      addToast('Talenta berhasil dihapus dari database.', 'success');
      setFreelancers((prev) => prev.filter((f) => String(f.id) !== String(id)));
      return true;
    }
    addToast(`Gagal menghapus: ${res.error?.message || 'Kesalahan server'}`, 'error');
    return false;
  };

  const handleArchiveFreelancer = async (id: number | string, archived: boolean): Promise<boolean> => {
    const res = await dbProxy.update('freelancers', { archived_at: archived }, { id });
    if (res.data && !res.error) {
      setFreelancers((prev) => prev.map((f) => String(f.id) === String(id) ? { ...f, archived_at: archived ? new Date().toISOString() : null } : f));
      addToast(archived ? 'Talent diarsipkan dan tidak tampil di katalog member.' : 'Talent dipulihkan ke katalog.', 'success');
      return true;
    }
    addToast(`Gagal ${archived ? 'mengarsipkan' : 'memulihkan'} talent: ${res.error?.message || 'kesalahan server'}`, 'error');
    return false;
  };

  const handleArchiveLead = async (id: number | string, archived: boolean): Promise<boolean> => {
    const res = await dbProxy.update('wa_leads', { archived_at: archived }, { id });
    if (res.data && !res.error) {
      setWaLeads((prev) => prev.map((l) => String(l.id) === String(id) ? { ...l, archived_at: archived ? new Date().toISOString() : null } : l));
      addToast(archived ? 'Lead diarsipkan.' : 'Lead dipulihkan.', 'success');
      return true;
    }
    addToast(`Gagal ${archived ? 'mengarsipkan' : 'memulihkan'} lead: ${res.error?.message || 'kesalahan server'}`, 'error');
    return false;
  };

  const handleCreateAdmin = async (adminData: {
    email?: string;
    password: string;
    name: string;
    username: string;
    tenant_id?: string;
  }): Promise<boolean> => {
    const res = await createAdminApi(adminData);
    if (res.success) {
      addToast(`Akun admin "${adminData.username}" berhasil dibuat.`, 'success');
      const updated = await fetchAdminsApi();
      setAdmins(updated);
      return true;
    }
    addToast(res.message || 'Gagal membuat akun admin.', 'error');
    return false;
  };

  const handleSetAdminStatus = async (
    id: number | string,
    isActive: boolean
  ): Promise<boolean> => {
    const res = await setAdminStatusApi(id, isActive);
    if (res.success) {
      addToast(res.message || 'Status admin berhasil diubah.', 'success');
      setAdmins(await fetchAdminsApi());
      return true;
    }
    addToast(res.message || 'Gagal mengubah status admin.', 'error');
    return false;
  };

  const handleDeleteAdmin = async (id: number | string): Promise<boolean> => {
    const res = await deleteAdminApi(id);
    if (res.success) {
      addToast(res.message || 'Akun admin berhasil dihapus.', 'success');
      setAdmins(await fetchAdminsApi());
      return true;
    }
    addToast(res.message || 'Gagal menghapus akun admin.', 'error');
    return false;
  };

  const handleDecideMemberLoginRequest = async (
    id: string,
    decision: 'approve' | 'reject'
  ): Promise<boolean> => {
    const res = await decideMemberLoginRequestApi(id, decision);
    if (res.success) {
      addToast(res.message || 'Permintaan masuk berhasil diputuskan.', 'success');
      await loadMemberLoginRequests();
      return true;
    }
    addToast(res.message || 'Gagal memutuskan permintaan masuk.', 'error');
    await loadMemberLoginRequests();
    return false;
  };

  const handleCreateMember = async (
    username: string,
    name: string,
    email?: string
  ): Promise<boolean> => {
    const memberRecord: Record<string, unknown> = {
      username: username.trim().toLowerCase(),
      name: name.trim() || username.trim().toLowerCase(),
      is_active: true
    };
    if (email?.trim()) {
      memberRecord.email = email.trim().toLowerCase();
    }

    const res = await dbProxy.insert('members', [memberRecord]);
    if (res.data || !res.error) {
      addToast(`Member "${memberRecord.username}" berhasil ditambahkan!`, 'success');
      const membersRes = await dbProxy.select<Member>('members');
      if (membersRes.data && Array.isArray(membersRes.data)) {
        setMembers(membersRes.data);
      }
      return true;
    }
    addToast(`Gagal menambah member: ${res.error?.message}`, 'error');
    return false;
  };

  const handleUpdateMember = async (
    id: number | string,
    data: Record<string, unknown>
  ): Promise<boolean> => {
    const res = await dbProxy.update('members', data, { id });
    if (res.data && !res.error) {
      addToast('Data member berhasil diubah.', 'success');
      const membersRes = await dbProxy.select<Member>('members');
      if (membersRes.data && Array.isArray(membersRes.data)) setMembers(membersRes.data);
      await loadMemberLoginRequests();
      return true;
    }
    addToast(`Gagal mengubah member: ${res.error?.message || 'data tidak dapat diperbarui.'}`, 'error');
    return false;
  };

  const handleSetMemberStatus = async (
    id: number | string,
    isActive: boolean
  ): Promise<boolean> => {
    const res = await setMemberStatusApi(id, isActive);
    if (res.success) {
      addToast(res.message || 'Status member berhasil diubah.', 'success');
      const membersRes = await dbProxy.select<Member>('members');
      if (membersRes.data && Array.isArray(membersRes.data)) {
        setMembers(membersRes.data);
      }
      await loadMemberLoginRequests();
      return true;
    }
    addToast(res.message || 'Gagal mengubah status member.', 'error');
    return false;
  };

  const handleRevokeMemberSessions = async (
    id: number | string
  ): Promise<boolean> => {
    const res = await revokeMemberSessionsApi(id);
    if (res.success) {
      addToast(res.message || 'Semua sesi member telah dicabut.', 'success');
      await loadMemberLoginRequests();
      return true;
    }
    addToast(res.message || 'Gagal mencabut sesi member.', 'error');
    return false;
  };

  const handleDeleteMember = async (
    id: number | string,
    name: string
  ): Promise<boolean> => {
    const res = await dbProxy.delete('members', { id });
    if (res.success || !res.error) {
      addToast(`Member "${name}" berhasil dihapus.`, 'success');
      setMembers((prev) => prev.filter((m) => String(m.id) !== String(id)));
      await loadMemberLoginRequests();
      return true;
    }
    addToast(`Gagal menghapus member: ${res.error?.message}`, 'error');
    return false;
  };

  // Handle Log WA Lead
  const handleLogLead = async (leadData: {
    member_name: string;
    talent_name: string;
    service: string;
    reference: string;
  }): Promise<boolean> => {
    const res = await dbProxy.insert('wa_leads', [leadData]);

    if (res.error?.status === 401) {
      clearSessionAndRequireLogin();
      return false;
    }
    if (res.error || !res.data) {
      return false;
    }
    if (Array.isArray(res.data)) {
      setWaLeads((prev) => [...(res.data as WaLead[]), ...prev]);
    }

    // Member tidak boleh membaca daftar lead; refresh hanya untuk admin.
    if (currentUser?.role === 'admin' || currentUser?.role === 'super_admin') {
      dbProxy.select<WaLead>('wa_leads', { order: 'created_at', ascending: false })
        .then((r) => {
          if (r.error?.status === 401) {
            clearSessionAndRequireLogin();
          } else if (r.data && Array.isArray(r.data)) {
            setWaLeads(r.data);
          }
        });
    }
    return true;
  };

  // Handle Delete Lead
  const handleDeleteLead = async (id: number | string): Promise<boolean> => {
    const res = await dbProxy.delete('wa_leads', { id });
    if (res.success || !res.error) {
      addToast('Riwayat lead berhasil dihapus.', 'success');
      setWaLeads((prev) => prev.filter((l) => String(l.id) !== String(id)));
      return true;
    }
    addToast('Gagal menghapus riwayat lead.', 'error');
    return false;
  };

  // Handle Save WhatsApp Configuration
  const handleSaveWaConfig = async (newWa: string): Promise<boolean> => {
    const ok = await saveWaConfig(newWa);
    if (ok) {
      setAdminWa(newWa);
      addToast('Nomor WhatsApp Admin berhasil diperbarui di database!', 'success');
      return true;
    }
    addToast('Gagal memperbarui nomor WhatsApp di server.', 'error');
    return false;
  };

  // Lightbox Navigation
  const handleOpenLightbox = (images: string[], index: number) => {
    setLightbox({
      isOpen: true,
      images,
      currentIndex: index
    });
  };

  const handleLightboxPrev = () => {
    setLightbox((prev) => ({
      ...prev,
      currentIndex: prev.currentIndex > 0 ? prev.currentIndex - 1 : prev.images.length - 1
    }));
  };

  const handleLightboxNext = () => {
    setLightbox((prev) => ({
      ...prev,
      currentIndex: prev.currentIndex < prev.images.length - 1 ? prev.currentIndex + 1 : 0
    }));
  };

  const isOwnerUser = currentUser?.role === 'super_admin' && (currentUser.is_owner || (currentUser.tenant_id || 'pross-indo') === 'pross-indo');
  const brandName = license?.tenantName || (license?.tenantSlug === 'pross-indo' || !license ? 'PROSS INDO' : license.tenantSlug);
  const returnToOwnerBrand = async () => {
    const result = await setActiveTenantApi('pross-indo');
    if (result.success) {
      window.location.hash = 'panel-owner';
      window.location.reload();
    } else {
      addToast(result.message || 'Belum dapat kembali ke Brand induk.', 'error');
    }
  };

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 flex flex-col font-sans selection:bg-blue-600 selection:text-white">
      {/* Toast Notifications */}
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />

      {/* Top Navbar */}
      <Navbar
        currentUser={currentUser}
        currentView={currentView}
        onChangeView={(view) => {
          if (currentUser?.must_change_password) {
            setCurrentView('password-change');
            return;
          }
          if (view === 'catalog') setSelectedTalent(null);
          setCurrentView(view);
        }}
        onLogout={handleLogout}
        brandName={brandName}
      />

      {/* Main Content Areas based on currentView */}
      {isOwnerUser && license && !license.canUse && (
        <div className="bg-red-100 px-4 py-3 text-center text-sm font-semibold text-red-900" role="alert">
          <span>Brand {brandName} sedang nonaktif/berakhir. Anda tetap dapat mengelola sebagai Owner.</span>{' '}
          <button type="button" onClick={returnToOwnerBrand} className="min-h-11 rounded-lg bg-red-800 px-3 font-semibold text-white">Kembali ke Brand induk & Panel Owner</button>
        </div>
      )}
      {license?.status === 'grace' && (
        <div className="bg-amber-100 px-4 py-3 text-center text-sm font-semibold text-amber-900" role="status">
          Langganan masuk masa tenggang{license.graceEndsAt ? ` sampai ${new Date(license.graceEndsAt).toLocaleDateString('id-ID')}` : ''}. Perpanjang agar layanan tidak terkunci.
        </div>
      )}
      <main className="flex-1">
        {license && !license.canUse && !isOwnerUser ? (
          <section className="mx-auto max-w-md px-4 py-12">
            <div className="rounded-2xl border border-red-200 bg-white p-6 text-center">
              <h1 className="text-xl font-bold text-slate-900">Langganan berakhir</h1>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">Akses Brand ini sedang terkunci. Hubungi pemilik lisensi untuk perpanjangan, lalu muat ulang halaman.</p>
              <button type="button" onClick={handleLogout} className="mt-5 min-h-11 rounded-xl bg-slate-900 px-5 text-sm font-semibold text-white">Keluar</button>
            </div>
          </section>
        ) : (<>
        {currentView === 'loading' && (
          <div className="flex min-h-[50dvh] items-center justify-center px-4 text-sm font-semibold text-slate-600" role="status" aria-live="polite">Memeriksa sesi...</div>
        )}
        {currentView === 'login' && (
          <LoginView
            onRequestMemberLogin={handleRequestMemberLogin}
            onPollMemberLogin={handlePollMemberLogin}
            onOpenAdminModal={() => setIsAdminModalOpen(true)}
            loading={memberLoginLoading}
          />
        )}

        {currentView === 'password-change' && currentUser && (
          <section className="mx-auto max-w-md px-4 py-10">
            <div className="rounded-2xl border border-slate-200 bg-white p-6">
              <h1 className="text-xl font-bold text-slate-900">Ganti password sementara</h1>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                Halo @{currentUser.username}. Dashboard belum dapat dipakai sampai Anda membuat password baru yang kuat dan berbeda dari password sementara.
              </p>
              <form
                className="mt-6 space-y-4"
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (newAdminPassword !== confirmAdminPassword) {
                    addToast('Konfirmasi password baru tidak sama.', 'error');
                    return;
                  }
                  setChangingFirstPassword(true);
                  const ok = await handleChangeAdminCredentials({
                    currentPassword: temporaryPassword,
                    newPassword: newAdminPassword
                  });
                  setChangingFirstPassword(false);
                  if (ok) {
                    setTemporaryPassword('');
                    setNewAdminPassword('');
                    setConfirmAdminPassword('');
                  }
                }}
              >
                <div>
                  <label htmlFor="temporaryPassword" className="mb-1.5 block text-sm font-semibold text-slate-700">Password sementara</label>
                  <input id="temporaryPassword" type="password" required autoComplete="current-password" value={temporaryPassword} onChange={(e) => setTemporaryPassword(e.target.value)} className="min-h-11 w-full rounded-xl border border-slate-200 px-4 text-sm outline-none focus:border-blue-600" />
                </div>
                <div>
                  <label htmlFor="newAdminPassword" className="mb-1.5 block text-sm font-semibold text-slate-700">Password baru</label>
                  <input id="newAdminPassword" type="password" required autoComplete="new-password" value={newAdminPassword} onChange={(e) => setNewAdminPassword(e.target.value)} className="min-h-11 w-full rounded-xl border border-slate-200 px-4 text-sm outline-none focus:border-blue-600" />
                  <p className="mt-1 text-xs text-slate-500">Minimal 12 karakter dengan huruf besar, huruf kecil, angka, dan simbol.</p>
                </div>
                <div>
                  <label htmlFor="confirmAdminPassword" className="mb-1.5 block text-sm font-semibold text-slate-700">Ulangi password baru</label>
                  <input id="confirmAdminPassword" type="password" required autoComplete="new-password" value={confirmAdminPassword} onChange={(e) => setConfirmAdminPassword(e.target.value)} className="min-h-11 w-full rounded-xl border border-slate-200 px-4 text-sm outline-none focus:border-blue-600" />
                </div>
                <button type="submit" disabled={changingFirstPassword} className="min-h-12 w-full rounded-xl bg-blue-700 px-5 text-sm font-semibold text-white disabled:opacity-50">
                  {changingFirstPassword ? 'Menyimpan...' : 'Simpan password baru'}
                </button>
                <button type="button" onClick={handleLogout} className="min-h-11 w-full text-sm font-semibold text-slate-600">Keluar</button>
              </form>
            </div>
          </section>
        )}

        {currentView === 'catalog' && (
          <CatalogView
            freelancers={freelancers}
            loading={catalogLoading}
            error={catalogError}
            onRetry={loadFreelancers}
            onSelectTalent={(talent) => {
              setSelectedTalent(talent);
              setCurrentView('detail');
            }}
            onContactWa={(talent) => {
              setSelectedTalent(talent);
              setIsContactWaModalOpen(true);
            }}
          />
        )}

        {currentView === 'detail' && selectedTalent && (
          <DetailView
            talent={selectedTalent}
            onBack={() => {
              setSelectedTalent(null);
              setCurrentView('catalog');
            }}
            onContactWa={(talent) => {
              setSelectedTalent(talent);
              setIsContactWaModalOpen(true);
            }}
            onOpenLightbox={handleOpenLightbox}
          />
        )}

        {currentView === 'admin' && currentUser && (currentUser.role === 'admin' || currentUser.role === 'super_admin') && (
          <Suspense fallback={<div className="mx-auto max-w-7xl px-4 py-10 text-sm text-slate-600" role="status">Memuat dashboard...</div>}>
          <AdminView
            currentUser={currentUser}
            freelancers={freelancers}
            members={members}
            admins={admins}
            memberLoginRequests={memberLoginRequests}
            waLeads={waLeads}
            adminWa={adminWa}
            loading={dashboardLoading || catalogLoading}
            loadError={dashboardError || catalogError}
            auditLogs={auditLogs}
            brandName={brandName}
            onRetryLoad={() => { loadFreelancers(); loadAdminData(); }}
            onSaveFreelancer={handleSaveFreelancer}
            onDeleteFreelancer={handleDeleteFreelancer}
            onArchiveFreelancer={handleArchiveFreelancer}
            onArchiveLead={handleArchiveLead}
            onCreateAdmin={handleCreateAdmin}
            onSetAdminStatus={handleSetAdminStatus}
            onDeleteAdmin={handleDeleteAdmin}
            onChangeCredentials={handleChangeAdminCredentials}
            onDecideMemberLoginRequest={handleDecideMemberLoginRequest}
            onRefreshMemberLoginRequests={loadMemberLoginRequests}
            onCreateMember={handleCreateMember}
            onUpdateMember={handleUpdateMember}
            onSetMemberStatus={handleSetMemberStatus}
            onRevokeMemberSessions={handleRevokeMemberSessions}
            onDeleteMember={handleDeleteMember}
            onDeleteLead={handleDeleteLead}
            onOpenEditWaModal={() => setIsEditWaModalOpen(true)}
            onRefreshLeads={() => loadAdminData()}
            onShowToast={addToast}
          />
          </Suspense>
        )}
        </>)}
      </main>

      {/* Footer */}
      {currentView !== 'login' && currentView !== 'loading' && (
        <footer className="border-t border-slate-200/80 bg-white py-6 mt-12">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex items-center justify-center text-xs text-slate-500">
            <div className="flex items-center gap-2">
              <span className="font-bold text-slate-800">{brandName}</span>
              <span>&bull;</span>
              <span>Katalog talent privat</span>
            </div>
          </div>
        </footer>
      )}

      {/* Modals */}
      <AdminLoginModal
        isOpen={isAdminModalOpen}
        onClose={() => setIsAdminModalOpen(false)}
        onLogin={handleAdminLogin}
        loading={adminLoginLoading}
      />

      <ContactWaModal
        isOpen={isContactWaModalOpen}
        onClose={() => setIsContactWaModalOpen(false)}
        talent={selectedTalent}
        adminWa={adminWa}
        defaultMemberName={currentUser?.name || currentUser?.username || 'Member'}
        onLogLead={handleLogLead}
      />

      <EditWaModal
        isOpen={isEditWaModalOpen}
        onClose={() => setIsEditWaModalOpen(false)}
        currentWa={adminWa}
        onSave={handleSaveWaConfig}
      />

      <LightboxModal
        isOpen={lightbox.isOpen}
        onClose={() => setLightbox((prev) => ({ ...prev, isOpen: false }))}
        images={lightbox.images}
        currentIndex={lightbox.currentIndex}
        onPrev={handleLightboxPrev}
        onNext={handleLightboxNext}
      />
    </div>
  );
}
