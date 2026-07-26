'use strict';

function normalizePath(value, fallback) {
  const raw = String(value || fallback || '').trim();
  const withSlash = raw.startsWith('/') ? raw : `/${raw}`;
  return withSlash.replace(/\/+$/, '') || fallback;
}

function normalizePublicUrl(value, { originOnly = false } = {}) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol)) return '';
    if (originOnly) return u.origin;
    const pathname = u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '';
    return `${u.origin}${pathname}`;
  } catch (_) {
    return '';
  }
}

const MOUNT_PATH = normalizePath(process.env.CONFHOME_MIRROR_PATH, '/reinstall-mirror');
const PUBLIC_URL = process.env.CONFHOME_MIRROR_PUBLIC_URL
  ? normalizePublicUrl(process.env.CONFHOME_MIRROR_PUBLIC_URL)
  : process.env.RENDER_EXTERNAL_URL
    ? normalizePublicUrl(process.env.RENDER_EXTERNAL_URL, { originOnly: true })
    : process.env.WEBHOOK_URL
      ? normalizePublicUrl(process.env.WEBHOOK_URL, { originOnly: true })
      : normalizePublicUrl(process.env.PUBLIC_URL || '');
const VERIFIED_UPSTREAM_COMMIT = '52c5a29fba0cef139b1193eee1efe09879205f52';
const UPSTREAM_CONFHOME = String(
  process.env.RDP_MIRROR_UPSTREAM_CONFHOME
  || `https://raw.githubusercontent.com/bin456789/reinstall/${VERIFIED_UPSTREAM_COMMIT}`
).replace(/\/+$/, '');

function requirePublicUrl() {
  if (!PUBLIC_URL) {
    const err = new Error(
      'Public URL callback Windows belum tersedia. URL publik aplikasi bot tidak terdeteksi. Di Render nilai ini otomatis memakai RENDER_EXTERNAL_URL; di host lain set CONFHOME_MIRROR_PUBLIC_URL, WEBHOOK_URL, atau PUBLIC_URL.'
    );
    err.code = 'RDP_PUBLIC_URL_MISSING';
    throw err;
  }
  const u = new URL(PUBLIC_URL);
  const insecureAllowed = process.env.NODE_ENV === 'test' || process.env.RDP_ALLOW_INSECURE_CALLBACK === 'true';
  if (u.protocol !== 'https:' && !insecureAllowed) {
    const err = new Error('Callback Windows wajib HTTPS. Gunakan URL HTTPS pada RENDER_EXTERNAL_URL/CONFHOME_MIRROR_PUBLIC_URL/WEBHOOK_URL/PUBLIC_URL.');
    err.code = 'RDP_PUBLIC_URL_INSECURE';
    throw err;
  }
  return PUBLIC_URL;
}

function sessionBaseUrl(token) {
  return `${requirePublicUrl()}${MOUNT_PATH}/session/${encodeURIComponent(String(token || ''))}`;
}

module.exports = {
  MOUNT_PATH,
  PUBLIC_URL,
  UPSTREAM_CONFHOME,
  VERIFIED_UPSTREAM_COMMIT,
  normalizePublicUrl,
  requirePublicUrl,
  sessionBaseUrl,
};
