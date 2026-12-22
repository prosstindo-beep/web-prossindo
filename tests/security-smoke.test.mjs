import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildMemberEditUpdate } from '../src/memberEdit.mjs';
import { filterCatalog } from '../src/catalogFilter.mjs';

// Mode Vercel mencegah server.js membuka port tetap saat diimpor untuk test.
process.env.VERCEL = '1';
process.env.NODE_ENV = 'production';
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.ADMIN_SESSION_SECRET;

const { default: app, canDeleteDbTable, canPerformAdminUpdate, maskMemberEmail, maskMemberRowsForRole, validatePushSubscription, deriveVapidKeys, getPushConfig, evaluateLicenseStatus, resolveTargetTenant, canAccessTenant, isPlatformOwnerAuth, memberCreatorFields, sanitizeAuditLogRow, isKeepaliveCooldownActive, KEEPALIVE_COOLDOWN_MS } = await import('../server.js');
let server;
let baseUrl;

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

test('health hidup dan API tidak di-cache', async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.ok(res.headers.get('content-security-policy'));
});

test('anonim ditolak dari katalog dan data admin', async () => {
  for (const path of ['/api/db/freelancers', '/api/db/members', '/api/admin/list']) {
    const res = await fetch(`${baseUrl}${path}`);
    assert.equal(res.status, 401, path);
  }
});

test('anonim ditolak dari upload dan hapus massal', async () => {
  const upload = await fetch(`${baseUrl}/api/upload/freelancer-image`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ images: [] })
  });
  assert.equal(upload.status, 401);

  const remove = await fetch(`${baseUrl}/api/db/freelancers`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ match: { status: 'Available' } })
  });
  assert.equal(remove.status, 401);
});

