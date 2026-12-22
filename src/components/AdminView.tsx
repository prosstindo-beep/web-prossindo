import React, { useEffect, useState, useRef } from 'react';
import { AdminAccount, AuditLogEntry, CurrentUser, Freelancer, Member, MemberLoginRequest, WaLead } from '../types';
import talentPlaceholder from '../assets/talent-placeholder.svg';
import { testWaConnectionApi } from '../api';
import { buildMemberEditUpdate } from '../memberEdit.mjs';
import { useAccessibleModal } from './accessibleModal';
import { PwaPushControls } from './PwaPushControls';
import { LicensePanel } from './LicensePanel';
import {
  ShieldCheck,
  Users,
  Phone,
  MessageCircle,
  Plus,
  Edit3,
  Trash2,
  UploadCloud,
  X,
  Save,
  RotateCcw,
  Loader2,
  ExternalLink,
  CheckCircle2,
  UserPlus,
  RefreshCw,
  AlertCircle,
  KeyRound,
  Clock3,
  Ban,
  LogOut
} from 'lucide-react';

interface AdminViewProps {
  currentUser: CurrentUser;
  freelancers: Freelancer[];
  members: Member[];
  admins: AdminAccount[];
  memberLoginRequests: MemberLoginRequest[];
  waLeads: WaLead[];
  adminWa: string;
  loading: boolean;
  loadError?: string | null;
  auditLogs?: AuditLogEntry[];
  brandName?: string;
  onRetryLoad?: () => void;
  onSaveFreelancer: (data: {
    id?: number | string;
    name: string;
    location: string;
    status: string;
    service: string;
    description: string;
    existingImages: string[];
    newImageFiles: Array<{ image: string; name?: string }>;
  }) => Promise<boolean>;
  onDeleteFreelancer: (id: number | string) => Promise<boolean>;
  onArchiveFreelancer: (id: number | string, archived: boolean) => Promise<boolean>;
  onArchiveLead: (id: number | string, archived: boolean) => Promise<boolean>;
  onCreateAdmin: (data: { email?: string; password: string; name: string; username: string; tenant_id?: string }) => Promise<boolean>;
  onSetAdminStatus: (id: number | string, isActive: boolean) => Promise<boolean>;
  onDeleteAdmin: (id: number | string) => Promise<boolean>;
  onChangeCredentials: (data: {
    currentPassword: string;
    newUsername?: string;
    newPassword?: string;
  }) => Promise<boolean>;
  onDecideMemberLoginRequest: (id: string, decision: 'approve' | 'reject') => Promise<boolean>;
  onRefreshMemberLoginRequests: () => Promise<void>;
  onCreateMember: (username: string, name: string, email?: string) => Promise<boolean>;
  onUpdateMember: (id: number | string, data: Record<string, unknown>) => Promise<boolean>;
  onSetMemberStatus: (id: number | string, isActive: boolean) => Promise<boolean>;
  onRevokeMemberSessions: (id: number | string) => Promise<boolean>;
  onDeleteMember: (id: number | string, name: string) => Promise<boolean>;
  onDeleteLead: (id: number | string) => Promise<boolean>;
  onOpenEditWaModal: () => void;
  onRefreshLeads: () => Promise<void>;
  onShowToast?: (message: string, type: 'success' | 'error' | 'info') => void;
}

