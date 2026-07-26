// Centralised configuration for the RDP provisioning subsystem.
// Every knob can be overridden via ENV to avoid touching source code
// when tuning production behaviour.
//
// The Windows installer command template is expressed as a single string
// with `${...}` placeholders so operators can swap scripts (e.g. from
// bin456789/reinstall to another maintained fork) via env only.

const REINSTALL_SCRIPT_URL = process.env.REINSTALL_SCRIPT_URL
  || 'https://raw.githubusercontent.com/bin456789/reinstall/main/reinstall.sh';

// Mapping from user-facing Windows version to bin456789/reinstall args.
//
// Upstream (bin456789/reinstall as of 2026) accepts ONLY `windows` as the
// OS-type subcommand. Version selection is expressed EXCLUSIVELY through
// `--image-name`. Auto-search of ISO from massgrave.dev supports:
//   Windows 10, 11 and Server 2019, 2022, 2025.
// Server 2016 and 2012 R2 do NOT auto-search — user must specify --iso, so
// they are surfaced as UNSUPPORTED in `isAutoInstallSupported()`. The RDP
// orchestrator calls that preflight BEFORE creating any droplet so unpaid
// selections that will never work are caught immediately with a clear
// message instead of the historical silent 45-minute timeout.
//
// Source: https://github.com/bin456789/reinstall/blob/main/README.en.md
//   "Windows 11 Pro"
//   "Windows 10 Pro"
//   "Windows 11 Enterprise LTSC 2024"
//   "Windows Server 2025 SERVERDATACENTER"
const WINDOWS_IMAGE_MAP = {
  'server 2025':  { sub: 'windows', imageName: 'Windows Server 2025 Standard (Desktop Experience)' },
  'server 2022':  { sub: 'windows', imageName: 'Windows Server 2022 Standard (Desktop Experience)' },
  'server 2019':  { sub: 'windows', imageName: 'Windows Server 2019 Standard (Desktop Experience)' },
  'server 2016':  { sub: 'windows', imageName: 'Windows Server 2016 SERVERSTANDARD' },
  'server 2012':  { sub: 'windows', imageName: 'Windows Server 2012 R2 SERVERSTANDARD' },
  '2025':         { sub: 'windows', imageName: 'Windows Server 2025 Standard (Desktop Experience)' },
  '2022':         { sub: 'windows', imageName: 'Windows Server 2022 Standard (Desktop Experience)' },
  '2019':         { sub: 'windows', imageName: 'Windows Server 2019 Standard (Desktop Experience)' },
  '2016':         { sub: 'windows', imageName: 'Windows Server 2016 SERVERSTANDARD' },
  '2012':         { sub: 'windows', imageName: 'Windows Server 2012 R2 SERVERSTANDARD' },
  'win 11':       { sub: 'windows', imageName: 'Windows 11 Pro' },
  'win 10':       { sub: 'windows', imageName: 'Windows 10 Pro' },
  'windows 11':   { sub: 'windows', imageName: 'Windows 11 Pro' },
  'windows 10':   { sub: 'windows', imageName: 'Windows 10 Pro' },
  '11':           { sub: 'windows', imageName: 'Windows 11 Pro' },
  '10':           { sub: 'windows', imageName: 'Windows 10 Pro' },
};
const DEFAULT_WINDOWS = { sub: 'windows', imageName: 'Windows Server 2022 Standard (Desktop Experience)' };

// ─────────────────────────────────────────────────────────────────────────
// AUTO-INSTALL SUPPORT MATRIX
// Historical version of this gate rejected Server 2012 R2 / 2016 because
// upstream reinstall.sh could not auto-search their ISOs on massgrave.dev.
// After the ROUND-4 fix we ALWAYS pass an explicit `--iso <URL>` resolved
// from operator ENV (see windowsInstaller.js). This eliminates the whole
// upstream auto-search failure mode, so the *real* gate is now:
//   "is the Windows version present in WINDOWS_MATRIX AND is its ENV set?"
// That check lives in `windowsInstaller.resolveWindowsTarget()` and is
// called by the orchestrator BEFORE any droplet is created.
//
// We keep these two helpers as backwards-compatible no-ops so any legacy
// caller (tests, admin diagnostics) doesn't crash. New code must call
// `resolveWindowsTarget` instead.
// ─────────────────────────────────────────────────────────────────────────
function isAutoInstallSupported(_osVersion = '') { return true; }
function autoInstallUnsupportedReason(_osVersion = '') { return ''; }

