'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const policy = require('../src/provision/rdp/windowsInstallPolicy');

const modern = ['Windows Server 2019', 'Windows Server 2022', 'Windows Server 2025'];
for (const label of modern) {
  const p = policy.describeModernServerPolicy(label);
  assert.ok(p, `${label} policy missing`);
  assert.strictEqual(p.profile, 'windows-client-parity');
  assert.strictEqual(p.targetMinutes, 25);
  assert.strictEqual(p.monitorTimeoutMs, 25 * 60 * 1000);
  assert.strictEqual(p.allowActiveGrace, false);
}
console.log('✅ 1. Modern Windows Server policy is client-parity with strict 25-minute ceiling');

const untouched = [
  'Windows 10 Original',
  'Windows 11 Original',
  'Windows Server 2012 R2',
  'Windows Server 2016',
  'Tiny10',
  'Tiny11',
  'Linux Ubuntu',
];
for (const label of untouched) {
  assert.strictEqual(policy.describeModernServerPolicy(label), null, `${label} must remain outside revision67`);
}
console.log('✅ 2. Windows 10/11, legacy Server, Tiny builds, and Linux remain outside the targeted policy');

const orch = fs.readFileSync(path.join(__dirname, '..', 'src/provision/rdp/rdpOrchestrator.js'), 'utf8');
assert.ok(orch.includes("const cmd = cfg.buildReinstallCommand({"), 'shared reinstall launcher missing');
assert.ok(orch.includes("sub: 'windows'"), 'shared Windows subcommand missing');
assert.ok(orch.includes('modernServerPolicy.monitorTimeoutMs'), 'server 25m deadline not wired');
assert.ok(orch.includes('let bootDeadline = reinstallStart + monitorTimeoutMs'), 'server monitor ceiling must use targeted policy');
assert.ok(!orch.includes('isLongServerInstall'), 'old long-server branch must be removed');
console.log('✅ 3. Server uses the shared Windows launcher/monitor and the old long-server branch is gone');

const cfg = require('../src/provision/rdp/rdpConfig');
function normalizedLauncher(imageName, isoUrl) {
  return cfg.buildReinstallLauncherScript({
    sub: 'windows',
    imageName,
    password: 'SafePass1!Test',
    rdpPort: 3389,
    username: 'administrator',
    isoUrl,
    scriptUrl: 'https://installer.example/reinstall.sh',
  })
    .replace(/^IMAGE_B64=.*$/m, 'IMAGE_B64=<TARGET>')
    .replace(/^ISO_B64=.*$/m, 'ISO_B64=<ISO>');
}
const clientLauncher = normalizedLauncher('Windows 11 Pro', 'https://iso.example/windows11.iso');
for (const year of ['2019', '2022', '2025']) {
  const serverLauncher = normalizedLauncher(
    `Windows Server ${year} Standard (Desktop Experience)`,
    `https://iso.example/server-${year}.iso`,
  );
  assert.strictEqual(serverLauncher, clientLauncher,
    `Server ${year} launcher control flow must be byte-identical to Windows 11 after target values are normalized`);
}
console.log('✅ 4. Server 2019/2022/2025 launcher flow is byte-identical to Windows 11 except ISO/WIM target');

const progressPath = require.resolve('../src/provision/rdp/rdpProgress');
const orderModelPath = require.resolve('../src/models/Order');
const leasePath = require.resolve('../src/services/provisionLeaseService');
const i18nPath = require.resolve('../src/services/i18nService');
require.cache[orderModelPath] = { id: orderModelPath, filename: orderModelPath, loaded: true, exports: {} };
require.cache[leasePath] = { id: leasePath, filename: leasePath, loaded: true, exports: {} };
require.cache[i18nPath] = { id: i18nPath, filename: i18nPath, loaded: true, exports: {} };
delete require.cache[progressPath];
process.env.RDP_TARGET_MINUTES = '37';
process.env.RDP_SERVER_TARGET_MINUTES = '90';
const { targetMinutesForOrder } = require('../src/provision/rdp/rdpProgress');
assert.strictEqual(targetMinutesForOrder({ osVersion: 'Windows Server 2019' }), 25);
assert.strictEqual(targetMinutesForOrder({ osVersion: 'Windows Server 2022' }), 25);
assert.strictEqual(targetMinutesForOrder({ osVersion: 'Windows Server 2025' }), 25);
assert.strictEqual(targetMinutesForOrder({ osVersion: 'Windows 11 Original' }), 32, 'requested Windows 11 profile must use its OS-aware target');
assert.strictEqual(targetMinutesForOrder({ osVersion: 'Windows Server 2016' }), 37, 'unrelated legacy Server ETA must remain unchanged');
console.log('✅ 5. Server cap remains isolated; requested client OS uses its profile and unrelated legacy Server keeps existing settings');

console.log('\nRevision 67 Windows Server client-parity tests: all assertions passed.');
