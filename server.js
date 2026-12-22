import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { createClient } from '@supabase/supabase-js';
import * as webPush from 'web-push';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
export const DEFAULT_TENANT_SLUG = 'pross-indo';
// D-021: hanya satu paket; transaksi/pembayaran terjadi di luar aplikasi,
// Owner mengaktifkan lisensi Brand yang sudah membayar secara manual.
export const SINGLE_PLAN = 'standard';
export function normalizeTenantSlug(value, fallback = DEFAULT_TENANT_SLUG) {
  const slug = String(value || '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{1,62}$/.test(slug) ? slug : fallback;
}
export function isPlatformOwnerAuth(auth) {
  return auth?.role === 'super_admin' && normalizeTenantSlug(auth?.user?.tenant_id) === DEFAULT_TENANT_SLUG;
}
export function resolveTargetTenant(auth, requestedTenant, activeTenant) {
  const ownTenant = normalizeTenantSlug(auth?.user?.tenant_id);
  if (!isPlatformOwnerAuth(auth)) return ownTenant;
  return normalizeTenantSlug(requestedTenant || activeTenant, ownTenant);
}
export function canAccessTenant(auth, tenantId) {
  return isPlatformOwnerAuth(auth) || normalizeTenantSlug(auth?.user?.tenant_id) === normalizeTenantSlug(tenantId);
}
const PORT = 3000;

// Percayai proxy reversibel pertama (NGINX/Cloud Run/Vercel) untuk identifikasi IP yang aman
app.set('trust proxy', 1);

app.use(express.json({ limit: '8mb' }));
app.use(express.urlencoded({ extended: false, limit: '256kb' }));

// CORS Middleware untuk menangani request dari browser / iframe preview
const ALLOWED_ORIGINS = new Set([
  'https://prossindo.vercel.app',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  ...(process.env.ALLOWED_ORIGINS || '').split(',').map(v => v.trim()).filter(Boolean)
]);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  const sameOrigin = origin && req.headers.host && origin === `${req.protocol}://${req.headers.host}`;
  if (origin && (ALLOWED_ORIGINS.has(origin) || sameOrigin)) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Access-Control-Allow-Credentials', 'true');
    res.header('Vary', 'Origin');
  }
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  res.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' https://*.supabase.co; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
  res.header('X-Content-Type-Options', 'nosniff');
  res.header('X-Frame-Options', 'DENY');
  res.header('Referrer-Policy', 'no-referrer');
  res.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (req.path.startsWith('/api/')) res.header('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') {
    return origin && !(ALLOWED_ORIGINS.has(origin) || sameOrigin) ? res.sendStatus(403) : res.sendStatus(200);
  }
  next();
});

// Blokir keras (HTTP 403) permintaan ke file sensitif server, secrets, dan database lokal
app.use((req, res, next) => {
  const parsedPath = (req.path || '').toLowerCase();
  if (
    parsedPath.includes('.env') || 
    parsedPath.includes('server.js') || 
    parsedPath.includes('admins.json') || 
    parsedPath.includes('config.json') ||
    parsedPath.endsWith('package.json') ||
    parsedPath.endsWith('tsconfig.json')
  ) {
    return res.status(403).json({ error: 'Access Denied: Forbidden file' });
  }
  next();
});

// ==========================================
// RATE LIMITERS (express-rate-limit)
// ==========================================

// 1. Batasi login admin maksimal 5 percobaan per 15 menit untuk mencegah brute-force
const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 menit
  max: 5, // Maksimal 5 percobaan
  standardHeaders: true,
  legacyHeaders: false,
  validate: {
    xForwardedForHeader: false,
    forwardedHeader: false,
    trustProxy: false
  },
  message: {
    success: false,
    valid: false,
    message: 'Terlalu banyak percobaan login admin (maksimal 5 kali). Silakan coba lagi setelah 15 menit.'
  }
});

// 2. Batasi permintaan login member dan polling status persetujuan.
function memberLoginRequestRateLimitKey(req) {
  const username = typeof req.body?.username === 'string'
    ? req.body.username.trim().toLowerCase()
    : '';
  const ip = ipKeyGenerator(req.ip || 'unknown-ip');
  return crypto.createHash('sha256').update(`${ip}:${username || 'invalid-username'}`).digest('hex');
}

function memberLoginStatusRateLimitKey(req) {
  const token = typeof req.body?.request_token === 'string'
    ? req.body.request_token.trim()
    : '';
  const ip = ipKeyGenerator(req.ip || 'unknown-ip');
  return crypto.createHash('sha256').update(`${ip}:${token || 'invalid-token'}`).digest('hex');
}

const memberLoginRequestLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: memberLoginRequestRateLimitKey,
  validate: {
    xForwardedForHeader: false,
    forwardedHeader: false,
    trustProxy: false
  },
  message: {
    success: false,
    message: 'Terlalu banyak permintaan masuk. Tunggu sebentar lalu coba lagi.'
  }
});

const memberLoginIpLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => crypto.createHash('sha256').update(`ip:${ipKeyGenerator(req.ip || 'unknown-ip')}`).digest('hex'),
  validate: { xForwardedForHeader: false, forwardedHeader: false, trustProxy: false },
  message: { success: false, message: 'Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.' }
});
const memberLoginDeviceLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => crypto.createHash('sha256').update(`device:${typeof req.body?.device_id === 'string' ? req.body.device_id : 'invalid-device'}`).digest('hex'),
  validate: { xForwardedForHeader: false, forwardedHeader: false, trustProxy: false },
  message: { success: false, message: 'Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.' }
});
// Perlambatan bertahap untuk username salah, per IP+perangkat saja.
// Username tidak dikunci global agar member sah tidak ikut terkunci.
const wrongUsernameAttempts = new Map();
async function delayWrongUsername(req) {
  const key = crypto.createHash('sha256')
    .update(`${ipKeyGenerator(req.ip || 'unknown-ip')}:${typeof req.body?.device_id === 'string' ? req.body.device_id : ''}`)
    .digest('hex');
  const now = Date.now();
  const entry = wrongUsernameAttempts.get(key);
  const count = entry && now - entry.at < 10 * 60 * 1000 ? entry.count + 1 : 1;
  wrongUsernameAttempts.set(key, { count, at: now });
  if (wrongUsernameAttempts.size > 5000) wrongUsernameAttempts.clear();
  const delayMs = Math.min(2000, (count - 1) * 250);
  if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
}

const memberLoginStatusLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: memberLoginStatusRateLimitKey,
  validate: {
    xForwardedForHeader: false,
    forwardedHeader: false,
    trustProxy: false
  },
  message: {
    success: false,
    status: 'pending',
    message: 'Status permintaan belum dapat diperiksa. Tunggu sebentar.'
  }
});

// 3. Batasi endpoint wa_leads / pendaftaran lead maksimal 10 permintaan per menit untuk mencegah spam database
const waLeadsLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 menit
  max: 10, // Maksimal 10 permintaan
  standardHeaders: true,
  legacyHeaders: false,
  validate: {
    xForwardedForHeader: false,
    forwardedHeader: false,
    trustProxy: false
  },
  message: {
    data: null,
    error: {
      message: 'Terlalu banyak permintaan pembuatan lead WhatsApp (maksimal 10 per menit). Harap tunggu 1 menit.'
    }
  }
});

const sensitiveLimiter = rateLimit({windowMs:60*1000,max:60,standardHeaders:true,legacyHeaders:false,validate:{xForwardedForHeader:false,forwardedHeader:false,trustProxy:false},message:{success:false,message:'Terlalu banyak permintaan. Tunggu sebentar.'}});
const mutationLimiter = rateLimit({windowMs:60*1000,max:30,standardHeaders:true,legacyHeaders:false,validate:{xForwardedForHeader:false,forwardedHeader:false,trustProxy:false},message:{success:false,message:'Terlalu banyak perubahan. Tunggu sebentar.'}});
const keepaliveLimiter = rateLimit({windowMs:60*60*1000,max:30,standardHeaders:true,legacyHeaders:false,validate:{xForwardedForHeader:false,forwardedHeader:false,trustProxy:false},message:{status:'error',message:'Terlalu banyak permintaan keepalive.'}});
const uploadLimiter = rateLimit({windowMs:60*1000,max:10,standardHeaders:true,legacyHeaders:false,validate:{xForwardedForHeader:false,forwardedHeader:false,trustProxy:false},message:{success:false,message:'Terlalu banyak unggahan. Tunggu sebentar.'}});

// Middleware untuk menerapkan waLeadsLimiter khusus operasi tabel wa_leads
const checkWaLeadsRateLimit = (req, res, next) => {
  const targetTable = String(req.params.table || req.body?.table || req.query?.table || '').toLowerCase();
  if (targetTable === 'wa_leads') {
    return waLeadsLimiter(req, res, next);
  }
  next();
};

function getSupabaseConfig() {
  return {
    supabaseUrl: process.env.SUPABASE_URL || '',
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || ''
  };
}

let supabaseClientInstance = null;

function getSupabaseClient() {
  if (!supabaseClientInstance) {
    const { supabaseUrl, serviceRoleKey } = getSupabaseConfig();
    const key = serviceRoleKey;
    if (supabaseUrl && key && (supabaseUrl.startsWith('http://') || supabaseUrl.startsWith('https://'))) {
      try {
        supabaseClientInstance = createClient(supabaseUrl, key, {
          auth: {
            persistSession: false,
            autoRefreshToken: false
          }
        });
      } catch (e) {
        console.warn('[SUPABASE] Server client creation failed:', e.message);
      }
    }
  }
  return supabaseClientInstance;
}

async function getAppConfigFromDb(tenantId = DEFAULT_TENANT_SLUG) {
  const sb = getSupabaseClient();
  if (!sb) throw new Error('Database belum terkonfigurasi.');
  const { data, error } = await sb.from('admin_config').select('wa_number').eq('tenant_id', tenantId).maybeSingle();
  if (error || !data?.wa_number) throw new Error('Nomor WhatsApp belum terkonfigurasi.');
  return { wa_number: String(data.wa_number).trim() };
}

async function saveAppConfigToDb(waNumber, tenantId = DEFAULT_TENANT_SLUG) {
  const sb = getSupabaseClient();
  if (!sb) throw new Error('Database belum terkonfigurasi.');
  const { data: existing, error: findErr } = await sb.from('admin_config').select('id').eq('tenant_id', tenantId).maybeSingle();
  if (findErr) throw findErr;
  const query = existing
    ? sb.from('admin_config').update({ wa_number: waNumber, updated_at: new Date().toISOString() }).eq('tenant_id', tenantId)
    : sb.from('admin_config').insert([{ tenant_id: tenantId, wa_number: waNumber, updated_at: new Date().toISOString() }]);
  const { data, error } = await query.select('wa_number');
  if (error) throw error;
  return data?.[0] || { wa_number: waNumber };
}

// ==========================================
// SUPABASE STORAGE FOR FREELANCER IMAGES
// Bucket: 'freelancer-images'
// ==========================================

let bucketCheckPromise = null;
async function ensureFreelancerImagesBucket(sb) {
  if (!sb) return;
  if (!bucketCheckPromise) {
    bucketCheckPromise = (async () => {
      try {
        const { data: buckets } = await sb.storage.listBuckets();
        const exists = (buckets || []).some(b => b.name === 'freelancer-images');
        if (!exists) {
          console.log('[STORAGE] Membuat bucket public "freelancer-images" di Supabase...');
          await sb.storage.createBucket('freelancer-images', {
            public: false,
            fileSizeLimit: 10485760, // 10MB
            allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp']
          });
        }
      } catch (e) {
        console.warn('[STORAGE] Pemeriksaan bucket storage:', e.message || e);
      }
    })();
  }
  return bucketCheckPromise;
}

// Unggah data gambar (base64) ke Supabase Storage bucket 'freelancer-images' dan kembalikan URL publik
function detectImageType(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return {mime:'image/jpeg',ext:'jpg'};
  if (buffer.length >= 8 && buffer.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return {mime:'image/png',ext:'png'};
  if (buffer.length >= 12 && buffer.subarray(0,4).toString() === 'RIFF' && buffer.subarray(8,12).toString() === 'WEBP') return {mime:'image/webp',ext:'webp'};
  return null;
}
function storagePathFromImageValue(value) {
  if (typeof value !== 'string') return null;
  let path = '';
  if (value.startsWith('storage://freelancer-images/')) path = value.slice('storage://freelancer-images/'.length);
  else if (value.includes('/freelancer-images/')) path = value.split('/freelancer-images/')[1].split('?')[0];
  else return null;
  try { path = decodeURIComponent(path); } catch { return null; }
  return /^([a-z0-9][a-z0-9-]{1,62}\/)?freelancer-[a-f0-9]{32}\.(jpg|png|webp)$/.test(path) ? path : null;
}
async function signedImageUrl(sb, value, tenantId = DEFAULT_TENANT_SLUG) {
  const path = storagePathFromImageValue(value);
  if (!path || !sb) return value;
  const pathTenant = path.includes('/') ? path.split('/')[0] : DEFAULT_TENANT_SLUG;
  if (pathTenant !== normalizeTenantSlug(tenantId)) return null;
  const {data,error} = await sb.storage.from('freelancer-images').createSignedUrl(path, 3600);
  return error ? value : (data?.signedUrl || value);
}
async function signFreelancerImages(sb, rows) {
  if (!Array.isArray(rows)) return rows;
  return Promise.all(rows.map(async row => {
    if (!row || row.images === undefined) return row;
    let images = row.images;
    if (typeof images === 'string') { try { images = JSON.parse(images); } catch { images = [images]; } }
    if (!Array.isArray(images)) return row;
    return {...row, images: (await Promise.all(images.map(v => signedImageUrl(sb,v,row.tenant_id || DEFAULT_TENANT_SLUG)))).filter(Boolean)};
  }));
}
async function uploadImageToSupabaseStorage(base64Data, sb, preferredName = '', tenantId = DEFAULT_TENANT_SLUG) {
  if (!base64Data || typeof base64Data !== 'string') return null;
  const existingPath = storagePathFromImageValue(base64Data);
  if (existingPath) {
    const pathTenant = existingPath.includes('/') ? existingPath.split('/')[0] : DEFAULT_TENANT_SLUG;
    if (pathTenant !== normalizeTenantSlug(tenantId)) throw new Error('Foto berasal dari tenant lain.');
    return `storage://freelancer-images/${existingPath}`;
  }
  if (base64Data.startsWith('https://')) return base64Data;
  if (!base64Data.startsWith('data:image/')) throw new Error('Format gambar tidak didukung.');
  await ensureFreelancerImagesBucket(sb);
  const matches = base64Data.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!matches) throw new Error('Format gambar tidak didukung.');
  const buffer = Buffer.from(matches[2], 'base64');
  if (!buffer.length || buffer.length > 5 * 1024 * 1024) throw new Error('Ukuran gambar maksimal 5 MB.');
  const detected = detectImageType(buffer);
  if (!detected || detected.mime !== `image/${matches[1]}`) throw new Error('Isi file bukan gambar JPEG, PNG, atau WebP yang valid.');
  const uniqueFilename = `${normalizeTenantSlug(tenantId)}/freelancer-${crypto.randomBytes(16).toString('hex')}.${detected.ext}`;
  const {error} = await sb.storage.from('freelancer-images').upload(uniqueFilename, buffer, {contentType:detected.mime, upsert:false});
  if (error) throw error;
  return `storage://freelancer-images/${uniqueFilename}`;
}

// Helper untuk memastikan semua gambar freelancer disimpan sebagai URL Supabase Storage, bukan Base64
async function processFreelancerImagesForStorage(images, sb, tenantId = DEFAULT_TENANT_SLUG) {
  if (!images || !sb) return images;
  let imgArray = [];
  if (typeof images === 'string') {
    try {
      imgArray = JSON.parse(images);
    } catch (e) {
      imgArray = [images];
    }
  } else if (Array.isArray(images)) {
    imgArray = [...images];
  } else {
    return images;
  }

  const finalUrls = [];
  for (const item of imgArray) {
    if (typeof item === 'string') {
      if (item.startsWith('data:image/')) {
        try {
          const uploadedUrl = await uploadImageToSupabaseStorage(item, sb, '', tenantId);
          if (uploadedUrl) finalUrls.push(uploadedUrl);
        } catch (err) {
          console.warn('[STORAGE] Gagal konversi base64 ke Storage URL:', err.message);
        }
      } else if (storagePathFromImageValue(item)) {
        const path = storagePathFromImageValue(item);
        const pathTenant = path.includes('/') ? path.split('/')[0] : DEFAULT_TENANT_SLUG;
        if (pathTenant === normalizeTenantSlug(tenantId)) finalUrls.push(`storage://freelancer-images/${path}`);
      } else if (item.startsWith('https://')) {
        finalUrls.push(item);
      }
    }
  }
  return finalUrls;
}

const IS_PRODUCTION = process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production';
const ADMIN_SESSION_SECRET = process.env.ADMIN_SESSION_SECRET || '';

function hasStrongAdminSessionSecret(secret = ADMIN_SESSION_SECRET) {
  const clean = String(secret || '').trim();
  return clean.length >= 32 && !/(placeholder|your[-_]|example|change[-_ ]?me)/i.test(clean);
}

const SESSION_TOKEN_CONFIG = {
  admin: {
    purpose: 'admin-session',
    audience: 'prossindo-admin',
    roles: ['super_admin', 'admin'],
    ttlMs: 24 * 60 * 60 * 1000
  },
  member: {
    purpose: 'member-session',
    audience: 'prossindo-member',
    role: 'member',
    ttlMs: 12 * 60 * 60 * 1000
  }
};

function getSessionSigningKey(purpose) {
  return crypto
    .createHmac('sha256', ADMIN_SESSION_SECRET)
    .update(`prossindo-session:${purpose}:v1`)
    .digest();
}

function signSessionToken(payload, purpose) {
  const dataStr = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSessionSigningKey(purpose))
    .update(`${purpose}.${dataStr}`)
    .digest('hex');
  return `${dataStr}.${signature}`;
}

// Payload dibaca tanpa dipercaya hanya untuk memilih jalur verifikasi.
// Keputusan akses tetap wajib melewati pemeriksaan tanda tangan di bawah.
function readSessionPayload(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    return payload && typeof payload === 'object' ? payload : null;
  } catch (e) {
    return null;
  }
}

function verifySignedSessionToken(token, kind) {
  const config = SESSION_TOKEN_CONFIG[kind];
  if (!config || !token || typeof token !== 'string' || !hasStrongAdminSessionSecret()) {
    return null;
  }

  const clean = token.trim();
  const parts = clean.split('.');
  if (parts.length !== 2) return null;

  const [dataStr, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningKey(config.purpose))
    .update(`${config.purpose}.${dataStr}`)
    .digest('hex');

  if (
    sig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(Buffer.from(sig, 'utf8'), Buffer.from(expectedSig, 'utf8'))
  ) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(dataStr, 'base64url').toString('utf8'));
    if (
      !payload ||
      payload.purpose !== config.purpose ||
      payload.aud !== config.audience ||
      (config.roles ? !config.roles.includes(payload.role) : payload.role !== config.role) ||
      !payload.exp ||
      Date.now() >= payload.exp
    ) {
      return null;
    }
    return payload;
  } catch (e) {
    return null;
  }
}

const ADMIN_ROLES = new Set(['super_admin', 'admin']);
const DUMMY_BCRYPT_HASH = '$2b$12$FLX00YHYU3QqiXknxaUbMOyUMeue8FWrgDFX959HEbFQKPTN0z2AS';

function normalizeUsername(value) {
  if (typeof value !== 'string') return null;
  const username = value.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{2,49}$/.test(username) ? username : null;
}

function normalizeOptionalEmail(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const email = value.trim().toLowerCase();
  if (!email) return null;
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ? email
    : undefined;
}

function validateStrongPassword(password, username = '') {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
    return 'Password wajib 12-128 karakter.';
  }
  const categories = [
    /[a-z]/.test(password),
    /[A-Z]/.test(password),
    /\d/.test(password),
    /[^A-Za-z0-9]/.test(password)
  ].filter(Boolean).length;
  if (categories < 3) {
    return 'Password wajib memakai minimal tiga jenis karakter: huruf kecil, huruf besar, angka, atau simbol.';
  }
  if (username && password.toLowerCase().includes(String(username).toLowerCase())) {
    return 'Password tidak boleh memuat username.';
  }
  if (/^(password|admin|superadmin|prossindo|123456|qwerty)/i.test(password)) {
    return 'Password terlalu mudah ditebak. Gunakan frasa sandi yang unik.';
  }
  return null;
}

