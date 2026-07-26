// FINAL RDP LOGIN-PROOF GATE — no network/live provider required.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { buildPowerShell, buildWindowsFinalizeBat } = require('../src/provision/rdp/windowsFinalizeScript');
const { evidenceIsReady, sanitizeEvidence, tokenLooksValid, READY_PROOF_VERSION } = require('../src/provision/rdp/rdpReadyProof');
const { BAT_FILENAME, PS1_FILENAME, PATCH_MARKER } = require('../src/provision/rdp/confhomeMirror/transShPatch');
const { redactSecrets } = require('../src/provision/rdp/rdpDebugLogger');
const cfg = require('../src/provision/rdp/rdpConfig');

function testRenderPublicUrlFallback() {
  const script = "const c=require('./src/provision/rdp/confhomeMirror/config');process.stdout.write(c.PUBLIC_URL+'|'+c.sessionBaseUrl('a'.repeat(64)))";
  const env = { ...process.env, CONFHOME_MIRROR_PUBLIC_URL: '', WEBHOOK_URL: '', PUBLIC_URL: '', RENDER_EXTERNAL_URL: 'https://rdp-bot.example.com/some/path' };
  const out = execFileSync(process.execPath, ['-e', script], { cwd: path.join(__dirname, '..'), env, encoding: 'utf8' });
  assert.strictEqual(out, `https://rdp-bot.example.com|https://rdp-bot.example.com/reinstall-mirror/session/${'a'.repeat(64)}`);
  const localConfig = require('../src/provision/rdp/confhomeMirror/config');
  assert.match(localConfig.VERIFIED_UPSTREAM_COMMIT, /^[a-f0-9]{40}$/);
  assert.ok(localConfig.UPSTREAM_CONFHOME.endsWith(localConfig.VERIFIED_UPSTREAM_COMMIT));
  console.log('✅ F1: Render public origin resolves and installer is pinned per order');
}

function testWindowsExactCredentialProof() {
  const password = 'Aa1!Bb2@Cc3#Dd4$';
  const callbackUrl = `https://rdp-bot.example.com/reinstall-mirror/session/${'b'.repeat(64)}/ready`;
  const ps = buildPowerShell({ password, rdpPort: 3389, callbackUrl, maxMinutes: 10 });
  for (const marker of [
    'Get-BuiltinAdministratorName', "-match '-500$'", 'SetPassword($Password)',
    'LogonUser($AdminName, $env:COMPUTERNAME, $Password, 2, 0',
    'Get-Service -Name TermService', 'Restart-Service -Name TermService',
    'Test-RdpListener', 'Test-RdpHostCapable', 'firewallReady = $true',
    'terminalPolicyReady = $true', 'networkReady = $true', 'credentialVerified = $true', 'adminUsername = $AdminName',
    'Invoke-RestMethod -Method Post', callbackUrl,
  ]) assert.ok(ps.includes(marker), `PowerShell finalizer missing: ${marker}`);

  const bat = buildWindowsFinalizeBat();
  assert.ok(bat.includes('RdpBotFinalizeOnStart'), 'launcher must create ONSTART repair task');
  assert.ok(bat.includes('RdpBotRdpGuard'), 'launcher must create repeating RDP guard task');
  assert.ok(bat.includes('/SC MINUTE /MO 2'), 'guard must re-assert RDP every two minutes');
  assert.ok(bat.includes('schtasks.exe /Create'), 'launcher must create persistent SYSTEM task');
  assert.ok(bat.includes('schtasks.exe /Run'), 'launcher must start finalizer immediately');
  assert.ok(bat.includes(PS1_FILENAME), 'launcher must execute the separate PS1 asset');
  assert.ok(!bat.includes('-EncodedCommand'), 'launcher must not exceed cmd.exe limit with EncodedCommand');
  assert.ok(bat.includes('exit /b 0'), 'launcher must not block SetupComplete');
  const maxLine = Math.max(...bat.split(/\r?\n/).map((line) => line.length));
  assert.ok(maxLine < 4096, `BAT max line ${maxLine} must stay far below cmd.exe limit`);
  assert.ok(ps.length > 4000, 'full proof logic must live in PS1, not a truncated BAT line');
  console.log('✅ F2: Finalizer is asynchronous, reboot-resilient, localized-admin aware, and exact-password verified');
}

function testReadyEvidenceIsFailClosed() {
  const valid = sanitizeEvidence({
    status: 'ok', adminUsername: 'Administrator', accountEnabled: true,
    credentialVerified: true, termServiceRunning: true, rdpListening: true,
    firewallReady: true, terminalPolicyReady: true, networkReady: true, rdpHostCapable: true, rdpTlsLocalReady: true,
    rdpPort: 3389, editionId: 'ServerStandard', productName: 'Windows Server 2022 Standard',
    osCaption: 'Microsoft Windows Server 2022 Standard',
  });
  assert.strictEqual(READY_PROOF_VERSION, 5);
  assert.strictEqual(valid.adminUsername, 'Administrator');
  assert.strictEqual(evidenceIsReady(valid, 3389), true);
  for (const key of ['accountEnabled', 'credentialVerified', 'termServiceRunning', 'rdpListening', 'firewallReady', 'terminalPolicyReady', 'networkReady', 'rdpHostCapable', 'rdpTlsLocalReady']) {
    assert.strictEqual(evidenceIsReady({ ...valid, [key]: false }, 3389), false, `${key}=false must block READY`);
  }
  assert.strictEqual(evidenceIsReady({ ...valid, rdpPort: 3390 }, 3389), false);
  assert.strictEqual(evidenceIsReady({ ...valid, status: 'failed' }, 3389), false);
  assert.strictEqual(tokenLooksValid('c'.repeat(64)), true);
  assert.strictEqual(tokenLooksValid('short'), false);
  console.log('✅ F3: READY proof remains fail-closed with exact port and all local checks');
}