test('origin asing tidak menerima CORS', async () => {
  const res = await fetch(`${baseUrl}/api/admin/login`, {
    method: 'OPTIONS',
    headers: { origin: 'https://evil.example' }
  });
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

test('guard peran penting tetap ada di server', async () => {
  const source = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(source, /requireAdminAuth\(req, res, \{ superOnly: true \}\)/);
  assert.match(source, /!canDeleteDbTable\(auth\.role, cleanTable, true\)/);
  assert.match(source, /field !== 'id'/);
  assert.match(source, /HttpOnly; SameSite=Lax/);
});


test('D-018 admin pelanggan mengelola tenant sendiri', () => {
  assert.equal(canPerformAdminUpdate('admin', 'members', { username: 'baru' }, true), true);
  assert.equal(canPerformAdminUpdate('admin', 'members', { email: 'baru@example.com' }, true), true);
  assert.equal(canPerformAdminUpdate('admin', 'members', { name: 'Nama Baru' }, true), true);
  assert.equal(canPerformAdminUpdate('admin', 'members', { is_active: false }, true), true);
  assert.equal(canPerformAdminUpdate('admin', 'admin_config', { wa_number: '628123456789' }, true), true);
  assert.equal(canPerformAdminUpdate('super_admin', 'members', { username: 'baru' }), true);
  assert.equal(canPerformAdminUpdate('super_admin', 'admin_config', { wa_number: '628123456789' }), true);
  assert.equal(canPerformAdminUpdate('member', 'members', { name: 'Nama Baru' }), false);
});


test('keepalive gagal tertutup tanpa Supabase dan cron valid', async () => {
  const res = await fetch(`${baseUrl}/api/keepalive`);
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.deepEqual(Object.keys(body).sort(), ['status', 'timestamp']);
  assert.equal(body.status, 'error');

  const vercel = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual(vercel.crons, [{ path: '/api/keepalive', schedule: '17 3 * * *' }]);

  const workflow = await readFile(new URL('../.github/workflows/keepalive.yml', import.meta.url), 'utf8');
  assert.match(workflow, /cron: '43 9 \* \* \*'/);
  assert.match(workflow, /curl --fail-with-body/);
  assert.match(workflow, /https:\/\/prossindo\.vercel\.app\/api\/keepalive/);
  assert.equal(KEEPALIVE_COOLDOWN_MS, 60 * 60 * 1000);
  assert.equal(isKeepaliveCooldownActive(1000, 1000 + KEEPALIVE_COOLDOWN_MS - 1), true);
  assert.equal(isKeepaliveCooldownActive(1000, 1000 + KEEPALIVE_COOLDOWN_MS), false);
  assert.equal(isKeepaliveCooldownActive(0, Date.now()), false);
});


test('nomor WA dan bearer lama tidak dapat diakses anonim', async () => {
  const wa = await fetch(`${baseUrl}/api/config/wa`);
  assert.equal(wa.status, 401);
  const bearer = await fetch(`${baseUrl}/api/db/freelancers`, {
    headers: { authorization: 'Bearer token-lama' }
  });
  assert.equal(bearer.status, 401);
  const source = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /req\.headers\.authorization/);
  assert.doesNotMatch(source, /activeAdminSessions/);
});


test('edit member menghormati D-010 dan menandai perubahan identitas', () => {
  const current = { name: 'Member Uji', username: 'member-uji', email: 'lama@example.com' };
  assert.deepEqual(
    buildMemberEditUpdate('admin', current, { name: 'Nama Baru', username: 'diubah', email: 'baru@example.com' }),
    { update: { name: 'Nama Baru' }, identityChanged: false }
  );
  assert.deepEqual(
    buildMemberEditUpdate('super_admin', current, { name: 'Member Uji', username: 'member-baru', email: '' }),
    { update: { username: 'member-baru', email: null }, identityChanged: true }
  );
  assert.match(buildMemberEditUpdate('super_admin', current, { name: 'Member Uji', username: 'x', email: '' }).error, /Username/);
  assert.match(buildMemberEditUpdate('super_admin', current, { name: 'Member Uji', username: 'member-uji', email: 'salah' }).error, /email/);
});


test('hapus member memakai id unik, bukan username', async () => {
  const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const adminView = await readFile(new URL('../src/components/AdminView.tsx', import.meta.url), 'utf8');
  assert.match(app, /dbProxy\.delete\('members', \{ id \}\)/);
  assert.doesNotMatch(app, /dbProxy\.delete\('members', \{ username \}\)/);
  assert.match(adminView, /type: 'member', id: m\.id/);
});


test('riwayat tindakan aman dan modal/error memiliki guard', async () => {
  const clean = sanitizeAuditLogRow({
    id: 1, created_at: '2026-12-22T00:00:00Z', actor_username: 'admin',
    actor_role: 'super_admin', action: 'admin_config.wa.update',
    target_type: 'admin_config', target_id: '1', result: 'success',
    ip_address: '203.0.113.1', user_agent: 'rahasia', wa_number: '628123'
  });
  assert.deepEqual(Object.keys(clean).sort(), [
    'action', 'actor_role', 'actor_username', 'created_at', 'id',
    'result', 'target_id', 'target_type', 'tenant_id'
  ]);
  const anon = await fetch(`${baseUrl}/api/admin/audit-log`);
  assert.equal(anon.status, 401);

  const modal = await readFile(new URL('../src/components/accessibleModal.ts', import.meta.url), 'utf8');
  assert.match(modal, /event\.key === 'Escape'/);
  assert.match(modal, /event\.key !== 'Tab'/);
  assert.match(modal, /previouslyFocused\?\.focus\(\)/);
  const catalog = await readFile(new URL('../src/components/CatalogView.tsx', import.meta.url), 'utf8');
  assert.match(catalog, /Katalog gagal dimuat/);
  assert.match(catalog, /Coba lagi/);
});


test('katalog mencari semua field, filter status, dan urut', () => {
  const rows = [
    { id: 1, name: 'Bima', service: 'Fotografi', location: 'Jakarta', description: 'Produk', status: 'Available', created_at: '2026-01-01' },
    { id: 2, name: 'Ayu', service: 'Desain', location: 'Bandung', description: 'Logo', status: 'Busy', created_at: '2026-02-01' }
  ];
  assert.deepEqual(filterCatalog(rows, { search: 'logo' }).map((r) => r.id), [2]);
  assert.deepEqual(filterCatalog(rows, { search: 'jakarta', status: 'Available' }).map((r) => r.id), [1]);
  assert.deepEqual(filterCatalog(rows, { sort: 'newest' }).map((r) => r.id), [2, 1]);
  assert.deepEqual(filterCatalog(rows, { search: 'tidak-ada' }), []);
});

test('dashboard, lead, dan pending login memiliki guard UX', async () => {
  const admin = await readFile(new URL('../src/components/AdminView.tsx', import.meta.url), 'utf8');
  assert.ok(admin.indexOf('#persetujuan-member') < admin.indexOf('#kelola-member'));
  assert.ok(admin.indexOf('#kelola-member') < admin.indexOf('#kelola-admin'));
  assert.ok(admin.indexOf('#akun-saya') < admin.indexOf('#riwayat-tindakan'));
  assert.match(admin, /id="persetujuan-member" className="order-4/);
  const modals = await readFile(new URL('../src/components/Modals.tsx', import.meta.url), 'utf8');
  assert.match(modals, /Lead belum berhasil dicatat/);
  assert.match(modals, /Tetap buka WhatsApp tanpa catatan lead/);
  const login = await readFile(new URL('../src/components/LoginView.tsx', import.meta.url), 'utf8');
  assert.match(login, /sessionStorage\.setItem\('prossindo_pending_login'/);
  assert.doesNotMatch(login, /sessionStorage\.setItem\([^)]*requestToken/);
  assert.match(login, /token permintaan tidak disimpan/);
});


test('dokumentasi, meta privat, lazy dashboard, dan kartu semantik', async () => {
  const contract = await readFile(new URL('../API_CONTRACT.md', import.meta.url), 'utf8');
  assert.match(contract, /D-008/);
  assert.match(contract, /D-010/);
  assert.match(contract, /signed URL 1 jam/);
  assert.match(contract, /audit-log/);
  assert.match(contract, /keepalive/);
  assert.match(contract, /D-017/);
  assert.match(contract, /\/api\/push\/subscribe/);
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(readme, /npm run check/);
  assert.match(readme, /Rollback/);
  assert.match(readme, /Backup/);
  assert.doesNotMatch(readme, /GEMINI_API_KEY/);
  const index = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(index, /noindex, nofollow/);
  assert.match(index, /favicon\.svg/);
  const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /React\.lazy/);
  assert.match(app, /Memuat dashboard/);
  const catalog = await readFile(new URL('../src/components/CatalogView.tsx', import.meta.url), 'utf8');
  assert.match(catalog, /<article/);
  assert.match(catalog, /focus-visible:outline-blue-700/);
});


test('D-011 member langsung aktif bertanda pembuat dan audit', async () => {
  assert.deepEqual(
    memberCreatorFields({ role: 'admin', user: { username: 'admin-satu' } }),
    { created_by_username: 'admin-satu', created_by_role: 'admin' }
  );
  assert.deepEqual(
    memberCreatorFields({ role: 'super_admin', user: { username: 'admin' } }),
    { created_by_username: 'admin', created_by_role: 'super_admin' }
  );
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /is_active: true,\s*\.\.\.memberCreatorFields\(auth\)/);
  assert.match(server, /'member\.create'/);
  const migration = await readFile(
    new URL('../supabase/migrations/20261222_d011_member_creator.sql', import.meta.url),
    'utf8'
  );
  assert.match(migration, /created_by_username/);
  assert.match(migration, /created_by_role/);
  const adminView = await readFile(new URL('../src/components/AdminView.tsx', import.meta.url), 'utf8');
  assert.match(adminView, /Dibuat oleh @/);
  assert.match(adminView, /Pembuat belum tercatat/);
});


test('D-012 admin arsip, SuperAdmin hapus permanen', async () => {
  assert.equal(canDeleteDbTable('admin', 'freelancers'), false);
  assert.equal(canDeleteDbTable('admin', 'wa_leads'), false);
  assert.equal(canDeleteDbTable('super_admin', 'freelancers'), true);
  assert.equal(canDeleteDbTable('super_admin', 'wa_leads'), true);
  assert.deepEqual(
    filterCatalog([{ id: 9, name: 'Arsip', archived_at: '2026-12-22' }], {}),
    []
  );
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /talent.*archive|archive.*talent/s);
  assert.match(server, /lead\.delete/);
  assert.match(server, /Hapus permanen hanya dapat dilakukan SuperAdmin/);
  const migration = await readFile(
    new URL('../supabase/migrations/20261222_d012_archive_talent_lead.sql', import.meta.url),
    'utf8'
  );
  assert.match(migration, /freelancers[\s\S]*archived_at/);
  assert.match(migration, /wa_leads[\s\S]*archived_at/);
});