function isAdminRole(role) {
  return ADMIN_ROLES.has(role);
}

function generateSessionToken(adminData) {
  if (!hasStrongAdminSessionSecret()) {
    throw new Error('Konfigurasi sesi admin belum aman.');
  }
  if (!isAdminRole(adminData.role)) {
    throw new Error('Role admin tidak valid.');
  }
  const config = SESSION_TOKEN_CONFIG.admin;
  const now = Date.now();
  const payload = {
    id: adminData.id,
    username: adminData.username || '',
    email: adminData.email || '',
    name: adminData.name || adminData.username || '',
    role: adminData.role,
    tenant_id: normalizeTenantSlug(adminData.tenant_id),
    session_version: Number(adminData.session_version || 1),
    purpose: config.purpose,
    aud: config.audience,
    iat: now,
    exp: now + config.ttlMs
  };
  const token = signSessionToken(payload, config.purpose);

  return token;
}

function verifyServerSessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const clean = token.trim();
  if (!hasStrongAdminSessionSecret()) return null;

  const unverifiedPayload = readSessionPayload(clean);
  if (unverifiedPayload?.purpose && unverifiedPayload.purpose !== SESSION_TOKEN_CONFIG.admin.purpose) {
    return null;
  }

  const payload = verifySignedSessionToken(clean, 'admin');
  if (!payload || !isAdminRole(payload.role)) return null;

  const user = {
    id: payload.id,
    username: payload.username,
    email: payload.email,
    name: payload.name,
    role: payload.role,
    tenant_id: payload.tenant_id ? normalizeTenantSlug(payload.tenant_id) : null,
    session_version: Number(payload.session_version || 1)
  };
  return user;
}

function generateMemberSessionToken(memberData) {
  if (!hasStrongAdminSessionSecret()) {
    throw new Error('Konfigurasi sesi member belum aman.');
  }
  const config = SESSION_TOKEN_CONFIG.member;
  const now = Date.now();
  const payload = {
    id: memberData.id,
    username: memberData.username || '',
    name: memberData.name || memberData.username || '',
    email: String(memberData.email || '').trim().toLowerCase(),
    tenant_id: normalizeTenantSlug(memberData.tenant_id),
    session_version: Number(memberData.session_version || 1),
    role: config.role,
    purpose: config.purpose,
    aud: config.audience,
    iat: now,
    exp: now + config.ttlMs
  };
  return {
    token: signSessionToken(payload, config.purpose),
    expiresAt: new Date(payload.exp).toISOString()
  };
}

function verifyMemberSessionToken(token) {
  const payload = verifySignedSessionToken(token, 'member');
  if (!payload) return null;
  return {
    id: payload.id,
    username: payload.username,
    name: payload.name,
    email: payload.email || '',
    tenant_id: payload.tenant_id ? normalizeTenantSlug(payload.tenant_id) : null,
    session_version: Number(payload.session_version || 1),
    role: payload.role
  };
}

async function verifyMemberAuth(req) {
  const token = extractAuthToken(req);
  if (!token || !hasStrongAdminSessionSecret()) return null;

  const unverifiedPayload = readSessionPayload(token);
  if (unverifiedPayload?.purpose !== SESSION_TOKEN_CONFIG.member.purpose) {
    return null;
  }

  const sessionUser = verifyMemberSessionToken(token);
  if (!sessionUser || sessionUser.role !== 'member' || !sessionUser.username) {
    return null;
  }

  const sb = getSupabaseClient();
  if (!sb) return null;

  try {
    const { data, error } = await sb
      .from('members')
      .select('id, username, name, email, is_active, session_version, created_at, tenant_id')
      .eq('id', sessionUser.id);

    if (error || !Array.isArray(data)) return null;

    const foundMember = data.find(member => {
      const sameId = String(member.id) === String(sessionUser.id);
      const sameUsername =
        String(member.username || '').trim().toLowerCase() ===
        String(sessionUser.username || '').trim().toLowerCase();
      const sameSessionVersion =
        Number(member.session_version || 1) === Number(sessionUser.session_version || 1);
      return sameId && sameUsername && sameSessionVersion && member.is_active === true && (!sessionUser.tenant_id || normalizeTenantSlug(member.tenant_id) === sessionUser.tenant_id);
    });

    if (!foundMember) return null;

    return {
      role: 'member',
      user: {
        id: foundMember.id,
        username: foundMember.username,
        name: foundMember.name || foundMember.username,
        email: String(foundMember.email || '').trim().toLowerCase(),
        is_active: true,
        tenant_id: normalizeTenantSlug(foundMember.tenant_id),
        created_at: foundMember.created_at,
        role: 'member'
      }
    };
  } catch (err) {
    console.error('[AUTH] Kesalahan saat verifikasi sesi member:', err.message || err);
    return null;
  }
}

async function verifyAnyAuth(req) {
  const payload = readSessionPayload(extractAuthToken(req));
  if (payload?.purpose === SESSION_TOKEN_CONFIG.member.purpose) {
    return verifyMemberAuth(req);
  }
  return verifyAdminAuth(req);
}

function extractAuthToken(req) {
  const cookies = parseCookies(req);
  return cookies.prossindo_admin_session || cookies.prossindo_member_session || null;
}

const extractAdminToken = extractAuthToken;
function parseCookies(req) {
  return Object.fromEntries(String(req.headers.cookie || '').split(';').map(v=>v.trim()).filter(Boolean).map(v=>{const i=v.indexOf('=');return [v.slice(0,i),decodeURIComponent(v.slice(i+1))];}));
}
function setSessionCookie(res, kind, token) {
  const maxAge = kind === 'admin' ? 24*60*60 : 12*60*60;
  res.append('Set-Cookie', `prossindo_${kind}_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${IS_PRODUCTION ? '; Secure' : ''}`);
}
function clearSessionCookies(res) {
  for (const kind of ['admin','member']) res.append('Set-Cookie', `prossindo_${kind}_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${IS_PRODUCTION ? '; Secure' : ''}`);
}
async function auditLog(req, actor, action, targetType, targetId, result='success') {
  try {
    const sb=getSupabaseClient(); if(!sb) return;
    await sb.from('security_audit_log').insert([{tenant_id:normalizeTenantSlug(actor?.tenant_id),actor_id:String(actor?.id||''),actor_username:actor?.username||'',actor_role:actor?.role||'',action,target_type:targetType,target_id:String(targetId||''),result,ip_address:String(req.ip||''),user_agent:String(req.headers['user-agent']||'').slice(0,500)}]);
  } catch {}
}

async function verifyAdminAuth(req) {
  const token = extractAuthToken(req);
  if (!token || !hasStrongAdminSessionSecret()) return null;

  const unverifiedPayload = readSessionPayload(token);
  if (
    unverifiedPayload?.purpose &&
    unverifiedPayload.purpose !== SESSION_TOKEN_CONFIG.admin.purpose
  ) {
    return null;
  }

  const sb = getSupabaseClient();
  if (!sb) return null;

  const sessionUser = verifyServerSessionToken(token);
  if (!sessionUser || !isAdminRole(sessionUser.role)) return null;

  try {
    let { data: adminRows, error: dbError } = await sb
      .from('admins')
      .select('id, username, email, name, role, is_active, session_version, must_change_password, tenant_id')
      .eq('id', sessionUser.id);
    if (dbError && /must_change_password/i.test(dbError.message || '')) {
      ({ data: adminRows, error: dbError } = await sb
        .from('admins')
        .select('id, username, email, name, role, is_active, session_version, tenant_id')
        .eq('id', sessionUser.id));
    }

    if (dbError || !Array.isArray(adminRows)) return null;

    const matchedAdmin = adminRows.find(admin =>
      String(admin.id) === String(sessionUser.id) &&
      String(admin.username || '').trim().toLowerCase() ===
        String(sessionUser.username || '').trim().toLowerCase() &&
      admin.role === sessionUser.role &&
      admin.is_active === true &&
      (!sessionUser.tenant_id || normalizeTenantSlug(admin.tenant_id) === sessionUser.tenant_id) &&
      Number(admin.session_version || 1) === Number(sessionUser.session_version || 1)
    );

    if (!matchedAdmin) return null;

    return {
      role: matchedAdmin.role,
      isSuperAdmin: matchedAdmin.role === 'super_admin',
      mustChangePassword: matchedAdmin.must_change_password === true,
      user: {
        id: matchedAdmin.id,
        email: matchedAdmin.email || '',
        username: matchedAdmin.username || '',
        name: matchedAdmin.name || matchedAdmin.username || '',
        role: matchedAdmin.role,
        tenant_id: normalizeTenantSlug(matchedAdmin.tenant_id),
        is_owner: matchedAdmin.role === 'super_admin' && normalizeTenantSlug(matchedAdmin.tenant_id) === DEFAULT_TENANT_SLUG,
        is_active: true,
        session_version: Number(matchedAdmin.session_version || 1),
        must_change_password: matchedAdmin.must_change_password === true
      }
    };
  } catch (err) {
    console.error('[AUTH] Kesalahan saat memeriksa sesi admin:', err.message || err);
    return null;
  }
}

async function requireAdminAuth(req, res, { superOnly = false, allowMustChangePassword = false } = {}) {
  const auth = await verifyAdminAuth(req);
  if (!auth) {
    res.status(401).json({ success: false, message: 'Akses ditolak. Sesi admin aktif diperlukan.' });
    return null;
  }
  if (auth.mustChangePassword && !allowMustChangePassword) {
    res.status(403).json({ success: false, code: 'MUST_CHANGE_PASSWORD', message: 'Ganti password sementara terlebih dahulu sebelum memakai dashboard.' });
    return null;
  }
  if (superOnly && auth.role !== 'super_admin') {
    res.status(403).json({ success: false, message: 'Akses ditolak. Hanya SuperAdmin yang dapat melakukan tindakan ini.' });
    return null;
  }
  return auth;
}

// Keputusan Angga: operasional Brand (member/talent/lead/nomor WA) hanya
// Admin Pelanggan. Owner hanya Panel Owner, Kelola Admin, Akun Saya, audit,
// dan agregat aman Panel Owner. Persetujuan Member juga bukan bagian Owner.
const OWNER_OPERATIONAL_TABLES = ['members', 'freelancers', 'wa_leads', 'admin_config'];
function rejectOwnerOperational(auth, res) {
  if (!isPlatformOwnerAuth(auth)) return false;
  res.status(403).json({ success: false, data: null, error: { message: 'Bagian operasional Brand hanya untuk Admin Pelanggan Brand tersebut.' }, message: 'Bagian operasional Brand hanya untuk Admin Pelanggan Brand tersebut.' });
  return true;
}
function targetTenantForRequest(req, auth) {
  const requested = req.query?.tenant_id || req.query?.tenant || req.body?.tenant_id || req.body?.tenant_slug;
  const active = parseCookies(req).prossindo_active_tenant;
  return resolveTargetTenant(auth, requested, active);
}
function rejectMustChangePassword(auth, res) {
  if (!auth?.mustChangePassword) return false;
  res.status(403).json({ success: false, code: 'MUST_CHANGE_PASSWORD', message: 'Ganti password sementara terlebih dahulu sebelum memakai dashboard.' });
  return true;
}


// Fondasi SaaS: satu deployment saat ini melayani tenant dari TENANT_SLUG
// (default pross-indo). Data lama diberi tenant_id; isolasi query penuh
// diaktifkan bertahap. Lisensi tenant induk aktif tanpa kedaluwarsa.
export function evaluateLicenseStatus({ tenant, license, subscription } = {}, now = Date.now()) {
  if (!tenant || tenant.status === 'disabled' || !license || license.status === 'disabled' ||
      ['disabled', 'canceled'].includes(subscription?.status)) {
    return { status: 'disabled', canUse: false, tenantSlug: tenant?.slug || DEFAULT_TENANT_SLUG, tenantName: tenant?.name || 'PROSS INDO', plan: license?.plan || null, expiresAt: license?.expires_at || null, graceEndsAt: null };
  }
  const expiresAt = license.expires_at || subscription?.current_period_end || null;
  if (!expiresAt) {
    return { status: 'active', canUse: true, tenantSlug: tenant.slug, tenantName: tenant.name || tenant.slug, plan: license.plan, expiresAt: null, graceEndsAt: null, isPlatformOwner: Boolean(tenant.is_platform_owner) };
  }
  const expiryMs = new Date(expiresAt).getTime();
  const graceEndsMs = expiryMs + Number(license.grace_days || 0) * 86400000;
  const status = now <= expiryMs ? 'active' : now <= graceEndsMs ? 'grace' : 'expired';
  return {
    status,
    canUse: status !== 'expired',
    tenantSlug: tenant.slug,
    tenantName: tenant.name || tenant.slug,
    plan: license.plan,
    expiresAt: new Date(expiryMs).toISOString(),
    graceEndsAt: new Date(graceEndsMs).toISOString(),
    isPlatformOwner: Boolean(tenant.is_platform_owner)
  };
}

const licenseStatusCache = new Map();
async function getLicenseStatusForTenant(tenantSlugInput = DEFAULT_TENANT_SLUG) {
  const tenantSlug = normalizeTenantSlug(tenantSlugInput);
  const cached = licenseStatusCache.get(tenantSlug);
  if (cached && Date.now() - cached.at < 30000) return cached.value;
  const sb = getSupabaseClient();
  if (!sb) return { status: 'active', canUse: true, tenantSlug, plan: 'legacy', expiresAt: null, graceEndsAt: null, legacy: true };
  const [tenantRes, licenseRes, subRes] = await Promise.all([
    sb.from('tenants').select('slug,name,status,is_platform_owner').eq('slug', tenantSlug).maybeSingle(),
    sb.from('licenses').select('id,tenant_slug,plan,status,expires_at,grace_days').eq('tenant_slug', tenantSlug).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    sb.from('subscriptions').select('id,tenant_slug,license_id,plan,status,current_period_end').eq('tenant_slug', tenantSlug).order('created_at', { ascending: false }).limit(1).maybeSingle()
  ]);
  const error = tenantRes.error || licenseRes.error || subRes.error;
  if (error) {
    if (/tenants|licenses|subscriptions|does not exist|schema cache|PGRST205/i.test(error.message || '')) {
      return { status: 'active', canUse: true, tenantSlug, plan: 'legacy', expiresAt: null, graceEndsAt: null, legacy: true };
    }
    return { status: 'disabled', canUse: false, tenantSlug, plan: null, expiresAt: null, graceEndsAt: null };
  }
  const value = evaluateLicenseStatus({ tenant: tenantRes.data, license: licenseRes.data, subscription: subRes.data });
  licenseStatusCache.set(tenantSlug, { at: Date.now(), value });
  return value;
}
async function getCurrentLicenseStatus(req, auth) {
  const tenantSlug = auth ? targetTenantForRequest(req, auth) : DEFAULT_TENANT_SLUG;
  return getLicenseStatusForTenant(tenantSlug);
}

app.use(async (req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  const exempt = ['/api/health', '/api/keepalive', '/api/auth/verify', '/api/auth/logout', '/api/admin/login', '/api/member/login-request', '/api/member/login-request/status', '/api/admin/me/credentials', '/api/license/status'];
  if (exempt.includes(req.path) || req.path.startsWith('/api/owner/')) return next();
  if (!extractAuthToken(req)) return next();
  const auth = await verifyAnyAuth(req);
  if (!auth || isPlatformOwnerAuth(auth)) return next();
  const license = await getLicenseStatusForTenant(auth.user.tenant_id);
  if (!license.canUse) {
    return res.status(402).json({ success: false, code: 'LICENSE_EXPIRED', message: 'Langganan Brand berakhir. Hubungi pemilik lisensi untuk perpanjangan.', license });
  }
  return next();
});

app.get('/api/license/status', sensitiveLimiter, async (req, res) => {
  const auth = await verifyAnyAuth(req);
  if (!auth) return res.status(401).json({ success: false, message: 'Sesi aktif diperlukan.' });
  return res.json({ success: true, license: await getCurrentLicenseStatus(req, auth), tenant_id: targetTenantForRequest(req, auth), is_owner: isPlatformOwnerAuth(auth) });
});

async function requirePlatformOwner(req, res) {
  const auth = await requireAdminAuth(req, res, { superOnly: true });
  if (!auth) return null;
  if (!isPlatformOwnerAuth(auth)) {
    res.status(403).json({ success: false, message: 'Panel pemilik lisensi hanya untuk SuperAdmin Owner platform.' });
    return null;
  }
  return auth;
}

app.post('/api/owner/active-tenant', mutationLimiter, async (req, res) => {
  const auth = await requirePlatformOwner(req, res);
  if (!auth) return;
  const tenantSlug = normalizeTenantSlug(req.body?.tenant_id || req.body?.tenant_slug, '');
  if (!tenantSlug) return res.status(400).json({ success: false, message: 'Brand tidak valid.' });
  const sb = getSupabaseClient();
  const { data: tenant, error } = await sb.from('tenants').select('slug').eq('slug', tenantSlug).maybeSingle();
  if (error || !tenant) return res.status(404).json({ success: false, message: 'Brand tidak ditemukan.' });
  res.append('Set-Cookie', `prossindo_active_tenant=${encodeURIComponent(tenantSlug)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${24*60*60}${IS_PRODUCTION ? '; Secure' : ''}`);
  await auditLog(req, { ...auth.user, role: auth.role, tenant_id: tenantSlug }, 'owner.active_tenant', 'tenant', tenantSlug);
  return res.json({ success: true, tenant_id: tenantSlug, message: 'Brand aktif dipilih.' });
});

app.get('/api/owner/licenses', sensitiveLimiter, async (req, res) => {
  const auth = await requirePlatformOwner(req, res);
  if (!auth) return;
  const sb = getSupabaseClient();
  if (!sb) return res.status(503).json({ success: false, message: 'Database belum terkonfigurasi.' });
  const [tenantsRes, licensesRes, subscriptionsRes, adminsRes, membersRes, talentsRes, leadsRes, requestsRes, auditRes, configRes] = await Promise.all([
    sb.from('tenants').select('slug,name,status,is_platform_owner,created_at').order('created_at'),
    sb.from('licenses').select('id,tenant_slug,plan,status,starts_at,expires_at,grace_days').order('created_at', { ascending: false }),
    sb.from('subscriptions').select('id,tenant_slug,license_id,plan,status,current_period_start,current_period_end').order('created_at', { ascending: false }),
    sb.from('admins').select('tenant_id,is_active'),
    sb.from('members').select('tenant_id,is_active'),
    sb.from('freelancers').select('tenant_id,archived_at'),
    sb.from('wa_leads').select('tenant_id,created_at,archived_at'),
    sb.from('member_login_requests').select('tenant_id,status,created_at'),
    sb.from('security_audit_log').select('tenant_id,action,result,created_at').order('created_at', { ascending: false }).limit(500),
    sb.from('admin_config').select('tenant_id,wa_number')
  ]);
  if (tenantsRes.error || licensesRes.error || subscriptionsRes.error) return res.status(503).json({ success: false, message: 'Migrasi SaaS belum dijalankan.' });
  const tenants = tenantsRes.data || [], licenses = licensesRes.data || [], subscriptions = subscriptionsRes.data || [];
  const rows = (result) => Array.isArray(result?.data) ? result.data : [];
  const since7d = Date.now() - 7 * 86400000;
  const items = tenants.map((tenant) => {
    const license = licenses.find((row) => row.tenant_slug === tenant.slug) || null;
    const subscription = subscriptions.find((row) => row.tenant_slug === tenant.slug) || null;
    const evaluated = evaluateLicenseStatus({ tenant, license, subscription });
    const own = (list) => list.filter((row) => normalizeTenantSlug(row.tenant_id) === tenant.slug);
    const audit = own(rows(auditRes));
    const activity = {
      admins: own(rows(adminsRes)).filter((row) => row.is_active).length,
      members: own(rows(membersRes)).filter((row) => row.is_active).length,
      talents: own(rows(talentsRes)).filter((row) => !row.archived_at).length,
      leads7d: own(rows(leadsRes)).filter((row) => !row.archived_at && new Date(row.created_at).getTime() >= since7d).length,
      pendingApprovals: own(rows(requestsRes)).filter((row) => row.status === 'pending').length,
      actions7d: audit.filter((row) => new Date(row.created_at).getTime() >= since7d).length,
      failedActions7d: audit.filter((row) => row.result && row.result !== 'success' && new Date(row.created_at).getTime() >= since7d).length,
      lastActivityAt: audit[0]?.created_at || null,
      waConfigured: own(rows(configRes)).some((row) => Boolean(row.wa_number))
    };
    const issues = [];
    if (!tenant.is_platform_owner && evaluated.status === 'expired') issues.push('Lisensi berakhir');
    if (!tenant.is_platform_owner && evaluated.status === 'grace') issues.push('Masa tenggang lisensi');
    if (!tenant.is_platform_owner && evaluated.status === 'disabled') issues.push('Brand nonaktif');
    if (activity.pendingApprovals > 0) issues.push(`${activity.pendingApprovals} persetujuan member menunggu`);
    if (!tenant.is_platform_owner && activity.admins === 0) issues.push('Belum ada admin aktif');
    if (!activity.waConfigured) issues.push('Nomor WhatsApp belum diatur');
    if (activity.failedActions7d > 0) issues.push(`${activity.failedActions7d} tindakan gagal 7 hari terakhir`);
    return { tenant, brand: tenant, license, subscription, evaluated, activity, issues };
  });
  return res.json({ success: true, plan: SINGLE_PLAN, items });
});