function testCommandAndLogSecretHandling() {
  const token = 'd'.repeat(64);
  const password = 'Aa1!Bb2@Cc3#Dd4!';
  const scriptUrl = `https://rdp-bot.example.com/reinstall-mirror/session/${token}/reinstall.sh`;
  const args = {
    sub: 'windows', imageName: 'Windows Server 2022 Standard (Desktop Experience)', password,
    rdpPort: 3389, username: 'administrator', isoUrl: 'https://example.com/windows.iso', scriptUrl,
  };
  const launcher = cfg.buildReinstallLauncherScript(args);
  const cmd = cfg.buildReinstallCommand(args);
  assert.ok(cmd.includes('/bin/bash /tmp/rdp-reinstall-launch.sh'));
  assert.ok(!cmd.includes(token), 'signed token must not appear raw in outer SSH command');
  assert.ok(!cmd.includes(password), 'password must not appear raw in outer SSH command');
  assert.ok(!launcher.includes(token), 'signed token must be base64 transported');
  assert.ok(!launcher.includes(password), 'password must be base64 transported');
  const rcGate = launcher.indexOf('if [ "$RC" -ne 0 ]');
  const reboot = launcher.indexOf("nohup /bin/bash -c 'sleep 3; sync; systemctl reboot");
  assert.ok(rcGate > 0 && reboot > rcGate, 'normal reboot must be scheduled only after reinstall RC=0 gate');
  assert.ok(launcher.includes('reinstall staged OK — scheduling immediate normal reboot'));
  assert.ok(!launcher.includes('& ;'), 'launcher must never contain the historical invalid shell token & ;');
  const redacted = redactSecrets(`url=${scriptUrl} password=${password}`);
  assert.ok(!redacted.includes(token));
  assert.ok(!redacted.includes(password));
  assert.ok(redacted.includes('<redacted-token>'));
  console.log('✅ F4: installer values are base64 transported; RC gate and reboot syntax are valid');
}

function testExternalGateWiring() {
  const root = path.join(__dirname, '..');
  const src = fs.readFileSync(path.join(root, 'src', 'provision', 'rdp', 'rdpOrchestrator.js'), 'utf8');
  const proofAt = src.indexOf('waitForReadyProof(');
  const handshakeAt = src.indexOf('validateWindowsReady(', proofAt);
  const persistAt = src.indexOf('// ---- Persist success ----', handshakeAt);
  assert.ok(proofAt > 0 && handshakeAt > proofAt && persistAt > handshakeAt);
  assert.ok(src.includes('stages.ensureAllPassed()'));
  assert.ok(src.includes('verifiedWindowsUsername'));
  assert.strictEqual(cfg.RDP_READY_STABLE_REQUIRED, 8);
  assert.strictEqual(cfg.RDP_VALIDATE_ATTEMPTS, 32);
  assert.strictEqual(cfg.RDP_READY_MIN_HEALTHY_MS, 90 * 1000);
  assert.ok(src.includes('RDP_POST_READY_GRACE_MS'));
  assert.ok(src.includes('RDP_RECHECK_STABLE_REQUIRED'));
  assert.ok(src.includes('verifyInstalledWindowsTarget')); 
  console.log('✅ F5: local proof + stable external handshake precede credential delivery');
}

function testPrecheckContracts() {
  const root = path.join(__dirname, '..');
  const src = fs.readFileSync(path.join(root, 'src', 'provision', 'rdp', 'windowsInstaller.js'), 'utf8');
  for (const marker of ['PATCH_MARKER', 'BAT_FILENAME', 'PS1_FILENAME', 'trans_patch_contract', 'finalizer_ps1_contract', 'finalizer_launcher_contract']) {
    assert.ok(src.includes(marker), `precheck missing ${marker}`);
  }
  console.log('✅ F6: paid reinstall is blocked unless patched trans.sh + PS1 + BAT contracts pass on the VPS');
}

try {
  testRenderPublicUrlFallback();
  testWindowsExactCredentialProof();
  testReadyEvidenceIsFailClosed();
  testCommandAndLogSecretHandling();
  testExternalGateWiring();
  testPrecheckContracts();
  console.log('\nFINAL RDP LOGIN-PROOF TESTS: 6/6 PASSED');
} catch (e) {
  console.error('❌ FINAL LOGIN-PROOF TEST FAILED:', e && e.stack || e);
  process.exit(1);
}