test('D-013 email member tersamar untuk admin biasa', () => {
  assert.equal(maskMemberEmail('member@example.com'), 'm***@example.com');
  assert.equal(maskMemberEmail('a@example.com'), 'a***@example.com');
  assert.equal(maskMemberEmail(''), '');
  assert.deepEqual(
    maskMemberRowsForRole([{ username: 'member-uji', email: 'member@example.com' }], 'admin'),
    [{ username: 'member-uji', email: 'm***@example.com' }]
  );
  assert.deepEqual(
    maskMemberRowsForRole([{ username: 'member-uji', email: 'member@example.com' }], 'super_admin'),
    [{ username: 'member-uji', email: 'member@example.com' }]
  );
});


test('D-016 admin baru wajib ganti password sebelum dashboard', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /must_change_password: true/);
  assert.match(server, /allowMustChangePassword: true/);
  assert.match(server, /MUST_CHANGE_PASSWORD/);
  assert.match(server, /admin\.password\.first_change/);
  assert.match(server, /must_change_password: false/);
  const migration = await readFile(
    new URL('../supabase/migrations/20261222_d016_admin_must_change_password.sql', import.meta.url),
    'utf8'
  );
  assert.match(migration, /must_change_password boolean not null default false/);
  const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /password-change/);
  assert.match(app, /Ganti password sementara/);
});


