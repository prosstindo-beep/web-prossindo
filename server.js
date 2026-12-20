import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { createClient } from '@supabase/supabase-js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;

// Percayai proxy reversibel pertama (NGINX/Cloud Run/Vercel) untuk identifikasi IP yang aman
app.set('trust proxy', 1);

app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// CORS Middleware untuk menangani request dari browser / iframe preview
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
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

// 2. Batasi login member untuk memperlambat tebakan username.
// Login member tahap ini masih hanya username, jadi batas ini penting.
const memberLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  validate: {
    xForwardedForHeader: false,
    forwardedHeader: false,
    trustProxy: false
  },
  message: {
    success: false,
    message: 'Terlalu banyak percobaan login member. Silakan coba lagi setelah 15 menit.'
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

// Middleware untuk menerapkan waLeadsLimiter khusus operasi tabel wa_leads
const checkWaLeadsRateLimit = (req, res, next) => {
  const targetTable = String(req.params.table || req.body?.table || req.query?.table || '').toLowerCase();
  if (targetTable === 'wa_leads') {
    return waLeadsLimiter(req, res, next);
  }
  next();
};

function getSupabaseConfig() {
  let url = process.env.SUPABASE_URL || '';
  let key = process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY || '';
  let serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

  // Deteksi dan perbaiki otomatis jika SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY tertukar di environment
  if (url && !url.startsWith('http')) {
    if (serviceKey && serviceKey.startsWith('http')) {
      const temp = url;
      url = serviceKey;
      serviceKey = temp;
    } else if (key && key.startsWith('http')) {
      const temp = url;
      url = key;
      key = temp;
    }
  }

  // Jika SUPABASE_URL kosong atau masih placeholder 'your-project', gunakan fallback dari VITE_SUPABASE_URL atau VITE_API_BASE_URL jika berisi domain Supabase
  if (!url || url.includes('your-project') || !url.startsWith('http')) {
    if (process.env.VITE_SUPABASE_URL && !process.env.VITE_SUPABASE_URL.includes('your-project')) {
      url = process.env.VITE_SUPABASE_URL;
    } else if (process.env.VITE_API_BASE_URL && process.env.VITE_API_BASE_URL.includes('supabase.co')) {
      url = process.env.VITE_API_BASE_URL;
    }
  }

  if (!key || key.includes('your-anon-key')) {
    if (process.env.VITE_SUPABASE_ANON_KEY) {
      key = process.env.VITE_SUPABASE_ANON_KEY;
    }
  }

  return { supabaseUrl: url, supabaseKey: key, serviceRoleKey: serviceKey };
}

let supabaseClientInstance = null;

function getSupabaseClient() {
  if (!supabaseClientInstance) {
    const { supabaseUrl, supabaseKey, serviceRoleKey } = getSupabaseConfig();
    const key = serviceRoleKey || supabaseKey;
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

// ==========================================
// IN-MEMORY FALLBACK STORE (AI Studio / Preview)
// ==========================================
const mockStore = {
  admin_config: [
    { id: 1, wa_number: '6285111029242', updated_at: new Date().toISOString() }
  ],
  admins: [],
  members: [],
  freelancers: [
    {
      id: 1,
      name: 'Rian Pratama',
      location: 'Jakarta Selatan',
      status: 'Available',
      service: 'Fullstack Web Developer',
      description: 'Spesialis aplikasi web modern dengan React, TypeScript, Node.js, Express, dan PostgreSQL. Berpengalaman 5+ tahun mengerjakan sistem web scalable.',
      images: [
        'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=600&auto=format&fit=crop&q=80',
        'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=600&auto=format&fit=crop&q=80'
      ],
      created_at: new Date().toISOString()
    },
    {
      id: 2,
      name: 'Siti Rahmawati',
      location: 'Bandung',
      status: 'Available',
      service: 'UI/UX & Product Designer',
      description: 'Desain produk antarmuka responsif, user research, wireframing, dan design system Figma berkualitas tinggi.',
      images: [
        'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?w=600&auto=format&fit=crop&q=80',
        'https://images.unsplash.com/photo-1580489944761-15a19d654956?w=600&auto=format&fit=crop&q=80'
      ],
      created_at: new Date().toISOString()
    },
    {
      id: 3,
      name: 'Dimas Anggara',
      location: 'Surabaya',
      status: 'Available',
      service: 'Video Editor & Motion Designer',
      description: 'Kreator konten visual, motion graphics, color grading, dan reels/TikTok dengan Premiere Pro & After Effects.',
      images: [
        'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=600&auto=format&fit=crop&q=80'
      ],
      created_at: new Date().toISOString()
    },
    {
      id: 4,
      name: 'Anisa Putri',
      location: 'Yogyakarta',
      status: 'Available',
      service: 'Copywriter & Content Strategist',
      description: 'Penulisan naskah persuasif, storytelling brand, optimasi SEO artikel, dan strategi konten media sosial terarah.',
      images: [
        'https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=600&auto=format&fit=crop&q=80'
      ],
      created_at: new Date().toISOString()
    }
  ],
  wa_leads: []
};

// ==========================================
// DEFAULT APP CONFIG
// ==========================================

let appWaNumber = '6285111029242';

// Operasi konfigurasi WhatsApp ke Supabase
async function getAppConfigFromDb() {
  const sb = getSupabaseClient();
  if (sb) {
    try {
      const { data, error } = await sb
        .from('admin_config')
        .select('*')
        .eq('id', 1)
        .maybeSingle();

      if (!error && data && data.wa_number) {
        return { wa_number: String(data.wa_number).trim() };
      }
    } catch (err) {
      console.warn('[CONFIG] Peringatan saat membaca admin_config dari Supabase:', err.message || err);
    }
  }
  return { wa_number: mockStore.admin_config[0]?.wa_number || appWaNumber };
}

async function saveAppConfigToDb(waNumber) {
  appWaNumber = waNumber;
  if (mockStore.admin_config[0]) {
    mockStore.admin_config[0].wa_number = waNumber;
    mockStore.admin_config[0].updated_at = new Date().toISOString();
  }
  const sb = getSupabaseClient();
  if (!sb) {
    return { wa_number: waNumber };
  }

  try {
    const { data: existing, error: findErr } = await sb
      .from('admin_config')
      .select('id')
      .eq('id', 1)
      .maybeSingle();

    if (findErr) {
      console.warn('[CONFIG] Query check admin_config:', findErr.message);
    }

    if (existing) {
      const { data, error } = await sb
        .from('admin_config')
        .update({ wa_number: waNumber, updated_at: new Date().toISOString() })
        .eq('id', 1)
        .select();

      if (error) throw error;
      return data?.[0] || { wa_number: waNumber };
    } else {
      const { data, error } = await sb
        .from('admin_config')
        .insert([{ id: 1, wa_number: waNumber, updated_at: new Date().toISOString() }])
        .select();

      if (error) throw error;
      return data?.[0] || { wa_number: waNumber };
    }
  } catch (err) {
    console.warn('[CONFIG] Supabase save failed, fallback to in-memory:', err.message);
    return { wa_number: waNumber };
  }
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
            public: true,
            fileSizeLimit: 10485760, // 10MB
            allowedMimeTypes: ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']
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
async function uploadImageToSupabaseStorage(base64Data, sb, preferredName = '') {
  if (!base64Data || typeof base64Data !== 'string') return null;
  // Jika sudah merupakan link URL eksternal (http/https), kembalikan langsung
  if (base64Data.startsWith('http://') || base64Data.startsWith('https://')) {
    return base64Data;
  }

  await ensureFreelancerImagesBucket(sb);

  let mimeType = 'image/jpeg';
  let base64String = base64Data;
  const matches = base64Data.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
  if (matches && matches.length === 3) {
    mimeType = matches[1];
    base64String = matches[2];
  }

  const buffer = Buffer.from(base64String, 'base64');
  let ext = mimeType.split('/')[1] || 'jpg';
  if (ext === 'jpeg') ext = 'jpg';
  if (preferredName && preferredName.includes('.')) {
    const extMatch = preferredName.split('.').pop().toLowerCase();
    if (['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(extMatch)) {
      ext = extMatch === 'jpeg' ? 'jpg' : extMatch;
    }
  }

  const uniqueFilename = `freelancer-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;

  const { data, error } = await sb.storage
    .from('freelancer-images')
    .upload(uniqueFilename, buffer, {
      contentType: mimeType,
      upsert: true
    });

  if (error) {
    console.error('[STORAGE] Gagal upload ke bucket freelancer-images:', error.message);
    throw error;
  }

  const { data: pubData } = sb.storage.from('freelancer-images').getPublicUrl(uniqueFilename);
  const publicUrl = pubData?.publicUrl;
  console.log(`[STORAGE] Berhasil upload gambar ke Supabase Storage: ${publicUrl}`);
  return publicUrl || null;
}

// Helper untuk memastikan semua gambar freelancer disimpan sebagai URL Supabase Storage, bukan Base64
async function processFreelancerImagesForStorage(images, sb) {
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
          const uploadedUrl = await uploadImageToSupabaseStorage(item, sb);
          if (uploadedUrl) finalUrls.push(uploadedUrl);
        } catch (err) {
          console.warn('[STORAGE] Gagal konversi base64 ke Storage URL:', err.message);
        }
      } else if (item.startsWith('http://') || item.startsWith('https://')) {
        finalUrls.push(item);
      }
    }
  }
  return finalUrls;
}

// Server-side state (Map global) untuk melacak token sesi admin yang sah
const activeAdminSessions = new Map();
const IS_PRODUCTION = process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production';
const ADMIN_SESSION_SECRET = process.env.ADMIN_SESSION_SECRET || '';

function hasStrongAdminSessionSecret() {
  const secret = ADMIN_SESSION_SECRET.trim();
  return secret.length >= 32 && !/(placeholder|your[-_]|example|change[-_ ]?me)/i.test(secret);
}

const SESSION_TOKEN_CONFIG = {
  admin: {
    purpose: 'admin-session',
    audience: 'prossindo-admin',
    role: 'admin',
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
      payload.role !== config.role ||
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

function generateSessionToken(adminData) {
  if (!hasStrongAdminSessionSecret()) {
    throw new Error('Konfigurasi sesi admin belum aman.');
  }
  const config = SESSION_TOKEN_CONFIG.admin;
  const now = Date.now();
  const payload = {
    id: adminData.id,
    username: adminData.username || '',
    email: adminData.email || '',
    name: adminData.name || adminData.username || '',
    role: config.role,
    purpose: config.purpose,
    aud: config.audience,
    iat: now,
    exp: now + config.ttlMs
  };
  const token = signSessionToken(payload, config.purpose);

  activeAdminSessions.set(token, {
    user: { ...adminData, role: 'admin' },
    expiresAt: payload.exp
  });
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

  // 1. Cek dari Map memori aktif
  const session = activeAdminSessions.get(clean);
  if (session) {
    if (Date.now() > session.expiresAt || session.user?.role !== 'admin') {
      activeAdminSessions.delete(clean);
      return null;
    }
    return session.user;
  }

  // 2. Cek token bertanda tangan dengan purpose/audience khusus admin.
  const payload = verifySignedSessionToken(clean, 'admin');
  if (!payload) return null;

  const user = {
    id: payload.id,
    username: payload.username,
    email: payload.email,
    name: payload.name,
    role: payload.role
  };
  activeAdminSessions.set(clean, { user, expiresAt: payload.exp });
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
  if (!sessionUser || sessionUser.role !== 'member') return null;

  const sb = getSupabaseClient();
  if (!sb) return null;

  try {
    let query = sb
      .from('members')
      .select('id, username, name, created_at');

    if (sessionUser.id !== undefined && sessionUser.id !== null && sessionUser.id !== '') {
      query = query.eq('id', sessionUser.id);
    } else if (sessionUser.username) {
      query = query.ilike('username', sessionUser.username);
    } else {
      return null;
    }

    const { data, error } = await query;
    if (error || !Array.isArray(data)) return null;

    const foundMember = data.find(member => {
      const sameId =
        sessionUser.id !== undefined &&
        sessionUser.id !== null &&
        sessionUser.id !== '' &&
        String(member.id) === String(sessionUser.id);
      const sameUsername =
        String(member.username || '').trim().toLowerCase() ===
        String(sessionUser.username || '').trim().toLowerCase();
      return sameId && sameUsername;
    });

    if (!foundMember) return null;

    return {
      role: 'member',
      user: {
        id: foundMember.id,
        username: foundMember.username,
        name: foundMember.name || foundMember.username,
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
  // 1. Dari Header Authorization
  const authHeader = req.headers.authorization || req.headers.Authorization;
  if (authHeader && typeof authHeader === 'string') {
    const trimmed = authHeader.trim();
    if (/^bearer\s+/i.test(trimmed)) {
      return trimmed.replace(/^bearer\s+/i, '').trim();
    }
    if (trimmed.length > 0) {
      return trimmed;
    }
  }

  // 2. Dari Custom Header
  const customHeaders = [
    req.headers['x-admin-token'],
    req.headers['x-access-token'],
    req.headers['x-auth-token'],
    req.headers['token']
  ];
  for (const h of customHeaders) {
    if (h && typeof h === 'string' && h.trim()) {
      return h.trim();
    }
  }

  // 3. Dari Request Body
  if (req.body && typeof req.body === 'object') {
    if (req.body.token && typeof req.body.token === 'string' && req.body.token.trim()) {
      return req.body.token.trim();
    }
    if (req.body.accessToken && typeof req.body.accessToken === 'string' && req.body.accessToken.trim()) {
      return req.body.accessToken.trim();
    }
  }

  // 4. Dari Query Parameter
  if (req.query) {
    if (req.query.token && typeof req.query.token === 'string' && req.query.token.trim()) {
      return req.query.token.trim();
    }
    if (req.query.access_token && typeof req.query.access_token === 'string' && req.query.access_token.trim()) {
      return req.query.access_token.trim();
    }
  }

  return null;
}

const extractAdminToken = extractAuthToken;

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
  if (IS_PRODUCTION && !sb) return null;

  // 1. Periksa token sesi server khusus admin, lalu pastikan baris admin
  // masih ada agar penghapusan admin langsung mencabut akses token lama.
  const sessionUser = verifyServerSessionToken(token);
  if (sessionUser && sessionUser.role === 'admin') {
    if (!sb) {
      return { role: 'admin', isSuperAdmin: true, user: sessionUser };
    }

    try {
      const { data: adminRows, error: dbError } = await sb
        .from('admins')
        .select('id, username, email, role');

      if (dbError || !Array.isArray(adminRows)) return null;

      const matchedAdmin = adminRows.find(admin => {
        if (admin.role !== 'admin') return false;
        const sameId =
          sessionUser.id !== undefined &&
          sessionUser.id !== null &&
          sessionUser.id !== '' &&
          String(admin.id) === String(sessionUser.id);
        const sameUsername =
          sessionUser.username &&
          String(admin.username || '').trim().toLowerCase() ===
            String(sessionUser.username).trim().toLowerCase();
        const sameEmail =
          sessionUser.email &&
          String(admin.email || '').trim().toLowerCase() ===
            String(sessionUser.email).trim().toLowerCase();
        return sameId || sameUsername || sameEmail;
      });

      if (!matchedAdmin) return null;

      return {
        role: 'admin',
        isSuperAdmin: true,
        user: {
          id: matchedAdmin.id,
          email: matchedAdmin.email || sessionUser.email || '',
          username: matchedAdmin.username || '',
          name: sessionUser.name || matchedAdmin.username || '',
          role: 'admin'
        }
      };
    } catch (err) {
      console.error('[AUTH] Kesalahan saat memeriksa sesi admin:', err.message || err);
      return null;
    }
  }

  if (!sb) {
    return null;
  }

  try {
    // 2. Validasi token JWT langsung ke Supabase Auth
    let authUser = null;
    const { data: authData, error: authError } = await sb.auth.getUser(token);

    if (!authError && authData && authData.user) {
      authUser = authData.user;
    } else {
      return null;
    }

    if (!authUser) return null;

    const authEmail = (authUser.email || '').trim().toLowerCase();

    // 2. Memastikan akun pengguna memiliki role = 'admin' pada tabel admins
    const { data: adminRows, error: dbError } = await sb
      .from('admins')
      .select('id, username, email, role');

    if (dbError || !Array.isArray(adminRows) || adminRows.length === 0) {
      console.warn('[AUTH] Gagal memuat tabel admins atau tabel kosong di Supabase:', dbError?.message);
      return null;
    }

    const matchedAdmin = adminRows.find(a => {
      const u = (a.username || '').trim().toLowerCase();
      const e = (a.email || '').trim().toLowerCase();
      const idStr = String(a.id || '');
      return (
        (e && authEmail && e === authEmail) ||
        (u && authEmail && u === authEmail) ||
        (idStr && idStr === String(authUser.id))
      );
    });

    if (!matchedAdmin) {
      console.warn(`[AUTH] User JWT (${authEmail}) tidak ditemukan di tabel admins Supabase.`);
      return null;
    }

    // Pastikan akun memiliki role = 'admin'
    const roleValue = matchedAdmin.role;
    if (roleValue !== 'admin') {
      console.warn(`[AUTH] User JWT (${authEmail}) tidak memiliki role 'admin' di tabel admins (role: ${roleValue}).`);
      return null;
    }

    return {
      role: 'admin',
      isSuperAdmin: true,
      user: {
        id: matchedAdmin.id,
        authId: authUser.id,
        email: matchedAdmin.email || authUser.email,
        username: matchedAdmin.username || '',
        name: matchedAdmin.username || '',
        role: 'admin'
      }
    };
  } catch (err) {
    console.error('[AUTH] Kesalahan saat verifikasi token JWT admin:', err.message || err);
    return null;
  }
}

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Endpoint status sistem (kredensial Supabase terisolasi dan TIDAK dibocorkan ke client)
app.get('/api/config', (req, res) => {
  const { supabaseUrl } = getSupabaseConfig();
  res.json({
    status: 'connected',
    isolated: true,
    supabaseConfigured: Boolean(supabaseUrl),
    inMemoryActive: !Boolean(supabaseUrl)
  });
});

// Mengambil konfigurasi WhatsApp langsung dari tabel admin_config Supabase
app.get('/api/config/wa', async (req, res) => {
  try {
    const cfg = await getAppConfigFromDb();
    res.json({ wa_number: cfg.wa_number || '6285111029242' });
  } catch (err) {
    console.error('Error fetching WA config from Supabase:', err.message || err);
    res.json({ wa_number: '6285111029242' });
  }
});

// Menyimpan pembaruan konfigurasi WhatsApp langsung dan penuh ke tabel admin_config Supabase
app.post('/api/config/wa', async (req, res) => {
  const adminAuth = await verifyAdminAuth(req);
  if (!adminAuth) {
    return res.status(401).json({ success: false, message: 'Akses ditolak. Sesi admin aktif diperlukan.' });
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
    await saveAppConfigToDb(clean);
    console.log(`[CONFIG] Nomor WhatsApp berhasil diperbarui ke tabel admin_config: ${clean}`);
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
app.post('/api/auth/verify', async (req, res) => {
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
    if (adminAuth && adminAuth.role === 'admin') {
      return res.json({ authenticated: true, role: 'admin', user: adminAuth.user });
    }

    const memberAuth = await verifyMemberAuth(req);
    if (memberAuth && memberAuth.role === 'member') {
      return res.json({ authenticated: true, role: 'member', user: memberAuth.user });
    }

    const { supabaseUrl, supabaseKey } = getSupabaseConfig();
    if (!supabaseUrl || !supabaseKey) {
      return res.status(401).json({
        authenticated: false,
        message: 'Sesi otentikasi tidak valid.'
      });
    }

    const resp = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: {
        'Authorization': `Bearer ${token}`,
        'apikey': supabaseKey
      }
    });

    const data = await resp.json().catch(() => ({}));
    if (resp.ok && data && data.id) {
      // Pengguna Supabase Auth biasa tidak otomatis menjadi member/admin.
      return res.json({ authenticated: true, role: 'authenticated', user: data });
    }

    return res.status(401).json({
      authenticated: false,
      message: data.msg || data.message || 'Sesi otentikasi tidak valid atau telah kedaluwarsa.'
    });
  } catch (err) {
    console.error('Auth verification error:', err.message || err);
    return res.status(401).json({ authenticated: false, message: 'Autentikasi gagal atau token tidak valid.' });
  }
});

// Endpoint untuk mengambil daftar admin (Hanya dapat diakses oleh admin aktif, langsung dari tabel admins Supabase)
app.get('/api/admin/list', async (req, res) => {
  const adminAuth = await verifyAdminAuth(req);
  if (!adminAuth) {
    return res.status(401).json({ success: false, message: 'Akses ditolak. Sesi admin aktif diperlukan.' });
  }

  const sb = getSupabaseClient();
  if (!sb) {
    return res.status(503).json({ success: false, message: 'Layanan autentikasi belum terkonfigurasi.' });
  }

  try {
    const { data: dbAdmins, error } = await sb
      .from('admins')
      .select('*')
      .order('id', { ascending: true });

    if (error) {
      console.error('[AUTH] Gagal membaca tabel admins Supabase:', error.message);
      return res.status(500).json({ success: false, message: 'Gagal memuat daftar admin dari database: ' + error.message });
    }

    const sanitized = (dbAdmins || []).map(a => {
      const u = a.username || '';
      return {
        id: a.id,
        email: a.email || '',
        username: u,
        name: a.name || u,
        role: a.role || '',
        autoConfirmed: true,
        createdAt: a.created_at || new Date().toISOString()
      };
    });

    res.json({ success: true, admins: sanitized });
  } catch (err) {
    console.error('Error in /api/admin/list:', err.message || err);
    res.status(500).json({ success: false, message: 'Terjadi kesalahan saat memuat daftar admin.' });
  }
});

// Endpoint untuk pendaftaran Admin Baru (auto-confirmed) secara langsung dan penuh ke database Supabase
app.post('/api/admin/create-admin', async (req, res) => {
  try {
    const adminAuth = await verifyAdminAuth(req);
    if (!adminAuth) {
      return res.status(401).json({ 
        success: false, 
        message: 'Akses ditolak. Anda harus login sebagai Super Admin untuk menambah admin baru.' 
      });
    }

    const { email, password, name, username } = req.body || {};
    if (!email || typeof email !== 'string' || !email.includes('@') || !email.includes('.')) {
      return res.status(400).json({ success: false, message: 'Format email admin baru tidak valid.' });
    }

    if (!password || typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ success: false, message: 'Password admin baru minimal 6 karakter.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanUsername = String(username || cleanEmail.split('@')[0]).trim().replace(/\s+/g, '_');
    const cleanName = String(name || cleanUsername).trim();

    if (cleanEmail.length > 254 || cleanUsername.length > 100 || cleanName.length > 100) {
      return res.status(400).json({ success: false, message: 'Data admin baru terlalu panjang.' });
    }
    if (!cleanUsername) {
      return res.status(400).json({ success: false, message: 'Username admin baru wajib diisi.' });
    }

    const sb = getSupabaseClient();
    if (!sb) {
      return res.status(503).json({ success: false, message: 'Layanan autentikasi belum terkonfigurasi.' });
    }

    // 1. Username dan email admin harus unik. Akun lama tidak pernah
    // ditimpa lewat endpoint pembuatan admin.
    const { data: existingDbAdmins, error: existingError } = await sb
      .from('admins')
      .select('id, username, email');

    if (existingError || !Array.isArray(existingDbAdmins)) {
      console.error('[AUTH] Gagal memeriksa duplikasi admin:', existingError?.message);
      return res.status(500).json({ success: false, message: 'Gagal memeriksa data admin di database.' });
    }

    const duplicateAdmin = existingDbAdmins.find(admin =>
      String(admin.username || '').trim().toLowerCase() === cleanUsername.toLowerCase() ||
      String(admin.email || '').trim().toLowerCase() === cleanEmail
    );

    if (duplicateAdmin) {
      return res.status(409).json({
        success: false,
        message: 'Username atau email admin sudah digunakan. Akun lama tidak diubah.'
      });
    }

    const bcryptPasswordHash = await bcrypt.hash(password, 10);
    const { data: inserted, error: insErr } = await sb
      .from('admins')
      .insert([{
        username: cleanUsername,
        email: cleanEmail,
        password_hash: bcryptPasswordHash,
        role: 'admin'
      }])
      .select('id, username, email, role');

    if (insErr) {
      if (insErr.code === '23505') {
        return res.status(409).json({
          success: false,
          message: 'Username atau email admin sudah digunakan. Akun lama tidak diubah.'
        });
      }
      console.error('CRITICAL: Gagal INSERT ke tabel admins Supabase:', insErr.message);
      return res.status(500).json({ success: false, message: 'Gagal menambahkan admin ke database: ' + insErr.message });
    }

    const dbAdminRecord = inserted?.[0];
    console.log(`[AUTH] Admin baru "${cleanUsername}" berhasil disimpan ke tabel admins Supabase.`);

    const adminEntry = {
      id: dbAdminRecord?.id || Date.now(),
      email: cleanEmail,
      username: cleanUsername,
      name: cleanName,
      role: 'admin',
      autoConfirmed: true,
      createdAt: dbAdminRecord?.created_at || new Date().toISOString()
    };

    // 3. Sinkronisasi opsional ke Supabase Auth jika Service Role Key tersedia
    const { supabaseUrl, serviceRoleKey } = getSupabaseConfig();
    if (serviceRoleKey) {
      try {
        await fetch(`${supabaseUrl}/auth/v1/admin/users`, {
          method: 'POST',
          headers: {
            'apikey': serviceRoleKey,
            'Authorization': `Bearer ${serviceRoleKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            email: cleanEmail,
            password: password,
            email_confirm: true,
            user_metadata: { role: 'admin', full_name: cleanName, username: cleanUsername }
          })
        });
      } catch (e) {}
    }

    return res.status(201).json({
      success: true,
      message: `Akun Super Admin baru "${cleanUsername}" (${cleanEmail}) berhasil didaftarkan dan tersimpan langsung di database Supabase!`,
      admin: adminEntry
    });
  } catch (err) {
    console.error('Error saat create admin:', err.message || err);
    return res.status(500).json({ 
      success: false, 
      message: 'Gagal membuat akun admin: ' + (err.message || 'Kesalahan server') 
    });
  }
});