// Pantau lihat-saja khusus Owner: katalog + member Brand terpilih.
// Tanpa email member, tanpa mutasi. Mutasi operasional Owner tetap 403.
app.get('/api/owner/monitor', sensitiveLimiter, async (req, res) => {
  const auth = await requirePlatformOwner(req, res);
  if (!auth) return;
  const slug = normalizeTenantSlug(req.query?.tenant_id || req.query?.tenant_slug, '');
  if (!slug) return res.status(400).json({ success: false, message: 'Pilih Brand yang akan dipantau.' });
  const sb = getSupabaseClient();
  if (!sb) return res.status(503).json({ success: false, message: 'Database belum terkonfigurasi.' });
  const { data: tenant } = await sb.from('tenants').select('slug,name,status').eq('slug', slug).maybeSingle();
  if (!tenant) return res.status(404).json({ success: false, message: 'Brand tidak ditemukan.' });
  const [{ data: catalog, error: catalogError }, { data: members, error: memberError }] = await Promise.all([
    sb.from('freelancers').select('id,name,location,status,service,description,images,archived_at,tenant_id').eq('tenant_id', slug).order('created_at', { ascending: false }).limit(200),
    sb.from('members').select('id,username,name,is_active,created_at,tenant_id').eq('tenant_id', slug).order('created_at', { ascending: false }).limit(200)
  ]);
  if (catalogError || memberError) return res.status(503).json({ success: false, message: 'Data pantauan belum dapat dimuat.' });
  return res.json({
    success: true, readOnly: true, tenant,
    catalog: await signFreelancerImages(sb, catalog || []),
    members: (members || []).map((m) => ({ id: m.id, username: m.username, name: m.name, is_active: m.is_active, created_at: m.created_at }))
  });
});

// Ubah nama Brand (Kode Brand tidak diubah: terikat data, lisensi, sesi).
app.post('/api/owner/tenants/:tenantSlug/rename', mutationLimiter, async (req, res) => {
  const auth = await requirePlatformOwner(req, res);
  if (!auth) return;
  const slug = normalizeTenantSlug(req.params.tenantSlug, '');
  const name = String(req.body?.name || '').trim().slice(0, 120);
  if (!slug || !name) return res.status(400).json({ success: false, message: 'Nama Brand wajib diisi.' });
  if (slug === DEFAULT_TENANT_SLUG) return res.status(409).json({ success: false, message: 'Nama Brand induk tidak diubah dari panel ini.' });
  const sb = getSupabaseClient();
  if (!sb) return res.status(503).json({ success: false, message: 'Database belum terkonfigurasi.' });
  const { data, error } = await sb.from('tenants').update({ name, updated_at: new Date().toISOString() }).eq('slug', slug).eq('is_platform_owner', false).select('slug,name,status');
  if (error || !data?.length) return res.status(404).json({ success: false, message: 'Brand tidak ditemukan.' });
  await auditLog(req, { ...auth.user, role: auth.role, tenant_id: slug }, 'owner.brand.rename', 'tenant', slug);
  return res.json({ success: true, message: `Nama Brand diubah menjadi ${name}. Kode Brand tetap ${slug}.`, tenant: data[0] });
});

app.post('/api/owner/tenants', mutationLimiter, async (req, res) => {
  const auth = await requirePlatformOwner(req, res);
  if (!auth) return;
  const slug = String(req.body?.slug || '').trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '');
  const name = String(req.body?.name || '').trim().slice(0, 120);
  const plan = SINGLE_PLAN; // D-021: pilihan paket lain diabaikan server
  const months = Math.min(60, Math.max(1, Number(req.body?.months || 1)));
  const graceDays = Math.min(90, Math.max(0, Number(req.body?.grace_days ?? 7)));
  if (!name) return res.status(400).json({ success: false, message: 'Nama Brand wajib diisi.' });
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(slug)) return res.status(400).json({ success: false, message: 'Kode Brand wajib minimal 2 karakter: huruf kecil, angka, atau strip. Contoh: brand-satu.' });
  if (!Number.isFinite(months) || !Number.isFinite(graceDays)) return res.status(400).json({ success: false, message: 'Masa lisensi atau tenggang tidak valid.' });
  const sb = getSupabaseClient();
  if (!sb) return res.status(503).json({ success:false, message:'Database belum terkonfigurasi.' });
  let pendingAdmin = null;
  if (Boolean(req.body?.admin_username) !== Boolean(req.body?.admin_password)) {
    return res.status(400).json({ success:false, message:'Username dan password sementara admin Brand wajib diisi berpasangan, atau kosongkan keduanya.' });
  }
  if (req.body?.admin_username || req.body?.admin_password) {
    const adminUsername = normalizeUsername(req.body.admin_username);
    const adminName = String(req.body.admin_name || adminUsername || '').trim().slice(0, 100);
    const adminEmail = normalizeOptionalEmail(req.body.admin_email);
    const passwordError = !adminUsername ? 'Username admin pelanggan tidak valid.' : validateStrongPassword(req.body.admin_password, adminUsername);
    if (passwordError || !adminName || adminEmail === undefined) {
      return res.status(400).json({ success:false, message:passwordError || 'Data admin pelanggan tidak valid.' });
    }
    const { data: owners, error: ownerError } = await sb.from('admins').select('id,username,tenant_id').ilike('username', escapeLikePattern(adminUsername));
    if (ownerError || !Array.isArray(owners)) return res.status(503).json({ success:false, message:'Gagal memeriksa username admin.' });
    if (owners.some(a=>String(a.username||'').trim().toLowerCase()===adminUsername && normalizeTenantSlug(a.tenant_id)!==slug)) {
      return res.status(409).json({ success:false, message:'Username admin sudah digunakan. Buat username yang berbeda.' });
    }
    pendingAdmin = { adminUsername, adminName, adminEmail };
  }
  const expiresAt = new Date(Date.now() + months * 30 * 86400000).toISOString();
  const passwordHash = pendingAdmin ? await bcrypt.hash(req.body.admin_password, 12) : null;
  // Jalur utama: satu transaksi database (RPC). Retry slug sama melengkapi
  // data sebagian lama tanpa menggandakan.
  const rpc = await sb.rpc('create_brand_with_license', {
    p_slug: slug, p_name: name, p_months: Math.round(months), p_grace_days: Math.round(graceDays),
    p_admin_username: pendingAdmin?.adminUsername || null,
    p_admin_name: pendingAdmin?.adminName || null,
    p_admin_email: pendingAdmin?.adminEmail || null,
    p_admin_password_hash: passwordHash
  });
  if (!rpc.error && rpc.data) {
    licenseStatusCache.clear();
    await auditLog(req, { ...auth.user, role: auth.role, tenant_id: slug }, 'license.create', 'tenant', slug);
    const createdAdmin = rpc.data.admin_id ? { id: rpc.data.admin_id, username: rpc.data.admin_username, tenant_id: slug, role: 'admin' } : null;
    return res.status(201).json({ success: true, message: createdAdmin ? 'Brand, lisensi aktif, dan admin pelanggan dibuat.' : 'Brand dan lisensi aktif dibuat.', tenant: { slug, name, plan, expiresAt: rpc.data.expires_at || expiresAt, graceDays }, admin: createdAdmin });
  }
  if (rpc.error && /brand_platform_reserved/.test(rpc.error.message || '')) {
    return res.status(409).json({ success: false, message: 'Kode Brand itu milik Brand induk/platform dan tidak dapat dibuat ulang.' });
  }
  if (rpc.error && /brand_exists/.test(rpc.error.message || '')) {
    return res.status(409).json({ success: false, message: 'Kode Brand sudah dipakai Brand lama. Nama, status, dan lisensinya tidak diubah. Gunakan daftar Brand di Panel Owner untuk aktivasi/perpanjangan.' });
  }
  if (rpc.error && /admin_exists/.test(rpc.error.message || '')) {
    return res.status(409).json({ success: false, message: 'Admin dengan username itu sudah ada di Brand ini, jadi password baru tidak diterapkan. Gunakan Kelola Admin untuk reset password atau mengaktifkan admin tersebut.' });
  }
  if (rpc.error && /admin_username_taken|23505/.test(`${rpc.error.message || ''} ${rpc.error.code || ''}`)) {
    return res.status(409).json({ success: false, message: 'Username admin sudah digunakan. Buat username yang berbeda.' });
  }
  const rpcMissing = rpc.error && /create_brand_with_license|PGRST202|42883/.test(`${rpc.error.message || ''} ${rpc.error.code || ''}`);
  if (!rpcMissing) return res.status(503).json({ success: false, message: 'Brand belum dapat dibuat. Tidak ada data sebagian yang ditinggalkan; coba lagi.' });
  // P1-10: tanpa RPC atomik, gagal tertutup. Jalur cadangan lama dapat
  // menghapus/mengubah data lama, jadi tidak dipakai.
  return res.status(503).json({ success: false, message: 'Pembuatan Brand memerlukan migrasi database create_brand_with_license. Brand belum dibuat dan tidak ada data yang diubah.' });
});

app.post('/api/owner/licenses/:tenantSlug/:action', mutationLimiter, async (req, res) => {
  const auth = await requirePlatformOwner(req, res);
  if (!auth) return;
  const tenantSlug = String(req.params.tenantSlug || '').trim().toLowerCase();
  const action = req.params.action;
  if (!['extend', 'disable', 'activate'].includes(action)) return res.status(400).json({ success: false, message: 'Aksi lisensi tidak valid.' });
  if (tenantSlug === DEFAULT_TENANT_SLUG && action === 'disable') return res.status(409).json({ success: false, message: 'Brand induk PROSS INDO tidak dapat dinonaktifkan dari panel ini.' });
  const sb = getSupabaseClient();
  let { data: license, error } = await sb.from('licenses').select('id,expires_at,status')
    .eq('tenant_slug', tenantSlug).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) return res.status(503).json({ success: false, message: 'Lisensi Brand belum dapat dibaca.' });
  if (!license) {
    // Pemulihan Brand yang terbuat sebagian: aktivasi membuat lisensi baru.
    const { data: tenant } = await sb.from('tenants').select('slug').eq('slug', tenantSlug).maybeSingle();
    if (!tenant || action === 'disable') return res.status(404).json({ success: false, message: 'Brand tidak ditemukan.' });
    const created = await sb.from('licenses').insert([{ tenant_slug: tenantSlug, plan: SINGLE_PLAN, status: 'disabled', expires_at: new Date().toISOString(), grace_days: 7 }]).select('id,expires_at,status').single();
    if (created.error || !created.data) return res.status(503).json({ success: false, message: 'Lisensi Brand belum dapat dibuat.' });
    license = created.data;
    await sb.from('subscriptions').insert([{ tenant_slug: tenantSlug, license_id: license.id, plan: SINGLE_PLAN, status: 'disabled', current_period_end: license.expires_at }]);
  }
  let update;
  const expired = license.expires_at && new Date(license.expires_at).getTime() <= Date.now();
  if (action === 'activate' && expired && !req.body?.months) {
    return res.status(400).json({ success: false, message: 'Lisensi sudah kedaluwarsa. Pilih lama perpanjangan dulu agar tanggal berakhir baru jelas.' });
  }
  if (action === 'extend' || (action === 'activate' && expired)) {
    const months = Math.min(60, Math.max(1, Number(req.body?.months || 1)));
    const base = Math.max(Date.now(), license.expires_at ? new Date(license.expires_at).getTime() : Date.now());
    update = { status: 'active', expires_at: new Date(base + months * 30 * 86400000).toISOString(), updated_at: new Date().toISOString() };
  } else {
    update = { status: action === 'disable' ? 'disabled' : 'active', updated_at: new Date().toISOString() };
  }
  const { error: updateError } = await sb.from('licenses').update(update).eq('id', license.id);
  if (updateError) return res.status(503).json({ success: false, message: 'Lisensi belum dapat diubah.' });
  await sb.from('subscriptions').update({
    status: action === 'disable' ? 'disabled' : 'active',
    current_period_end: update.expires_at || undefined,
    updated_at: new Date().toISOString()
  }).eq('license_id', license.id);
  await sb.from('tenants').update({ status: action === 'disable' ? 'disabled' : 'active', updated_at: new Date().toISOString() }).eq('slug', tenantSlug);
  licenseStatusCache.clear();
  await auditLog(req, { ...auth.user, role: auth.role, tenant_id: tenantSlug }, `license.${action}`, 'tenant', tenantSlug);
  return res.json({ success: true, message: action === 'extend' || expired ? `Lisensi aktif sampai ${new Date(update.expires_at).toLocaleDateString('id-ID')}.` : action === 'disable' ? 'Lisensi dinonaktifkan.' : 'Lisensi diaktifkan.' });
});

app.use((req,res,next)=>{
  if (['POST','PUT','DELETE','PATCH'].includes(req.method) && req.path.startsWith('/api/') && req.headers.cookie) {
    const origin=req.headers.origin;
    if (origin && !(ALLOWED_ORIGINS.has(origin) || origin === `${req.protocol}://${req.headers.host}`)) return res.status(403).json({success:false,message:'Origin tidak diizinkan.'});
  }
  next();
});

// D-017 Web Push: env VAPID eksplisit didukung. Bila tidak ada, pasangan
// P-256 diturunkan deterministik dari ADMIN_SESSION_SECRET kuat melalui
// HKDF agar pemilik tidak perlu membuat/memasukkan env manual. Private key
// hanya berada di memori server dan tidak pernah dikirim/dicatat.
const P256_ORDER = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
let derivedVapidKeys = null;

export function deriveVapidKeys(secret = ADMIN_SESSION_SECRET) {
  if (!hasStrongAdminSessionSecret(secret)) return null;
  if (secret === ADMIN_SESSION_SECRET && derivedVapidKeys) return derivedVapidKeys;
  const material = Buffer.from(crypto.hkdfSync(
    'sha256',
    Buffer.from(String(secret).trim(), 'utf8'),
    Buffer.from('prossindo-vapid-salt-v1', 'utf8'),
    Buffer.from('prossindo-web-push-vapid-p256-v1', 'utf8'),
    48
  ));
  const scalar = (BigInt(`0x${material.toString('hex')}`) % (P256_ORDER - 1n)) + 1n;
  const privateBytes = Buffer.from(scalar.toString(16).padStart(64, '0'), 'hex');
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(privateBytes);
  const keys = {
    publicKey: ecdh.getPublicKey(null, 'uncompressed').toString('base64url'),
    privateKey: privateBytes.toString('base64url')
  };
  if (secret === ADMIN_SESSION_SECRET) derivedVapidKeys = keys;
  return keys;
}

export function getPushConfig(env = process.env, secret = ADMIN_SESSION_SECRET) {
  const explicitPublicKey = env.VAPID_PUBLIC_KEY || '';
  const explicitPrivateKey = env.VAPID_PRIVATE_KEY || '';
  const subject = env.VAPID_SUBJECT || 'mailto:admin@prossindo.vercel.app';
  if (explicitPublicKey || explicitPrivateKey) {
    // Jangan mencampur pasangan eksplisit setengah dengan turunan.
    if (!explicitPublicKey || !explicitPrivateKey) return { publicKey: '', privateKey: '', subject };
    return { publicKey: explicitPublicKey, privateKey: explicitPrivateKey, subject };
  }
  const derived = deriveVapidKeys(secret);
  return derived ? { ...derived, subject } : { publicKey: '', privateKey: '', subject };
}

export function validatePushSubscription(subscription) {
  const endpoint = typeof subscription?.endpoint === 'string' ? subscription.endpoint.trim() : '';
  const p256dh = typeof subscription?.keys?.p256dh === 'string' ? subscription.keys.p256dh.trim() : '';
  const auth = typeof subscription?.keys?.auth === 'string' ? subscription.keys.auth.trim() : '';
  let parsed;
  try { parsed = new URL(endpoint); } catch { return null; }
  if (parsed.protocol !== 'https:' || endpoint.length > 2048 || !p256dh || p256dh.length > 512 || !auth || auth.length > 512) return null;
  return { endpoint, p256dh, auth };
}

// FCM native APK: nonaktif total bila kredensial Firebase belum dipasang.
// Env: FIREBASE_SERVICE_ACCOUNT_JSON (JSON mentah atau base64) dan opsional
// FIREBASE_PROJECT_ID. Kredensial tidak pernah dikirim ke client/dicatat.
export function getFcmConfig(env = process.env) {
  const raw = String(env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
    const projectId = String(env.FIREBASE_PROJECT_ID || parsed.project_id || '').trim();
    if (!projectId || !parsed.client_email || !parsed.private_key) return null;
    return { projectId, clientEmail: parsed.client_email, privateKey: parsed.private_key };
  } catch { return null; }
}
export function validateFcmToken(token) {
  const value = typeof token === 'string' ? token.trim() : '';
  return /^[A-Za-z0-9_:.\-]{20,4096}$/.test(value) ? value : null;
}
let fcmAccessToken = { value: '', expiresAt: 0 };
async function getFcmAccessToken(config) {
  if (fcmAccessToken.value && Date.now() < fcmAccessToken.expiresAt - 60000) return fcmAccessToken.value;
  const now = Math.floor(Date.now() / 1000);
  const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const unsigned = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({ iss: config.clientEmail, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), config.privateKey).toString('base64url');
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` })
  });
  if (!response.ok) return '';
  const data = await response.json().catch(() => ({}));
  if (!data.access_token) return '';
  fcmAccessToken = { value: data.access_token, expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000 };
  return fcmAccessToken.value;
}
async function sendFcmToAdmins(sb, payload, tenantId, activeAdminIds, onlyAdminId = null) {
  const config = getFcmConfig();
  if (!config || !sb) return { sent: 0, skipped: true };
  const { data: tokens, error } = await sb.from('fcm_tokens').select('id, admin_id, tenant_id, token');
  if (error || !Array.isArray(tokens)) return { sent: 0, skipped: true };
  const accessToken = await getFcmAccessToken(config).catch(() => '');
  if (!accessToken) return { sent: 0, skipped: true };
  let sent = 0;
  await Promise.all(tokens
    .filter((row) => activeAdminIds.has(String(row.admin_id)) && (onlyAdminId || normalizeTenantSlug(row.tenant_id) === normalizeTenantSlug(tenantId)))
    .map(async (row) => {
      try {
        const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}/messages:send`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: {
            token: row.token,
            notification: { title: String(payload.title || 'PROSS INDO'), body: String(payload.body || '') },
            data: { url: String(payload.url || '/'), tag: String(payload.tag || 'prossindo') },
            android: { priority: 'high', notification: { channel_id: 'prossindo_admin', tag: String(payload.tag || 'prossindo') } }
          } })
        });
        if (response.ok) { sent += 1; return; }
        const text = await response.text().catch(() => '');
        if (response.status === 404 || text.includes('UNREGISTERED')) await sb.from('fcm_tokens').delete().eq('id', row.id);
      } catch {}
    }));
  return { sent, skipped: false };
}

