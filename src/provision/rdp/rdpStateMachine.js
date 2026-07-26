// ═══════════════════════════════════════════════════════════════════════════
// RDP AUTO-CREATE STATE MACHINE — Single Source of Truth
// ---------------------------------------------------------------------------
// The state table is the single source of truth for evidence-backed progress
// floors and checklist completion. rdpProgress.js may animate/interpolate the
// percentage inside the CURRENT state using real elapsed time, but it is capped
// just below the next state floor. Time alone can therefore never claim that a
// stage has completed.
//
// Rules:
//   • Progress is monotonic inside one provider attempt. A fallback provider
//     starts a new attempt and resets the visible phase through beginAttempt().
//   • ETA is calculated per OS profile, recalibrated from completed installs,
//     and shown against the real attempt start time. It is not a fake countdown.
//   • Each state carries a fixed checklist bitmap: which checks are ✅ when
//     the state is reached. This prevents "Generate Password ✅" appearing
//     before the actual password is validated end-to-end.
//   • State floors are persisted on every transition
//     (rdpState/rdpStateAt/rdpProgressPct), so restart/recovery cannot invent a
//     later completed stage.
// ═══════════════════════════════════════════════════════════════════════════

// Checklist keys used by the UI. Order matters — this is display order.
const CHECK_KEYS = [
  'vps_ready',           // VPS Linux Berhasil Dibuat
  'ssh_ready',           // SSH Connected
  'reinstall_started',   // Script Reinstall Berjalan
  'windows_booting',     // Windows Sedang Diinstall
  'rdp_configured',      // Konfigurasi RDP
  'password_generated',  // Exact Administrator password verified by Windows LogonUser
  'validation',          // Final Validation
];

// State table. Every state must have: label, pct, etaMin, checks[], phase.
// `checks` = list of check keys that turn ✅ upon reaching this state.
// pct is the guaranteed progress when we enter this state.
// etaMin is retained as compatibility metadata; the live renderer uses the
// OS-aware attempt target and actual elapsed time instead of these constants.
const STATES = {
  QUEUED:              { label: 'Masuk Antrian',                pct:  2, etaMin: 25, checks: [] },
  PROVIDER_SELECTING:  { label: 'Memilih Provider Terbaik',      pct:  5, etaMin: 25, checks: [] },
  PROVIDER_LOCKED:     { label: 'Mengunci Provider',             pct:  8, etaMin: 24, checks: [] },
  VPS_CREATING:        { label: 'Membuat VPS Dasar',             pct: 15, etaMin: 23, checks: [] },
  VPS_READY:           { label: 'VPS Dasar Siap',                pct: 22, etaMin: 21, checks: ['vps_ready'] },
  SSH_CONNECTING:      { label: 'Menghubungkan SSH',             pct: 25, etaMin: 20, checks: ['vps_ready'] },
  SSH_READY:           { label: 'SSH Connected',                 pct: 30, etaMin: 19, checks: ['vps_ready', 'ssh_ready'] },
  REINSTALL_STARTING:  { label: 'Menjalankan Installer OS/RDP',  pct: 35, etaMin: 18, checks: ['vps_ready', 'ssh_ready', 'reinstall_started'] },
  LINUX_REBOOTING:     { label: 'Reboot ke Installer OS',       pct: 42, etaMin: 17, checks: ['vps_ready', 'ssh_ready', 'reinstall_started'] },
  WINDOWS_INSTALLING:  { label: 'Memasang OS/Desktop',           pct: 60, etaMin: 14, checks: ['vps_ready', 'ssh_ready', 'reinstall_started', 'windows_booting'] },
  WINDOWS_BOOTING:     { label: 'OS Booting / Menyiapkan Desktop',               pct: 80, etaMin:  6, checks: ['vps_ready', 'ssh_ready', 'reinstall_started', 'windows_booting'] },
  RDP_CONFIGURING:     { label: 'Konfigurasi RDP',               pct: 86, etaMin:  4, checks: ['vps_ready', 'ssh_ready', 'reinstall_started', 'windows_booting', 'rdp_configured'] },
  RDP_VALIDATING:      { label: 'Validasi RDP',                  pct: 92, etaMin:  2, checks: ['vps_ready', 'ssh_ready', 'reinstall_started', 'windows_booting', 'rdp_configured'] },
  LOGIN_TESTING:       { label: 'Kredensial Login Terverifikasi',       pct: 96, etaMin:  1, checks: ['vps_ready', 'ssh_ready', 'reinstall_started', 'windows_booting', 'rdp_configured', 'password_generated'] },
  COMPLETED:           { label: 'Selesai',                       pct: 100, etaMin: 0, checks: ['vps_ready', 'ssh_ready', 'reinstall_started', 'windows_booting', 'rdp_configured', 'password_generated', 'validation'] },
  FAILED:              { label: 'Gagal',                         pct: 100, etaMin: 0, checks: [] },
};

const STATE_KEYS = Object.keys(STATES);

// Ordinal for monotonic transitions. FAILED is a terminal that can be reached
// from anywhere; COMPLETED is only reached from LOGIN_TESTING. Any attempt to
// move to a state with a LOWER ordinal than the current one is REJECTED by
// the progress renderer (see rdpProgress.js). This is the single guard that
// prevents accidental regressions inside one attempt; controlled retry resets
// are handled by rdpProgress.beginAttempt().
const STATE_ORDINAL = STATE_KEYS.reduce((acc, k, i) => { acc[k] = i; return acc; }, {});

function isValidState(s) { return !!STATES[s]; }

/**
 * Can we transition from `curr` to `next` without violating monotonic order?
 * FAILED is always allowed (terminal). Otherwise `next` must be >= curr.
 * Empty/unknown curr is treated as ordinal 0 (start).
 */
function canAdvance(curr, next) {
  if (next === 'FAILED') return true;
  if (!STATES[next]) return false;
  const a = STATE_ORDINAL[curr] != null ? STATE_ORDINAL[curr] : -1;
  const b = STATE_ORDINAL[next];
  return b >= a;
}

function describe(state) {
  const def = STATES[state] || STATES.QUEUED;
  return {
    state,
    label: def.label,
    pct: def.pct,
    etaMin: def.etaMin,
    checks: new Set(def.checks),
  };
}

// Format an ETA duration supplied by the adaptive attempt-level estimator.
function formatEta(etaMin) {
  if (etaMin <= 0) return 'segera';
  if (etaMin === 1) return '± 1 menit lagi';
  return `± ${etaMin} menit lagi`;
}

module.exports = { STATES, STATE_KEYS, STATE_ORDINAL, CHECK_KEYS, isValidState, canAdvance, describe, formatEta };