// Handler login admin terpusat dengan bcrypt.compare dan tabel admins Supabase
async function handleAdminLogin(req, res) {
  try {
    const { emailOrUsername, email, username, identifier, password } = req.body || {};
    const inputIdentifier = (emailOrUsername || identifier || email || username || '').trim();

    if (!inputIdentifier) {
      return res.status(400).json({ 
        success: false, 
        valid: false, 
        message: 'Email atau username admin wajib diisi.' 
      });
    }

    if (!password || typeof password !== 'string') {
      return res.status(400).json({ 
        success: false, 
        valid: false, 
        message: 'Password admin wajib diisi.' 
      });
    }

    const cleanInput = inputIdentifier.trim().toLowerCase();

    // Validasi login admin langsung ke database Supabase.
    // Tanpa Supabase atau secret sesi yang kuat, login ditolak (fail closed).
    const sb = getSupabaseClient();
    if (!sb || !hasStrongAdminSessionSecret()) {
      return res.status(503).json({
        success: false,
        valid: false,
        message: 'Layanan autentikasi admin belum terkonfigurasi.'
      });
    }

    // Ambil data admin dari tabel admins di Supabase
    const { data: dbAdmins, error: queryErr } = await sb
      .from('admins')
      .select('*');

    if (queryErr || !Array.isArray(dbAdmins) || dbAdmins.length === 0) {
      return res.status(401).json({ 
        success: false, 
        valid: false, 
        message: 'Kredensial admin tidak ditemukan di database Supabase.' 
      });
    }

    const foundDbAdmin = dbAdmins.find(a => {
      const u = (a.username || '').trim().toLowerCase();
      const e = (a.email || '').trim().toLowerCase();
      return (e && e === cleanInput) || (u && u === cleanInput);
    });

    if (!foundDbAdmin || !foundDbAdmin.password_hash) {
      return res.status(401).json({ 
        success: false, 
        valid: false, 
        message: 'Kredensial admin tidak ditemukan.' 
      });
    }

    // Gunakan bcrypt.compare untuk mencocokkan password input dengan password_hash di database Supabase
    const isMatch = await bcrypt.compare(password, foundDbAdmin.password_hash);
    if (!isMatch) {
      return res.status(401).json({ 
        success: false, 
        valid: false, 
        message: 'Password tidak cocok.' 
      });
    }

    // Pastikan akun pengguna memiliki role = 'admin' pada tabel admins
    const roleValue = foundDbAdmin.role;
    if (roleValue !== 'admin') {
      return res.status(403).json({ 
        success: false, 
        valid: false, 
        message: 'Akses ditolak: Akun tidak memiliki hak akses role admin.' 
      });
    }

    const adminEmail = foundDbAdmin.email || '';
    const adminPayload = {
      id: foundDbAdmin.id,
      username: foundDbAdmin.username || '',
      email: adminEmail,
      name: foundDbAdmin.name || foundDbAdmin.username || '',
      role: 'admin'
    };

    // Sinkronisasi/akuisisi token JWT Supabase Auth resmi
    let token = null;
    try {
      const authRes = await sb.auth.signInWithPassword({
        email: adminEmail,
        password: password
      });
      if (authRes.data?.session?.access_token) {
        token = authRes.data.session.access_token;
      }
    } catch (authErr) {
      console.warn('[AUTH] Notice saat sign in Supabase Auth:', authErr.message || authErr);
    }

    if (!token) {
      const { serviceRoleKey } = getSupabaseConfig();
      if (serviceRoleKey) {
        try {
          await sb.auth.admin.createUser({
            email: adminEmail,
            password: password,
            email_confirm: true,
            user_metadata: { role: 'admin', username: foundDbAdmin.username, name: adminPayload.name }
          });
          const retryAuth = await sb.auth.signInWithPassword({
            email: adminEmail,
            password: password
          });
          if (retryAuth.data?.session?.access_token) {
            token = retryAuth.data.session.access_token;
          }
        } catch (syncErr) {
          // Abaikan jika user sudah terdaftar di Supabase Auth
        }
      }
    }

    // Jika Supabase Auth JWT belum tersedia, gunakan server session token
    if (!token) {
      token = generateSessionToken(adminPayload);
    }

    console.log(`[AUTH] Admin login berhasil via bcrypt di tabel admins Supabase: username=${foundDbAdmin.username}`);
    return res.json({
      success: true,
      valid: true,
      message: 'Login admin berhasil.',
      admin: adminPayload,
      user: adminPayload,
      token: token
    });
  } catch (err) {
    console.error('[AUTH] Kesalahan pada endpoint login admin:', err.message || err);
    return res.status(500).json({ 
      success: false, 
      valid: false, 
      message: 'Terjadi kesalahan pada server saat autentikasi admin: ' + (err.message || 'Kesalahan server') 
    });
  }
}