async function sendPushToAdmins(payload, tenantId = DEFAULT_TENANT_SLUG, onlyAdminId = null) {
  try {
    const config = getPushConfig();
    const sb = getSupabaseClient();
    if (!sb) return { sent: 0, skipped: true };
    const webConfigured = Boolean(config.publicKey && config.privateKey);
    if (webConfigured) webPush.setVapidDetails(config.subject, config.publicKey, config.privateKey);
    const [{ data: admins, error: adminError }, { data: subscriptions, error: subError }] = await Promise.all([
      sb.from('admins').select('id, tenant_id, role').eq('is_active', true).in('role', ['admin', 'super_admin']),
      sb.from('push_subscriptions').select('id, admin_id, tenant_id, endpoint, p256dh, auth')
    ]);
    if (adminError || subError || !Array.isArray(admins) || !Array.isArray(subscriptions)) return { sent: 0, skipped: true };
    const activeAdminIds = new Set(admins.filter((admin) => onlyAdminId ? String(admin.id) === String(onlyAdminId) : admin.role === 'admin' && normalizeTenantSlug(admin.tenant_id) === normalizeTenantSlug(tenantId)).map((admin) => String(admin.id)));
    let sent = 0;
    if (webConfigured) await Promise.all(subscriptions
      .filter((sub) => activeAdminIds.has(String(sub.admin_id)) && (onlyAdminId || normalizeTenantSlug(sub.tenant_id) === normalizeTenantSlug(tenantId)))
      .map(async (sub) => {
        try {
          await webPush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            JSON.stringify(payload),
            { TTL: 3600, urgency: 'high' }
          );
          sent += 1;
        } catch (error) {
          if (error?.statusCode === 404 || error?.statusCode === 410) {
            await sb.from('push_subscriptions').delete().eq('id', sub.id);
          }
        }
      }));
    const fcm = await sendFcmToAdmins(sb, payload, tenantId, activeAdminIds, onlyAdminId);
    return { sent: sent + fcm.sent, skipped: !webConfigured && fcm.skipped };
  } catch {
    return { sent: 0, skipped: true };
  }
}

app.get('/api/push/config', sensitiveLimiter, async (req, res) => {
  const auth = await requireAdminAuth(req, res);
  if (!auth) return;
  const config = getPushConfig();
  return res.json({ success: true, configured: Boolean(config.publicKey && config.privateKey), fcmConfigured: Boolean(getFcmConfig()), publicKey: config.publicKey || null });
});

app.post('/api/push/subscribe', mutationLimiter, async (req, res) => {
  const auth = await requireAdminAuth(req, res);
  if (!auth) return;
  const subscription = validatePushSubscription(req.body?.subscription);
  if (!subscription) return res.status(400).json({ success: false, message: 'Data langganan notifikasi tidak valid.' });
  const sb = getSupabaseClient();
  if (!sb) return res.status(503).json({ success: false, message: 'Notifikasi belum dapat diaktifkan.' });
  const { error } = await sb.from('push_subscriptions').upsert([{
    tenant_id: normalizeTenantSlug(auth.user.tenant_id),
    admin_id: String(auth.user.id),
    endpoint: subscription.endpoint,
    p256dh: subscription.p256dh,
    auth: subscription.auth,
    user_agent: String(req.headers['user-agent'] || '').slice(0, 500),
    updated_at: new Date().toISOString()
  }], { onConflict: 'endpoint' });
  if (error) return res.status(503).json({ success: false, message: 'Notifikasi belum aktif. Migrasi D-017 mungkin belum dijalankan.' });
  await auditLog(req, { ...auth.user, role: auth.role }, 'push.subscribe', 'admin', auth.user.id);
  return res.json({ success: true, message: 'Notifikasi perangkat ini aktif.' });
});

app.post('/api/push/unsubscribe', mutationLimiter, async (req, res) => {
  const auth = await requireAdminAuth(req, res);
  if (!auth) return;
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
  if (!endpoint || endpoint.length > 2048) return res.status(400).json({ success: false, message: 'Endpoint notifikasi tidak valid.' });
  const sb = getSupabaseClient();
  if (!sb) return res.status(503).json({ success: false, message: 'Notifikasi belum dapat dimatikan.' });
  const { error } = await sb.from('push_subscriptions').delete().eq('endpoint', endpoint).eq('admin_id', String(auth.user.id));
  if (error) return res.status(503).json({ success: false, message: 'Notifikasi belum dapat dimatikan.' });
  await auditLog(req, { ...auth.user, role: auth.role }, 'push.unsubscribe', 'admin', auth.user.id);
  return res.json({ success: true, message: 'Notifikasi perangkat ini dimatikan.' });
});

app.post('/api/push/fcm/register', mutationLimiter, async (req, res) => {
  const auth = await requireAdminAuth(req, res);
  if (!auth) return;
  const token = validateFcmToken(req.body?.token);
  if (!token) return res.status(400).json({ success: false, message: 'Token notifikasi tidak valid.' });
  const sb = getSupabaseClient();
  if (!sb) return res.status(503).json({ success: false, message: 'Notifikasi belum dapat diaktifkan.' });
  const { error } = await sb.from('fcm_tokens').upsert([{
    tenant_id: normalizeTenantSlug(auth.user.tenant_id),
    admin_id: String(auth.user.id),
    token,
    user_agent: String(req.headers['user-agent'] || '').slice(0, 500),
    updated_at: new Date().toISOString()
  }], { onConflict: 'token' });
  if (error) return res.status(503).json({ success: false, message: 'Notifikasi belum aktif. Migrasi FCM mungkin belum dijalankan.' });
  await auditLog(req, { ...auth.user, role: auth.role }, 'push.fcm_register', 'admin', auth.user.id);
  return res.json({ success: true, fcmConfigured: Boolean(getFcmConfig()), message: 'Token notifikasi aplikasi terdaftar.' });
});

app.post('/api/push/fcm/unregister', mutationLimiter, async (req, res) => {
  const auth = await requireAdminAuth(req, res);
  if (!auth) return;
  const token = validateFcmToken(req.body?.token);
  if (!token) return res.status(400).json({ success: false, message: 'Token notifikasi tidak valid.' });
  const sb = getSupabaseClient();
  if (!sb) return res.status(503).json({ success: false, message: 'Notifikasi belum dapat dimatikan.' });
  const { error } = await sb.from('fcm_tokens').delete().eq('token', token).eq('admin_id', String(auth.user.id));
  if (error) return res.status(503).json({ success: false, message: 'Notifikasi belum dapat dimatikan.' });
  await auditLog(req, { ...auth.user, role: auth.role }, 'push.fcm_unregister', 'admin', auth.user.id);
  return res.json({ success: true, message: 'Token notifikasi aplikasi dicabut.' });
});

app.post('/api/push/test', mutationLimiter, async (req, res) => {
  const auth = await requireAdminAuth(req, res);
  if (!auth) return;
  const result = await sendPushToAdmins({
    title: 'PROSS INDO',
    body: 'Notifikasi uji berhasil. Dashboard siap menerima pemberitahuan.',
    tag: 'prossindo-test',
    url: '/?dashboard=approval'
  }, targetTenantForRequest(req, auth), auth.user.id);
  if (result.skipped) return res.status(503).json({ success: false, message: 'Push belum terkonfigurasi atau belum ada langganan aktif.' });
  return res.json({ success: true, sent: result.sent, message: 'Notifikasi uji dikirim.' });
});

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Keepalive Supabase Free: query database ringan nyata, tanpa mengembalikan
// data tabel. Cooldown global per instance mencegah banjir dari IP berganti;
// kegagalan tidak mengaktifkan cooldown. Gagal tertutup agar cron terlihat
// gagal bila database bermasalah.
export const KEEPALIVE_COOLDOWN_MS = 60 * 60 * 1000;
export function isKeepaliveCooldownActive(lastSuccessAt, now = Date.now()) {
  return Number.isFinite(lastSuccessAt) && now - lastSuccessAt < KEEPALIVE_COOLDOWN_MS;
}
let lastKeepaliveSuccessAt = 0;
let keepaliveInFlight = null;

app.get('/api/keepalive', keepaliveLimiter, async (req, res) => {
  if (isKeepaliveCooldownActive(lastKeepaliveSuccessAt)) {
    return res.json({ status: 'ok', timestamp: new Date().toISOString(), cached: true });
  }
  const sb = getSupabaseClient();
  if (!sb) {
    return res.status(503).json({ status: 'error', timestamp: new Date().toISOString() });
  }
  try {
    if (!keepaliveInFlight) {
      const tables = ['admin_config', 'members', 'freelancers'];
      keepaliveInFlight = Promise.all(tables.map(table =>
        sb.from(table).select('id', { count: 'exact', head: true }).limit(1)
      )).finally(() => { keepaliveInFlight = null; });
    }
    const results = await keepaliveInFlight;
    if (results.some(result => result.error)) {
      return res.status(503).json({ status: 'error', timestamp: new Date().toISOString() });
    }
    lastKeepaliveSuccessAt = Date.now();
    return res.json({ status: 'ok', timestamp: new Date().toISOString() });
  } catch {
    return res.status(503).json({ status: 'error', timestamp: new Date().toISOString() });
  }
});

// D-010: identitas member dan nomor WhatsApp penerima lead khusus SuperAdmin.
export function memberCreatorFields(auth = {}) {
  return {
    created_by_username: String(auth.user?.username || auth.username || '').slice(0, 100),
    created_by_role: auth.role === 'super_admin' ? 'super_admin' : 'admin'
  };
}

export function maskMemberEmail(email) {
  const value = String(email || '').trim().toLowerCase();
  if (!value) return value;
  const [local, domain] = value.split('@');
  if (!local || !domain) return '***';
  return `${local.slice(0, 1)}***@${domain}`;
}

export function maskMemberRowsForRole(data, role) {
  if (role === 'super_admin' || !data) return data;
  const mask = (row) => row && Object.hasOwn(row, 'email')
    ? { ...row, email: maskMemberEmail(row.email) }
    : row;
  return Array.isArray(data) ? data.map(mask) : mask(data);
}

export function canDeleteDbTable(role, table, isTenantManager = role === 'super_admin') {
  return isTenantManager && ['freelancers', 'wa_leads', 'members'].includes(table);
}

export function canPerformAdminUpdate(role, table, updateData = {}, isTenantManager = role === 'super_admin') {
  return isTenantManager && ['admin', 'super_admin'].includes(role);
}

// Endpoint status sistem (kredensial Supabase terisolasi dan TIDAK dibocorkan ke client)
app.get('/api/config', (req, res) => {
  const { supabaseUrl } = getSupabaseConfig();
  res.json({
    status: 'connected',
    isolated: true,
  });
});

// Mengambil konfigurasi WhatsApp langsung dari tabel admin_config Supabase
app.get('/api/config/wa', sensitiveLimiter, async (req, res) => {
  const ownerCheck = await verifyAdminAuth(req);
  if (ownerCheck && rejectOwnerOperational(ownerCheck, res)) return;
  const auth = await verifyAnyAuth(req);
  if (!auth) return res.status(401).json({ success: false, message: 'Akses ditolak. Sesi aktif diperlukan.' });
  try {
    const cfg = await getAppConfigFromDb(targetTenantForRequest(req, auth));
    res.json({ wa_number: cfg.wa_number || '' });
  } catch (err) {
    console.error('Error fetching WA config from Supabase:', err.message || err);
    res.status(503).json({ success: false, message: 'Nomor WhatsApp belum dapat dimuat.' });
  }
});

// Menyimpan pembaruan konfigurasi WhatsApp langsung dan penuh ke tabel admin_config Supabase
app.post('/api/config/wa', mutationLimiter, async (req, res) => {
  const adminAuth = await verifyAdminAuth(req);
  if (rejectMustChangePassword(adminAuth, res)) return;
  if (!adminAuth) {
    return res.status(401).json({ success: false, message: 'Akses ditolak. Sesi admin aktif diperlukan.' });
  }
  if (rejectOwnerOperational(adminAuth, res)) return;
  const tenantId = targetTenantForRequest(req, adminAuth);
  if (!canPerformAdminUpdate(adminAuth.role, 'admin_config', { wa_number: true }, true)) {
    return res.status(403).json({ success: false, message: 'Nomor WhatsApp hanya dapat diubah pengelola tenant.' });
  }

  const { wa_number } = req.body || {};
  if (!wa_number) {
    return res.status(400).json({ success: false, message: 'Nomor WhatsApp diperlukan.' });
  }

  const clean = String(wa_number).replace(/[^0-9]/g, '');
  if (clean.length < 8) {
    return res.status(400).json({ success: false, message: 'Nomor WhatsApp minimal 8 angka.' });
  }

  try {
    await saveAppConfigToDb(clean, tenantId);
    await auditLog(req, {...adminAuth.user, role: adminAuth.role, tenant_id: tenantId}, 'admin_config.wa.update', 'admin_config', tenantId);
    res.json({ success: true, wa_number: clean });
  } catch (err) {
    console.error('Error saat menyimpan nomor WhatsApp ke tabel admin_config:', err.message || err);
    res.status(500).json({ 
      success: false, 
      message: 'Gagal memperbarui nomor WhatsApp di database: ' + (err.message || 'Kesalahan server') 
    });
  }
});

// Endpoint verifikasi sesi admin/member di sisi server.
app.post('/api/auth/verify', sensitiveLimiter, async (req, res) => {
  try {
    const token = extractAuthToken(req);

    if (!token) {
      return res.status(401).json({ authenticated: false, message: 'Token otentikasi tidak ditemukan.' });
    }

    if (IS_PRODUCTION && (!hasStrongAdminSessionSecret() || !getSupabaseClient())) {
      return res.status(503).json({
        authenticated: false,
        message: 'Konfigurasi autentikasi belum lengkap.'
      });
    }

    const adminAuth = await verifyAdminAuth(req);
    if (adminAuth && isAdminRole(adminAuth.role)) {
      return res.json({ authenticated: true, role: adminAuth.role, user: { ...adminAuth.user, active_tenant_id: targetTenantForRequest(req, adminAuth) }, license: await getCurrentLicenseStatus(req, adminAuth) });
    }

    const memberAuth = await verifyMemberAuth(req);
    if (memberAuth && memberAuth.role === 'member') {
      return res.json({ authenticated: true, role: 'member', user: memberAuth.user, license: await getCurrentLicenseStatus(req, memberAuth) });
    }

    return res.status(401).json({
      authenticated: false,
      message: 'Sesi otentikasi tidak valid atau telah kedaluwarsa.'
    });
  } catch (err) {
    console.error('Auth verification error:', err.message || err);
    return res.status(401).json({ authenticated: false, message: 'Autentikasi gagal atau token tidak valid.' });
  }
});

app.post('/api/auth/logout', sensitiveLimiter, async (req,res)=>{
  const auth=await verifyAnyAuth(req); const sb=getSupabaseClient();
  if (auth && sb) {
    const table=auth.role==='member'?'members':'admins';
    const {data}=await sb.from(table).select('id,session_version').eq('id',auth.user.id);
    if (data?.[0]) await sb.from(table).update({session_version:Number(data[0].session_version||1)+1}).eq('id',auth.user.id).eq('tenant_id',auth.user.tenant_id).eq('session_version',Number(data[0].session_version||1));
    await auditLog(req,{...auth.user,role:auth.role},'auth.logout',table,auth.user.id);
  }
  clearSessionCookies(res);
  res.append('Set-Cookie', `prossindo_active_tenant=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${IS_PRODUCTION ? '; Secure' : ''}`);
  return res.json({success:true,message:'Sesi telah dicabut.'});
});

// Daftar admin hanya untuk SuperAdmin.
app.get('/api/admin/list', sensitiveLimiter, async (req, res) => {
  const adminAuth = await requirePlatformOwner(req, res);
  if (!adminAuth) return;

  const sb = getSupabaseClient();
  if (!sb) {
    return res.status(503).json({ success: false, message: 'Layanan autentikasi belum terkonfigurasi.' });
  }

  try {
    const { data: dbAdmins, error } = await sb
      .from('admins')
      .select('id, username, email, name, role, is_active, created_at, tenant_id')
      .order('id', { ascending: true });

    if (error) {
      console.error('[AUTH] Gagal membaca tabel admins Supabase:', error.message);
      return res.status(500).json({ success: false, message: 'Gagal memuat daftar admin dari database.' });
    }

    const sanitized = (dbAdmins || []).map(a => ({
      id: a.id,
      email: a.email || '',
      username: a.username || '',
      name: a.name || a.username || '',
      role: a.role || '',
      is_active: a.is_active === true,
      tenant_id: a.tenant_id || DEFAULT_TENANT_SLUG,
      createdAt: a.created_at || null
    }));

    return res.json({ success: true, admins: sanitized });
  } catch (err) {
    console.error('Error in /api/admin/list:', err.message || err);
    return res.status(500).json({ success: false, message: 'Terjadi kesalahan saat memuat daftar admin.' });
  }
});

// Riwayat Tindakan hanya SuperAdmin dan hanya field ringkas yang aman.
export function sanitizeAuditLogRow(row = {}) {
  const clean = (value, max = 100) => String(value || '').slice(0, max);
  return {
    id: row.id,
    created_at: row.created_at || null,
    actor_username: clean(row.actor_username),
    actor_role: clean(row.actor_role, 30),
    action: clean(row.action),
    target_type: clean(row.target_type),
    target_id: clean(row.target_id),
    tenant_id: clean(row.tenant_id),
    result: clean(row.result, 30) || 'success'
  };
}

app.get('/api/admin/audit-log', sensitiveLimiter, async (req, res) => {
  const adminAuth = await requireAdminAuth(req, res);
  if (!adminAuth) return;
  const sb = getSupabaseClient();
  if (!sb) return res.status(503).json({ success: false, message: 'Riwayat tindakan belum dapat dimuat.' });
  // P1-11: Owner hanya melihat tindakan Owner/platform, bukan audit
  // operasional Brand pelanggan. Admin Pelanggan melihat audit Brand-nya.
  let query = sb
    .from('security_audit_log')
    .select('id, created_at, actor_username, actor_role, action, target_type, target_id, result, tenant_id');
  query = isPlatformOwnerAuth(adminAuth)
    ? query.eq('actor_role', 'super_admin')
        .or('action.like.license.%,action.like.owner.%,action.like.admin.%,action.eq.auth.logout')
    : query.eq('tenant_id', targetTenantForRequest(req, adminAuth));
  const { data, error } = await query
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) return res.status(503).json({ success: false, message: 'Riwayat tindakan belum dapat dimuat.' });
  return res.json({ success: true, entries: (data || []).map(sanitizeAuditLogRow) });
});

// Hanya SuperAdmin dapat menambah admin biasa. Email opsional dan tidak ada
// sinkronisasi Supabase Auth; login admin memakai username + bcrypt.
app.post('/api/admin/create-admin', mutationLimiter, async (req, res) => {
  try {
    const adminAuth = await requirePlatformOwner(req, res);
    if (!adminAuth) return;

    const { email, password, name, username } = req.body || {};
    const tenantId = normalizeTenantSlug(req.body?.tenant_id || req.body?.tenant_slug, '');
    const cleanUsername = normalizeUsername(username);
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanEmail = normalizeOptionalEmail(email);

    if (!cleanUsername) {
      return res.status(400).json({ success: false, message: 'Username admin wajib 3-50 karakter huruf kecil, angka, titik, garis bawah, atau strip.' });
    }
    if (!cleanName || cleanName.length > 100) {
      return res.status(400).json({ success: false, message: 'Nama admin wajib diisi dan maksimal 100 karakter.' });
    }
    if (cleanEmail === undefined) {
      return res.status(400).json({ success: false, message: 'Format email admin tidak valid.' });
    }
    const passwordError = validateStrongPassword(password, cleanUsername);
    if (passwordError) {
      return res.status(400).json({ success: false, message: passwordError });
    }

    if (!tenantId) return res.status(400).json({ success: false, message: 'Tenant admin pelanggan wajib dipilih.' });
    const sb = getSupabaseClient();
    if (!sb) {
      return res.status(503).json({ success: false, message: 'Layanan autentikasi belum terkonfigurasi.' });
    }
    const { data: tenantRow, error: tenantError } = await sb.from('tenants').select('slug').eq('slug', tenantId).maybeSingle();
    if (tenantError || !tenantRow) return res.status(400).json({ success: false, message: 'Tenant admin pelanggan tidak ditemukan.' });

    const { data: existingDbAdmins, error: existingError } = await sb
      .from('admins')
      .select('id, username, email, tenant_id');

    if (existingError || !Array.isArray(existingDbAdmins)) {
      console.error('[AUTH] Gagal memeriksa duplikasi admin:', existingError?.message);
      return res.status(500).json({ success: false, message: 'Gagal memeriksa data admin di database.' });
    }

    const duplicateUsername = existingDbAdmins.some(admin =>
      String(admin.username || '').trim().toLowerCase() === cleanUsername);
    const duplicateEmail = cleanEmail && existingDbAdmins.some(admin =>
      normalizeTenantSlug(admin.tenant_id) === tenantId &&
      String(admin.email || '').trim().toLowerCase() === cleanEmail);
    if (duplicateUsername || duplicateEmail) {
      return res.status(409).json({ success:false, message: duplicateUsername
        ? 'Username admin sudah digunakan. Buat username yang berbeda.'
        : 'Email admin sudah digunakan di usaha ini. Akun lama tidak diubah.' });
    }

    const bcryptPasswordHash = await bcrypt.hash(password, 12);
    const { data: inserted, error: insErr } = await sb
      .from('admins')
      .insert([{
        tenant_id: tenantId,
        username: cleanUsername,
        email: cleanEmail,
        name: cleanName,
        password_hash: bcryptPasswordHash,
        role: 'admin',
        tenant_id: tenantId,
        is_active: true,
        session_version: 1,
        failed_login_count: 0,
        locked_until: null,
        must_change_password: true
      }])
      .select('id, username, email, name, role, is_active, created_at, must_change_password, tenant_id');

    if (insErr && /must_change_password/i.test(insErr.message || '')) {
      return res.status(503).json({ success: false, message: 'Fitur wajib ganti password belum aktif di database. Jalankan migrasi D-016 sebelum membuat admin baru.' });
    }
    if (insErr) {
      if (insErr.code === '23505') {
        return res.status(409).json({
          success: false,
          message: 'Username admin sudah digunakan. Buat username yang berbeda.'
        });
      }
      console.error('[AUTH] Gagal INSERT admin:', insErr.message);
      return res.status(500).json({ success: false, message: 'Gagal menambahkan admin ke database.' });
    }

    const dbAdminRecord = inserted?.[0] || {};
    return res.status(201).json({
      success: true,
      message: `Akun admin "${cleanUsername}" berhasil dibuat.`,
      admin: {
        id: dbAdminRecord.id,
        email: dbAdminRecord.email || '',
        username: dbAdminRecord.username || cleanUsername,
        name: dbAdminRecord.name || cleanName,
        role: 'admin',
        is_active: true,
        must_change_password: true,
        createdAt: dbAdminRecord.created_at || null
      }
    });
  } catch (err) {
    console.error('Error saat create admin:', err.message || err);
    return res.status(500).json({ success: false, message: 'Gagal membuat akun admin.' });
  }
});

