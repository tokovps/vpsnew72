const windowsInstaller = require('./windowsInstaller');
const linuxInstaller = require('./linuxInstaller');

const STATUS_STABLE = 'stable';
const STATUS_DISABLED = 'disabled';

function statusKey(type, label) {
  return `${String(type || '').toLowerCase()}:${String(label || '').trim().toLowerCase()}`;
}

function normalizeStatus(value, fallback = STATUS_STABLE) {
  const v = String(value || '').trim().toLowerCase();
  return v === STATUS_DISABLED ? STATUS_DISABLED : (v === STATUS_STABLE ? STATUS_STABLE : fallback);
}

function isOsStable(statuses, type, label) {
  const map = statuses && typeof statuses === 'object' ? statuses : {};
  return normalizeStatus(map[statusKey(type, label)], STATUS_STABLE) === STATUS_STABLE;
}

function withStableStatus(labels, statuses, type) {
  return (Array.isArray(labels) ? labels : []).filter((label) => isOsStable(statuses, type, label));
}

function validHttpUrl(value) {
  return /^https?:\/\//i.test(String(value || '').trim());
}

function isWindowsEntrySelectable(entry) {
  if (!entry) return false;
  const envUrl = String(process.env[entry.isoEnv] || '').trim();
  if (envUrl) {
    if (!validHttpUrl(envUrl)) return false;
    if (entry.requiresExplicitImageName) {
      return Boolean(entry.imageEnv && String(process.env[entry.imageEnv] || '').trim());
    }
    return true;
  }
  return Boolean(entry.archiveId) && !entry.requiresExplicitIso;
}

function selectableWindowsVersions(configured = []) {
  const labels = Array.isArray(configured) ? configured : [];
  const seen = new Set();
  return labels.filter((label) => {
    const entry = windowsInstaller.resolveEntry(label);
    if (!entry || !isWindowsEntrySelectable(entry)) return false;
    const key = entry.displayName.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function selectableLinuxVersions(configured = []) {
  const labels = Array.isArray(configured) ? configured : [];
  const seen = new Set();
  return labels.filter((label) => {
    let target;
    try { target = linuxInstaller.resolveLinuxTarget(label); } catch (_) { return false; }
    const key = target.displayName.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function preflightSelectedRdpOs({ osType, osVersion }) {
  if (String(osType).toLowerCase() === 'linux') {
    return { type: 'linux', target: linuxInstaller.resolveLinuxTarget(osVersion) };
  }
  return { type: 'windows', target: await windowsInstaller.resolveWindowsTarget(osVersion) };
}

module.exports = {
  STATUS_STABLE,
  STATUS_DISABLED,
  statusKey,
  normalizeStatus,
  isOsStable,
  withStableStatus,
  isWindowsEntrySelectable,
  selectableWindowsVersions,
  selectableLinuxVersions,
  preflightSelectedRdpOs,
};