// Endpoint login admin dengan proteksi Rate Limiter (maksimal 5 percobaan per 15 menit)
app.post('/api/admin/login', adminLoginLimiter, handleAdminLogin);
app.post('/api/admin/verify-credentials', adminLoginLimiter, handleAdminLogin);

// Endpoint untuk login member dengan verifikasi strict ke tabel members Supabase
app.post('/api/member/login', memberLoginLimiter, async (req, res) => {
  try {
    const { username } = req.body || {};

    if (!username || typeof username !== 'string' || !username.trim()) {
      return res.status(400).json({ success: false, message: 'Username member wajib diisi.' });
    }

    const cleanUsername = username.trim();
    const lowerUser = cleanUsername.toLowerCase();

    if (cleanUsername.length > 100) {
      return res.status(400).json({ success: false, message: 'Username member terlalu panjang.' });
    }

    if (lowerUser === 'admin' || lowerUser === 'superadmin') {
      return res.status(400).json({ 
        success: false, 
        message: 'Akun Super Admin wajib login melalui menu Admin.' 
      });
    }

    const sb = getSupabaseClient();
    if (!sb || !hasStrongAdminSessionSecret()) {
      return res.status(503).json({
        success: false,
        message: 'Layanan login member belum terkonfigurasi.'
      });
    }

    // Cari kecocokan username di tabel members Supabase (case-insensitive strict match)
    const { data: matchedMembers, error: queryErr } = await sb
      .from('members')
      .select('id, username, name, created_at')
      .ilike('username', cleanUsername);

    if (queryErr) {
      console.error('[MEMBER LOGIN] Gagal query tabel members Supabase:', queryErr.message);
      return res.status(500).json({ 
        success: false, 
        message: 'Gagal memverifikasi data member ke database Supabase.' 
      });
    }

    // Pastikan kecocokan exact match tanpa wildcard
    const foundMember = Array.isArray(matchedMembers)
      ? matchedMembers.find(m => String(m.username || '').trim().toLowerCase() === lowerUser)
      : null;

    if (!foundMember) {
      console.warn(`[MEMBER LOGIN] Login member ditolak: Username "${cleanUsername}" tidak terdaftar di tabel members.`);
      return res.status(401).json({
        success: false,
        message: 'Username tidak terdaftar. Silakan hubungi Admin untuk pendaftaran.'
      });
    }

    const memberPayload = {
      id: foundMember.id,
      username: foundMember.username,
      name: foundMember.name || foundMember.username,
      created_at: foundMember.created_at,
      role: 'member'
    };
    const memberSession = generateMemberSessionToken(memberPayload);

    console.log(`[MEMBER LOGIN] Member terverifikasi valid: id=${foundMember.id}, username=${foundMember.username}`);

    return res.json({
      success: true,
      message: 'Login member berhasil.',
      member: memberPayload,
      user: memberPayload,
      token: memberSession.token,
      expires_at: memberSession.expiresAt,
      session: {
        access_token: memberSession.token,
        token: memberSession.token,
        expires_at: memberSession.expiresAt,
        user: memberPayload
      }
    });
  } catch (err) {
    console.error('Error in /api/member/login:', err.message || err);
    return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server saat login member.' });
  }
});