// Admin/SuperAdmin mengubah username dan/atau password sendiri. Password
// lama wajib; session_version naik sehingga sesi lain dicabut dan sesi
// saat ini diterbitkan ulang.
app.post('/api/admin/me/credentials', mutationLimiter, async (req, res) => {
  try {
    const adminAuth = await requireAdminAuth(req, res, { allowMustChangePassword: true });
    if (!adminAuth) return;

    const { current_password, new_username, new_password } = req.body || {};
    if (!current_password || typeof current_password !== 'string') {
      return res.status(400).json({ success: false, message: 'Password lama wajib diisi.' });
    }

    const requestedUsername = new_username === undefined || new_username === null || new_username === ''
      ? adminAuth.user.username
      : normalizeUsername(new_username);
    if (!requestedUsername) {
      return res.status(400).json({ success: false, message: 'Username baru wajib 3-50 karakter huruf kecil, angka, titik, garis bawah, atau strip.' });
    }

    const wantsPasswordChange = typeof new_password === 'string' && new_password.length > 0;
    if (adminAuth.mustChangePassword && !wantsPasswordChange) {
      return res.status(400).json({ success: false, code: 'MUST_CHANGE_PASSWORD', message: 'Password baru wajib diisi dan harus berbeda dari password sementara.' });
    }
    if (requestedUsername === adminAuth.user.username && !wantsPasswordChange) {
      return res.status(400).json({ success: false, message: 'Tidak ada username atau password baru yang diubah.' });
    }
    if (wantsPasswordChange) {
      const passwordError = validateStrongPassword(new_password, requestedUsername);
      if (passwordError) {
        return res.status(400).json({ success: false, message: passwordError });
      }
      if (new_password === current_password) {
        return res.status(400).json({ success: false, message: 'Password baru harus berbeda dari password lama.' });
      }
    }

    const sb = getSupabaseClient();
    if (!sb) {
      return res.status(503).json({ success: false, message: 'Layanan autentikasi belum terkonfigurasi.' });
    }

    const { data: adminRows, error: queryError } = await sb
      .from('admins')
      .select('id, username, email, name, role, is_active, session_version, password_hash, tenant_id');

    if (queryError || !Array.isArray(adminRows)) {
      return res.status(503).json({ success: false, message: 'Gagal memeriksa data admin.' });
    }

    const currentAdmin = adminRows.find(admin => String(admin.id) === String(adminAuth.user.id));
    if (!currentAdmin || !currentAdmin.password_hash) {
      return res.status(401).json({ success: false, message: 'Sesi admin tidak valid.' });
    }

    const currentPasswordMatches = await bcrypt.compare(current_password, currentAdmin.password_hash);
    if (!currentPasswordMatches) {
      return res.status(401).json({ success: false, message: 'Password lama tidak cocok.' });
    }

    const duplicateUsername = adminRows.some(admin =>
      String(admin.id) !== String(currentAdmin.id) &&
      String(admin.username || '').trim().toLowerCase() === requestedUsername
    );
    if (duplicateUsername) {
      return res.status(409).json({ success: false, message: 'Username admin sudah digunakan. Buat username yang berbeda.' });
    }

    const nextSessionVersion = Number(currentAdmin.session_version || 1) + 1;
    const updateData = {
      username: requestedUsername,
      session_version: nextSessionVersion,
      failed_login_count: 0,
      locked_until: null,
      must_change_password: false
    };
    if (wantsPasswordChange) {
      updateData.password_hash = await bcrypt.hash(new_password, 12);
    }

    const { data: updatedRows, error: updateError } = await sb
      .from('admins')
      .update(updateData)
      .eq('id', currentAdmin.id)
      .eq('tenant_id', adminAuth.user.tenant_id)
      .eq('session_version', Number(currentAdmin.session_version || 1))
      .select('id, username, email, name, role, is_active, session_version, must_change_password, tenant_id');

    if (updateError && /must_change_password/i.test(updateError.message || '')) {
      return res.status(503).json({ success: false, message: 'Fitur wajib ganti password belum aktif di database. Jalankan migrasi D-016.' });
    }
    if (updateError) {
      if (updateError.code === '23505') {
        return res.status(409).json({ success: false, message: 'Username admin sudah digunakan. Buat username yang berbeda.' });
      }
      console.error('[AUTH] Gagal mengubah kredensial admin:', updateError.message);
      return res.status(500).json({ success: false, message: 'Gagal mengubah kredensial admin.' });
    }
    if (!Array.isArray(updatedRows) || updatedRows.length !== 1) {
      return res.status(409).json({ success: false, message: 'Kredensial berubah di sesi lain. Muat ulang lalu coba lagi.' });
    }

    const updatedAdmin = updatedRows[0];
    const adminPayload = {
      id: updatedAdmin.id,
      username: updatedAdmin.username,
      email: updatedAdmin.email || '',
      name: updatedAdmin.name || updatedAdmin.username,
      role: updatedAdmin.role,
      tenant_id: normalizeTenantSlug(updatedAdmin.tenant_id || adminAuth.user.tenant_id),
      is_active: true,
      session_version: Number(updatedAdmin.session_version || nextSessionVersion),
      must_change_password: false
    };
    const token = generateSessionToken(adminPayload);
    setSessionCookie(res,'admin',token);
    await auditLog(req,adminPayload,adminAuth.mustChangePassword ? 'admin.password.first_change' : 'admin.credentials.change','admin',adminPayload.id);
    return res.json({
      success: true,
      message: 'Kredensial berhasil diubah. Sesi lain telah dicabut.',
      admin: adminPayload,
      user: adminPayload,
      session: { user: adminPayload }
    });
  } catch (err) {
    console.error('[AUTH] Kesalahan mengubah kredensial admin:', err.message || err);
    return res.status(500).json({ success: false, message: 'Gagal mengubah kredensial admin.' });
  }
});

// Hanya SuperAdmin dapat menonaktifkan/mengaktifkan admin.
app.post('/api/admin/:id/status', mutationLimiter, async (req, res) => {
  try {
    const adminAuth = await requirePlatformOwner(req, res);
    if (!adminAuth) return;

    const targetId = String(req.params.id || '').trim();
    const isActive = req.body?.is_active;
    if (!targetId || targetId.length > 100 || typeof isActive !== 'boolean') {
      return res.status(400).json({ success: false, message: 'Data status admin tidak valid.' });
    }
    if (!isActive && String(adminAuth.user.id) === targetId) {
      return res.status(409).json({ success: false, message: 'SuperAdmin tidak dapat menonaktifkan dirinya sendiri.' });
    }

    const sb = getSupabaseClient();
    if (!sb) {
      return res.status(503).json({ success: false, message: 'Layanan autentikasi belum terkonfigurasi.' });
    }

    const { data: adminRows, error: queryError } = await sb
      .from('admins')
      .select('id, username, email, name, role, is_active, session_version, tenant_id');

    if (queryError || !Array.isArray(adminRows)) {
      return res.status(503).json({ success: false, message: 'Gagal memeriksa data admin.' });
    }

    const targetAdmin = adminRows.find(admin => String(admin.id) === targetId);
    if (!targetAdmin) {
      return res.status(404).json({ success: false, message: 'Admin tidak ditemukan.' });
    }

    const activeSuperAdminCount = adminRows.filter(admin =>
      admin.role === 'super_admin' && admin.is_active === true
    ).length;
    if (!isActive && targetAdmin.role === 'super_admin' && activeSuperAdminCount <= 1) {
      return res.status(409).json({ success: false, message: 'SuperAdmin aktif terakhir tidak dapat dinonaktifkan.' });
    }

    const { data: updatedRows, error: updateError } = await sb
      .from('admins')
      .update({
        is_active: isActive,
        session_version: Number(targetAdmin.session_version || 1) + 1,
        failed_login_count: 0,
        locked_until: null
      })
      .eq('id', targetAdmin.id)
      .eq('tenant_id', targetAdmin.tenant_id || DEFAULT_TENANT_SLUG)
      .eq('session_version', Number(targetAdmin.session_version || 1))
      .select('id, username, email, name, role, is_active, tenant_id');

    if (updateError || !Array.isArray(updatedRows) || updatedRows.length !== 1) {
      console.error('[AUTH] Gagal mengubah status admin:', updateError?.message || 'data kosong');
      return res.status(500).json({ success: false, message: 'Gagal mengubah status admin.' });
    }

    return res.json({
      success: true,
      message: isActive ? 'Admin berhasil diaktifkan.' : 'Admin berhasil dinonaktifkan dan sesinya dicabut.',
      admin: updatedRows[0]
    });
  } catch (err) {
    console.error('[AUTH] Kesalahan mengubah status admin:', err.message || err);
    return res.status(500).json({ success: false, message: 'Gagal mengubah status admin.' });
  }
});

// Login admin/SuperAdmin hanya username + password, bcrypt, lockout,
// respons umum, dan sesi bertanda tangan role eksplisit.
async function handleAdminLogin(req, res) {
  try {
    const username = normalizeUsername(req.body?.username);
    const password = req.body?.password;

    if (!username || !password || typeof password !== 'string' || password.length > 128) {
      return res.status(401).json({
        success: false,
        valid: false,
        message: 'Username atau password tidak cocok.'
      });
    }

    const sb = getSupabaseClient();
    if (!sb || !hasStrongAdminSessionSecret()) {
      return res.status(503).json({
        success: false,
        valid: false,
        message: 'Layanan autentikasi admin belum terkonfigurasi.'
      });
    }

    let { data: dbAdmins, error: queryErr } = await sb
      .from('admins')
      .select('id, username, email, name, role, is_active, session_version, password_hash, failed_login_count, locked_until, must_change_password, tenant_id')
      .ilike('username', escapeLikePattern(username));
    if (queryErr && /must_change_password/i.test(queryErr.message || '')) {
      ({ data: dbAdmins, error: queryErr } = await sb
        .from('admins')
        .select('id, username, email, name, role, is_active, session_version, password_hash, failed_login_count, locked_until, tenant_id')
        .ilike('username', escapeLikePattern(username)));
    }

    if (queryErr || !Array.isArray(dbAdmins)) {
      console.error('[AUTH] Gagal query login admin:', queryErr?.message || 'data kosong');
      return res.status(503).json({
        success: false,
        valid: false,
        message: 'Layanan autentikasi admin sedang bermasalah.'
      });
    }

    const exactAdmins = dbAdmins.filter(admin =>
      String(admin.username || '').trim().toLowerCase() === username);
    const foundDbAdmin = exactAdmins.length === 1 ? exactAdmins[0] : null;
    const tenantId = foundDbAdmin ? normalizeTenantSlug(foundDbAdmin.tenant_id) : DEFAULT_TENANT_SLUG;

    const passwordHash = foundDbAdmin?.password_hash || DUMMY_BCRYPT_HASH;
    const isMatch = await bcrypt.compare(password, passwordHash);
    const now = Date.now();
    const lockedUntil = foundDbAdmin?.locked_until
      ? new Date(foundDbAdmin.locked_until).getTime()
      : 0;

    if (
      !foundDbAdmin ||
      !isAdminRole(foundDbAdmin.role) ||
      foundDbAdmin.is_active !== true ||
      !isMatch
    ) {
      if (foundDbAdmin && isAdminRole(foundDbAdmin.role) && foundDbAdmin.is_active === true && lockedUntil <= now) {
        const failedCount = Number(foundDbAdmin.failed_login_count || 0) + 1;
        const shouldLock = failedCount >= 5;
        await sb
          .from('admins')
          .update({
            failed_login_count: shouldLock ? 0 : failedCount,
            locked_until: shouldLock ? new Date(now + 15 * 60 * 1000).toISOString() : null
          })
          .eq('id', foundDbAdmin.id).eq('tenant_id', tenantId);
      }

      return res.status(401).json({
        success: false,
        valid: false,
        message: 'Username atau password tidak cocok.'
      });
    }

    await sb
      .from('admins')
      .update({ failed_login_count: 0, locked_until: null })
      .eq('id', foundDbAdmin.id).eq('tenant_id', tenantId);

    const adminPayload = {
      id: foundDbAdmin.id,
      username: foundDbAdmin.username,
      email: foundDbAdmin.email || '',
      name: foundDbAdmin.name || foundDbAdmin.username,
      role: foundDbAdmin.role,
      tenant_id: tenantId,
      is_owner: foundDbAdmin.role === 'super_admin' && tenantId === DEFAULT_TENANT_SLUG,
      is_active: true,
      session_version: Number(foundDbAdmin.session_version || 1),
      must_change_password: foundDbAdmin.must_change_password === true
    };
    const token = generateSessionToken(adminPayload);
    setSessionCookie(res,'admin',token);
    res.append('Set-Cookie', `prossindo_active_tenant=${encodeURIComponent(tenantId)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${24*60*60}${IS_PRODUCTION ? '; Secure' : ''}`);
    return res.json({
      success: true,
      valid: true,
      message: 'Login admin berhasil.',
      admin: adminPayload,
      user: adminPayload,
      session: { user: adminPayload }
    });
  } catch (err) {
    console.error('[AUTH] Kesalahan pada endpoint login admin:', err.message || err);
    return res.status(500).json({
      success: false,
      valid: false,
      message: 'Terjadi kesalahan pada server saat autentikasi admin.'
    });
  }
}

app.post('/api/admin/login', adminLoginLimiter, handleAdminLogin);

// ==========================================
// LOGIN MEMBER USERNAME + PERSETUJUAN SUPERADMIN
// ==========================================

const MEMBER_LOGIN_REQUEST_TTL_MS = 10 * 60 * 1000;
const MEMBER_LOGIN_REQUEST_MESSAGE =
  'Permintaan masuk diterima. Tunggu persetujuan SuperAdmin dan cocokkan kode yang tampil.';

function hashSecretValue(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function createMemberLoginRequestProof() {
  return {
    requestToken: crypto.randomBytes(32).toString('base64url'),
    matchingCode: String(crypto.randomInt(0, 1000000)).padStart(6, '0'),
    expiresAt: new Date(Date.now() + MEMBER_LOGIN_REQUEST_TTL_MS).toISOString()
  };
}

async function findMemberByUsername(sb, username, tenantId = DEFAULT_TENANT_SLUG) {
  const { data, error } = await sb
    .from('members')
    .select('id, username, name, email, is_active, session_version, created_at, tenant_id')
    .eq('tenant_id', tenantId)
    .ilike('username', escapeLikePattern(username));

  if (error) {
    const queryError = new Error('Gagal memeriksa data member.');
    queryError.cause = error;
    throw queryError;
  }

  const exactMatches = Array.isArray(data)
    ? data.filter(member =>
        String(member.username || '').trim().toLowerCase() === username
      )
    : [];
  return exactMatches.length === 1 ? exactMatches[0] : null;
}

async function findActiveMembersByUsername(sb, username) {
  const { data, error } = await sb.from('members')
    .select('id, username, name, email, is_active, session_version, created_at, tenant_id')
    .eq('is_active', true).ilike('username', escapeLikePattern(username));
  if (error) { const e=new Error('Gagal memeriksa data member.'); e.cause=error; throw e; }
  return (Array.isArray(data)?data:[]).filter(m=>String(m.username||'').trim().toLowerCase()===username);
}

async function expireMemberLoginRequests(sb, filters = {}) {
  let query = sb
    .from('member_login_requests')
    .update({ status: 'expired' })
    .in('status', ['pending', 'approved']);

  if (filters.memberId !== undefined) {
    query = query.eq('member_id', String(filters.memberId));
  }
  if (filters.deviceIdHash) {
    query = query.eq('device_id_hash', filters.deviceIdHash);
  }
  if (filters.tenantId) {
    query = query.eq('tenant_id', filters.tenantId);
  }
  if (filters.expiredOnly) {
    query = query.lt('expires_at', new Date().toISOString());
  }

  const { error } = await query;
  if (error) {
    console.error('[MEMBER LOGIN] Gagal mengedaluwarsakan permintaan lama:', error.message);
  }
}

app.post('/api/member/login-request', memberLoginIpLimiter, memberLoginDeviceLimiter, memberLoginRequestLimiter, async (req, res) => {
  try {
    const username = normalizeUsername(req.body?.username);
    const deviceId = typeof req.body?.device_id === 'string'
      ? req.body.device_id.trim()
      : '';

    if (!username || deviceId.length < 16 || deviceId.length > 128) {
      return res.status(400).json({
        success: false,
        message: 'Username member tidak valid.'
      });
    }

    const sb = getSupabaseClient();
    if (!sb || !hasStrongAdminSessionSecret()) {
      return res.status(503).json({
        success: false,
        message: 'Layanan masuk sedang bermasalah. Anda belum masuk. Coba lagi beberapa saat lagi.'
      });
    }

    let matches; let rawMatches = [];
    try {
      matches = await findActiveMembersByUsername(sb, username);
      rawMatches = matches;
      const usable=[];
      for (const candidate of matches) {
        const license=await getLicenseStatusForTenant(candidate.tenant_id);
        if (license.canUse) usable.push({...candidate, tenant_name: license.tenantName || candidate.tenant_id});
      }
      matches=usable;
    } catch (err) {
      console.error('[MEMBER LOGIN] Gagal memeriksa member:', err.cause?.message || err.message || err);
      return res.status(503).json({
        success: false,
        message: 'Layanan masuk sedang bermasalah. Anda belum masuk. Coba lagi beberapa saat lagi.'
      });
    }

    const member = matches.length === 1 ? matches[0] : null;
    if (!member) {
      // Keputusan Angga: username asal-asalan dijawab jelas, tanpa membuat
      // permintaan persetujuan dan tanpa notifikasi. Rate limit endpoint
      // melindungi dari tebakan beruntun; tidak ada data Brand/member bocor.
      if (rawMatches.length === 1) {
        return res.status(403).json({ success: false, code: 'BRAND_INACTIVE', message: 'Akses Brand sedang tidak aktif. Hubungi Admin Brand kamu.' });
      }
      await delayWrongUsername(req);
      return res.status(404).json({ success: false, code: 'USERNAME_WRONG', message: 'Username salah. Periksa username dari Admin Brand kamu.' });
    }
    const proof = createMemberLoginRequestProof();
    const tenantId = normalizeTenantSlug(member.tenant_id);

    const deviceIdHash = hashSecretValue(deviceId);
    await expireMemberLoginRequests(sb, { expiredOnly: true, tenantId });
    await expireMemberLoginRequests(sb, {
      memberId: member.id,
      deviceIdHash,
      tenantId
    });

    // Batasi antrean aktif per member agar username yang diketahui orang
    // tidak membanjiri dashboard. Permintaan pending tertua dikedaluwarsakan.
    const { data: pendingRequests, error: pendingError } = await sb
      .from('member_login_requests')
      .select('id, created_at')
      .eq('member_id', String(member.id))
      .eq('tenant_id', tenantId)
      .eq('status', 'pending')
      .gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: true });

    if (pendingError || !Array.isArray(pendingRequests)) {
      console.error('[MEMBER LOGIN] Gagal memeriksa antrean member:', pendingError?.message || 'data kosong');
      return res.status(503).json({
        success: false,
        message: 'Layanan masuk sedang bermasalah. Anda belum masuk. Coba lagi beberapa saat lagi.'
      });
    }

    // Jangan beri pending palsu kepada member aktif: permintaan terbaru
    // selalu masuk antrean. Batas 5 mencegah banjir; yang tertua
    // dikedaluwarsakan hanya bila antrean benar-benar penuh.
    if (pendingRequests.length >= 5) {
      const oldestIds = pendingRequests.slice(0, pendingRequests.length - 4).map(r => r.id);
      await sb.from('member_login_requests').update({status:'expired'}).in('id', oldestIds).eq('tenant_id', tenantId).eq('status','pending');
    }

    const userAgent = String(req.headers['user-agent'] || '').slice(0, 160);
    const ipAddress = String(req.ip || '').slice(0, 64);
    const { error: insertError } = await sb
      .from('member_login_requests')
      .insert([{
        tenant_id: tenantId,
        member_id: String(member.id),
        username: member.username,
        request_token_hash: hashSecretValue(proof.requestToken),
        matching_code: proof.matchingCode,
        status: 'pending',
        device_id_hash: deviceIdHash,
        ip_address: ipAddress || null,
        user_agent: userAgent || null,
        expires_at: proof.expiresAt
      }]);

    if (insertError) {
      console.error('[MEMBER LOGIN] Gagal membuat permintaan masuk:', insertError.message);
      return res.status(503).json({
        success: false,
        message: 'Layanan masuk sedang bermasalah. Anda belum masuk. Coba lagi beberapa saat lagi.'
      });
    }

    void sendPushToAdmins({
      title: 'Permintaan masuk member',
      body: `Member @${member.username} menunggu persetujuan login.`,
      tag: 'prossindo-member-approval',
      url: '/?dashboard=approval'
    }, tenantId);
    return res.status(202).json({
      success: true,
      status: 'pending',
      message: MEMBER_LOGIN_REQUEST_MESSAGE,
      request_token: proof.requestToken,
      matching_code: proof.matchingCode,
      expires_at: proof.expiresAt
    });
  } catch (err) {
    console.error('[MEMBER LOGIN] Kesalahan membuat permintaan:', err.message || err);
    return res.status(503).json({
      success: false,
      message: 'Layanan masuk sedang bermasalah. Anda belum masuk. Coba lagi beberapa saat lagi.'
    });
  }
});

