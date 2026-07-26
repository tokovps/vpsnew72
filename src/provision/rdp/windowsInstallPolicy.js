// Windows Server 2019/2022/2025 installation policy.
//
// These three Server versions intentionally follow the SAME provisioning
// pipeline used by the stable Windows 10/11 flow.  The only differences are
// the requested ISO/WIM labels.  No separate long-running Server monitor,
// grace extension, retry branch, or state machine is allowed.
//
// Keep this module dependency-free so policy tests can run without MongoDB,
// Telegram, node-ssh, or provider SDKs.
'use strict';

const MODERN_SERVER_RE = /(?:windows\s+)?server\s*(2019|2022|2025)\b/i;
const MODERN_SERVER_MAX_MINUTES = 25;
const MODERN_SERVER_MAX_MS = MODERN_SERVER_MAX_MINUTES * 60 * 1000;

function modernServerYear(value = '') {
  const m = MODERN_SERVER_RE.exec(String(value || ''));
  return m ? m[1] : '';
}

function isModernWindowsServer(value = '') {
  return Boolean(modernServerYear(value));
}

function describeModernServerPolicy(value = '') {
  const year = modernServerYear(value);
  if (!year) return null;
  return {
    year,
    profile: 'windows-client-parity',
    targetMinutes: MODERN_SERVER_MAX_MINUTES,
    monitorTimeoutMs: MODERN_SERVER_MAX_MS,
    allowActiveGrace: false,
  };
}

module.exports = {
  MODERN_SERVER_RE,
  MODERN_SERVER_MAX_MINUTES,
  MODERN_SERVER_MAX_MS,
  modernServerYear,
  isModernWindowsServer,
  describeModernServerPolicy,
};