// Endpoint untuk menghapus admin (Hanya dapat diakses oleh admin aktif, langsung dari tabel admins Supabase)
app.delete('/api/admin/:id', async (req, res) => {
  try {
    const adminAuth = await verifyAdminAuth(req);
    if (!adminAuth) {
      return res.status(401).json({ success: false, message: 'Akses ditolak.' });
    }

    const { id } = req.params;
    const cleanId = String(id).trim();

    if (!cleanId || cleanId.length > 100) {
      return res.status(400).json({ success: false, message: 'Identitas admin yang akan dihapus tidak valid.' });
    }

    const sb = getSupabaseClient();
    if (!sb) {
      return res.status(503).json({ success: false, message: 'Layanan autentikasi belum terkonfigurasi.' });
    }

    const { data: adminRows, error: listError } = await sb
      .from('admins')
      .select('id, username, email, role');

    if (listError || !Array.isArray(adminRows)) {
      console.error('[ADMIN] Gagal memeriksa daftar admin sebelum penghapusan:', listError?.message);
      return res.status(500).json({ success: false, message: 'Gagal memeriksa data admin di database.' });
    }

    const targetAdmin = adminRows.find(admin =>
      String(admin.id) === cleanId ||
      String(admin.username || '').trim().toLowerCase() === cleanId.toLowerCase()
    );

    if (!targetAdmin) {
      return res.status(404).json({ success: false, message: 'Admin yang akan dihapus tidak ditemukan.' });
    }

    const currentAdmin = adminAuth.user || {};
    const isSelf =
      (currentAdmin.id !== undefined &&
        currentAdmin.id !== null &&
        currentAdmin.id !== '' &&
        String(currentAdmin.id) === String(targetAdmin.id)) ||
      (currentAdmin.username &&
        String(currentAdmin.username).trim().toLowerCase() ===
          String(targetAdmin.username || '').trim().toLowerCase()) ||
      (currentAdmin.email &&
        String(currentAdmin.email).trim().toLowerCase() ===
          String(targetAdmin.email || '').trim().toLowerCase());

    if (isSelf) {
      return res.status(409).json({
        success: false,
        message: 'Admin yang sedang login tidak dapat menghapus akunnya sendiri.'
      });
    }

    const adminRoleCount = adminRows.filter(admin => admin.role === 'admin').length;
    if (targetAdmin.role === 'admin' && adminRoleCount <= 1) {
      return res.status(409).json({
        success: false,
        message: 'Admin terakhir tidak dapat dihapus.'
      });
    }

    const { error: delErr } = await sb
      .from('admins')
      .delete()
      .eq('id', targetAdmin.id);

    if (delErr) {
      console.error('[ADMIN] Gagal menghapus admin dari database Supabase:', delErr.message);
      return res.status(500).json({ success: false, message: 'Gagal menghapus admin dari database: ' + delErr.message });
    }

    for (const [token, session] of activeAdminSessions.entries()) {
      const sessionUser = session.user || {};
      if (
        String(sessionUser.id) === String(targetAdmin.id) ||
        String(sessionUser.username || '').trim().toLowerCase() ===
          String(targetAdmin.username || '').trim().toLowerCase() ||
        String(sessionUser.email || '').trim().toLowerCase() ===
          String(targetAdmin.email || '').trim().toLowerCase()
      ) {
        activeAdminSessions.delete(token);
      }
    }

    console.log(`[AUTH] Admin "${targetAdmin.username || targetAdmin.id}" berhasil dihapus dari tabel admins Supabase.`);
    return res.json({ success: true, message: 'Admin berhasil dihapus dari database.' });
  } catch (err) {
    console.error('Error saat menghapus admin:', err.message || err);
    return res.status(500).json({ success: false, message: 'Gagal menghapus admin: ' + (err.message || 'Kesalahan server') });
  }
});