test('D-016 header tidak membuka dashboard sebelum ganti password', async () => {
  const navbar = await readFile(new URL('../src/components/Navbar.tsx', import.meta.url), 'utf8');
  assert.match(navbar, /mustChangePassword/);
  assert.match(navbar, /!mustChangePassword && currentView !== 'admin'/);
  assert.match(navbar, /!mustChangePassword && currentView === 'admin'/);
  const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /currentUser\?\.must_change_password[\s\S]*setCurrentView\('password-change'\)/);
});


test('D-017 PWA aman dan Web Push admin', async () => {
  assert.equal(validatePushSubscription({ endpoint: 'http://example.com/push', keys: { p256dh: 'x', auth: 'y' } }), null);
  assert.deepEqual(
    validatePushSubscription({ endpoint: 'https://example.com/push', keys: { p256dh: 'x', auth: 'y' } }),
    { endpoint: 'https://example.com/push', p256dh: 'x', auth: 'y' }
  );
  const manifest = JSON.parse(await readFile(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.some((icon) => icon.sizes === '192x192'));
  assert.ok(manifest.icons.some((icon) => icon.sizes === '512x512' && icon.purpose === 'maskable'));
  const sw = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.match(sw, /url\.pathname\.startsWith\('\/api\/'\)/);
  assert.match(sw, /showNotification/);
  assert.match(sw, /notificationclick/);
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /\/api\/push\/subscribe/);
  assert.match(server, /statusCode === 410/);
  assert.match(server, /prossindo-member-approval/);
  assert.match(server, /prossindo-wa-lead/);
  const migration = await readFile(new URL('../supabase/migrations/20261222_d017_push_subscriptions.sql', import.meta.url), 'utf8');
  assert.match(migration, /enable row level security/);
  assert.match(migration, /revoke all/);
  const controls = await readFile(new URL('../src/components/PwaPushControls.tsx', import.meta.url), 'utf8');
  assert.match(controls, /Instal aplikasi/);
  assert.match(controls, /Aktifkan notifikasi/);
});


test('repo cleanup tidak menyisakan mock atau fallback lama', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.doesNotMatch(server, /mockStore|appWaNumber|6285111029242|VITE_SUPABASE|SUPABASE_ANON_KEY/);
  assert.match(server, /Database belum terkonfigurasi/);
  const envExample = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
  assert.doesNotMatch(envExample, /GEMINI|SUPABASE_ANON_KEY|SUPABASE_KEY=/);
  assert.match(envExample, /VAPID_PRIVATE_KEY=/);
});