app.post('/api/member/login-request/status', memberLoginStatusLimiter, async (req, res) => {
  try {
    const requestToken = typeof req.body?.request_token === 'string'
      ? req.body.request_token.trim()
      : '';

    if (!/^[A-Za-z0-9_-]{32,128}$/.test(requestToken)) {
      return res.status(400).json({
        success: false,
        status: 'expired',
        message: 'Permintaan masuk tidak valid atau sudah kedaluwarsa. Minta persetujuan baru.'
      });
    }

    const sb = getSupabaseClient();
    if (!sb || !hasStrongAdminSessionSecret()) {
      return res.status(503).json({
        success: false,
        status: 'pending',
        message: 'Status permintaan belum dapat diperiksa. Tunggu sebentar.'
      });
    }

    const { data: requests, error } = await sb
      .from('member_login_requests')
      .select('id, member_id, username, status, expires_at, created_at, device_id_hash, tenant_id')
      .eq('request_token_hash', hashSecretValue(requestToken))
      .limit(1);

    if (error || !Array.isArray(requests)) {
      console.error('[MEMBER LOGIN] Gagal memeriksa status permintaan:', error?.message || 'data kosong');
      return res.status(503).json({
        success: false,
        status: 'pending',
        message: 'Status permintaan belum dapat diperiksa. Tunggu sebentar.'
      });
    }

    const request = requests[0];
    const deviceId = typeof req.body?.device_id === 'string' ? req.body.device_id.trim() : '';
    if (request && (deviceId.length < 16 || hashSecretValue(deviceId) !== request.device_id_hash)) {
      return res.json({success:true,status:'pending',message:'Menunggu persetujuan SuperAdmin.'});
    }
    if (!request) {
      // Token untuk username tidak ada/nonaktif sengaja tampak pending sampai
      // UI berhenti pada waktu kedaluwarsa yang diberikan saat permintaan.
      return res.json({
        success: true,
        status: 'pending',
        message: 'Menunggu persetujuan SuperAdmin.'
      });
    }

    if (
      ['pending', 'approved'].includes(request.status) &&
      new Date(request.expires_at).getTime() <= Date.now()
    ) {
      await sb
        .from('member_login_requests')
        .update({ status: 'expired' })
        .eq('id', request.id)
        .eq('tenant_id', request.tenant_id || DEFAULT_TENANT_SLUG)
        .in('status', ['pending', 'approved']);
      return res.json({
        success: true,
        status: 'expired',
        message: 'Permintaan masuk sudah kedaluwarsa. Minta persetujuan baru.'
      });
    }

    if (request.status === 'pending') {
      return res.json({
        success: true,
        status: 'pending',
        message: 'Menunggu persetujuan SuperAdmin.',
        expires_at: request.expires_at
      });
    }

    if (request.status === 'rejected') {
      return res.json({
        success: true,
        status: 'rejected',
        message: 'Permintaan masuk ditolak SuperAdmin. Hubungi SuperAdmin bila ini memang Anda.'
      });
    }

    if (request.status === 'expired' || request.status === 'consumed') {
      return res.json({
        success: true,
        status: request.status,
        message: 'Permintaan masuk sudah tidak berlaku. Minta persetujuan baru.'
      });
    }

    if (request.status !== 'approved') {
      return res.json({
        success: true,
        status: 'expired',
        message: 'Permintaan masuk sudah tidak berlaku. Minta persetujuan baru.'
      });
    }

    const { data: members, error: memberError } = await sb
      .from('members')
      .select('id, username, name, email, is_active, session_version, created_at, tenant_id')
      .eq('id', request.member_id)
      .eq('tenant_id', request.tenant_id || DEFAULT_TENANT_SLUG);

    if (memberError || !Array.isArray(members)) {
      return res.status(503).json({
        success: false,
        status: 'pending',
        message: 'Status permintaan belum dapat diperiksa. Tunggu sebentar.'
      });
    }

    const member = members.find(row =>
      String(row.id) === String(request.member_id) &&
      String(row.username || '').trim().toLowerCase() ===
        String(request.username || '').trim().toLowerCase() &&
      row.is_active === true
    );

    if (!member) {
      await sb
        .from('member_login_requests')
        .update({ status: 'rejected', decided_at: new Date().toISOString() })
        .eq('id', request.id)
        .eq('tenant_id', request.tenant_id || DEFAULT_TENANT_SLUG)
        .eq('status', 'approved');
      return res.json({
        success: true,
        status: 'rejected',
        message: 'Akun member belum dapat digunakan. Hubungi SuperAdmin.'
      });
    }

    const { data: consumedRows, error: consumeError } = await sb
      .from('member_login_requests')
      .update({ status: 'consumed', consumed_at: new Date().toISOString() })
      .eq('id', request.id)
      .eq('tenant_id', request.tenant_id || DEFAULT_TENANT_SLUG)
      .eq('status', 'approved')
      .gt('expires_at', new Date().toISOString())
      .select('id');

    if (consumeError || !Array.isArray(consumedRows) || consumedRows.length !== 1) {
      return res.json({
        success: true,
        status: 'expired',
        message: 'Permintaan masuk sudah tidak berlaku. Minta persetujuan baru.'
      });
    }

    const memberPayload = {
      id: member.id,
      username: member.username,
      name: member.name || member.username,
      email: member.email || '',
      tenant_id: normalizeTenantSlug(member.tenant_id),
      is_active: true,
      created_at: member.created_at,
      role: 'member'
    };
    const memberSession = generateMemberSessionToken({
      ...memberPayload,
      session_version: Number(member.session_version || 1)
    });

    setSessionCookie(res,'member',memberSession.token);
    return res.json({
      success: true,
      status: 'approved',
      message: 'Permintaan masuk disetujui.',
      member: memberPayload,
      user: memberPayload,
      expires_at: memberSession.expiresAt,
      session: { expires_at: memberSession.expiresAt, user: memberPayload }
    });
  } catch (err) {
    console.error('[MEMBER LOGIN] Kesalahan memeriksa status:', err.message || err);
    return res.status(503).json({
      success: false,
      status: 'pending',
      message: 'Status permintaan belum dapat diperiksa. Tunggu sebentar.'
    });
  }
});

// Antrean dan keputusan persetujuan hanya SuperAdmin.
app.get('/api/admin/member-login-requests', sensitiveLimiter, async (req, res) => {
  const adminAuth = await requireAdminAuth(req, res);
  if (!adminAuth) return;
  if (rejectOwnerOperational(adminAuth, res)) return;

  const sb = getSupabaseClient();
  if (!sb) {
    return res.status(503).json({ success: false, message: 'Layanan autentikasi belum terkonfigurasi.' });
  }

  try {
    const tenantId = targetTenantForRequest(req, adminAuth);
    await expireMemberLoginRequests(sb, { expiredOnly: true, tenantId });

    const { data: requests, error } = await sb
      .from('member_login_requests')
      .select('id, member_id, username, matching_code, status, ip_address, user_agent, created_at, expires_at, tenant_id')
      .eq('tenant_id', tenantId)
      .eq('status', 'pending')
      .gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: true })
      .limit(100);

    if (error || !Array.isArray(requests)) {
      console.error('[MEMBER LOGIN] Gagal memuat antrean:', error?.message || 'data kosong');
      return res.status(500).json({ success: false, message: 'Gagal memuat antrean permintaan masuk.' });
    }

    const memberUsernames = [...new Set(requests.map(request => request.username).filter(Boolean))];
    let members = [];
    if (memberUsernames.length > 0) {
      const { data: memberRows, error: memberError } = await sb
        .from('members')
        .select('id, username, name, is_active, tenant_id')
        .eq('tenant_id', tenantId)
        .in('username', memberUsernames);
      if (memberError || !Array.isArray(memberRows)) {
        return res.status(500).json({ success: false, message: 'Gagal memuat data member antrean.' });
      }
      members = memberRows;
    }

    const memberByUsername = new Map(members.map(member => [String(member.username).toLowerCase(), member]));
    const sanitized = requests
      .map(request => {
        const member = memberByUsername.get(String(request.username || '').toLowerCase());
        if (!member || member.is_active !== true) return null;
        return {
          id: request.id,
          member_id: request.member_id,
          username: member.username,
          name: member.name || member.username,
          matching_code: request.matching_code,
          ip_address: request.ip_address || '',
          user_agent: request.user_agent || '',
          created_at: request.created_at,
          expires_at: request.expires_at
        };
      })
      .filter(Boolean);

    return res.json({ success: true, requests: sanitized });
  } catch (err) {
    console.error('[MEMBER LOGIN] Kesalahan memuat antrean:', err.message || err);
    return res.status(500).json({ success: false, message: 'Gagal memuat antrean permintaan masuk.' });
  }
});

async function decideMemberLoginRequest(req, res, decision) {
  try {
    const adminAuth = await requireAdminAuth(req, res);
    if (!adminAuth) return;
    if (rejectOwnerOperational(adminAuth, res)) return;
    const tenantId = targetTenantForRequest(req, adminAuth);

    const requestId = String(req.params.id || '').trim();
    if (!/^[0-9a-fA-F-]{36}$/.test(requestId)) {
      return res.status(400).json({ success: false, message: 'Permintaan masuk tidak valid.' });
    }

    const sb = getSupabaseClient();
    if (!sb) {
      return res.status(503).json({ success: false, message: 'Layanan autentikasi belum terkonfigurasi.' });
    }

    const { data: requests, error: queryError } = await sb
      .from('member_login_requests')
      .select('id, member_id, username, status, expires_at, tenant_id')
      .eq('id', requestId)
      .eq('tenant_id', tenantId)
      .limit(1);

    if (queryError || !Array.isArray(requests) || requests.length !== 1) {
      return res.status(404).json({ success: false, message: 'Permintaan masuk tidak ditemukan.' });
    }

    const request = requests[0];
    if (request.status !== 'pending' || new Date(request.expires_at).getTime() <= Date.now()) {
      if (request.status === 'pending') {
        await sb
          .from('member_login_requests')
          .update({ status: 'expired' })
          .eq('id', request.id)
          .eq('tenant_id', tenantId)
          .eq('status', 'pending');
      }
      return res.status(409).json({ success: false, message: 'Permintaan masuk sudah tidak berlaku.' });
    }

    if (decision === 'approved') {
      const { data: members, error: memberError } = await sb
        .from('members')
        .select('id, username, is_active, tenant_id')
        .eq('id', request.member_id)
        .eq('tenant_id', tenantId);

      const member = Array.isArray(members)
        ? members.find(row =>
            String(row.id) === String(request.member_id) &&
            String(row.username || '').trim().toLowerCase() ===
              String(request.username || '').trim().toLowerCase() &&
            row.is_active === true
          )
        : null;

      if (memberError || !member) {
        return res.status(409).json({ success: false, message: 'Member tidak aktif atau tidak ditemukan.' });
      }
    }

    const { data: updatedRows, error: updateError } = await sb
      .from('member_login_requests')
      .update({
        status: decision,
        decided_at: new Date().toISOString(),
        decided_by_admin_id: String(adminAuth.user.id)
      })
      .eq('id', request.id)
      .eq('tenant_id', tenantId)
      .eq('status', 'pending')
      .gt('expires_at', new Date().toISOString())
      .select('id, status');

    if (updateError || !Array.isArray(updatedRows) || updatedRows.length !== 1) {
      return res.status(409).json({ success: false, message: 'Permintaan masuk sudah diputuskan atau kedaluwarsa.' });
    }

    await auditLog(req,{...adminAuth.user,role:adminAuth.role,tenant_id:tenantId},`member.login.${decision}`,'member_login_request',request.id);
    return res.json({
      success: true,
      status: decision,
      message: decision === 'approved'
        ? 'Permintaan masuk member disetujui.'
        : 'Permintaan masuk member ditolak.'
    });
  } catch (err) {
    console.error('[MEMBER LOGIN] Kesalahan memutuskan permintaan:', err.message || err);
    return res.status(500).json({ success: false, message: 'Gagal memutuskan permintaan masuk.' });
  }
}

app.post('/api/admin/member-login-requests/:id/approve', (req, res) =>
  decideMemberLoginRequest(req, res, 'approved')
);
app.post('/api/admin/member-login-requests/:id/reject', (req, res) =>
  decideMemberLoginRequest(req, res, 'rejected')
);

// Admin/SuperAdmin mencabut semua sesi member dan permintaan yang belum terpakai.
app.post('/api/admin/members/:id/revoke-sessions', mutationLimiter, async (req, res) => {
  try {
    const adminAuth = await requireAdminAuth(req, res);
    if (!adminAuth) return;
    if (rejectOwnerOperational(adminAuth, res)) return;

    const memberId = String(req.params.id || '').trim();
    if (!memberId || memberId.length > 100) {
      return res.status(400).json({ success: false, message: 'Member tidak valid.' });
    }

    const sb = getSupabaseClient();
    if (!sb) {
      return res.status(503).json({ success: false, message: 'Layanan autentikasi belum terkonfigurasi.' });
    }

    const { data: members, error: queryError } = await sb
      .from('members')
      .select('id, username, session_version, tenant_id')
      .eq('id', memberId);

    if (queryError || !Array.isArray(members) || members.length !== 1) {
      return res.status(404).json({ success: false, message: 'Member tidak ditemukan.' });
    }

    const member = members[0];
    if (!canAccessTenant(adminAuth, member.tenant_id)) return res.status(404).json({ success: false, message: 'Member tidak ditemukan.' });
    const { data: updatedRows, error: updateError } = await sb
      .from('members')
      .update({ session_version: Number(member.session_version || 1) + 1 })
      .eq('id', member.id)
      .eq('tenant_id', member.tenant_id || DEFAULT_TENANT_SLUG)
      .eq('session_version', Number(member.session_version || 1))
      .select('id, username');

    if (updateError || !Array.isArray(updatedRows) || updatedRows.length !== 1) {
      return res.status(409).json({ success: false, message: 'Sesi member berubah bersamaan. Coba lagi.' });
    }

    await expireMemberLoginRequests(sb, { memberId: member.id, tenantId: member.tenant_id || DEFAULT_TENANT_SLUG });

    return res.json({ success: true, message: 'Semua sesi member telah dicabut.' });
  } catch (err) {
    console.error('[MEMBER LOGIN] Kesalahan mencabut sesi member:', err.message || err);
    return res.status(500).json({ success: false, message: 'Gagal mencabut sesi member.' });
  }
});

// Admin/SuperAdmin mengaktifkan/menonaktifkan member. Nonaktif mencabut sesi.
app.post('/api/admin/members/:id/status', mutationLimiter, async (req, res) => {
  try {
    const adminAuth = await requireAdminAuth(req, res);
    if (!adminAuth) return;
    if (rejectOwnerOperational(adminAuth, res)) return;

    const memberId = String(req.params.id || '').trim();
    const isActive = req.body?.is_active;
    if (!memberId || memberId.length > 100 || typeof isActive !== 'boolean') {
      return res.status(400).json({ success: false, message: 'Data status member tidak valid.' });
    }

    const sb = getSupabaseClient();
    if (!sb) {
      return res.status(503).json({ success: false, message: 'Layanan autentikasi belum terkonfigurasi.' });
    }

    const { data: members, error: queryError } = await sb
      .from('members')
      .select('id, username, name, email, is_active, session_version, created_at, tenant_id')
      .eq('id', memberId);

    if (queryError || !Array.isArray(members) || members.length !== 1) {
      return res.status(404).json({ success: false, message: 'Member tidak ditemukan.' });
    }

    const member = members[0];
    if (!canAccessTenant(adminAuth, member.tenant_id)) return res.status(404).json({ success: false, message: 'Member tidak ditemukan.' });
    const { data: updatedRows, error: updateError } = await sb
      .from('members')
      .update({
        is_active: isActive,
        session_version: Number(member.session_version || 1) + 1
      })
      .eq('id', member.id)
      .eq('tenant_id', member.tenant_id || DEFAULT_TENANT_SLUG)
      .eq('session_version', Number(member.session_version || 1))
      .select('id, username, name, email, is_active, created_at, tenant_id');

    if (updateError || !Array.isArray(updatedRows) || updatedRows.length !== 1) {
      return res.status(409).json({ success: false, message: 'Status member berubah bersamaan. Coba lagi.' });
    }

    if (!isActive) {
      await expireMemberLoginRequests(sb, { memberId: member.id, tenantId: member.tenant_id || DEFAULT_TENANT_SLUG });
    }

    return res.json({
      success: true,
      message: isActive ? 'Member berhasil diaktifkan.' : 'Member dinonaktifkan dan sesinya dicabut.',
      member: updatedRows[0]
    });
  } catch (err) {
    console.error('[MEMBER LOGIN] Kesalahan mengubah status member:', err.message || err);
    return res.status(500).json({ success: false, message: 'Gagal mengubah status member.' });
  }
});