export const AdminView: React.FC<AdminViewProps> = ({
  currentUser,
  freelancers,
  members,
  admins,
  memberLoginRequests,
  waLeads,
  adminWa,
  loading,
  loadError,
  auditLogs = [],
  brandName = 'PROSS INDO',
  onRetryLoad,
  onSaveFreelancer,
  onDeleteFreelancer,
  onArchiveFreelancer,
  onArchiveLead,
  onCreateAdmin,
  onSetAdminStatus,
  onDeleteAdmin,
  onChangeCredentials,
  onDecideMemberLoginRequest,
  onRefreshMemberLoginRequests,
  onCreateMember,
  onUpdateMember,
  onSetMemberStatus,
  onRevokeMemberSessions,
  onDeleteMember,
  onDeleteLead,
  onOpenEditWaModal,
  onRefreshLeads,
  onShowToast
}) => {
  // Freelancer Form state
  const [editingId, setEditingId] = useState<number | string | null>(null);
  const [name, setName] = useState('');
  const [location, setLocation] = useState('');
  const [status, setStatus] = useState('Available');
  const [service, setService] = useState('');
  const [description, setDescription] = useState('');
  const [existingImages, setExistingImages] = useState<string[]>([]);
  const [newImageFiles, setNewImageFiles] = useState<Array<{ image: string; name?: string }>>([]);
  const [savingFreelancer, setSavingFreelancer] = useState(false);

  // Admin Form state
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminName, setAdminName] = useState('');
  const [adminUsername, setAdminUsername] = useState('');
  const [adminTenantId, setAdminTenantId] = useState(currentUser.active_tenant_id || currentUser.tenant_id || 'pross-indo');
  const [creatingAdmin, setCreatingAdmin] = useState(false);

  // Member Form state
  const [newMemberUsername, setNewMemberUsername] = useState('');
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberEmail, setNewMemberEmail] = useState('');
  const [creatingMember, setCreatingMember] = useState(false);

  // Credential form state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [changingCredentials, setChangingCredentials] = useState(false);
  const [decidingRequestId, setDecidingRequestId] = useState<string | null>(null);
  const [approveConfirmation, setApproveConfirmation] = useState<MemberLoginRequest | null>(null);
  const [editingMember, setEditingMember] = useState<Member | null>(null);
  const [editMemberName, setEditMemberName] = useState('');
  const [editMemberUsername, setEditMemberUsername] = useState('');
  const [editMemberEmail, setEditMemberEmail] = useState('');
  const [memberEditConfirmIdentity, setMemberEditConfirmIdentity] = useState(false);
  const [savingMemberEdit, setSavingMemberEdit] = useState(false);

  const isOwner = currentUser.role === 'super_admin' && (currentUser.is_owner || (currentUser.tenant_id || 'pross-indo') === 'pross-indo');
  const isTenantManager = currentUser.role === 'admin' || isOwner;
  // Keputusan Angga: operasional Brand hanya Admin Pelanggan; Owner tidak
  // memakai Kelola Member/Talent/Lead/Nomor WhatsApp.
  const canOperateBrand = !isOwner && currentUser.role === 'admin';
  // Keputusan Angga: Persetujuan Member juga dihapus dari Owner.
  const showApprovals = canOperateBrand;

  useEffect(() => {
    if (!isTenantManager) return;
    onRefreshMemberLoginRequests();
    const timer = window.setInterval(onRefreshMemberLoginRequests, 10000);
    return () => window.clearInterval(timer);
  }, [isTenantManager, onRefreshMemberLoginRequests]);

  const [refreshingLeads, setRefreshingLeads] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // State untuk Modal Konfirmasi Hapus yang aman dan ramah iframe
  const [deleteConfirmation, setDeleteConfirmation] = useState<{
    type: 'talent' | 'admin' | 'member' | 'lead';
    id: number | string;
    name: string;
  } | null>(null);
  const [deletingConfirm, setDeletingConfirm] = useState(false);
  const approveModalRef = useAccessibleModal(Boolean(approveConfirmation), () => setApproveConfirmation(null));
  const editMemberModalRef = useAccessibleModal(Boolean(editingMember), () => setEditingMember(null));
  const deleteModalRef = useAccessibleModal(Boolean(deleteConfirmation), () => !deletingConfirm && setDeleteConfirmation(null));

  const handleExecuteDelete = async () => {
    if (!deleteConfirmation) return;
    setDeletingConfirm(true);
    try {
      if (deleteConfirmation.type === 'talent') {
        await onDeleteFreelancer(deleteConfirmation.id);
      } else if (deleteConfirmation.type === 'admin') {
        await onDeleteAdmin(deleteConfirmation.id);
      } else if (deleteConfirmation.type === 'member') {
        await onDeleteMember(deleteConfirmation.id, deleteConfirmation.name);
      } else if (deleteConfirmation.type === 'lead') {
        await onDeleteLead(deleteConfirmation.id);
      }
    } catch (err) {
      console.error('Error executing delete:', err);
    } finally {
      setDeletingConfirm(false);
      setDeleteConfirmation(null);
    }
  };

  // Clean WA for link
  const cleanWa = adminWa.replace(/[^0-9]/g, '');

  // Batasan format dan ukuran upload gambar (Audit Keamanan)
  const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];
  const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5MB

  // Handle image selection via input with strict validation and 5-photo maximum
  const handleFilesSelected = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadError(null);

    const currentTotal = existingImages.length + newImageFiles.length;
    if (currentTotal >= 5) {
      const msg = 'Maksimal 5 foto per talent. Hapus beberapa foto terlebih dahulu jika ingin menambah foto baru.';
      setUploadError(msg);
      onShowToast?.(msg, 'error');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    const validFiles: File[] = [];
    const errorMessages: string[] = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const lowerName = file.name.toLowerCase();
      const hasValidExt = ALLOWED_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
      const hasValidMime = ALLOWED_MIME_TYPES.includes(file.type.toLowerCase());

      // 1. Validasi Format Gambar: Hanya JPEG, PNG, WEBP
      if (!hasValidMime && !hasValidExt) {
        errorMessages.push(`Format file "${file.name}" tidak didukung. Hanya JPEG, PNG, atau WEBP yang diizinkan.`);
        continue;
      }

      // 2. Validasi Ukuran File: Maksimal 5MB
      if (file.size > MAX_FILE_SIZE_BYTES) {
        const sizeMb = (file.size / (1024 * 1024)).toFixed(2);
        errorMessages.push(`Ukuran file "${file.name}" (${sizeMb}MB) melebihi batas maksimal 5MB.`);
        continue;
      }

      validFiles.push(file);
    }

    const availableSlots = 5 - currentTotal;
    let filesToProcess = validFiles;
    if (validFiles.length > availableSlots) {
      errorMessages.push(`Maksimal 5 foto per talent. Hanya ${availableSlots} foto pertama yang ditambahkan.`);
      filesToProcess = validFiles.slice(0, availableSlots);
    }

    if (errorMessages.length > 0) {
      const combinedError = errorMessages.join(' ');
      setUploadError(combinedError);
      onShowToast?.(combinedError, 'error');
    }

    if (filesToProcess.length === 0) {
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    const readers: Promise<{ image: string; name: string }>[] = filesToProcess.map((file) => {
      return new Promise<{ image: string; name: string }>((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => {
          resolve({
            image: e.target?.result as string,
            name: file.name
          });
        };
        reader.readAsDataURL(file);
      });
    });

    Promise.all(readers).then((results) => {
      setNewImageFiles((prev) => [...prev, ...results]);
      if (fileInputRef.current) fileInputRef.current.value = '';
    });
  };

  const handleEditFreelancer = (f: Freelancer) => {
    setEditingId(f.id);
    setName(f.name || '');
    setLocation(f.location || '');
    setStatus(f.status || 'Available');
    setService(f.service || '');
    setDescription(f.description || '');
    setUploadError(null);

    let imgs: string[] = [];
    if (Array.isArray(f.images)) {
      imgs = f.images;
    } else if (typeof f.images === 'string') {
      try {
        imgs = JSON.parse(f.images);
      } catch (e) {
        imgs = f.images ? [f.images] : [];
      }
    }
    setExistingImages(imgs);
    setNewImageFiles([]);

    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const resetFreelancerForm = () => {
    setEditingId(null);
    setName('');
    setLocation('');
    setStatus('Available');
    setService('');
    setDescription('');
    setExistingImages([]);
    setNewImageFiles([]);
    setUploadError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSubmitFreelancer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    setSavingFreelancer(true);
    const ok = await onSaveFreelancer({
      id: editingId || undefined,
      name: name.trim(),
      location: location.trim() || '-',
      status: status || 'Available',
      service: service.trim() || '-',
      description: description.trim(),
      existingImages,
      newImageFiles
    });
    setSavingFreelancer(false);

    if (ok) {
      resetFreelancerForm();
    }
  };

  const handleCreateAdminSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminUsername.trim() || !adminPassword || !adminName.trim()) return;

    setCreatingAdmin(true);
    const ok = await onCreateAdmin({
      email: adminEmail.trim() || undefined,
      password: adminPassword,
      name: adminName.trim(),
      username: adminUsername.trim().toLowerCase(),
      tenant_id: adminTenantId.trim().toLowerCase() || 'pross-indo'
    });
    setCreatingAdmin(false);

    if (ok) {
      setAdminEmail('');
      setAdminPassword('');
      setAdminName('');
      setAdminUsername('');
      setAdminTenantId('pross-indo');
    }
  };

  const openEditMember = (member: Member) => {
    setEditingMember(member);
    setEditMemberName(member.name || '');
    setEditMemberUsername(member.username || '');
    setEditMemberEmail(member.email || '');
    setMemberEditConfirmIdentity(false);
  };

  const handleSaveMemberEdit = async () => {
    if (!editingMember || editingMember.id === undefined) return;
    const result = buildMemberEditUpdate('super_admin', editingMember, {
      name: editMemberName,
      username: editMemberUsername,
      email: editMemberEmail
    });
    if (result.error || !result.update) {
      onShowToast?.(result.error || 'Data member tidak valid.', 'error');
      return;
    }
    if (result.identityChanged && !memberEditConfirmIdentity) {
      setMemberEditConfirmIdentity(true);
      return;
    }
    setSavingMemberEdit(true);
    const ok = await onUpdateMember(editingMember.id, result.update);
    setSavingMemberEdit(false);
    if (ok) setEditingMember(null);
  };

  const handleCreateMemberSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemberUsername.trim()) return;

    setCreatingMember(true);
    const ok = await onCreateMember(
      newMemberUsername.trim().toLowerCase(),
      newMemberName.trim() || newMemberUsername.trim().toLowerCase(),
      newMemberEmail.trim() || undefined
    );
    setCreatingMember(false);

    if (ok) {
      setNewMemberUsername('');
      setNewMemberName('');
      setNewMemberEmail('');
    }
  };

  const handleChangeCredentialsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPassword) return;
    if (newPassword && newPassword !== confirmNewPassword) {
      onShowToast?.('Password baru dan konfirmasinya tidak sama.', 'error');
      return;
    }
    if (!newUsername.trim() && !newPassword) {
      onShowToast?.('Isi username baru dan/atau password baru.', 'error');
      return;
    }

    setChangingCredentials(true);
    const ok = await onChangeCredentials({
      currentPassword,
      newUsername: newUsername.trim().toLowerCase() || undefined,
      newPassword: newPassword || undefined
    });
    setChangingCredentials(false);

    if (ok) {
      setCurrentPassword('');
      setNewUsername('');
      setNewPassword('');
      setConfirmNewPassword('');
    }
  };

  const handleDecideRequest = async (id: string, decision: 'approve' | 'reject') => {
    setDecidingRequestId(id);
    try {
      return await onDecideMemberLoginRequest(id, decision);
    } finally {
      setDecidingRequestId(null);
    }
  };

  const handleRefreshLeadsClick = async () => {
    setRefreshingLeads(true);
    await onRefreshLeads();
    setRefreshingLeads(false);
  };

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-5 px-3 py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-8 lg:px-8">
      <section className="order-1 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="text-sm font-semibold text-blue-700">
              {isOwner ? 'Owner · pantau Brand dan atur lisensi' : `Admin Brand · ${brandName}`}
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
              Dashboard {brandName}
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              {isOwner ? 'Pantau katalog dan member Brand, kelola akses admin/Brand, dan lisensi.' : 'Kelola talent, member, dan lead WhatsApp.'}
            </p>
          </div>
          {canOperateBrand && (<dl className="grid grid-cols-1 gap-3 text-left min-[380px]:grid-cols-3 sm:min-w-[420px]">
            <div className="rounded-xl bg-slate-50 p-3">
              <dt className="text-xs font-semibold text-slate-500">Talent</dt>
              <dd className="mt-1 text-2xl font-bold text-slate-900" aria-label={loading ? 'Memuat data' : undefined}>{loading ? '…' : freelancers.length}</dd>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <dt className="text-xs font-semibold text-slate-500">Member</dt>
              <dd className="mt-1 text-2xl font-bold text-slate-900" aria-label={loading ? 'Memuat data' : undefined}>{loading ? '…' : members.length}</dd>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <dt className="text-xs font-semibold text-slate-500">Lead WA</dt>
              <dd className="mt-1 text-2xl font-bold text-slate-900" aria-label={loading ? 'Memuat data' : undefined}>{loading ? '…' : waLeads.length}</dd>
            </div>
          </dl>)}
        </div>
      </section>

      {loadError && !loading && (
        <div className="order-2 flex flex-col gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 sm:flex-row sm:items-center sm:justify-between" role="alert">
          <div>
            <h2 className="text-sm font-bold text-red-900">Dashboard gagal dimuat sebagian</h2>
            <p className="mt-1 text-sm text-red-800">{loadError}</p>
          </div>
          <button type="button" onClick={onRetryLoad} className="min-h-11 shrink-0 rounded-lg bg-red-700 px-5 text-sm font-semibold text-white hover:bg-red-800">Coba lagi</button>
        </div>
      )}

      {/* Menu cepat dashboard */}
      <nav aria-label="Menu dashboard" className="order-3 z-30 grid grid-cols-2 gap-2 rounded-2xl border border-slate-200 bg-white p-2 min-[430px]:grid-cols-3 sm:sticky sm:top-20 sm:flex sm:flex-wrap">
        {showApprovals && <a href="#persetujuan-member" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-blue-700 px-3 py-2.5 text-center text-[13px] font-semibold text-white">Persetujuan Member{memberLoginRequests.length ? ` (${memberLoginRequests.length})` : ''}</a>}
        {canOperateBrand && <a href="#kelola-member" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-slate-100 px-3 py-2.5 text-center text-[13px] font-semibold text-slate-800 hover:bg-slate-200">Kelola Member</a>}
        {isOwner && <a href="#kelola-admin" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-slate-100 px-3 py-2.5 text-center text-[13px] font-semibold text-slate-800 hover:bg-slate-200">Kelola Akses Admin/Brand</a>}
        {canOperateBrand && <a href="#kelola-talent" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-slate-100 px-3 py-2.5 text-center text-[13px] font-semibold text-slate-800 hover:bg-slate-200">Kelola Talent</a>}
        {canOperateBrand && <a href="#lead-whatsapp" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-slate-100 px-3 py-2.5 text-center text-[13px] font-semibold text-slate-800 hover:bg-slate-200">Lead WhatsApp</a>}
        <a href="#akun-saya" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-slate-100 px-3 py-2.5 text-center text-[13px] font-semibold text-slate-800 hover:bg-slate-200">Kelola Akun</a>
        {isOwner && <a href="#panel-owner" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-slate-100 px-3 py-2.5 text-center text-[13px] font-semibold text-slate-800 hover:bg-slate-200">Brand & Lisensi</a>}
        {isTenantManager && <a href="#riwayat-tindakan" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-slate-100 px-3 py-2.5 text-center text-[13px] font-semibold text-slate-800 hover:bg-slate-200">Riwayat Tindakan</a>}
      </nav>

      {canOperateBrand && (<>
      {/* WhatsApp Configuration Bar */}
      <div className="order-8 flex flex-col rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <Phone className="w-6 h-6" />
          </div>
          <div>
            <h3 className="font-extrabold text-slate-900 text-sm">
              Nomor WhatsApp Penerima Lead: <span className="font-mono text-emerald-700 font-bold">+{cleanWa}</span>
            </h3>
            <p className="text-xs text-slate-500">
              Semua klik tombol WhatsApp pada katalog akan dialihkan ke nomor ini.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 w-full sm:w-auto">
          <a
            href={`https://wa.me/${cleanWa}?text=Tes%20Koneksi%20WhatsApp%20PROSS%20INDO`}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => {
              testWaConnectionApi();
            }}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs transition-colors"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>Tes Nomor WA</span>
          </a>

          {isTenantManager ? (
            <button
              onClick={onOpenEditWaModal}
              className="flex-1 sm:flex-none inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Ubah Nomor WA</span>
            </button>
          ) : (
            <span className="inline-flex min-h-11 items-center rounded-lg bg-slate-100 px-3 text-xs font-semibold text-slate-600">
              Ubah nomor WA: khusus SuperAdmin
            </span>
          )}
        </div>
      </div>

      </>)}
      {showApprovals && (
        <div id="persetujuan-member" className="order-4 scroll-mt-24 rounded-2xl border border-blue-200 bg-white p-4 sm:scroll-mt-36 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 mb-5 border-b border-slate-100">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-xl bg-blue-50 text-blue-600">
                <Clock3 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-slate-900 text-base">
                  Persetujuan login member ({memberLoginRequests.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Pastikan orangnya memang member yang Anda kenal. Kode hanya mencocokkan permintaan.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onRefreshMemberLoginRequests}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-bold"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Muat Ulang</span>
            </button>
          </div>

          {memberLoginRequests.length === 0 ? (
            <div className="p-6 text-center text-slate-600 text-xs font-medium">
              Belum ada permintaan login member yang menunggu persetujuan.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {memberLoginRequests.map((request) => (
                <div key={request.id} className="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 truncate">{request.name}</div>
                      <div className="text-xs text-slate-500 truncate">@{request.username}</div>
                    </div>
                    <div className="rounded-xl bg-slate-900 text-white px-3 py-2 text-center shrink-0">
                      <div className="text-[9px] font-bold uppercase tracking-widest text-slate-300">Kode</div>
                      <div className="text-lg font-bold tracking-[0.18em]">{request.matching_code.slice(0, 3)} {request.matching_code.slice(3)}</div>
                    </div>
                  </div>
                  <div className="text-xs text-slate-500 leading-relaxed">
                    <div>Waktu: {new Date(request.created_at).toLocaleString('id-ID')}</div>
                    <div>Kedaluwarsa: {new Date(request.expires_at).toLocaleTimeString('id-ID')}</div>
                    {request.ip_address && <div>IP: {request.ip_address}</div>}
                    {request.user_agent && <div className="truncate" title={request.user_agent}>Perangkat: {request.user_agent}</div>}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={decidingRequestId === request.id}
                      onClick={() => setApproveConfirmation(request)}
                      className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                    >
                      {decidingRequestId === request.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                      <span>Setujui</span>
                    </button>
                    <button
                      type="button"
                      disabled={decidingRequestId === request.id}
                      onClick={() => handleDecideRequest(request.id, 'reject')}
                      className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                    >
                      <Ban className="w-3.5 h-3.5" />
                      <span>Tolak</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {canOperateBrand && <div className="order-8"><PwaPushControls /></div>}
      {isOwner && <LicensePanel />}
      <div id="akun-saya" className="order-9 scroll-mt-24 rounded-2xl border border-slate-200 bg-white p-4 sm:scroll-mt-36 sm:p-6">
        <div className="flex items-center gap-3 pb-4 mb-5 border-b border-slate-100">
          <div className="p-2 rounded-xl bg-slate-900 text-white">
            <KeyRound className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-bold text-slate-900 text-base">Kelola Akun Saya</h3>
            <p className="text-xs text-slate-500">
              Username saat ini: <strong>{currentUser.username}</strong>. Password lama wajib diisi; sesi lain akan dicabut.
            </p>
          </div>
        </div>

        <form onSubmit={handleChangeCredentialsSubmit} autoComplete="off" className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Password lama</span>
            <input
            type="password"
            required
            autoComplete="off"
            name="prossindo-current-password-check"
            data-lpignore="true"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            placeholder="Password lama..."
            className="min-h-11 w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm outline-none focus:border-blue-600"
          />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Username baru (opsional)</span>
            <input
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            value={newUsername}
            onChange={(e) => setNewUsername(e.target.value)}
            placeholder="Username baru (opsional)..."
            className="min-h-11 w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm outline-none focus:border-blue-600"
          />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Password baru (opsional, min. 12 karakter)</span>
            <input
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="Password baru kuat (opsional, min. 12 karakter)..."
            className="min-h-11 w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm outline-none focus:border-blue-600"
          />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Ulangi password baru</span>
            <input
            type="password"
            autoComplete="new-password"
            value={confirmNewPassword}
            onChange={(e) => setConfirmNewPassword(e.target.value)}
            placeholder="Ulangi password baru..."
            className="min-h-11 w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm outline-none focus:border-blue-600"
          />
          </label>
          <button
            type="submit"
            disabled={changingCredentials || !currentPassword || (!newUsername.trim() && !newPassword)}
            className="md:col-span-2 py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            {changingCredentials ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
            <span>Simpan Kredensial Baru</span>
          </button>
        </form>
      </div>

      {canOperateBrand && (<>
      {/* SECTION 1: KELOLA TALENTA FREELANCER (SUPABASE STORAGE) */}
      <div id="kelola-talent" className="order-6 grid scroll-mt-24 grid-cols-1 items-start gap-6 sm:scroll-mt-36 lg:grid-cols-12">
        {/* Form Tambah / Edit Talent */}
        <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 lg:col-span-5">
          <div className="flex items-center justify-between pb-4 mb-5 border-b border-slate-100">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-blue-50 text-blue-600">
                {editingId ? <Edit3 className="w-5 h-5" /> : <Plus className="w-5 h-5" />}
              </div>
              <div>
                <h3 className="font-bold text-slate-900 text-base">
                  {editingId ? 'Edit Data Talent' : 'Tambah Talent Baru'}
                </h3>
                {editingId && (
                  <p className="text-xs text-slate-500">
                    Mengubah ID: {editingId}
                  </p>
                )}
              </div>
            </div>

            {editingId && (
              <button
                type="button"
                onClick={resetFreelancerForm}
                className="text-xs font-bold text-slate-500 hover:text-slate-800 flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Batal</span>
              </button>
            )}
          </div>

          <form onSubmit={handleSubmitFreelancer} className="space-y-4">
            <div>
              <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                Nama talent *
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder=""
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 focus:border-blue-600 focus:ring-2 focus:ring-blue-100 outline-none text-xs sm:text-sm"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 min-[430px]:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                  Lokasi / Kota
                </label>
                <input
                  type="text"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder=""
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 focus:border-blue-600 focus:ring-2 focus:ring-blue-100 outline-none text-xs sm:text-sm"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                  Status Ketersediaan
                </label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 focus:border-blue-600 focus:ring-2 focus:ring-blue-100 outline-none text-xs sm:text-sm bg-white"
                >
                  <option value="Available">Tersedia</option>
                  <option value="Busy">Penuh</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                Layanan / keahlian
              </label>
              <input
                type="text"
                value={service}
                onChange={(e) => setService(e.target.value)}
                placeholder=""
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 focus:border-blue-600 focus:ring-2 focus:ring-blue-100 outline-none text-xs sm:text-sm"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                Deskripsi profil talent
              </label>
              <textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder=""
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 focus:border-blue-600 focus:ring-2 focus:ring-blue-100 outline-none text-xs sm:text-sm resize-none"
              />
            </div>

            {/* Unggah Gambar ke Supabase Storage */}
            <div>
              <label className="mb-1.5 block text-sm font-semibold text-slate-700.5 flex items-center justify-between">
                <span>Foto talent (maks. 5 foto)</span>
              </label>

              {/* Upload Drop Area */}
              <div
                role="button"
                tabIndex={0}
                aria-label="Pilih foto talent"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onClick={() => fileInputRef.current?.click()}
                className={`border-2 border-dashed rounded-2xl p-4 text-center cursor-pointer transition-colors ${
                  uploadError
                    ? 'border-red-300 bg-red-50/40 hover:bg-red-50/70'
                    : 'border-slate-200 hover:border-blue-500 bg-slate-50 hover:bg-blue-50/30'
                }`}
              >
                <UploadCloud className={`w-7 h-7 mx-auto mb-1.5 ${uploadError ? 'text-red-500' : 'text-blue-500'}`} />
                <p className="text-xs font-bold text-slate-700">
                  Klik untuk pilih foto dari perangkat
                </p>
                <p className="text-xs text-slate-600 mt-0.5">
                  Format: JPEG, PNG, WEBP &bull; Maksimal 5MB per file
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => handleFilesSelected(e.target.files)}
                  className="hidden"
                />
              </div>

              {/* Notifikasi Error Validasi Gambar */}
              {uploadError && (
                <div className="mt-2.5 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-start gap-2 animate-fadeIn">
                  <AlertCircle className="w-4 h-4 shrink-0 text-red-500 mt-0.5" />
                  <div className="flex-1 leading-relaxed">
                    <p className="font-bold">Gagal Mengunggah Foto</p>
                    <p className="text-xs text-red-600 mt-0.5">{uploadError}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setUploadError(null)}
                    className="text-red-400 hover:text-red-600 p-0.5"
                    title="Tutup pesan"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Thumbnails of existing and newly selected photos */}
              {(existingImages.length > 0 || newImageFiles.length > 0) && (
                <div className="mt-3 flex flex-wrap gap-2.5">
                  {/* Existing Images */}
                  {existingImages.map((url, idx) => (
                    <div key={`exist-${idx}`} className="relative h-20 w-20 overflow-hidden rounded-xl border border-slate-200">
                      <img src={url} alt="" className="w-full h-full object-cover" />
                      <button
                        type="button"
                        onClick={() => setExistingImages(existingImages.filter((_, i) => i !== idx))}
                        className="absolute right-1 top-1 flex h-11 w-11 items-center justify-center rounded-full bg-red-700 text-white shadow"
                        title="Hapus foto ini"
                        aria-label="Hapus foto ini"
                      >
                        <Trash2 className="w-4 h-4 text-white" />
                      </button>
                    </div>
                  ))}

                  {/* New Images */}
                  {newImageFiles.map((item, idx) => (
                    <div key={`new-${idx}`} className="relative h-20 w-20 overflow-hidden rounded-xl border-2 border-blue-500">
                      <img src={item.image} alt="" className="w-full h-full object-cover" />
                      <span className="absolute bottom-0 inset-x-0 bg-blue-600 text-white text-xs font-semibold text-center py-0.5">
                        Baru
                      </span>
                      <button
                        type="button"
                        onClick={() => setNewImageFiles(newImageFiles.filter((_, i) => i !== idx))}
                        className="absolute right-1 top-1 flex h-11 w-11 items-center justify-center rounded-full bg-red-700 text-white shadow"
                        title="Hapus foto ini"
                        aria-label="Hapus foto ini"
                      >
                        <Trash2 className="w-4 h-4 text-white" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-2 flex gap-2">
              {editingId && (
                <button
                  type="button"
                  onClick={resetFreelancerForm}
                  className="py-3 px-4 rounded-xl border border-slate-200 text-slate-600 font-bold text-xs hover:bg-slate-50 transition-colors"
                >
                  Batal
                </button>
              )}
              <button
                type="submit"
                disabled={savingFreelancer || !name.trim()}
                className="flex-1 py-3 px-5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-md shadow-blue-500/20 flex items-center justify-center gap-1.5 transition-all disabled:opacity-50"
              >
                {savingFreelancer ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Menyimpan & Upload Gambar...</span>
                  </>
                ) : (
                  <>
                    <Save className="w-4 h-4" />
                    <span>{editingId ? 'Simpan Pembaruan' : 'Tambah ke Katalog'}</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </div>

        {/* Tabel Daftar Talent */}
        <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 lg:col-span-7">
          <div className="flex items-center justify-between pb-4 mb-4 border-b border-slate-100">
            <div>
              <h3 className="font-bold text-slate-900 text-base">
                Daftar Talent ({freelancers.length})
              </h3>
              <p className="text-xs text-slate-500">
                Talent yang tampil di katalog member.
              </p>
            </div>
          </div>

          {freelancers.length === 0 ? (
            <div className="p-8 text-center text-slate-600 text-xs font-medium">
              Belum ada talent. Isi formulir untuk menambahkan.
            </div>
          ) : (
            <>
            <div className="space-y-3 sm:hidden">
              {freelancers.map((f) => {
                let imgs: string[] = [];
                if (Array.isArray(f.images)) {
                  imgs = f.images;
                } else if (typeof f.images === 'string') {
                  try { imgs = JSON.parse(f.images); } catch(e) { imgs = [f.images]; }
                }
                const thumb = imgs[0] || talentPlaceholder;
                return (
                  <article key={f.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="flex gap-3">
                      <img src={thumb} alt="" className="h-16 w-16 shrink-0 rounded-lg bg-slate-100 object-cover" />
                      <div className="min-w-0 flex-1">
                        <h4 className="break-words font-semibold text-slate-900">{f.name}</h4>
                        <p className="mt-0.5 break-words text-sm text-slate-600">{f.service || 'Jasa umum'}</p>
                        <p className="break-words text-sm text-slate-500">{f.location || 'Indonesia'}</p>
                        <span className={`mt-2 inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${f.status === 'Available' ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'}`}>
                          {f.archived_at ? 'Arsip' : f.status === 'Available' ? 'Tersedia' : 'Penuh'}
                        </span>
                      </div>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <button type="button" onClick={() => handleEditFreelancer(f)} className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700">
                        <Edit3 className="h-4 w-4" /> Edit
                      </button>
                      <button type="button" onClick={() => onArchiveFreelancer(f.id, !f.archived_at)} className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700">
                        {f.archived_at ? 'Pulihkan' : 'Arsip'}
                      </button>
                      {isTenantManager && (
                        <button type="button" onClick={() => setDeleteConfirmation({ type: 'talent', id: f.id, name: f.name })} className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 text-sm font-semibold text-red-700">
                          <Trash2 className="h-4 w-4" /> Hapus permanen
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-100 text-slate-600 font-bold uppercase tracking-wider text-xs">
                    <th className="pb-3 pr-3">Foto & Nama</th>
                    <th className="pb-3 px-3">Layanan</th>
                    <th className="pb-3 px-3">Lokasi</th>
                    <th className="pb-3 px-3">Status</th>
                    <th className="pb-3 pl-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {freelancers.map((f) => {
                    let imgs: string[] = [];
                    if (Array.isArray(f.images)) {
                      imgs = f.images;
                    } else if (typeof f.images === 'string') {
                      try { imgs = JSON.parse(f.images); } catch(e) { imgs = [f.images]; }
                    }
                    const thumb = imgs[0] || talentPlaceholder;

                    return (
                      <tr key={f.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-3 pr-3">
                          <div className="flex items-center gap-2.5">
                            <img src={thumb} alt="" className="w-9 h-9 rounded-lg object-cover shrink-0 bg-slate-100" />
                            <span className="font-bold text-slate-900 truncate max-w-[130px]">{f.name}</span>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-slate-600 font-medium truncate max-w-[120px]">
                          {f.service}
                        </td>
                        <td className="py-3 px-3 text-slate-500 truncate max-w-[90px]">
                          {f.location}
                        </td>
                        <td className="py-3 px-3">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold ${
                            f.status === 'Available' ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'
                          }`}>
                            {f.archived_at ? 'Arsip' : f.status === 'Available' ? 'Tersedia' : 'Penuh'}
                          </span>
                        </td>
                        <td className="py-3 pl-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              onClick={() => handleEditFreelancer(f)}
                              className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-600 hover:bg-blue-50 hover:text-blue-700"
                              title="Edit"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button onClick={() => onArchiveFreelancer(f.id, !f.archived_at)} className="inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-semibold text-slate-700 hover:bg-slate-100">
                              {f.archived_at ? 'Pulihkan' : 'Arsip'}
                            </button>
                            {isTenantManager && (
                              <button onClick={() => setDeleteConfirmation({ type: 'talent', id: f.id, name: f.name })} className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-600 hover:bg-red-50 hover:text-red-700" title="Hapus permanen" aria-label="Hapus talent permanen">
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </>
          )}
        </div>
      </div>

      </>)}
      {/* SECTION 2: KELOLA MEMBER (ADMIN & SUPERADMIN) DAN ADMIN (SUPERADMIN) */}
      <div className={`order-5 grid grid-cols-1 max-w-3xl items-start gap-6`}>
        {/* Kelola Akun Admin — hanya SuperAdmin */}
        {isOwner && (
        <div id="kelola-admin" className="order-2 scroll-mt-24 rounded-2xl border border-slate-200 bg-white p-4 sm:scroll-mt-36 sm:p-6">
          <div className="flex items-center gap-3 pb-4 mb-5 border-b border-slate-100">
            <div className="p-2 rounded-xl bg-blue-50 text-blue-600">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-slate-900 text-base">
                Kelola Admin
              </h3>
            </div>
          </div>

          {/* Form Buat Admin Baru */}
          <form onSubmit={handleCreateAdminSubmit} className="mb-6 space-y-3.5 rounded-xl bg-slate-50 p-3 sm:p-4">
            <span className="text-xs font-extrabold text-slate-800 block">
              Tambah admin
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="block">
                <span className="mb-1.5 block text-sm font-semibold text-slate-700">Kode Brand pelanggan</span>
                <input type="text" required autoComplete="off" autoCapitalize="none" autoCorrect="off" value={adminTenantId} onChange={(e) => setAdminTenantId(e.target.value.toLowerCase())} placeholder="pelanggan-satu" className="min-h-11 w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm outline-none focus:border-blue-600" />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-sm font-semibold text-slate-700">Username admin</span>
                <input
                type="text"
                required
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                value={adminUsername}
                onChange={(e) => setAdminUsername(e.target.value)}
                placeholder="Username admin..."
                className="min-h-11 w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm outline-none focus:border-blue-600"
              />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-sm font-semibold text-slate-700">Password admin (min. 12 karakter)</span>
                <input
                type="password"
                required
                autoComplete="new-password"
                value={adminPassword}
                onChange={(e) => setAdminPassword(e.target.value)}
                placeholder="Password kuat min. 12 karakter..."
                className="min-h-11 w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm outline-none focus:border-blue-600"
              />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="block">
                <span className="mb-1.5 block text-sm font-semibold text-slate-700">Nama admin</span>
                <input
                type="text"
                required
                value={adminName}
                onChange={(e) => setAdminName(e.target.value)}
                placeholder="Nama Lengkap..."
                className="min-h-11 w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm outline-none focus:border-blue-600"
              />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-sm font-semibold text-slate-700">Email admin (opsional)</span>
                <input
                type="email"
                autoComplete="off"
                value={adminEmail}
                onChange={(e) => setAdminEmail(e.target.value)}
                placeholder="Email admin (opsional)..."
                className="min-h-11 w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm outline-none focus:border-blue-600"
              />
              </label>
            </div>

            <button
              type="submit"
              disabled={creatingAdmin || !adminUsername.trim() || !adminPassword || !adminName.trim()}
              className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {creatingAdmin ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}
              <span>Buat admin</span>
            </button>
          </form>

          {/* List Admin */}
          <div className="max-h-[32rem] space-y-2 overflow-y-auto pr-1">
            {admins.map((adm) => {
              const isMe = adm.username === currentUser.username;
              const isActive = adm.is_active !== false;
              return (
                <div
                  key={adm.id || adm.username}
                  className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm sm:flex sm:items-center sm:justify-between sm:gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="break-words font-semibold text-slate-900">
                        {adm.name || adm.username}
                      </span>
                      <span className={`rounded px-2 py-1 text-xs font-semibold text-white ${adm.role === 'super_admin' ? 'bg-blue-600' : 'bg-slate-500'}`}>
                        {adm.role === 'super_admin' ? 'SuperAdmin' : 'Admin'}
                      </span>
                      <span className={`rounded px-2 py-1 text-xs font-semibold ${isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'}`}>
                        {isActive ? 'Aktif' : 'Nonaktif'}
                      </span>
                      {isMe && (
                        <span className="rounded px-2 py-1 text-xs font-semibold bg-slate-900 text-white">
                          Sesi Anda
                        </span>
                      )}
                    </div>
                    <p className="mt-1 break-all text-xs text-slate-600">
                      @{adm.username}{adm.email ? ` · ${adm.email}` : ''}
                    </p>
                  </div>

                  {!isMe && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 sm:mt-0 sm:shrink-0">
                      <button
                        type="button"
                        onClick={() => onSetAdminStatus(adm.id, !isActive)}
                        className="inline-flex min-h-11 items-center rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                      >
                        {isActive ? 'Nonaktifkan' : 'Aktifkan'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteConfirmation({ type: 'admin', id: adm.id, name: adm.name || adm.username })}
                        className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-red-200 bg-white text-red-700 hover:bg-red-50"
                        title="Hapus admin"
                        aria-label="Hapus admin"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        )}

        {canOperateBrand && (<>
        {/* Kelola Akun Member — Admin Pelanggan Brand sendiri */}
        <div id="kelola-member" className="order-1 scroll-mt-24 rounded-2xl border border-slate-200 bg-white p-4 sm:scroll-mt-36 sm:p-6">
          <div className="flex items-center gap-3 pb-4 mb-5 border-b border-slate-100">
            <div className="p-2 rounded-xl bg-emerald-50 text-emerald-600">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-slate-900 text-base">
                Kelola Member ({members.length})
              </h3>
            </div>
          </div>

          {!isTenantManager && (
            <p className="mb-4 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
              Anda mengelola member Brand Anda sendiri.
            </p>
          )}

          {/* Form Tambah Member */}
          <form onSubmit={handleCreateMemberSubmit} className="flex flex-col gap-2.5 mb-6">
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">Username member</span>
              <input
              type="text"
              required
              value={newMemberUsername}
              onChange={(e) => setNewMemberUsername(e.target.value)}
              placeholder="Username member..."
              className="min-h-11 w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm outline-none focus:border-emerald-600"
            />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">Nama member</span>
              <input
              type="text"
              value={newMemberName}
              onChange={(e) => setNewMemberName(e.target.value)}
              placeholder="Nama Member"
              className="min-h-11 w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm outline-none focus:border-emerald-600"
            />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">Email member (opsional)</span>
              <input
              type="email"
              value={newMemberEmail}
              onChange={(e) => setNewMemberEmail(e.target.value)}
              placeholder="Email member (opsional, bukan untuk login)"
              className="min-h-11 w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm outline-none focus:border-emerald-600"
            />
            </label>
            <button
              type="submit"
              disabled={creatingMember || !newMemberUsername.trim()}
              className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              {creatingMember ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              <span>Tambah Member</span>
            </button>
          </form>

          {/* List Member */}
          <div className="max-h-[32rem] space-y-2 overflow-y-auto pr-1">
            {members.length === 0 ? (
              <div className="p-6 text-center text-slate-600 text-xs">
                Belum ada data member terdaftar.
              </div>
            ) : (
              members.map((m) => {
                const isActive = m.is_active !== false;
                return (
                  <div
                    key={m.id || m.username}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm sm:flex sm:items-center sm:justify-between sm:gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="break-words font-semibold text-slate-900">{m.name || m.username}</span>
                        <span className={`rounded px-2 py-1 text-xs font-semibold ${isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'}`}>
                          {isActive ? 'Aktif' : 'Nonaktif'}
                        </span>
                      </div>
                      <p className="mt-1 break-all text-xs text-slate-600">
                        @{m.username}{m.email ? ` · ${m.email}` : ''}{m.created_by_username ? ` · Dibuat oleh @${m.created_by_username} (${m.created_by_role === 'super_admin' ? 'SuperAdmin' : 'Admin'})` : ' · Pembuat belum tercatat'}
                      </p>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2 sm:mt-0 sm:shrink-0">
                      {m.id !== undefined && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEditMember(m)}
                            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => onSetMemberStatus(m.id!, !isActive)}
                            className="inline-flex min-h-11 items-center rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-emerald-50 hover:text-emerald-700"
                          >
                            {isActive ? 'Nonaktifkan' : 'Aktifkan'}
                          </button>
                          <button
                            type="button"
                            onClick={() => onRevokeMemberSessions(m.id!)}
                            className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-amber-50 hover:text-amber-700"
                            title="Cabut semua sesi member"
                            aria-label="Cabut semua sesi member"
                          >
                            <LogOut className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                      {isTenantManager ? (
                        <button
                          type="button"
                          onClick={() => m.id !== undefined && setDeleteConfirmation({ type: 'member', id: m.id, name: m.name || m.username })}
                          className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-red-200 bg-white text-red-700 hover:bg-red-50"
                          title="Hapus member"
                          aria-label="Hapus member"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <span className="inline-flex min-h-11 items-center rounded-lg bg-slate-100 px-3 text-xs font-semibold text-slate-500" title="Penghapusan member hanya dapat dilakukan SuperAdmin">
                          Hapus: SuperAdmin
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
        </>)}
      </div>

      {isTenantManager && (
        <section id="riwayat-tindakan" className="order-10 scroll-mt-24 rounded-2xl border border-slate-200 bg-white p-4 sm:scroll-mt-36 sm:p-6">
          <h2 className="text-base font-bold text-slate-900">Riwayat Tindakan</h2>
          <p className="mt-1 text-xs text-slate-500">100 tindakan sensitif terakhir. Data sensitif seperti nomor WhatsApp dan token tidak ditampilkan.</p>
          {loading ? (
            <p className="py-8 text-center text-sm text-slate-500" role="status">Memuat riwayat tindakan...</p>
          ) : auditLogs.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-500">Belum ada riwayat tindakan tercatat.</p>
          ) : (
            <div className="mt-4 max-h-[32rem] divide-y divide-slate-100 overflow-y-auto pr-1">
              {auditLogs.map((entry) => (
                <article key={entry.id} className="py-3 text-sm">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <strong className="break-all text-slate-900">{entry.action}</strong>
                    <time className="text-xs text-slate-500">{entry.created_at ? new Date(entry.created_at).toLocaleString('id-ID') : '-'}</time>
                  </div>
                  <p className="mt-1 break-words text-xs leading-relaxed text-slate-600">
                    {entry.actor_username || 'Sistem'}{entry.actor_role ? ` (${entry.actor_role})` : ''}
                    {entry.target_type ? ` · ${entry.target_type}` : ''}
                    {entry.target_id ? ` #${entry.target_id}` : ''}
                    {entry.result ? ` · ${entry.result}` : ''}
                  </p>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {canOperateBrand && (<>
      {/* SECTION 3: RIWAYAT LEAD WHATSAPP */}
      <div id="lead-whatsapp" className="order-7 scroll-mt-24 rounded-2xl border border-slate-200 bg-white p-4 sm:scroll-mt-36 sm:p-6">
        <div className="flex items-center justify-between pb-4 mb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-emerald-50 text-emerald-600">
              <MessageCircle className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-slate-900 text-base">
                Riwayat Lead ({waLeads.length})
              </h3>
              <p className="text-xs text-slate-500">
                Log pengunjung & member yang telah menghubungi Admin WhatsApp via katalog
              </p>
            </div>
          </div>

          <button
            onClick={handleRefreshLeadsClick}
            disabled={refreshingLeads}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-bold transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshingLeads ? 'animate-spin' : ''}`} />
            <span>Muat Ulang</span>
          </button>
        </div>

        {waLeads.length === 0 ? (
          <div className="p-8 text-center text-slate-600 text-xs font-medium">
            Belum ada data lead WhatsApp yang tercatat.
          </div>
        ) : (
          <>
            {/* Tampilan Mobile: Kartu Responsif Khusus Layar HP (Tanpa perlu geser tabel ke samping) */}
            <div className="block space-y-3 lg:hidden">
              {waLeads.map((lead) => (
                <div
                  key={lead.id || `${lead.member_name}-${lead.talent_name}`}
                  className="p-4 rounded-2xl bg-slate-50/80 border border-slate-200/80 space-y-2.5 text-xs shadow-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-xs text-slate-600 font-medium block">
                        {lead.created_at ? new Date(lead.created_at).toLocaleString('id-ID') : '-'}
                      </span>
                      <h4 className="font-extrabold text-slate-900 text-sm mt-0.5">
                        {lead.member_name}
                      </h4>
                    </div>
                    {lead.id && (<>
                      <button
                        onClick={() => onArchiveLead(lead.id!, !lead.archived_at)}
                        className="min-h-11 rounded-lg px-3 text-sm font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        {lead.archived_at ? 'Pulihkan' : 'Arsip'}
                      </button>
                      {isTenantManager && <button type="button" onClick={() => setDeleteConfirmation({ type: 'lead', id: lead.id!, name: `Lead "${lead.talent_name}" dari ${lead.member_name}` })} className="min-h-11 rounded-lg px-3 text-sm font-semibold text-red-700 hover:bg-red-50">Hapus permanen</button>}
                    </>)}
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-200/50">
                    <div>
                      <span className="text-xs text-slate-600 block">Talenta Tujuan:</span>
                      <span className="font-bold text-blue-600 text-xs truncate block">
                        {lead.talent_name}
                      </span>
                    </div>
                    <div>
                      <span className="text-xs text-slate-600 block">Layanan:</span>
                      <span className="font-medium text-slate-700 text-xs truncate block">
                        {lead.service}
                      </span>
                    </div>
                  </div>

                  {lead.reference && (
                    <div className="bg-white p-2.5 rounded-xl border border-slate-200/60 text-xs text-slate-600 leading-relaxed">
                      <span className="font-semibold text-slate-700 block mb-0.5">Catatan / Kebutuhan:</span>
                      {lead.reference}
                    </div>
                  )}

                  <div className="pt-1 flex items-center justify-between">
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">
                      <CheckCircle2 className="w-3 h-3" />
                      {lead.archived_at ? 'Arsip' : 'Terkirim ke WA'}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* Tampilan Desktop/Tablet: Tabel Rapi Tradisional */}
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-slate-600 font-bold uppercase tracking-wider text-xs">
                    <th className="pb-3 pr-3">Waktu</th>
                    <th className="pb-3 px-3">Nama Pengirim</th>
                    <th className="pb-3 px-3">Talenta Tujuan</th>
                    <th className="pb-3 px-3">Layanan</th>
                    <th className="pb-3 px-3">Catatan / Proyek</th>
                    <th className="pb-3 px-3">Status</th>
                    <th className="pb-3 pl-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {waLeads.map((lead) => (
                    <tr key={lead.id || `${lead.member_name}-${lead.talent_name}`} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 pr-3 text-slate-600 whitespace-nowrap">
                        {lead.created_at ? new Date(lead.created_at).toLocaleString('id-ID') : '-'}
                      </td>
                      <td className="py-3 px-3 font-bold text-slate-900 whitespace-nowrap">
                        {lead.member_name}
                      </td>
                      <td className="py-3 px-3 font-semibold text-blue-600 whitespace-nowrap">
                        {lead.talent_name}
                      </td>
                      <td className="py-3 px-3 text-slate-600 whitespace-nowrap">
                        {lead.service}
                      </td>
                      <td className="py-3 px-3 text-slate-500 max-w-xs truncate">
                        {lead.reference}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">
                          <CheckCircle2 className="w-3 h-3" />
                          {lead.archived_at ? 'Arsip' : 'Terkirim ke WA'}
                        </span>
                      </td>
                      <td className="py-3 pl-3 text-right whitespace-nowrap">
                        {lead.id && (<>
                          <button
                            onClick={() => onArchiveLead(lead.id!, !lead.archived_at)}
                            className="min-h-11 rounded-lg px-3 text-sm font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            {lead.archived_at ? 'Pulihkan' : 'Arsip'}
                          </button>
                          {isTenantManager && <button type="button" onClick={() => setDeleteConfirmation({ type: 'lead', id: lead.id!, name: `Lead "${lead.talent_name}" dari ${lead.member_name}` })} className="min-h-11 rounded-lg px-3 text-sm font-semibold text-red-700 hover:bg-red-50">Hapus permanen</button>}
                        </>)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      </>)}
      {/* Modal Konfirmasi Hapus Data (Aman, Iframe-friendly) */}
      {approveConfirmation && (
        <div ref={approveModalRef} tabIndex={-1} className="modal-safe-padding animate-fadeIn fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/60 outline-none" role="dialog" aria-modal="true" aria-labelledby="approve-member-title">
          <div className="my-auto max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white p-5 shadow-xl sm:p-7">
            <h3 id="approve-member-title" className="text-base font-bold text-slate-900">Konfirmasi persetujuan login</h3>
            <div className="mt-4 space-y-2 rounded-xl bg-slate-50 p-4 text-sm text-slate-700">
              <p>Nama: <strong className="text-slate-900">{approveConfirmation.name}</strong></p>
              <p>Username: <strong className="text-slate-900">@{approveConfirmation.username}</strong></p>
              <p>Kode pencocokan: <strong className="tracking-[0.18em] text-slate-900">{approveConfirmation.matching_code.slice(0, 3)} {approveConfirmation.matching_code.slice(3)}</strong></p>
            </div>
            <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm leading-relaxed text-amber-900">
              Kode hanya mencocokkan permintaan, bukan bukti identitas. Setujui hanya bila Anda mengenali peminta lewat jalur yang dikenal dan ia menyebutkan kode ini lebih dulu.
            </p>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" disabled={decidingRequestId === approveConfirmation.id} onClick={() => setApproveConfirmation(null)} className="min-h-11 rounded-lg border border-slate-200 px-4 text-sm font-semibold text-slate-700 disabled:opacity-50">Batal</button>
              <button type="button" disabled={decidingRequestId === approveConfirmation.id} onClick={async () => { const id = approveConfirmation.id; const ok = await handleDecideRequest(id, 'approve'); if (ok) setApproveConfirmation(null); }} className="min-h-11 rounded-lg bg-emerald-700 px-4 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">
                {decidingRequestId === approveConfirmation.id ? 'Menyetujui...' : 'Ya, saya kenali peminta'}
              </button>
            </div>
          </div>
        </div>
      )}

      {editingMember && (
        <div ref={editMemberModalRef} tabIndex={-1} className="modal-safe-padding animate-fadeIn fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/60 outline-none" role="dialog" aria-modal="true" aria-labelledby="edit-member-title">
          <div className="my-auto max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white p-5 shadow-xl sm:p-7">
            <h3 id="edit-member-title" className="text-base font-bold text-slate-900">Edit member</h3>
            <div className="mt-4 space-y-4">
              <label className="block">
                <span className="mb-1.5 block text-sm font-semibold text-slate-700">Nama member</span>
                <input value={editMemberName} onChange={(e) => { setEditMemberName(e.target.value); setMemberEditConfirmIdentity(false); }} className="min-h-11 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm outline-none focus:border-emerald-600" />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-sm font-semibold text-slate-700">Username</span>
                <input value={editMemberUsername} disabled={!isTenantManager} onChange={(e) => { setEditMemberUsername(e.target.value); setMemberEditConfirmIdentity(false); }} className="min-h-11 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm outline-none focus:border-emerald-600 disabled:bg-slate-100 disabled:text-slate-500" />

              </label>
              <label className="block">
                <span className="mb-1.5 block text-sm font-semibold text-slate-700">Email (opsional)</span>
                <input type="email" value={editMemberEmail} disabled={!isTenantManager} onChange={(e) => { setEditMemberEmail(e.target.value); setMemberEditConfirmIdentity(false); }} className="min-h-11 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm outline-none focus:border-emerald-600 disabled:bg-slate-100 disabled:text-slate-500" />

              </label>
              {memberEditConfirmIdentity && (
                <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm leading-relaxed text-amber-900">
                  Username/email akan berubah. Sesi member yang sedang aktif akan dicabut dan member harus meminta persetujuan login lagi dengan username terbaru. Tekan tombol konfirmasi untuk melanjutkan.
                </p>
              )}
            </div>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" disabled={savingMemberEdit} onClick={() => setEditingMember(null)} className="min-h-11 rounded-lg border border-slate-200 px-4 text-sm font-semibold text-slate-700 disabled:opacity-50">Batal</button>
              <button type="button" disabled={savingMemberEdit} onClick={handleSaveMemberEdit} className="min-h-11 rounded-lg bg-emerald-700 px-4 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">
                {savingMemberEdit ? 'Menyimpan...' : memberEditConfirmIdentity ? 'Ya, ubah dan cabut sesi' : 'Simpan perubahan'}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteConfirmation && (
        <div ref={deleteModalRef} tabIndex={-1} className="modal-safe-padding animate-fadeIn fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/60 outline-none" role="dialog" aria-modal="true" aria-labelledby="delete-confirm-title">
          <div
            className="my-auto max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white p-5 shadow-xl sm:p-7"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                  <AlertCircle className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="delete-confirm-title" className="font-extrabold text-slate-900 text-base">
                    Konfirmasi Hapus Data
                  </h3>
                  <p className="text-xs text-slate-500 capitalize">
                    {deleteConfirmation.type === 'talent' ? 'Hapus Talent dari Database' :
                     deleteConfirmation.type === 'admin' ? 'Hapus Akun Admin' :
                     deleteConfirmation.type === 'member' ? 'Hapus Akun Member' : 'Hapus Riwayat Lead'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => !deletingConfirm && setDeleteConfirmation(null)}
                disabled={deletingConfirm}
                className="p-1.5 text-slate-600 hover:text-slate-600 rounded-xl hover:bg-slate-100 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="py-5 text-xs sm:text-sm text-slate-600 leading-relaxed">
              <p>
                Apakah Anda yakin ingin menghapus <strong className="text-slate-900 font-bold break-all">{deleteConfirmation.name}</strong> dari database Supabase?
              </p>
              {deleteConfirmation.type === 'talent' && (
                <p className="mt-2 text-xs text-red-600 bg-red-50 p-2.5 rounded-xl border border-red-100">
                  Berkas foto terkait di Supabase Storage (bucket <em>freelancer-images</em>) juga akan dibersihkan secara otomatis.
                </p>
              )}
            </div>

            <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-slate-100">
              <button
                type="button"
                disabled={deletingConfirm}
                onClick={() => setDeleteConfirmation(null)}
                className="px-4 py-2.5 rounded-xl border border-slate-200 text-slate-600 font-bold text-xs hover:bg-slate-50 transition-colors"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={deletingConfirm}
                onClick={handleExecuteDelete}
                className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs shadow-md shadow-red-500/20 flex items-center justify-center gap-1.5 transition-all disabled:opacity-50"
              >
                {deletingConfirm ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Menghapus...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Ya, Hapus Data</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
