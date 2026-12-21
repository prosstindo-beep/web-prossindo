export function buildMemberEditUpdate(role, current, next) {
  const name = String(next?.name || '').trim();
  if (!name || name.length > 100) {
    return { error: 'Nama member wajib diisi dan maksimal 100 karakter.' };
  }

  const update = {};
  if (name !== String(current?.name || '').trim()) update.name = name;

  if (role !== 'super_admin') {
    return Object.keys(update).length
      ? { update, identityChanged: false }
      : { error: 'Belum ada perubahan nama member.' };
  }

  const username = String(next?.username || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,49}$/.test(username)) {
    return { error: 'Username wajib 3-50 karakter huruf kecil, angka, titik, garis bawah, atau strip.' };
  }

  const email = String(next?.email || '').trim().toLowerCase() || null;
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    return { error: 'Format email member tidak valid.' };
  }

  const identityChanged =
    username !== String(current?.username || '').trim().toLowerCase() ||
    email !== (String(current?.email || '').trim().toLowerCase() || null);

  if (username !== String(current?.username || '').trim().toLowerCase()) {
    update.username = username;
  }
  if (email !== (String(current?.email || '').trim().toLowerCase() || null)) {
    update.email = email;
  }

  return Object.keys(update).length
    ? { update, identityChanged }
    : { error: 'Belum ada perubahan data member.' };
}