// Hanya SuperAdmin dapat menghapus admin; diri sendiri dan SuperAdmin
// terakhir dilindungi.
app.delete('/api/admin/:id', mutationLimiter, async (req, res) => {
  try {
    const adminAuth = await requirePlatformOwner(req, res);
    if (!adminAuth) return;

    const targetId = String(req.params.id || '').trim();
    if (!targetId || targetId.length > 100) {
      return res.status(400).json({ success: false, message: 'Admin yang akan dihapus tidak valid.' });
    }
    if (String(adminAuth.user.id) === targetId) {
      return res.status(409).json({ success: false, message: 'SuperAdmin tidak dapat menghapus dirinya sendiri.' });
    }

    const sb = getSupabaseClient();
    if (!sb) {
      return res.status(503).json({ success: false, message: 'Layanan autentikasi belum terkonfigurasi.' });
    }

    const { data: adminRows, error: queryError } = await sb
      .from('admins')
      .select('id, username, role, is_active, tenant_id');

    if (queryError || !Array.isArray(adminRows)) {
      return res.status(503).json({ success: false, message: 'Gagal memeriksa data admin.' });
    }

    const targetAdmin = adminRows.find(admin => String(admin.id) === targetId);
    if (!targetAdmin) {
      return res.status(404).json({ success: false, message: 'Admin tidak ditemukan.' });
    }

    const superAdminCount = adminRows.filter(admin => admin.role === 'super_admin').length;
    if (targetAdmin.role === 'super_admin' && superAdminCount <= 1) {
      return res.status(409).json({ success: false, message: 'SuperAdmin terakhir tidak dapat dihapus.' });
    }

    const { data: deletedRows, error: deleteError } = await sb
      .from('admins')
      .delete()
      .eq('id', targetAdmin.id)
      .eq('tenant_id', targetAdmin.tenant_id || DEFAULT_TENANT_SLUG)
      .select('id');

    if (deleteError || !Array.isArray(deletedRows) || deletedRows.length !== 1) {
      console.error('[AUTH] Gagal menghapus admin:', deleteError?.message || 'data kosong');
      return res.status(500).json({ success: false, message: 'Gagal menghapus admin.' });
    }


    return res.json({ success: true, message: 'Admin berhasil dihapus dan sesinya dicabut.' });
  } catch (err) {
    console.error('[AUTH] Kesalahan menghapus admin:', err.message || err);
    return res.status(500).json({ success: false, message: 'Gagal menghapus admin.' });
  }
});

app.post('/api/upload/freelancer-image', uploadLimiter, async (req,res)=>{
  const auth=await requireAdminAuth(req,res); if(!auth) return;
  if (rejectOwnerOperational(auth, res)) return;
  const images=Array.isArray(req.body?.images)?req.body.images:[];
  if (!images.length || images.length>5) return res.status(400).json({success:false,message:'Unggah 1-5 foto.'});
  const sb=getSupabaseClient(); if(!sb) return res.status(503).json({success:false,message:'Storage belum terkonfigurasi.'});
  try {
    const urls=[];
    for (const item of images) {
      const value=typeof item==='string'?item:item?.image;
      const tenantId=targetTenantForRequest(req,auth); const stored=await uploadImageToSupabaseStorage(value,sb,item?.name||'',tenantId);
      urls.push(await signedImageUrl(sb,stored,tenantId));
    }
    await auditLog(req,{...auth.user,role:auth.role,tenant_id:targetTenantForRequest(req,auth)},'freelancer.image.upload','freelancer-images',urls.length);
    return res.json({success:true,urls});
  } catch(e) { return res.status(400).json({success:false,message:e.message||'Foto tidak valid.'}); }
});

// ==========================================
// BACKEND DATABASE PROXY (SUPABASE PROXY ARCHITECTURE)
// ==========================================

const DB_TABLE_RULES = {
  freelancers: {
    readAccess: 'member',
    select: ['id', 'name', 'location', 'status', 'service', 'description', 'images', 'created_at', 'archived_at', 'tenant_id'],
    order: ['id', 'name', 'location', 'status', 'service', 'created_at'],
    filter: ['id', 'name', 'location', 'status', 'service'],
    defaultLimit: 500,
    maxLimit: 500
  },
  members: {
    readAccess: 'admin',
    select: ['id', 'username', 'name', 'email', 'is_active', 'created_at', 'created_by_username', 'created_by_role', 'tenant_id'],
    order: ['id', 'username', 'name', 'email', 'is_active', 'created_at'],
    filter: ['id', 'username', 'name', 'email'],
    defaultLimit: 500,
    maxLimit: 500
  },
  admin_config: {
    readAccess: 'admin',
    select: ['id', 'wa_number', 'tenant_id'],
    order: ['id'],
    filter: ['id'],
    defaultLimit: 10,
    maxLimit: 10
  },
  admins: {
    readAccess: 'super_admin',
    select: ['id', 'username', 'email', 'name', 'role', 'is_active', 'tenant_id'],
    order: ['id', 'username', 'email', 'name', 'role', 'is_active'],
    filter: ['id', 'username', 'email', 'role'],
    defaultLimit: 100,
    maxLimit: 100
  },
  wa_leads: {
    readAccess: 'admin',
    select: ['id', 'member_name', 'talent_name', 'service', 'reference', 'created_at', 'archived_at', 'tenant_id'],
    order: ['id', 'member_name', 'talent_name', 'created_at'],
    filter: ['id', 'member_name', 'talent_name', 'service', 'reference'],
    defaultLimit: 500,
    maxLimit: 500
  }
};

const ALLOWED_TABLES = new Set(Object.keys(DB_TABLE_RULES));

function isValidTable(table) {
  return typeof table === 'string' && ALLOWED_TABLES.has(table.toLowerCase());
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseDbSelectOptions(req, cleanTable) {
  const rule = DB_TABLE_RULES[cleanTable];
  const query = req.query || {};

  let selectFields = [...rule.select];
  if (query.select !== undefined) {
    if (typeof query.select !== 'string' || !query.select.trim()) {
      return { error: 'Parameter select tidak valid.' };
    }
    if (query.select.trim() !== '*') {
      const requestedFields = query.select.split(',').map(field => field.trim()).filter(Boolean);
      if (
        requestedFields.length === 0 ||
        requestedFields.some(field => !rule.select.includes(field))
      ) {
        return { error: 'Kolom select tidak diizinkan untuk tabel ini.' };
      }
      selectFields = [...new Set(requestedFields)];
    }
  }

  let order = null;
  if (query.order !== undefined) {
    if (typeof query.order !== 'string' || !rule.order.includes(query.order)) {
      return { error: 'Kolom order tidak diizinkan untuk tabel ini.' };
    }
    order = query.order;
  }

  let ascending = true;
  if (query.ascending !== undefined) {
    if (query.ascending === 'true') ascending = true;
    else if (query.ascending === 'false') ascending = false;
    else return { error: 'Parameter ascending harus true atau false.' };
  }

  let limit = rule.defaultLimit;
  if (query.limit !== undefined) {
    if (typeof query.limit !== 'string' || !/^\d+$/.test(query.limit)) {
      return { error: 'Parameter limit harus bilangan bulat positif.' };
    }
    limit = Number(query.limit);
    if (limit < 1) {
      return { error: 'Parameter limit harus bilangan bulat positif.' };
    }
    limit = Math.min(limit, rule.maxLimit);
  }

  const hasFilterField = query.filterField !== undefined;
  const hasFilterValue = query.filterValue !== undefined;
  if (hasFilterField !== hasFilterValue) {
    return { error: 'filterField dan filterValue harus dikirim bersamaan.' };
  }

  let filterField = null;
  let filterValue = null;
  if (hasFilterField) {
    if (typeof query.filterField !== 'string' || !rule.filter.includes(query.filterField)) {
      return { error: 'Kolom filter tidak diizinkan untuk tabel ini.' };
    }
    if (typeof query.filterValue !== 'string' || !query.filterValue.trim() || query.filterValue.length > 200) {
      return { error: 'Nilai filter tidak valid atau terlalu panjang.' };
    }
    filterField = query.filterField;
    filterValue = query.filterValue.trim();
  }

  let ilike = false;
  if (query.ilike !== undefined) {
    if (query.ilike === 'true') ilike = true;
    else if (query.ilike === 'false') ilike = false;
    else return { error: 'Parameter ilike harus true atau false.' };
  }
  if (ilike && (!filterField || filterField === 'id')) {
    return { error: 'Filter ilike hanya boleh untuk kolom teks yang diizinkan.' };
  }

  const parseBooleanParam = (value, label) => {
    if (value === undefined) return false;
    if (value === 'true') return true;
    if (value === 'false') return false;
    throw new Error(`Parameter ${label} harus true atau false.`);
  };

  let single = false;
  let maybeSingle = false;
  try {
    single = parseBooleanParam(query.single, 'single');
    maybeSingle = parseBooleanParam(query.maybeSingle, 'maybeSingle');
  } catch (err) {
    return { error: err.message };
  }
  if (single && maybeSingle) {
    return { error: 'Parameter single dan maybeSingle tidak boleh dipakai bersamaan.' };
  }

  return {
    options: {
      selectFields,
      order,
      ascending,
      limit,
      filterField,
      filterValue,
      ilike,
      single,
      maybeSingle
    }
  };
}

function projectDbRecord(record, fields) {
  if (!isPlainObject(record)) return record;
  const projected = {};
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(record, field)) {
      projected[field] = record[field];
    }
  }
  return projected;
}

function escapeLikePattern(value) {
  return String(value).replace(/[%_\\]/g, '\\$&');
}

function validateDbMatch(cleanTable, match) {
  const rule = DB_TABLE_RULES[cleanTable];
  if (!isPlainObject(match)) {
    return { error: 'Kriteria match harus berupa objek.' };
  }

  const entries = Object.entries(match);
  if (entries.length !== 1) {
    return { error: 'Kriteria match wajib tepat satu kolom identitas.' };
  }

  const [field, rawValue] = entries[0];
  if (field !== 'id') {
    return { error: 'Update/hapus hanya boleh berdasarkan id unik.' };
  }
  if (typeof rawValue !== 'string' && typeof rawValue !== 'number') {
    return { error: 'Nilai match tidak valid.' };
  }

  const value = typeof rawValue === 'string' ? rawValue.trim() : rawValue;
  if (value === '' || String(value).length > 200) {
    return { error: 'Nilai match tidak valid atau terlalu panjang.' };
  }

  return { field, value };
}

function getDbMatchFromRequest(req) {
  if (isPlainObject(req.body?.match) && Object.keys(req.body.match).length > 0) {
    return req.body.match;
  }
  if (req.query?.id !== undefined) return { id: req.query.id };
  if (req.query?.username !== undefined) return { username: req.query.username };
  if (req.body?.id !== undefined) return { id: req.body.id };
  if (req.body?.username !== undefined) return { username: req.body.username };
  return {};
}

function validateDbString(value, label, maxLength, required = true) {
  if (value === undefined || value === null) {
    return required ? { error: `${label} wajib diisi.` } : { value: undefined };
  }
  if (typeof value !== 'string') {
    return { error: `${label} harus berupa teks.` };
  }
  const clean = value.trim();
  if (required && !clean) {
    return { error: `${label} wajib diisi.` };
  }
  if (clean.length > maxLength) {
    return { error: `${label} terlalu panjang.` };
  }
  return { value: clean };
}

function rejectUnknownDbFields(record, allowedFields) {
  const unknownFields = Object.keys(record).filter(field => !allowedFields.includes(field));
  return unknownFields.length > 0
    ? { error: 'Ada kolom yang tidak diizinkan untuk tabel ini.' }
    : null;
}

function normalizeDbImages(value) {
  if (value === undefined) return { value: [] };

  let images = value;
  if (typeof images === 'string') {
    try {
      images = JSON.parse(images);
    } catch (e) {
      images = [images];
    }
  }

  if (!Array.isArray(images) || images.length > 5) {
    return { error: 'Daftar gambar tidak valid atau terlalu banyak.' };
  }
  if (images.some(image => typeof image !== 'string' || image.length > 3500000)) {
    return { error: 'Ada gambar yang tidak valid atau terlalu besar.' };
  }

  return { value: images };
}

function sanitizeWaLeadRecord(record, auth) {
  if (!isPlainObject(record)) {
    return { error: 'Data lead harus berupa objek.' };
  }

  const unknownError = rejectUnknownDbFields(
    record,
    ['member_name', 'talent_name', 'service', 'reference']
  );
  if (unknownError) return unknownError;

  let memberName;
  if (auth.role === 'member') {
    memberName = String(auth.user?.name || auth.user?.username || '').trim();
    if (!memberName || memberName.length > 100) {
      return { error: 'Nama member pada sesi tidak valid.' };
    }
  } else {
    const memberNameResult = validateDbString(record.member_name, 'Nama member', 100);
    if (memberNameResult.error) return memberNameResult;
    memberName = memberNameResult.value;
  }

  const talentName = validateDbString(record.talent_name, 'Nama talent', 150);
  if (talentName.error) return talentName;
  const service = validateDbString(record.service, 'Layanan', 150);
  if (service.error) return service;
  const reference = validateDbString(record.reference, 'Referensi/catatan', 500);
  if (reference.error) return reference;

  return {
    record: {
      member_name: memberName,
      talent_name: talentName.value,
      service: service.value,
      reference: reference.value
    }
  };
}

function sanitizeDbInsertRecord(cleanTable, record, auth) {
  if (!isPlainObject(record)) {
    return { error: 'Setiap record harus berupa objek.' };
  }

  if (cleanTable === 'wa_leads') {
    return sanitizeWaLeadRecord(record, auth);
  }

  if (cleanTable === 'freelancers') {
    const unknownError = rejectUnknownDbFields(
      record,
      ['name', 'location', 'status', 'service', 'description', 'images']
    );
    if (unknownError) return unknownError;

    const name = validateDbString(record.name, 'Nama talent', 150);
    if (name.error) return name;
    const location = validateDbString(record.location ?? '-', 'Lokasi', 150);
    if (location.error) return location;
    const status = validateDbString(record.status ?? 'Available', 'Status', 50);
    if (status.error) return status;
    const service = validateDbString(record.service ?? '-', 'Layanan', 150);
    if (service.error) return service;
    const description = validateDbString(record.description ?? '', 'Deskripsi', 5000, false);
    if (description.error) return description;
    const images = normalizeDbImages(record.images);
    if (images.error) return images;

    return {
      record: {
        name: name.value,
        location: location.value,
        status: status.value,
        service: service.value,
        description: description.value || '',
        images: images.value
      }
    };
  }

  if (cleanTable === 'members') {
    const unknownError = rejectUnknownDbFields(record, ['username', 'name', 'email', 'is_active']);
    if (unknownError) return unknownError;

    const username = normalizeUsername(record.username);
    if (!username) {
      return { error: 'Username member wajib 3-50 karakter huruf kecil, angka, titik, garis bawah, atau strip.' };
    }
    const name = validateDbString(record.name ?? username, 'Nama member', 100);
    if (name.error) return name;
    const email = normalizeOptionalEmail(record.email);
    if (email === undefined) {
      return { error: 'Format email member tidak valid.' };
    }
    if (record.is_active !== undefined && typeof record.is_active !== 'boolean') {
      return { error: 'Status aktif member harus berupa boolean.' };
    }

    return {
      record: {
        username,
        name: name.value,
        email,
        is_active: record.is_active ?? true,
        session_version: 1
      }
    };
  }

  return { error: 'Insert langsung ke tabel ini tidak diizinkan.' };
}

function sanitizeDbUpdateData(cleanTable, data) {
  if (!isPlainObject(data) || Object.keys(data).length === 0) {
    return { error: 'Data pembaruan wajib berupa objek dan tidak boleh kosong.' };
  }

  const fieldRules = {
    freelancers: {
      name: ['Nama talent', 150],
      location: ['Lokasi', 150],
      status: ['Status', 50],
      service: ['Layanan', 150],
      description: ['Deskripsi', 5000]
    },
    members: {
      username: ['Username member', 100],
      name: ['Nama member', 100],
      email: ['Email member', 254]
    },
    admin_config: {
      wa_number: ['Nomor WhatsApp', 20]
    },
    wa_leads: {
      member_name: ['Nama member', 100],
      talent_name: ['Nama talent', 150],
      service: ['Layanan', 150],
      reference: ['Referensi/catatan', 500]
    }
  };

  const rules = fieldRules[cleanTable];
  if (!rules) {
    return { error: 'Update langsung ke tabel ini tidak diizinkan.' };
  }

  const allowedFields = cleanTable === 'freelancers'
    ? [...Object.keys(rules), 'images', 'archived_at']
    : cleanTable === 'members'
      ? [...Object.keys(rules), 'is_active']
      : cleanTable === 'wa_leads' ? [...Object.keys(rules), 'archived_at'] : Object.keys(rules);
  const unknownError = rejectUnknownDbFields(data, allowedFields);
  if (unknownError) return unknownError;

  const sanitized = {};
  for (const [field, [label, maxLength]] of Object.entries(rules)) {
    if (data[field] === undefined) continue;
    const result = validateDbString(data[field], label, maxLength, field !== 'description');
    if (result.error) return result;
    sanitized[field] = result.value || '';
  }

  if (cleanTable === 'members') {
    if (sanitized.username !== undefined) {
      const username = normalizeUsername(sanitized.username);
      if (!username) {
        return { error: 'Username member wajib 3-50 karakter huruf kecil, angka, titik, garis bawah, atau strip.' };
      }
      sanitized.username = username;
    }
    if (data.email !== undefined) {
      const email = normalizeOptionalEmail(data.email);
      if (email === undefined) return { error: 'Format email member tidak valid.' };
      sanitized.email = email;
    }
    if (data.is_active !== undefined) {
      if (typeof data.is_active !== 'boolean') {
        return { error: 'Status aktif member harus berupa boolean.' };
      }
      sanitized.is_active = data.is_active;
    }
  }

  if (cleanTable === 'admin_config' && sanitized.wa_number !== undefined) {
    sanitized.wa_number = sanitized.wa_number.replace(/[^0-9]/g, '');
    if (sanitized.wa_number.length < 8 || sanitized.wa_number.length > 20) {
      return { error: 'Nomor WhatsApp tidak valid.' };
    }
  }

  if (cleanTable === 'freelancers' && data.images !== undefined) {
    const images = normalizeDbImages(data.images);
    if (images.error) return images;
    sanitized.images = images.value;
  }

  if (data.archived_at !== undefined) {
    if (data.archived_at === true) sanitized.archived_at = new Date().toISOString();
    else if (data.archived_at === false || data.archived_at === null) sanitized.archived_at = null;
    else return { error: 'Status arsip tidak valid.' };
  }

  if (Object.keys(sanitized).length === 0) {
    return { error: 'Tidak ada kolom valid yang dapat diperbarui.' };
  }

  return { data: sanitized };
}

// 1. GET /api/db/data & GET /api/db/:table
async function handleDbSelect(req, res) {
  try {
    const table = req.params.table || req.query.table;
    if (!isValidTable(table)) {
      return res.status(400).json({ data: null, error: { message: `Tabel "${table}" tidak valid atau tidak diizinkan.` } });
    }

    const cleanTable = table.toLowerCase();
    const rule = DB_TABLE_RULES[cleanTable];
    const auth = rule.readAccess === 'member'
      ? await verifyAnyAuth(req)
      : await verifyAdminAuth(req);

    if (!auth) {
      return res.status(401).json({
        data: null,
        error: {
          message: rule.readAccess === 'member'
            ? 'Akses ditolak: Sesi member atau admin aktif diperlukan.'
            : 'Akses ditolak: Sesi admin aktif diperlukan untuk membaca data ini.'
        }
      });
    }
    if (rejectMustChangePassword(auth, res)) return;
    const tenantId = targetTenantForRequest(req, auth);
    if (OWNER_OPERATIONAL_TABLES.includes(cleanTable) && rejectOwnerOperational(auth, res)) return;
    if (rule.readAccess === 'super_admin' && !isPlatformOwnerAuth(auth)) {
      return res.status(403).json({
        data: null,
        error: { message: 'Akses ditolak: Hanya SuperAdmin yang dapat membaca data ini.' }
      });
    }

    const parsedOptions = parseDbSelectOptions(req, cleanTable);
    if (parsedOptions.error) {
      return res.status(400).json({ data: null, error: { message: parsedOptions.error } });
    }
    const options = parsedOptions.options;

    const sb = getSupabaseClient();
    if (!sb) return res.status(503).json({ data: null, error: { message: 'Database belum terkonfigurasi.' } });

    const buildQuery = (fields) => {
      let query = sb.from(cleanTable).select(fields.join(',')).eq('tenant_id', tenantId);
      if (options.filterField) {
        query = options.ilike
          ? query.ilike(options.filterField, escapeLikePattern(options.filterValue))
          : query.eq(options.filterField, options.filterValue);
      }
      if (options.order) query = query.order(options.order, { ascending: options.ascending });
      return query.limit(options.limit);
    };
    const runQuery = async (fields) => {
      const query = buildQuery(fields);
      if (options.single) return query.single();
      if (options.maybeSingle) return query.maybeSingle();
      return query;
    };

    let { data, error } = await runQuery(options.selectFields);
    if (error && /(created_by_(username|role)|archived_at)/i.test(error.message || '')) {
      ({ data, error } = await runQuery(
        options.selectFields.filter((field) => !field.startsWith('created_by_') && field !== 'archived_at')
      ));
    }
    if (error) {
      return res.status(200).json({ data: null, error: { message: 'Data tidak dapat diproses.' } });
    }

    let visibleData = data || [];
    if (cleanTable === 'freelancers' && auth?.role === 'member') {
      visibleData = visibleData.filter((row) => !row.archived_at);
    }
    return res.json({ data: cleanTable === 'freelancers' ? await signFreelancerImages(sb, visibleData) : cleanTable === 'members' ? maskMemberRowsForRole(visibleData, 'super_admin') : visibleData, error: null });
  } catch (err) {
    console.error('Error in DB Proxy Select:', err.message || err);
    return res.status(500).json({ data: null, error: { message: 'Terjadi kesalahan server.' } });
  }
}

