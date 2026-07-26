// Round-3 static verification: username prompt blocker, password policy,
// unsupported OS preflight, timeout bump, buildReinstallCommand assembly.
// No network, no MongoDB.
const assert = require('assert');
const path = require('path');
const cfg = require(path.join(__dirname, '..', 'src', 'provision', 'rdp', 'rdpConfig.js'));

// ─── BLOCKER 1: username prompt bypass + stdin pipe ─────────────────────
function testUsernameAndStdinPipe() {
  const args = {
    sub: 'windows',
    imageName: 'Windows Server 2022 Standard (Desktop Experience)',
    password: 'MyStr0ng!Pass',
    rdpPort: 3389,
    username: 'administrator',
    isoUrl: 'https://example.com/w2022.iso',
  };
  const launcher = cfg.buildReinstallLauncherScript(args);
  const cmd = cfg.buildReinstallCommand(args);
  assert.ok(launcher.includes('--username "$RDP_USERNAME"'),
    'MUST pass the decoded username variable to upstream');
  assert.ok(launcher.includes('printf "\\n\\n\\n\\n\\n" | /bin/bash /tmp/reinstall.sh'),
    'MUST pipe newlines into Bash so future prompts do not get EOF');
  assert.ok(!launcher.includes('< /dev/null'));
  assert.ok(launcher.includes('windows --image-name "$IMAGE_NAME"'));
  assert.ok(launcher.includes('--iso "$ISO_URL"'));
  assert.ok(launcher.includes('--lang "$INSTALL_LANG"'));
  assert.ok(launcher.includes('--rdp-port "$RDP_PORT"'));
  assert.ok(launcher.includes('--password "$RDP_PASSWORD"'));
  assert.ok(!launcher.includes('reboot -f'));
  assert.ok(launcher.includes('if [ "$RC" -ne 0 ]'));
  assert.ok(cmd.includes('/bin/bash /tmp/rdp-reinstall-launch.sh'));
  assert.ok(!cmd.includes('& ;'));
  console.log('✅ FIX B1: explicit Bash launcher + stdin prompt defence + variable-safe args');
}

// Username override is safe — invalid chars filtered
function testUsernameSanitisation() {
  assert.throws(() => cfg.buildReinstallCommand({
    sub: 'windows', imageName: 'Windows 11 Pro',
    password: 'P@ss1', rdpPort: 3389,
    username: 'admin;rm -rf /',
    isoUrl: 'https://example.com/win11.iso',
  }), (err) => err && err.code === 'RDP_USERNAME_INVALID');
  console.log('✅ FIX B1: shell-hostile username is rejected before SSH dispatch');
}

// ─── POTENSI A: Password policy validator ────────────────────────────────
function testPasswordPolicy() {
  // Good password: passes all checks
  const good = cfg.validateWindowsPassword('Aa1!Aa1!Aa1!Aa1!', 'administrator');
  assert.ok(good.ok, 'Aa1!Aa1!Aa1!Aa1! should be valid');
  // Too short
  const short = cfg.validateWindowsPassword('Aa1!Aa1!', 'administrator');
  assert.ok(!short.ok && short.errors.includes('length<12'));
  // No uppercase
  const noUpper = cfg.validateWindowsPassword('aaaaaaa1!aaaa', 'administrator');
  assert.ok(!noUpper.ok && noUpper.errors.includes('no-uppercase'));
  // No digit
  const noDigit = cfg.validateWindowsPassword('Aaaaaaaaa!aaa', 'administrator');
  assert.ok(!noDigit.ok && noDigit.errors.includes('no-digit'));
  // No symbol
  const noSym = cfg.validateWindowsPassword('Aaaaaaaaa1aaa', 'administrator');
  assert.ok(!noSym.ok && noSym.errors.includes('no-symbol'));
  // Contains username
  const hasUser = cfg.validateWindowsPassword('Administrator1!x', 'administrator');
  assert.ok(!hasUser.ok && hasUser.errors.includes('contains-username'));
  // Shell-hostile char
  const shellBad = cfg.validateWindowsPassword('Aa1!Aa1!Aa1! ', 'administrator');
  assert.ok(!shellBad.ok && shellBad.errors.includes('contains-shell-hostile-char'));
  console.log('✅ FIX A: Windows password policy validator (upper/lower/digit/symbol/length/username/shell-safe)');
}

// Actual generator produces passwords that pass the validator
function testGeneratorMeetsPolicy() {
  const { generateAdminPassword } = require(path.join(__dirname, '..', 'src', 'utils', 'passwordGen.js'));
  for (let i = 0; i < 200; i++) {
    const p = generateAdminPassword(18);
    const v = cfg.validateWindowsPassword(p, 'administrator');
    assert.ok(v.ok, `generator produced invalid pwd: "${p}" — ${v.errors.join(',')}`);
  }
  console.log('✅ FIX A: generateAdminPassword() output ALWAYS satisfies Windows policy (200/200 samples)');
}

