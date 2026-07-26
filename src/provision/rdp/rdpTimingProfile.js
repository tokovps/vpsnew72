'use strict';

// OS-aware RDP timing profiles.
//
// These are not a fake countdown. Each profile is an initial operational
// baseline for the selected ISO/edition. rdpProgress.js then recalibrates the
// target from completed orders of the same profile (median of recent actual
// runtimes), and the visible percentage is derived from the real current state
// plus elapsed time inside that state. Progress is capped before the next
// evidence-backed state so time alone can never declare a stage complete.

const PROFILES = [
  { id: 'server-2012-r2', match: /server\s*2012(?:\s*r2)?/i, label: 'Windows Server 2012 R2', targetMin: 31, minMin: 24, maxMin: 48 },
  { id: 'win10-superlite', match: /windows\s*10\s*superlite|win\s*10\s*superlite/i, label: 'Windows 10 Superlite', targetMin: 23, minMin: 18, maxMin: 38 },
  { id: 'win10-aio', match: /windows\s*10\s*(?:all\s*in\s*one|aio)|win\s*10\s*(?:all\s*in\s*one|aio)/i, label: 'Windows 10 All In One', targetMin: 29, minMin: 22, maxMin: 45 },
  { id: 'tiny10-23h2', match: /tiny\s*10|tiny10/i, label: 'Tiny10 (23H2)', targetMin: 21, minMin: 16, maxMin: 34 },
  { id: 'win10-original', match: /windows\s*10|win\s*10/i, label: 'Windows 10 Original', targetMin: 27, minMin: 21, maxMin: 43 },
  { id: 'win11-superlite', match: /windows\s*11\s*superlite|win\s*11\s*superlite/i, label: 'Windows 11 Superlite', targetMin: 27, minMin: 21, maxMin: 43 },
  { id: 'win11-aio', match: /windows\s*11\s*(?:all\s*in\s*one|aio)|win\s*11\s*(?:all\s*in\s*one|aio)/i, label: 'Windows 11 All In One', targetMin: 34, minMin: 26, maxMin: 52 },
  { id: 'tiny11', match: /tiny\s*11|tiny11/i, label: 'Tiny11', targetMin: 24, minMin: 18, maxMin: 39 },
  { id: 'win11-original', match: /windows\s*11|win\s*11/i, label: 'Windows 11 Original', targetMin: 32, minMin: 25, maxMin: 49 },
];

const DEFAULT_PROFILE = {
  id: 'windows-default', label: 'Windows RDP', targetMin: 30, minMin: 22, maxMin: 50,
};

// Relative share of the end-to-end target assigned to each real state. This is
// used only for live interpolation between evidence-backed state floors.
const STATE_WEIGHTS = {
  PROVIDER_SELECTING: 0.03,
  PROVIDER_LOCKED: 0.02,
  VPS_CREATING: 0.08,
  VPS_READY: 0.01,
  SSH_CONNECTING: 0.04,
  SSH_READY: 0.02,
  REINSTALL_STARTING: 0.05,
  LINUX_REBOOTING: 0.08,
  WINDOWS_INSTALLING: 0.43,
  WINDOWS_BOOTING: 0.13,
  RDP_CONFIGURING: 0.05,
  RDP_VALIDATING: 0.05,
  LOGIN_TESTING: 0.01,
};

function resolveProfile(value = '') {
  const selected = String(value || '');
  const found = PROFILES.find((profile) => profile.match.test(selected));
  return { ...(found || DEFAULT_PROFILE) };
}

function profileForOrder(order = {}) {
  return resolveProfile(`${order.osVersion || ''} ${order.productName || ''}`);
}

function clampTarget(profile, minutes) {
  const p = profile || DEFAULT_PROFILE;
  const n = Number(minutes);
  if (!Number.isFinite(n) || n <= 0) return p.targetMin;
  return Math.max(p.minMin, Math.min(p.maxMin, Math.round(n)));
}

function expectedStateMs(profile, state, targetMinutes) {
  const p = profile || DEFAULT_PROFILE;
  const minutes = clampTarget(p, targetMinutes || p.targetMin);
  const weight = Number(STATE_WEIGHTS[state]) || 0.02;
  return Math.max(20_000, minutes * 60_000 * weight);
}

module.exports = {
  PROFILES,
  DEFAULT_PROFILE,
  STATE_WEIGHTS,
  resolveProfile,
  profileForOrder,
  clampTarget,
  expectedStateMs,
};