test('VAPID turunan deterministik dan gagal tertutup', () => {
  const secret = 's'.repeat(48);
  const first = deriveVapidKeys(secret);
  const second = deriveVapidKeys(secret);
  assert.deepEqual(first, second);
  assert.equal(Buffer.from(first.publicKey, 'base64url').length, 65);
  assert.equal(Buffer.from(first.privateKey, 'base64url').length, 32);
  assert.equal(deriveVapidKeys('lemah'), null);
  assert.deepEqual(getPushConfig({}, 'lemah'), {
    publicKey: '',
    privateKey: '',
    subject: 'mailto:admin@prossindo.vercel.app'
  });
  assert.equal(getPushConfig({}, secret).publicKey, first.publicKey);
  assert.equal(getPushConfig({ VAPID_PUBLIC_KEY: 'public', VAPID_PRIVATE_KEY: 'private' }, secret).publicKey, 'public');
  assert.equal(getPushConfig({ VAPID_PUBLIC_KEY: 'public' }, secret).publicKey, '');
});


test('fondasi SaaS lisensi aktif tenggang berakhir dan panel pemilik', async () => {
  const tenant = { slug: 'pelanggan', status: 'active', is_platform_owner: false };
  const license = { plan: 'standard', status: 'active', expires_at: '2026-01-31T00:00:00.000Z', grace_days: 7 };
  assert.equal(evaluateLicenseStatus({ tenant, license }, Date.parse('2026-01-15T00:00:00Z')).status, 'active');
  assert.equal(evaluateLicenseStatus({ tenant, license }, Date.parse('2026-02-03T00:00:00Z')).status, 'grace');
  assert.equal(evaluateLicenseStatus({ tenant, license }, Date.parse('2026-02-10T00:00:00Z')).canUse, false);
  assert.equal(evaluateLicenseStatus({
    tenant: { slug: 'pross-indo', status: 'active', is_platform_owner: true },
    license: { plan: 'platform-owner', status: 'active', expires_at: null, grace_days: 0 }
  }).canUse, true);
  const migration = await readFile(new URL('../supabase/migrations/20261222_saas_foundation.sql', import.meta.url), 'utf8');
  assert.match(migration, /create table if not exists public\.tenants/);
  assert.match(migration, /create table if not exists public\.licenses/);
  assert.match(migration, /create table if not exists public\.subscriptions/);
  assert.match(migration, /tenant_id text not null default/);
  assert.match(migration, /revoke all on table public\.licenses/);
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /LICENSE_EXPIRED/);
  assert.match(server, /requirePlatformOwner/);
  assert.match(server, /license\.create/);
});