// ─── POTENSI B: --rdp-port supported by upstream (confirmed by crawl) ────
function testRdpPortFlag() {
  const launcher = cfg.buildReinstallLauncherScript({
    sub: 'windows', imageName: 'Windows 11 Pro',
    password: 'Aa1!Aa1!Aa1!', rdpPort: 33890, username: 'administrator',
    isoUrl: 'https://example.com/win11.iso',
  });
  assert.ok(launcher.includes("RDP_PORT='33890'"), 'custom rdp-port must be transported');
  assert.ok(launcher.includes('--rdp-port "$RDP_PORT"'));
  console.log('✅ FIX B: custom --rdp-port is transported and passed safely');
}

// ─── POTENSI C: OS unsupported preflight ────────────────────────────────
// Round-4 note: `isAutoInstallSupported` sekarang always-true karena kita
// selalu pass `--iso` explicit. Gate versi Windows sekarang ada di
// `windowsInstaller.resolveWindowsTarget()` (WIN_ISO_* ENV).
function testUnsupportedOsPreflight() {
  // Supported versions
  assert.strictEqual(cfg.isAutoInstallSupported('Windows Server 2019'), true);
  assert.strictEqual(cfg.isAutoInstallSupported('Windows Server 2022'), true);
  assert.strictEqual(cfg.isAutoInstallSupported('Windows Server 2025'), true);
  assert.strictEqual(cfg.isAutoInstallSupported('Windows 10 Original'), true);
  assert.strictEqual(cfg.isAutoInstallSupported('Windows 11 Original'), true);
  assert.strictEqual(cfg.isAutoInstallSupported(''), true);
  console.log('✅ FIX C: isAutoInstallSupported → always-true (gate moved to windowsInstaller.resolveWindowsTarget)');
}

// ─── POTENSI D: bounded safety timeout ─────────────────────────────────
function testTimeout() {
  assert.strictEqual(cfg.REINSTALL_MAX_TIMEOUT_MS, 45 * 60 * 1000,
    `REINSTALL_MAX_TIMEOUT_MS should be 45 min safety ceiling; got ${cfg.REINSTALL_MAX_TIMEOUT_MS / 60000} min`);
  // Stall timeout also bumped to accommodate slow first-boot Windows
  assert.ok(cfg.STALL_TIMEOUT_MS >= 15 * 60 * 1000);
  console.log(`✅ FIX D: REINSTALL_MAX_TIMEOUT_MS = ${cfg.REINSTALL_MAX_TIMEOUT_MS / 60000} min safety ceiling`);
}

// ─── POTENSI E: buildReinstallCommand structural review ─────────────────
function testCommandStructure() {
  const launcher = cfg.buildReinstallLauncherScript({
    sub: 'windows',
    imageName: 'Windows Server 2022 Standard (Desktop Experience)',
    password: 'Aa1!Aa1!Aa1!',
    rdpPort: 3389,
    username: 'administrator',
    isoUrl: 'https://example.com/w2022.iso',
  });
  const mustAppearInOrder = [
    'set -uo pipefail',
    'export DEBIAN_FRONTEND=noninteractive',
    'curl -fsSL --retry 3',
    'chmod 700 /tmp/reinstall.sh',
    'printf "\\n\\n\\n\\n\\n" | /bin/bash /tmp/reinstall.sh windows --image-name "$IMAGE_NAME"',
    '--iso "$ISO_URL"',
    'RC=${PIPESTATUS[1]}',
    'if [ "$RC" -ne 0 ]',
    'REINSTALL SCRIPT FAILED',
    'reinstall staged OK',
  ];
  let cursor = 0;
  for (const needle of mustAppearInOrder) {
    const idx = launcher.indexOf(needle, cursor);
    assert.ok(idx >= 0, `launcher missing expected step: "${needle}"`);
    cursor = idx + needle.length;
  }
  assert.ok(launcher.includes('\n'), 'launcher must be a real multi-line Bash script');
  assert.ok(!launcher.includes('& ;'), 'launcher must not reproduce historical exit=2 syntax');
  console.log('✅ FIX E: multi-line Bash launcher structure verified end-to-end');
}

(async () => {
  try { testUsernameAndStdinPipe(); } catch (e) { console.error('FAIL B1:', e.message); process.exit(1); }
  try { testUsernameSanitisation(); } catch (e) { console.error('FAIL B1b:', e.message); process.exit(1); }
  try { testPasswordPolicy(); } catch (e) { console.error('FAIL A:', e.message); process.exit(1); }
  try { testGeneratorMeetsPolicy(); } catch (e) { console.error('FAIL A2:', e.message); process.exit(1); }
  try { testRdpPortFlag(); } catch (e) { console.error('FAIL B:', e.message); process.exit(1); }
  try { testUnsupportedOsPreflight(); } catch (e) { console.error('FAIL C:', e.message); process.exit(1); }
  try { testTimeout(); } catch (e) { console.error('FAIL D:', e.message); process.exit(1); }
  try { testCommandStructure(); } catch (e) { console.error('FAIL E:', e.message); process.exit(1); }
  console.log('\n════════════════════════════════════════════════');
  console.log('Round-3 fixes: 8/8 static assertions PASSED');
  console.log('════════════════════════════════════════════════');
})();