// ─────────────────────────────────────────────────────────────────────────
// WINDOWS PASSWORD POLICY VALIDATOR
// Default Windows complexity requirement:
//   - length ≥ 8 (kita paksa ≥ 12)
//   - mengandung minimal 3 dari 4 kategori: upper, lower, digit, symbol
//     (kita paksa keempatnya)
//   - tidak mengandung nama user (administrator)
// Selain itu untuk RDP:
//   - tidak boleh mengandung karakter yang menyulitkan shell-escaping
//     (', ", `, \, $, spasi)  ← passwordGen sudah aman, tapi kita cek lagi
// ─────────────────────────────────────────────────────────────────────────
function validateWindowsPassword(pwd = '', username = 'administrator') {
  const s = String(pwd || '');
  const errors = [];
  if (s.length < 12)          errors.push('length<12');
  if (!/[A-Z]/.test(s))        errors.push('no-uppercase');
  if (!/[a-z]/.test(s))        errors.push('no-lowercase');
  if (!/[0-9]/.test(s))        errors.push('no-digit');
  if (!/[!@#$%^&*\-_=+?()[\]{}]/.test(s)) errors.push('no-symbol');
  const uname = String(username || '').toLowerCase();
  if (uname && s.toLowerCase().includes(uname)) errors.push('contains-username');
  if (/[\s'"`\\$]/.test(s))    errors.push('contains-shell-hostile-char');
  return { ok: errors.length === 0, errors };
}

function resolveWindowsImage(osVersion = '') {
  const v = String(osVersion || '').toLowerCase();
  for (const key of Object.keys(WINDOWS_IMAGE_MAP)) {
    if (v.includes(key)) return WINDOWS_IMAGE_MAP[key];
  }
  return DEFAULT_WINDOWS;
}

// Build the shell command run over SSH to trigger Windows reinstall.
//
// Correct invocation (per upstream README line 100–101 + long-opts parser):
//   bash reinstall.sh windows \
//        --image-name "..." \
//        --iso        "http://xxx/xxx.iso" \
//        --lang       en-us \
//        --username   administrator \
//        --password   "..." \
//        [--rdp-port  N]
//
// 🔴 ROOT CAUSE FIX (this revision):
// Historical live-run failed with: "iso url is not set → Attempting to find
// it automatically → ISO Link is empty → script exit=1". Traced to
// reinstall.sh setos_windows() at line 1514–1552: when --iso is NOT given,
// the script scrapes massgrave.dev to guess a Microsoft signed URL, then
// runs test_url_grace(); if the guess is not directly downloadable (which
// is now common — MS signed URLs require session cookies) it falls back to
// an interactive `read -r -p "Direct Link: "`. Non-interactive SSH stdin
// = EOF → iso empty → error_and_exit → exit 1 → no DD staged → no reboot.
//
// We now pass `--iso` EXPLICITLY, resolved by windowsInstaller.js from
// operator ENV (WIN_ISO_SERVER_2022, WIN_ISO_WIN_11, etc.) BEFORE this
// command is built. If the URL is missing or unreachable, the orchestrator
// aborts BEFORE calling this function — the reinstall never runs at all.
//
// TWO-LAYER STDIN DEFENCE remains:
//   1. `--username administrator` bypasses upstream's interactive Username: prompt.
//   2. `printf '\n\n\n\n\n' | ...` keeps `read` alive if upstream adds a new prompt.
//
// Upstream exits successfully after staging the next-boot installer and may only
// print an instruction to reboot. We therefore schedule a NORMAL reboot only
// after RC=0. This is not a blind fallback: any non-zero installer exit aborts
// first, so a failed staging operation is never rebooted into a broken disk.
function encodeLauncherValue(value) {
  return Buffer.from(String(value == null ? '' : value), 'utf8').toString('base64');
}

/**
 * Build the remote Bash program as a real multi-line script.
 *
 * Why this is deliberately NOT assembled with `array.join(' ; ')`:
 *   - the old launcher ended a background command with `&` and then appended
 *     another separator, producing the invalid token sequence `& ;`;
 *   - NodeSSH executes the outer command through the account login shell, which
 *     is not guaranteed to support Bash-only `set -o pipefail`;
 *   - inline passwords containing `#`, `^`, `*`, quotes, or dollar signs are
 *     too easy to corrupt after multiple shell parsing layers.
 *
 * All dynamic values are transported as base64 and decoded inside /bin/bash.
 * The outer SSH command contains only a base64 payload and POSIX syntax.
 */
function buildReinstallLauncherScript({
  sub,
  imageName,
  password,
  rdpPort,
  username,
  isoUrl,
  scriptUrl = REINSTALL_SCRIPT_URL,
}) {
  const safeSub = String(sub || DEFAULT_WINDOWS.sub).trim().toLowerCase();
  if (safeSub !== 'windows') {
    const err = new Error(`buildReinstallCommand: subcommand tidak didukung: ${safeSub}`);
    err.code = 'RDP_REINSTALL_SUBCOMMAND_INVALID';
    throw err;
  }

  const image = String(imageName || '').trim();
  const pwd = String(password || '');
  const user = String(username || 'administrator').trim();
  const rdp = Number(rdpPort) || 3389;
  const lang = String(process.env.REINSTALL_LANG || 'en-us').trim().toLowerCase();
  const iso = String(isoUrl || '').trim();
  const installerUrl = String(scriptUrl || '').trim();

  if (!image) {
    const err = new Error('buildReinstallCommand: imageName kosong.');
    err.code = 'WIN_IMAGE_NAME_EMPTY';
    throw err;
  }
  if (!pwd) {
    const err = new Error('buildReinstallCommand: password kosong.');
    err.code = 'RDP_PASSWORD_EMPTY';
    throw err;
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(user)) {
    const err = new Error('buildReinstallCommand: username mengandung karakter tidak valid.');
    err.code = 'RDP_USERNAME_INVALID';
    throw err;
  }
  if (!Number.isInteger(rdp) || rdp < 1 || rdp > 65535) {
    const err = new Error('buildReinstallCommand: port RDP tidak valid.');
    err.code = 'RDP_PORT_INVALID';
    throw err;
  }
  if (!/^[a-z]{2}(?:-[a-z]{2})?$/.test(lang)) {
    const err = new Error('buildReinstallCommand: REINSTALL_LANG tidak valid.');
    err.code = 'RDP_LANG_INVALID';
    throw err;
  }
  if (!iso || !/^https?:\/\//i.test(iso)) {
    const err = new Error('buildReinstallCommand: isoUrl kosong / bukan http(s).');
    err.code = 'WIN_ISO_URL_INVALID';
    throw err;
  }
  if (!installerUrl || !/^https?:\/\//i.test(installerUrl)) {
    const err = new Error('buildReinstallCommand: scriptUrl session kosong / bukan http(s).');
    err.code = 'RDP_INSTALLER_SESSION_URL_INVALID';
    throw err;
  }

  const values = {
    IMAGE_B64: encodeLauncherValue(image),
    PASSWORD_B64: encodeLauncherValue(pwd),
    USER_B64: encodeLauncherValue(user),
    ISO_B64: encodeLauncherValue(iso),
    SCRIPT_URL_B64: encodeLauncherValue(installerUrl),
    LANG_B64: encodeLauncherValue(lang),
  };

  return [
    '#!/usr/bin/env bash',
    'set -uo pipefail',
    'umask 077',
    'export DEBIAN_FRONTEND=noninteractive',
    `IMAGE_B64='${values.IMAGE_B64}'`,
    `PASSWORD_B64='${values.PASSWORD_B64}'`,
    `USER_B64='${values.USER_B64}'`,
    `ISO_B64='${values.ISO_B64}'`,
    `SCRIPT_URL_B64='${values.SCRIPT_URL_B64}'`,
    `LANG_B64='${values.LANG_B64}'`,
    `RDP_PORT='${rdp}'`,
    'decode_b64() { printf %s "$1" | base64 -d; }',
    'IMAGE_NAME="$(decode_b64 "$IMAGE_B64")"',
    'RDP_PASSWORD="$(decode_b64 "$PASSWORD_B64")"',
    'RDP_USERNAME="$(decode_b64 "$USER_B64")"',
    'ISO_URL="$(decode_b64 "$ISO_B64")"',
    'INSTALLER_URL="$(decode_b64 "$SCRIPT_URL_B64")"',
    'INSTALL_LANG="$(decode_b64 "$LANG_B64")"',
    '',
    'if ! command -v curl >/dev/null 2>&1 || ! command -v base64 >/dev/null 2>&1; then',
    '  apt-get update -y >/dev/null 2>&1 || true',
    '  apt-get install -y curl coreutils xz-utils >/dev/null 2>&1 || true',
    'fi',
    'command -v curl >/dev/null 2>&1 || { echo "[rdp] FATAL curl tidak tersedia"; exit 41; }',
    'command -v base64 >/dev/null 2>&1 || { echo "[rdp] FATAL base64 tidak tersedia"; exit 42; }',
    '',
    'echo "[rdp] === REINSTALL PARAMETERS ==="',
    'echo "[rdp] image-name : $IMAGE_NAME"',
    'echo "[rdp] iso        : $ISO_URL"',
    'echo "[rdp] lang       : $INSTALL_LANG"',
    'echo "[rdp] username   : $RDP_USERNAME"',
    'echo "[rdp] rdp-port   : $RDP_PORT"',
    'echo "[rdp] script-url : per-order signed mirror session"',
    'echo "[rdp] ============================"',
    '',
    'rm -f /tmp/reinstall.sh',
    'curl -fsSL --retry 3 --retry-delay 2 --connect-timeout 15 --max-time 90 -o /tmp/reinstall.sh "$INSTALLER_URL"',
    'SCRIPT_RC=$?',
    'SCRIPT_SIZE=$(wc -c < /tmp/reinstall.sh 2>/dev/null || printf 0)',
    'echo "[rdp] script download exit=$SCRIPT_RC size=$SCRIPT_SIZE bytes"',
    'if [ "$SCRIPT_RC" -ne 0 ] || [ "${SCRIPT_SIZE:-0}" -lt 50000 ]; then',
    '  echo "[rdp] FATAL reinstall.sh download failed / too small"',
    '  exit 40',
    'fi',
    'chmod 700 /tmp/reinstall.sh',
    'echo "[rdp] launching: bash reinstall.sh windows --image-name <selected> --iso <verified-url> --lang $INSTALL_LANG --username $RDP_USERNAME --rdp-port $RDP_PORT --password ***"',
    '',
    // Disable errexit around the upstream pipeline and read the Bash PIPESTATUS
    // entry for reinstall.sh itself (index 1), not printf's exit status.
    'set +e',
    'printf "\\n\\n\\n\\n\\n" | /bin/bash /tmp/reinstall.sh windows --image-name "$IMAGE_NAME" --iso "$ISO_URL" --lang "$INSTALL_LANG" --username "$RDP_USERNAME" --rdp-port "$RDP_PORT" --password "$RDP_PASSWORD" 2>&1',
    'RC=${PIPESTATUS[1]}',
    'set -e',
    'unset RDP_PASSWORD PASSWORD_B64',
    'echo "[rdp] script exit=$RC"',
    'if [ "$RC" -ne 0 ]; then',
    '  echo "[rdp] REINSTALL SCRIPT FAILED — aborting (no reboot)"',
    '  exit "$RC"',
    'fi',
    '',
    'echo "[rdp] reinstall staged OK — scheduling immediate normal reboot"',
    'if [ "${RDP_LAUNCHER_TEST_MODE:-0}" = "1" ]; then',
    '  echo "[rdp] test mode — reboot skipped"',
    '  exit 0',
    'fi',
    "nohup /bin/bash -c 'sleep 3; sync; systemctl reboot || /sbin/reboot || reboot || shutdown -r now' >/tmp/rdp-reboot.log 2>&1 &",
    'REBOOT_PID=$!',
    'echo "[rdp] reboot scheduled pid=$REBOOT_PID — SSH should disconnect within ~15s"',
  ].join('\n');
}

function buildReinstallCommand(args) {
  const launcher = buildReinstallLauncherScript(args);
  const payload = Buffer.from(launcher, 'utf8').toString('base64');
  // This outer command is POSIX-shell compatible. The actual launcher is
  // always executed explicitly with /bin/bash, so Ubuntu's /bin/sh=dash can
  // never reject Bash-only syntax before the installer starts.
  return [
    'umask 077',
    `printf %s '${payload}' | base64 -d > /tmp/rdp-reinstall-launch.sh`,
    'chmod 700 /tmp/rdp-reinstall-launch.sh',
    '/bin/bash /tmp/rdp-reinstall-launch.sh',
  ].join(' && ');
}

module.exports = {
  REINSTALL_SCRIPT_URL,
  WINDOWS_IMAGE_MAP,
  DEFAULT_WINDOWS,
  resolveWindowsImage,
  buildReinstallCommand,
  buildReinstallLauncherScript,
  isAutoInstallSupported,
  autoInstallUnsupportedReason,
  validateWindowsPassword,

  // --- Timings (all overridable via env, minutes → ms internally) ---
  // Final pipeline no longer downloads the full ISO during precheck, so the
  // installer performs only one full image download. No timed force power-cycle
  // is used: interrupting Alpine while it writes Windows can corrupt the disk.
  SSH_READY_TIMEOUT_MS:      Number(process.env.RDP_SSH_READY_TIMEOUT_MS      || 10 * 60 * 1000),  // 10 min
  SSH_CONNECT_TIMEOUT_MS:    Number(process.env.RDP_SSH_CONNECT_TIMEOUT_MS    || 30 * 1000),
  REINSTALL_MAX_TIMEOUT_MS:  Number(process.env.RDP_REINSTALL_MAX_TIMEOUT_MS  || 45 * 60 * 1000),  // normal monitor window
  REINSTALL_ACTIVE_GRACE_MS: Number(process.env.RDP_REINSTALL_ACTIVE_GRACE_MS || 30 * 60 * 1000),  // only while Alpine installer is demonstrably alive
  REINSTALL_ABSOLUTE_MAX_TIMEOUT_MS: Number(process.env.RDP_REINSTALL_ABSOLUTE_MAX_TIMEOUT_MS || 75 * 60 * 1000),
  ALPINE_STUCK_TIMEOUT_MS:   0, // deprecated: never interrupt an active image write
  STALL_TIMEOUT_MS:          Number(process.env.RDP_STALL_TIMEOUT_MS          || 20 * 60 * 1000),  // no-progress kill
  PORT_POLL_INTERVAL_MS:     Number(process.env.RDP_PORT_POLL_INTERVAL_MS     || 10 * 1000),
  PROGRESS_TICK_MS:          Number(process.env.RDP_PROGRESS_TICK_MS          || 6 * 1000),
  RDP_PORT:                  Number(process.env.RDP_PORT                      || 3389),
  // STRICT public RDP readiness gate. The first healthy packet is never
  // enough: the endpoint must complete X.224 + negotiation/TLS repeatedly and
  // remain healthy for a wall-clock soak window. This prevents credentials
  // being delivered while Setup/OOBE is about to restart TermService.
  RDP_VALIDATE_ATTEMPTS:     Number(process.env.RDP_VALIDATE_ATTEMPTS         || 32),
  RDP_VALIDATE_INTERVAL_MS:  Number(process.env.RDP_VALIDATE_INTERVAL_MS      || 15 * 1000),
  RDP_READY_STABLE_REQUIRED: Number(process.env.RDP_READY_STABLE_REQUIRED     || 8),
  RDP_READY_MIN_HEALTHY_MS:  Number(process.env.RDP_READY_MIN_HEALTHY_MS      || 90 * 1000),
  // A second delayed validation runs after the first gate. It catches the
  // common final reboot / policy-apply window that occurs shortly after the
  // listener first becomes healthy.
  RDP_POST_READY_GRACE_MS:   Number(process.env.RDP_POST_READY_GRACE_MS       || 60 * 1000),
  RDP_RECHECK_ATTEMPTS:      Number(process.env.RDP_RECHECK_ATTEMPTS          || 12),
  RDP_RECHECK_INTERVAL_MS:   Number(process.env.RDP_RECHECK_INTERVAL_MS       || 10 * 1000),
  RDP_RECHECK_STABLE_REQUIRED: Number(process.env.RDP_RECHECK_STABLE_REQUIRED || 4),
  RDP_RECHECK_MIN_HEALTHY_MS: Number(process.env.RDP_RECHECK_MIN_HEALTHY_MS   || 30 * 1000),
  MAX_PROVIDER_ATTEMPTS:     Number(process.env.RDP_MAX_PROVIDER_ATTEMPTS     || 2),
};