test('panel lisensi refresh daftar dan punya menu dashboard', async () => {
  const panel = await readFile(new URL('../src/components/LicensePanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /Daftar Brand sudah diperbarui/);
  assert.match(panel, /Muat ulang/);
  assert.match(panel, /await load\(\)/);
  const admin = await readFile(new URL('../src/components/AdminView.tsx', import.meta.url), 'utf8');
  assert.match(admin, /href="#panel-owner"[^>]*>Panel Owner/);
});


test('D-018 isolasi tenant Owner dan admin pelanggan', async () => {
  const owner = { role: 'super_admin', user: { tenant_id: 'pross-indo' } };
  const customer = { role: 'admin', user: { tenant_id: 'pelanggan-satu' } };
  const member = { role: 'member', user: { tenant_id: 'pelanggan-dua' } };
  assert.equal(isPlatformOwnerAuth(owner), true);
  assert.equal(isPlatformOwnerAuth(customer), false);
  assert.equal(resolveTargetTenant(customer, 'pelanggan-dua', 'pelanggan-dua'), 'pelanggan-satu');
  assert.equal(resolveTargetTenant(member, 'pross-indo', null), 'pelanggan-dua');
  assert.equal(resolveTargetTenant(owner, 'pelanggan-dua', null), 'pelanggan-dua');
  assert.equal(resolveTargetTenant(owner, null, 'pelanggan-satu'), 'pelanggan-satu');
  assert.equal(canAccessTenant(customer, 'pelanggan-dua'), false);
  assert.equal(canAccessTenant(owner, 'pelanggan-dua'), true);
  const migration = await readFile(new URL('../supabase/migrations/20261222_d018_multi_tenant_isolation.sql', import.meta.url), 'utf8');
  assert.match(migration, /admins_tenant_username_unique_idx/);
  assert.match(migration, /members_tenant_username_unique_idx/);
  assert.match(migration, /admin_config_tenant_unique_idx/);
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  for (const pattern of [
    /\.eq\('tenant_id', tenantId\)/,
    /tenant_id: normalizeTenantSlug\(adminData\.tenant_id\)/,
    /tenant_id: normalizeTenantSlug\(memberData\.tenant_id\)/,
    /requirePlatformOwner\(req, res\)/,
    /sendPushToAdmins\([\s\S]*?, tenantId\)/,
    /pathTenant !== normalizeTenantSlug\(tenantId\)/
  ]) assert.match(server, pattern);
  const panel = await readFile(new URL('../src/components/LicensePanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /Buka Brand/);
  assert.match(panel, /admin_username/);
});


test('branding tenant aktif dan Owner tidak terkunci tenant nonaktif', async () => {
  const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /license\?\.tenantName/);
  assert.match(app, /isOwnerUser && license && !license\.canUse/);
  assert.match(app, /Kembali ke Brand induk & Panel Owner/);
  assert.doesNotMatch(app, /license\.isPlatformOwner\) \?/);
  const admin = await readFile(new URL('../src/components/AdminView.tsx', import.meta.url), 'utf8');
  assert.match(admin, /Dashboard \{brandName\}/);
  const navbar = await readFile(new URL('../src/components/Navbar.tsx', import.meta.url), 'utf8');
  assert.match(navbar, /brandName/);
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /tenantName: tenant\.name/);
});



test('D-019 username member unik global tanpa kode tenant', async () => {
  const login=await readFile(new URL('../src/components/LoginView.tsx',import.meta.url),'utf8');
  assert.doesNotMatch(login,/Kode tenant|member-tenant|Pilih usaha Anda/);
  const server=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.match(server,/findActiveMembersByUsername/);
  assert.doesNotMatch(server,/choose_tenant|choice_token/);
  assert.match(server,/Username member sudah digunakan\. Buat username yang berbeda\./);
  const migration=await readFile(new URL('../supabase/migrations/20261222_d019_member_username_global.sql',import.meta.url),'utf8');
  assert.match(migration,/members_username_global_unique_idx/);
  assert.match(migration,/lower\(username\)/);
  assert.match(migration,/duplikat lintas tenant/);
});


test('D-020 username admin unik global tanpa kode tenant', async () => {
  const modal=await readFile(new URL('../src/components/Modals.tsx',import.meta.url),'utf8');
  assert.doesNotMatch(modal,/Kode tenant/);
  const server=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.match(server,/exactAdmins\.length === 1/);
  assert.match(server,/Username admin sudah digunakan\. Buat username yang berbeda\./);
  const migration=await readFile(new URL('../supabase/migrations/20261222_d020_admin_username_global.sql',import.meta.url),'utf8');
  assert.match(migration,/admins_username_global_unique_idx/);
  assert.match(migration,/lower\(username\)/);
  assert.match(migration,/duplikat lintas tenant/);
});

test('FCM APK nonaktif tanpa kredensial dan token terikat sesi tenant', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /getFcmConfig/);
  assert.match(server, /FIREBASE_SERVICE_ACCOUNT_JSON/);
  assert.match(server, /\/api\/push\/fcm\/register/);
  assert.match(server, /tenant_id: normalizeTenantSlug\(auth\.user\.tenant_id\)/);
  const migration = await readFile(new URL('../supabase/migrations/20261223_fcm_tokens.sql', import.meta.url), 'utf8');
  assert.match(migration, /enable row level security/);
  assert.match(migration, /revoke all on table public\.fcm_tokens from anon, authenticated/);
});

test('D-021 satu paket, istilah Brand, ringkasan Owner agregat', async () => {
  const [server, panel, app, admin] = await Promise.all([
    readFile(new URL('../server.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/LicensePanel.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/App.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/AdminView.tsx', import.meta.url), 'utf8')
  ]);
  assert.match(server, /SINGLE_PLAN = 'standard'/);
  assert.match(server, /const plan = SINGLE_PLAN/);
  assert.match(server, /pendingApprovals/);
  assert.match(server, /failedActions7d/);
  assert.match(panel, /Panel Owner — Brand & Lisensi/);
  assert.match(panel, /Pembayaran dilakukan di luar aplikasi/);
  assert.doesNotMatch(panel, /paket|harga|Rp\s?\d/i);
  assert.doesNotMatch(panel + app + admin, /Panel Lisensi|Kelola tenant|Kode tenant|tenant induk|member tenant/);
});