// ==========================================
// UPLOAD GAMBAR FREELANCER (SUPABASE STORAGE)
// Bucket: 'freelancer-images'
// ==========================================

app.post('/api/upload/freelancer-image', async (req, res) => {
  try {
    const auth = await verifyAdminAuth(req);
    if (!auth) {
      return res.status(401).json({ 
        success: false, 
        message: 'Akses ditolak: Hanya Super Admin yang berhak mengunggah gambar.' 
      });
    }

    const { image, images, filename } = req.body || {};
    const inputList = Array.isArray(images) ? images : (image ? [image] : []);

    if (inputList.length === 0) {
      return res.status(400).json({ 
        success: false, 
        message: 'Harap sertakan data gambar untuk diunggah.' 
      });
    }

    const sb = getSupabaseClient();
    if (!sb) {
      const uploadedUrls = [];
      for (const item of inputList) {
        const rawData = (typeof item === 'object' && item !== null) ? (item.image || item.data) : item;
        if (!rawData || typeof rawData !== 'string') continue;
        uploadedUrls.push(rawData);
      }
      return res.json({
        success: true,
        url: uploadedUrls[0] || '',
        urls: uploadedUrls,
        message: 'Gambar berhasil diproses (mode penyimpanan lokal).'
      });
    }

    const uploadedUrls = [];
    for (const item of inputList) {
      const rawData = (typeof item === 'object' && item !== null) ? (item.image || item.data) : item;
      if (!rawData || typeof rawData !== 'string') continue;

      if (rawData.startsWith('http://') || rawData.startsWith('https://')) {
        uploadedUrls.push(rawData);
      } else {
        const customName = (typeof item === 'object' && item !== null && item.name) ? item.name : filename;
        const pubUrl = await uploadImageToSupabaseStorage(rawData, sb, customName);
        if (pubUrl) uploadedUrls.push(pubUrl);
      }
    }

    if (uploadedUrls.length === 0) {
      return res.status(400).json({ 
        success: false, 
        message: 'Format gambar tidak valid atau gagal diproses.' 
      });
    }

    return res.json({
      success: true,
      url: uploadedUrls[0],
      urls: uploadedUrls,
      message: 'Gambar berhasil diunggah ke Supabase Storage (bucket: freelancer-images).'
    });
  } catch (err) {
    console.error('[STORAGE] Error upload freelancer image:', err.message || err);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengunggah gambar ke Supabase Storage: ' + (err.message || 'Kesalahan server')
    });
  }
});

