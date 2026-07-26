'use strict';

const assert = require('assert');
const { resolveEntry } = require('../src/provision/rdp/windowsInstaller');
const { verifyInstalledWindowsTarget } = require('../src/provision/rdp/rdpOrchestrator');

const cases = [
  ['Windows Server 2012 R2', { productName: 'Windows Server 2012 R2 Standard', editionId: 'ServerStandard', currentBuild: '9600' }],
  ['Windows Server 2019', { productName: 'Windows Server 2019 Standard', editionId: 'ServerStandard', currentBuild: '17763' }],
  ['Windows Server 2022', { productName: 'Windows Server 2022 Standard', editionId: 'ServerStandard', currentBuild: '20348' }],
  ['Windows Server 2025', { productName: 'Windows Server 2025 Standard Evaluation', editionId: 'ServerStandardEval', currentBuild: '26100' }],
  ['Windows 10 Original', { productName: 'Windows 10 Pro', editionId: 'Professional', currentBuild: '19045' }],
  ['Tiny10', { productName: 'Windows 10 Enterprise LTSC 2021', editionId: 'EnterpriseS', currentBuild: '19044' }],
  ['Windows 11 Original', { productName: 'Windows 11 Pro', editionId: 'Professional', currentBuild: '26100' }],
  ['Tiny11', { productName: 'Windows 11 Pro', editionId: 'Professional', currentBuild: '22631' }],
  ['Windows 10 Superlite', { productName: 'Windows 10 Enterprise LTSC 2021', editionId: 'EnterpriseS', currentBuild: '19044' }],
  ['Windows 10 All In One', { productName: 'Windows 10 Pro', editionId: 'Professional', currentBuild: '19045' }],
  ['Windows 11 Superlite', { productName: 'Windows 11 IoT Enterprise LTSC 2024', editionId: 'IoTEnterpriseS', currentBuild: '26100' }],
  ['Windows 11 All In One', { productName: 'Windows 11 Pro', editionId: 'Professional', currentBuild: '26100' }],
];

for (const [label, evidence] of cases) {
  const target = resolveEntry(label);
  assert.ok(target, `${label} missing target`);
  const result = verifyInstalledWindowsTarget(target, evidence);
  assert.strictEqual(result.ok, true, `${label} rejected: ${result.reason || 'unknown'}`);
}
console.log('✅ All 12 Windows menu choices accept only their expected RDP-capable family/edition/build proof');

assert.strictEqual(verifyInstalledWindowsTarget(resolveEntry('Windows 10 Original'), {
  productName: 'Windows 10 Home', editionId: 'Core', currentBuild: '19045',
}).ok, false, 'Home must not satisfy the Pro target');
assert.strictEqual(verifyInstalledWindowsTarget(resolveEntry('Windows Server 2012 R2'), {
  productName: 'Windows Server 2022 Standard', editionId: 'ServerStandard', currentBuild: '20348',
}).ok, false, 'wrong Server release must fail');
assert.strictEqual(verifyInstalledWindowsTarget(resolveEntry('Windows 11 Superlite'), {
  productName: 'Windows 11 Pro', editionId: 'Professional', currentBuild: '26100',
}).ok, false, 'LTSC target must not silently become Pro');
console.log('✅ Wrong release/Home/wrong LTSC edition fail closed before credentials are sent');