app.get('/api/db/data', handleDbSelect);
app.get('/api/db/:table', handleDbSelect);

// 2. POST /api/db/data & POST /api/db/:table
async function handleDbInsert(req, res) {
  try {
    const table = req.params.table || req.body?.table;
    if (!isValidTable(table)) {
      return res.status(400).json({ data: null, error: { message: `Tabel "${table}" tidak valid.` } });
    }

    const cleanTable = table.toLowerCase();
    const auth = cleanTable === 'wa_leads'
      ? await verifyAnyAuth(req)
      : await verifyAdminAuth(req);

    if (!auth) {
      return res.status(401).json({
        data: null,
        error: {
          message: cleanTable === 'wa_leads'
            ? 'Akses ditolak: Sesi member atau admin aktif diperlukan untuk mencatat lead.'
            : 'Akses ditolak: Sesi admin aktif diperlukan untuk menambah data.'
        }
      });
    }

    if (rejectMustChangePassword(auth, res)) return;
    if (OWNER_OPERATIONAL_TABLES.includes(cleanTable) && rejectOwnerOperational(auth, res)) return;
    const tenantId = targetTenantForRequest(req, auth);
    if (cleanTable === 'admins' || cleanTable === 'admin_config') {
      return res.status(403).json({
        data: null,
        error: { message: 'Insert langsung ke tabel ini tidak diizinkan. Gunakan endpoint pengelolaan khusus.' }
      });
    }

    let insertData = req.body?.data !== undefined ? req.body.data : req.body;
    if (isPlainObject(insertData) && insertData.table) {
      const { table: _table, ...rest } = insertData;
      insertData = rest;
    }

    const rawRecords = Array.isArray(insertData) ? insertData : [insertData];
    if (cleanTable === 'wa_leads' && rawRecords.length !== 1) {
      return res.status(400).json({
        data: null,
        error: { message: 'Lead WhatsApp hanya boleh dikirim satu record per request.' }
      });
    }
    if (rawRecords.length === 0 || rawRecords.length > 5) {
      return res.status(400).json({
        data: null,
        error: { message: 'Jumlah record tidak valid atau terlalu banyak.' }
      });
    }

    let records = [];
    for (const rawRecord of rawRecords) {
      const sanitized = sanitizeDbInsertRecord(cleanTable, rawRecord, auth);
      if (sanitized.error) {
        return res.status(400).json({ data: null, error: { message: sanitized.error } });
      }
      records.push({ ...sanitized.record, tenant_id: tenantId });
    }

    if (cleanTable === 'members') {
      records = records.map(record => ({
        ...record,
        is_active: true,
        ...memberCreatorFields(auth)
      }));
    }

    const sb = getSupabaseClient();
    if (!sb) return res.status(503).json({ data: null, error: { message: 'Database belum terkonfigurasi.' } });

    if (cleanTable === 'members') {
      const { data: existingMembers, error: existingError } = await sb
        .from('members')
        .select('id, username, email, tenant_id');

      if (existingError || !Array.isArray(existingMembers)) {
        return res.status(503).json({
          data: null,
          error: { message: 'Gagal memeriksa data member yang sudah ada.' }
        });
      }

      const duplicateUsername = records.some(record => existingMembers.some(member =>
        String(member.username || '').trim().toLowerCase() === record.username.toLowerCase()
      ));
      const duplicate = duplicateUsername || records.some(record => existingMembers.some(member =>
        normalizeTenantSlug(member.tenant_id) === tenantId &&
        record.email && String(member.email || '').trim().toLowerCase() === record.email
      ));
      const duplicateInBatch = new Set(records.map(record => record.username.toLowerCase())).size !== records.length ||
        new Set(records.map(record => record.email).filter(Boolean)).size !== records.filter(record => record.email).length;

      if (duplicate || duplicateInBatch) {
        return res.status(409).json({
          data: null,
          error: { message: duplicateUsername || duplicateInBatch
            ? 'Username member sudah digunakan. Buat username yang berbeda.'
            : 'Email member sudah digunakan di usaha ini. Data lama tidak diubah.' }
        });
      }
    }

    if (cleanTable === 'freelancers') {
      records = await Promise.all(records.map(async record => ({
        ...record,
        images: await processFreelancerImagesForStorage(record.images, sb, tenantId)
      })));
    }

    let { data, error } = await sb
      .from(cleanTable)
      .insert(records)
      .select(DB_TABLE_RULES[cleanTable].select.join(','));

    // Aman bila kode ter-deploy sebelum migrasi D-011: ulangi tanpa kolom
    // pembuat; audit log tetap mencatat aktor. Setelah migrasi, tanda tampil.
    if (error && /(created_by_(username|role)|archived_at)/i.test(error.message || '')) {
      const legacyRecords = records.map(({ created_by_username, created_by_role, ...record }) => record);
      const legacySelect = DB_TABLE_RULES.members.select
        .filter((column) => !column.startsWith('created_by_'))
        .join(',');
      ({ data, error } = await sb.from(cleanTable).insert(legacyRecords).select(legacySelect));
      if (!error && Array.isArray(data)) {
        data = data.map((row, index) => ({ ...row, ...memberCreatorFields(auth) }));
      }
    }

    if (error) {
      if (cleanTable === 'members' && error.code === '23505') {
        return res.status(409).json({
          data: null,
          error: { message: 'Username member sudah digunakan. Buat username yang berbeda.' }
        });
      }
      return res.status(400).json({ data: null, error: { message: 'Data tidak dapat diproses.' } });
    }

    if (cleanTable === 'members' && Array.isArray(data)) {
      for (const member of data) {
        await auditLog(
          req,
          { ...auth.user, role: auth.role, tenant_id: tenantId },
          'member.create',
          'members',
          member.id || member.username
        );
      }
    }
    if (cleanTable === 'wa_leads') {
      void sendPushToAdmins({
        title: 'Lead WhatsApp baru',
        body: 'Ada permintaan member baru di dashboard Lead WhatsApp.',
        tag: 'prossindo-wa-lead',
        url: '/?dashboard=leads'
      }, tenantId);
    }
    return res.json({ data: cleanTable === 'members' ? maskMemberRowsForRole(data, 'super_admin') : data, error: null });
  } catch (err) {
    console.error('Error in DB Proxy Insert:', err.message || err);
    return res.status(500).json({ data: null, error: { message: 'Terjadi kesalahan server.' } });
  }
}

app.post('/api/db/data', checkWaLeadsRateLimit, handleDbInsert);
app.post('/api/db/:table', checkWaLeadsRateLimit, handleDbInsert);

// 3. PUT /api/db/data & PUT /api/db/:table
async function handleDbUpdate(req, res) {
  try {
    const table = req.params.table || req.body?.table;
    if (!isValidTable(table)) {
      return res.status(400).json({ data: null, error: { message: `Tabel "${table}" tidak valid.` } });
    }

    const auth = await verifyAdminAuth(req);
    if (!auth) {
      return res.status(401).json({ data: null, error: { message: 'Akses ditolak: Sesi admin aktif diperlukan untuk memperbarui data.' } });
    }

    if (rejectMustChangePassword(auth, res)) return;
    const cleanTable = table.toLowerCase();
    const tenantId = targetTenantForRequest(req, auth);
    if (OWNER_OPERATIONAL_TABLES.includes(cleanTable) && rejectOwnerOperational(auth, res)) return;
    if (cleanTable === 'admins') {
      return res.status(403).json({
        data: null,
        error: { message: 'Update langsung ke tabel admins tidak diizinkan. Gunakan endpoint pengelolaan admin.' }
      });
    }
    if (req.body?.upsert === true) {
      return res.status(400).json({
        data: null,
        error: { message: 'Upsert melalui proxy database tidak diizinkan.' }
      });
    }
    if (req.body?.ilike === true) {
      return res.status(400).json({
        data: null,
        error: { message: 'Match ilike untuk update tidak diizinkan.' }
      });
    }

    const matchResult = validateDbMatch(cleanTable, getDbMatchFromRequest(req));
    if (matchResult.error) {
      return res.status(400).json({ data: null, error: { message: matchResult.error } });
    }

    if (
      cleanTable === 'members' &&
      !['id', 'username', 'email'].includes(matchResult.field)
    ) {
      return res.status(400).json({
        data: null,
        error: { message: 'Member hanya dapat diperbarui berdasarkan id, username, atau email persis.' }
      });
    }

    const rawUpdateData = req.body?.data !== undefined ? req.body.data : req.body;
    const sanitized = sanitizeDbUpdateData(cleanTable, rawUpdateData);
    if (sanitized.error) {
      return res.status(400).json({ data: null, error: { message: sanitized.error } });
    }
    let updateData = sanitized.data;
    if (!canPerformAdminUpdate(auth.role, cleanTable, updateData, true)) {
      return res.status(403).json({
        data: null,
        error: { message: cleanTable === 'admin_config'
          ? 'Nomor WhatsApp penerima lead hanya dapat diubah SuperAdmin.'
          : 'Username dan email member hanya dapat diubah SuperAdmin.' }
      });
    }

    const sb = getSupabaseClient();
    if (!sb) return res.status(503).json({ data: null, error: { message: 'Database belum terkonfigurasi.' } });

    if (cleanTable === 'members') {
      const { data: currentMembers, error: currentError } = await sb
        .from('members')
        .select('id, username, email, is_active, session_version, tenant_id')
        .eq('tenant_id', tenantId)
        .eq(matchResult.field, matchResult.value);

      if (currentError || !Array.isArray(currentMembers) || currentMembers.length !== 1) {
        return res.status(404).json({
          data: null,
          error: { message: 'Member tidak ditemukan atau cocok dengan lebih dari satu data.' }
        });
      }

      const currentMember = currentMembers[0];
      if (updateData.username !== undefined &&
          updateData.username.toLowerCase() !== String(currentMember.username).toLowerCase()) {
        const { data: usernameOwners, error: usernameError } = await sb.from('members')
          .select('id, username').ilike('username', escapeLikePattern(updateData.username));
        if (usernameError || !Array.isArray(usernameOwners)) {
          return res.status(503).json({ data:null, error:{ message:'Gagal memeriksa username member.' } });
        }
        if (usernameOwners.some(m => String(m.id) !== String(currentMember.id) &&
            String(m.username||'').trim().toLowerCase() === updateData.username.toLowerCase())) {
          return res.status(409).json({ data:null, error:{ message:'Username member sudah digunakan. Buat username yang berbeda.' } });
        }
      }
      const identityChanged =
        (updateData.username !== undefined && updateData.username !== currentMember.username) ||
        (updateData.email !== undefined && updateData.email !== (currentMember.email || null)) ||
        (updateData.is_active !== undefined && updateData.is_active !== currentMember.is_active);

      if (identityChanged) {
        updateData = {
          ...updateData,
          session_version: Number(currentMember.session_version || 1) + 1
        };
      }
    }

    if (cleanTable === 'freelancers' && updateData.images) {
      const storageUrls = await processFreelancerImagesForStorage(updateData.images, sb, tenantId);

      try {
        const { data: oldRow } = await sb
          .from('freelancers')
          .select('images, tenant_id')
          .eq('tenant_id', tenantId)
          .eq(matchResult.field, matchResult.value)
          .maybeSingle();

        if (oldRow?.images) {
          let oldImages = oldRow.images;
          if (typeof oldImages === 'string') {
            try { oldImages = JSON.parse(oldImages); } catch (e) { oldImages = [oldImages]; }
          }
          if (Array.isArray(oldImages)) {
            const toRemove = [];
            for (const oldUrl of oldImages) {
              if (
                typeof oldUrl === 'string' &&
                oldUrl.includes('/freelancer-images/') &&
                !storageUrls.includes(oldUrl)
              ) {
                const parts = oldUrl.split('/freelancer-images/');
                if (parts[1]) {
                  const cleanFilename = storagePathFromImageValue(oldUrl);
                  if (cleanFilename) toRemove.push(cleanFilename);
                }
              }
            }
            if (toRemove.length > 0) {
              await sb.storage.from('freelancer-images').remove(toRemove);
            }
          }
        }
      } catch (cleanErr) {
        console.warn('[STORAGE] Peringatan pembersihan foto lama:', cleanErr.message);
      }

      updateData = { ...updateData, images: storageUrls };
    }

    const { data, error } = await sb
      .from(cleanTable)
      .update(updateData)
      .eq('tenant_id', tenantId)
      .eq('id', matchResult.value)
      .select(DB_TABLE_RULES[cleanTable].select.join(','));

    if (error && cleanTable === 'members' && error.code === '23505') {
      return res.status(409).json({ data: null, error: { message: 'Username member sudah digunakan. Buat username yang berbeda.' } });
    }
    if (error && /archived_at/i.test(error.message || '')) {
      return res.status(503).json({ data: null, error: { message: 'Fitur arsip belum aktif di database. Jalankan migrasi D-012 terlebih dahulu.' } });
    }
    if (error || !Array.isArray(data) || data.length !== 1) {
      return res.status(error ? 400 : 404).json({ data: null, error: { message: error ? 'Data tidak dapat diperbarui.' : 'Data tidak ditemukan.' } });
    }
    const auditAction = Object.hasOwn(updateData, 'archived_at')
      ? `${cleanTable === 'freelancers' ? 'talent' : 'lead'}.${updateData.archived_at ? 'archive' : 'restore'}`
      : `db.${cleanTable}.update`;
    await auditLog(req,{...auth.user,role:auth.role,tenant_id:tenantId},auditAction,cleanTable,matchResult.value);
    return res.json({ data: cleanTable === 'members' ? maskMemberRowsForRole(data, 'super_admin') : data, error: null });
  } catch (err) {
    console.error('Error in DB Proxy Update:', err.message || err);
    return res.status(500).json({ data: null, error: { message: 'Terjadi kesalahan server.' } });
  }
}

app.put('/api/db/data', mutationLimiter, handleDbUpdate);
app.put('/api/db/:table', mutationLimiter, handleDbUpdate);

// 4. DELETE /api/db/data & DELETE /api/db/:table
async function handleDbDelete(req, res) {
  try {
    const table = req.params.table || req.body?.table || req.query?.table;
    if (!isValidTable(table)) {
      return res.status(400).json({ success: false, error: { message: `Tabel "${table}" tidak valid.` } });
    }

    const auth = await verifyAdminAuth(req);
    if (!auth) {
      return res.status(401).json({ success: false, error: { message: 'Akses ditolak: Sesi admin aktif diperlukan untuk menghapus data.' } });
    }

    if (rejectMustChangePassword(auth, res)) return;
    const cleanTable = table.toLowerCase();
    const tenantId = targetTenantForRequest(req, auth);
    if (OWNER_OPERATIONAL_TABLES.includes(cleanTable) && rejectOwnerOperational(auth, res)) return;
    if (cleanTable === 'admins' || cleanTable === 'admin_config') {
      return res.status(403).json({
        success: false,
        error: { message: 'Hapus langsung dari tabel ini tidak diizinkan. Gunakan endpoint pengelolaan khusus.' }
      });
    }
    if (!canDeleteDbTable(auth.role, cleanTable, true)) {
      return res.status(403).json({
        success: false,
        error: { message: 'Hapus permanen hanya dapat dilakukan SuperAdmin. Admin biasa dapat mengarsipkan talent dan lead.' }
      });
    }

    const matchResult = validateDbMatch(cleanTable, getDbMatchFromRequest(req));
    if (matchResult.error) {
      return res.status(400).json({ success: false, error: { message: matchResult.error } });
    }
    if (
      cleanTable === 'members' &&
      !['id', 'username', 'email'].includes(matchResult.field)
    ) {
      return res.status(400).json({
        success: false,
        error: { message: 'Member hanya dapat dihapus berdasarkan id, username, atau email persis.' }
      });
    }

    const sb = getSupabaseClient();
    if (!sb) return res.status(503).json({ success: false, error: { message: 'Database belum terkonfigurasi.' } });

    if (cleanTable === 'freelancers' && matchResult.field === 'id') {
      try {
        const { data: row } = await sb
          .from('freelancers')
          .select('images, tenant_id')
          .eq('tenant_id', tenantId)
          .eq('id', matchResult.value)
          .maybeSingle();

        if (row?.images) {
          let images = row.images;
          if (typeof images === 'string') {
            try { images = JSON.parse(images); } catch (e) { images = [images]; }
          }
          if (Array.isArray(images)) {
            const filesToRemove = [];
            for (const imageUrl of images) {
              if (typeof imageUrl === 'string' && imageUrl.includes('/freelancer-images/')) {
                const parts = imageUrl.split('/freelancer-images/');
                if (parts[1]) {
                  const cleaned = storagePathFromImageValue(imageUrl);
                  const pathTenant = cleaned?.includes('/') ? cleaned.split('/')[0] : DEFAULT_TENANT_SLUG;
                  if (cleaned && pathTenant === tenantId) filesToRemove.push(cleaned);
                }
              }
            }
            if (filesToRemove.length > 0) {
              await sb.storage.from('freelancer-images').remove(filesToRemove);
            }
          }
        }
      } catch (storageErr) {
        console.warn('[STORAGE] Gagal menghapus foto saat hapus talent:', storageErr.message || storageErr);
      }
    }

    const { data: deletedRows, error } = await sb
      .from(cleanTable)
      .delete()
      .eq('tenant_id', tenantId)
      .eq('id', matchResult.value)
      .select('id');

    if (error || !Array.isArray(deletedRows) || deletedRows.length !== 1) {
      return res.status(error ? 400 : 404).json({ success: false, error: { message: error ? 'Data tidak dapat dihapus.' : 'Data tidak ditemukan.' } });
    }
    const deleteAction = cleanTable === 'freelancers' ? 'talent.delete' : cleanTable === 'wa_leads' ? 'lead.delete' : `db.${cleanTable}.delete`;
    await auditLog(req,{...auth.user,role:auth.role,tenant_id:tenantId},deleteAction,cleanTable,matchResult.value);
    return res.json({ success: true, error: null });
  } catch (err) {
    console.error('Error in DB Proxy Delete:', err.message || err);
    return res.status(500).json({ success: false, error: { message: 'Terjadi kesalahan server.' } });
  }
}

app.delete('/api/db/data', mutationLimiter, handleDbDelete);
app.delete('/api/db/:table', mutationLimiter, handleDbDelete);

// ==========================================
// VITE DEV & STATIC PRODUCTION SERVING
// ==========================================

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  const httpServer = http.createServer(app);
  let vite = null;

  if (!isProd && fs.existsSync(path.join(__dirname, 'vite.config.ts'))) {
    try {
      const { createServer: createViteServer } = await import('vite');
      vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: process.env.DISABLE_HMR === 'true'
            ? false
            : {
                server: httpServer,
                clientPort: 443,
              },
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
      console.log('[VITE] Middleware Vite berhasil diaktifkan untuk mode pengembangan.');
    } catch (err) {
      console.warn('[VITE] Vite middleware tidak aktif, menggunakan serving statis:', err.message);
    }
  }

  // Melayani file build statis jika direktori dist tersedia
  if (fs.existsSync(path.join(__dirname, 'dist'))) {
    app.use(express.static(path.join(__dirname, 'dist')));
  }

  // Fallback route untuk Single Page Application
  app.get('*', async (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'API endpoint not found' });
    }
    try {
      if (vite) {
        let template = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf-8');
        template = await vite.transformIndexHtml(req.originalUrl, template);
        return res.status(200).set({ 'Content-Type': 'text/html' }).end(template);
      }
      if (fs.existsSync(path.join(__dirname, 'dist', 'index.html'))) {
        return res.sendFile(path.join(__dirname, 'dist', 'index.html'));
      }
      res.sendFile(path.join(__dirname, 'index.html'));
    } catch (err) {
      if (vite) vite.ssrFixStacktrace(err);
      next(err);
    }
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running at http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  startServer().catch(err => {
    console.error('Fatal server startup error:', err);
    process.exit(1);
  });
}

export default app;