// ==========================================
// BACKEND DATABASE PROXY (SUPABASE PROXY ARCHITECTURE)
// ==========================================

const DB_TABLE_RULES = {
  freelancers: {
    readAccess: 'member',
    select: ['id', 'name', 'location', 'status', 'service', 'description', 'images', 'created_at'],
    order: ['id', 'name', 'location', 'status', 'service', 'created_at'],
    filter: ['id', 'name', 'location', 'status', 'service'],
    defaultLimit: 500,
    maxLimit: 500
  },
  members: {
    readAccess: 'admin',
    select: ['id', 'username', 'name', 'created_at'],
    order: ['id', 'username', 'name', 'created_at'],
    filter: ['id', 'username', 'name'],
    defaultLimit: 500,
    maxLimit: 500
  },
  admin_config: {
    readAccess: 'admin',
    select: ['id', 'wa_number'],
    order: ['id'],
    filter: ['id'],
    defaultLimit: 10,
    maxLimit: 10
  },
  admins: {
    readAccess: 'admin',
    select: ['id', 'username', 'email', 'role'],
    order: ['id', 'username', 'email', 'role'],
    filter: ['id', 'username', 'email', 'role'],
    defaultLimit: 100,
    maxLimit: 100
  },
  wa_leads: {
    readAccess: 'admin',
    select: ['id', 'member_name', 'talent_name', 'service', 'reference', 'created_at'],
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
  if (!rule.filter.includes(field)) {
    return { error: 'Kolom match tidak diizinkan untuk tabel ini.' };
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

  if (!Array.isArray(images) || images.length > 20) {
    return { error: 'Daftar gambar tidak valid atau terlalu banyak.' };
  }
  if (images.some(image => typeof image !== 'string' || image.length > 2500000)) {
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
    const unknownError = rejectUnknownDbFields(record, ['username', 'name']);
    if (unknownError) return unknownError;

    const username = validateDbString(record.username, 'Username member', 100);
    if (username.error) return username;
    const name = validateDbString(record.name ?? username.value, 'Nama member', 100);
    if (name.error) return name;

    return { record: { username: username.value, name: name.value } };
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
      name: ['Nama member', 100]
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
    ? [...Object.keys(rules), 'images']
    : Object.keys(rules);
  const unknownError = rejectUnknownDbFields(data, allowedFields);
  if (unknownError) return unknownError;

  const sanitized = {};
  for (const [field, [label, maxLength]] of Object.entries(rules)) {
    if (data[field] === undefined) continue;
    const result = validateDbString(data[field], label, maxLength, field !== 'description');
    if (result.error) return result;
    sanitized[field] = result.value || '';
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

    const parsedOptions = parseDbSelectOptions(req, cleanTable);
    if (parsedOptions.error) {
      return res.status(400).json({ data: null, error: { message: parsedOptions.error } });
    }
    const options = parsedOptions.options;

    const sb = getSupabaseClient();
    if (!sb) {
      let list = [...(mockStore[cleanTable] || [])];

      if (options.filterField) {
        const filterValue = options.filterValue.toLowerCase();
        list = list.filter(item => {
          const value = String(item[options.filterField] ?? '').toLowerCase();
          return options.ilike ? value.includes(filterValue) : value === filterValue;
        });
      }

      if (options.order) {
        list.sort((a, b) => {
          const aValue = a[options.order];
          const bValue = b[options.order];
          if (aValue === bValue) return 0;
          if (aValue === undefined || aValue === null) return 1;
          if (bValue === undefined || bValue === null) return -1;
          const comparison = aValue < bValue ? -1 : 1;
          return options.ascending ? comparison : -comparison;
        });
      }

      list = list
        .slice(0, options.limit)
        .map(record => projectDbRecord(record, options.selectFields));

      if (options.single || options.maybeSingle) {
        return res.json({ data: list[0] || null, error: null });
      }
      return res.json({ data: list, error: null });
    }

    let query = sb.from(cleanTable).select(options.selectFields.join(','));

    if (options.filterField) {
      if (options.ilike) {
        query = query.ilike(options.filterField, escapeLikePattern(options.filterValue));
      } else {
        query = query.eq(options.filterField, options.filterValue);
      }
    }
    if (options.order) {
      query = query.order(options.order, { ascending: options.ascending });
    }
    query = query.limit(options.limit);

    if (options.single) {
      const { data, error } = await query.single();
      if (error) {
        return res.status(200).json({ data: null, error: { message: error.message, code: error.code } });
      }
      return res.json({ data, error: null });
    }

    if (options.maybeSingle) {
      const { data, error } = await query.maybeSingle();
      if (error) {
        return res.status(200).json({ data: null, error: { message: error.message, code: error.code } });
      }
      return res.json({ data, error: null });
    }

    const { data, error } = await query;
    if (error) {
      return res.status(200).json({ data: null, error: { message: error.message, code: error.code } });
    }

    return res.json({ data: data || [], error: null });
  } catch (err) {
    console.error('Error in DB Proxy Select:', err.message || err);
    return res.status(500).json({ data: null, error: { message: err.message || 'Internal Server Error' } });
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
    if (rawRecords.length === 0 || rawRecords.length > 20) {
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
      records.push(sanitized.record);
    }

    const sb = getSupabaseClient();
    if (!sb) {
      records = records.map(record => ({
        id: Date.now() + Math.floor(Math.random() * 1000),
        ...record,
        created_at: new Date().toISOString()
      }));
      if (!mockStore[cleanTable]) mockStore[cleanTable] = [];
      records.forEach(record => mockStore[cleanTable].push(record));
      return res.json({
        data: records.map(record => projectDbRecord(record, DB_TABLE_RULES[cleanTable].select)),
        error: null
      });
    }

    if (cleanTable === 'freelancers') {
      records = await Promise.all(records.map(async record => ({
        ...record,
        images: await processFreelancerImagesForStorage(record.images, sb)
      })));
    }

    const { data, error } = await sb
      .from(cleanTable)
      .insert(records)
      .select(DB_TABLE_RULES[cleanTable].select.join(','));

    if (error) {
      return res.status(400).json({ data: null, error: { message: error.message, code: error.code } });
    }

    return res.json({ data, error: null });
  } catch (err) {
    console.error('Error in DB Proxy Insert:', err.message || err);
    return res.status(500).json({ data: null, error: { message: err.message || 'Internal Server Error' } });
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

    const cleanTable = table.toLowerCase();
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

    const rawUpdateData = req.body?.data !== undefined ? req.body.data : req.body;
    const sanitized = sanitizeDbUpdateData(cleanTable, rawUpdateData);
    if (sanitized.error) {
      return res.status(400).json({ data: null, error: { message: sanitized.error } });
    }
    let updateData = sanitized.data;

    const sb = getSupabaseClient();
    if (!sb) {
      if (cleanTable === 'admin_config') {
        if (updateData.wa_number) {
          appWaNumber = updateData.wa_number;
          if (mockStore.admin_config[0]) {
            mockStore.admin_config[0].wa_number = appWaNumber;
            mockStore.admin_config[0].updated_at = new Date().toISOString();
          }
        }
        return res.json({ data: [{ id: 1, wa_number: appWaNumber }], error: null });
      }

      const targetList = mockStore[cleanTable] || [];
      const updatedList = [];
      for (let i = 0; i < targetList.length; i++) {
        const item = targetList[i];
        if (String(item[matchResult.field]) === String(matchResult.value)) {
          targetList[i] = { ...item, ...updateData, updated_at: new Date().toISOString() };
          updatedList.push(projectDbRecord(targetList[i], DB_TABLE_RULES[cleanTable].select));
        }
      }
      return res.json({ data: updatedList, error: null });
    }

    if (cleanTable === 'freelancers' && updateData.images) {
      const storageUrls = await processFreelancerImagesForStorage(updateData.images, sb);

      try {
        const { data: oldRow } = await sb
          .from('freelancers')
          .select('images')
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
                  const cleanFilename = decodeURIComponent(parts[1].split('?')[0]);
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
      .eq(matchResult.field, matchResult.value)
      .select(DB_TABLE_RULES[cleanTable].select.join(','));

    if (error) {
      return res.status(400).json({ data: null, error: { message: error.message, code: error.code } });
    }

    return res.json({ data, error: null });
  } catch (err) {
    console.error('Error in DB Proxy Update:', err.message || err);
    return res.status(500).json({ data: null, error: { message: err.message || 'Internal Server Error' } });
  }
}

app.put('/api/db/data', handleDbUpdate);
app.put('/api/db/:table', handleDbUpdate);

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

    const cleanTable = table.toLowerCase();
    if (cleanTable === 'admins' || cleanTable === 'admin_config') {
      return res.status(403).json({
        success: false,
        error: { message: 'Hapus langsung dari tabel ini tidak diizinkan. Gunakan endpoint pengelolaan khusus.' }
      });
    }

    const matchResult = validateDbMatch(cleanTable, getDbMatchFromRequest(req));
    if (matchResult.error) {
      return res.status(400).json({ success: false, error: { message: matchResult.error } });
    }

    const sb = getSupabaseClient();
    if (!sb) {
      if (cleanTable in mockStore) {
        mockStore[cleanTable] = mockStore[cleanTable].filter(item =>
          String(item[matchResult.field]) !== String(matchResult.value)
        );
      }
      return res.json({ success: true, error: null });
    }

    if (cleanTable === 'freelancers' && matchResult.field === 'id') {
      try {
        const { data: row } = await sb
          .from('freelancers')
          .select('images')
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
                  const cleaned = decodeURIComponent(parts[1].split('?')[0]);
                  if (cleaned) filesToRemove.push(cleaned);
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

    const { error } = await sb
      .from(cleanTable)
      .delete()
      .eq(matchResult.field, matchResult.value);

    if (error) {
      return res.status(400).json({ success: false, error: { message: error.message, code: error.code } });
    }

    return res.json({ success: true, error: null });
  } catch (err) {
    console.error('Error in DB Proxy Delete:', err.message || err);
    return res.status(500).json({ success: false, error: { message: err.message || 'Internal Server Error' } });
  }
}

app.delete('/api/db/data', handleDbDelete);
app.delete('/api/db/:table', handleDbDelete);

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
