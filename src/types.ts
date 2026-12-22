export interface Freelancer {
  id: number | string;
  name: string;
  location: string;
  status: 'Available' | 'Busy' | string;
  service: string;
  description: string;
  images: string[] | string;
  created_at?: string;
  archived_at?: string | null;
}

export interface Member {
  id?: number | string;
  username: string;
  name?: string;
  email?: string | null;
  is_active?: boolean;
  created_at?: string;
  created_by_username?: string | null;
  created_by_role?: 'admin' | 'super_admin' | null;
}

export type AdminRole = 'super_admin' | 'admin';

export interface AdminAccount {
  id: number | string;
  email?: string;
  username: string;
  name?: string;
  role: AdminRole;
  is_active?: boolean;
  tenant_id?: string;
  createdAt?: string | null;
}

export interface AdminSession {
  access_token: string;
  token?: string;
  user: {
    id?: string | number;
    email?: string;
    name?: string;
    username: string;
    role: AdminRole;
    is_active?: boolean;
    must_change_password?: boolean;
    tenant_id?: string;
    is_owner?: boolean;
  };
}

export interface CurrentUser {
  role: 'member' | AdminRole;
  tenant_id?: string;
  active_tenant_id?: string;
  is_owner?: boolean;
  must_change_password?: boolean;
  email?: string;
  username: string;
  name: string;
}

export interface MemberLoginRequest {
  id: string;
  member_id: string;
  username: string;
  name: string;
  matching_code: string;
  ip_address?: string;
  user_agent?: string;
  created_at: string;
  expires_at: string;
}

export interface WaLead {
  id?: number | string;
  member_name: string;
  talent_name: string;
  service: string;
  reference: string;
  status?: string;
  created_at?: string;
  archived_at?: string | null;
}

export interface ToastMessage {
  id: string;
  message: string;
  type: 'success' | 'error' | 'info';
}


export interface AuditLogEntry {
  id: number | string;
  created_at?: string | null;
  actor_username?: string;
  actor_role?: string;
  action: string;
  target_type?: string;
  target_id?: string;
  result?: string;
}


export interface LicenseStatus {
  status: 'active' | 'grace' | 'expired' | 'disabled' | string;
  canUse: boolean;
  tenantSlug: string;
  tenantName?: string;
  plan?: string | null;
  expiresAt?: string | null;
  graceEndsAt?: string | null;
  isPlatformOwner?: boolean;
  legacy?: boolean;
}
