'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const wi = require('../src/provision/rdp/windowsInstaller');
const cfg = require('../src/provision/rdp/rdpConfig');
const {
  applyRdpCompatPatch,
  IMAGE_PATCH_MARKER,
  IMAGE_ERROR_FILE,
} = require('../src/provision/rdp/confhomeMirror/transShPatch');

const expected = {
  '2019': 'Windows Server 2019 Standard (Desktop Experience)',
  '2022': 'Windows Server 2022 Standard (Desktop Experience)',
  '2025': 'Windows Server 2025 Standard (Desktop Experience)',
};

for (const [year, imageName] of Object.entries(expected)) {
  const entry = wi.resolveEntry(`Windows Server ${year}`);
  assert.ok(entry, `matrix entry missing for Server ${year}`);
  assert.strictEqual(entry.serverYear, year);
  assert.strictEqual(entry.imageName, imageName);
  assert.ok(entry.imageEnv, `operator WIM override ENV missing for ${year}`);
  assert.strictEqual(wi.validateServerDesktopImageContract(entry, imageName).ok, true);
  assert.strictEqual(/SERVERSTANDARD/i.test(entry.imageName), false,
    `${year} must not use EditionID as WIM display Name`);
  assert.strictEqual(cfg.resolveWindowsImage(`Server ${year}`).imageName, imageName);
}
console.log('✅ 1. Server 2019/2022/2025 use Desktop Experience selectors, never legacy SERVERSTANDARD');

for (const year of Object.keys(expected)) {
  const entry = wi.resolveEntry(`Server ${year}`);
  const repaired = wi.normalizeServerDesktopImageName(entry, `Windows Server ${year} SERVERSTANDARD`);
  assert.strictEqual(repaired, expected[year]);
}
console.log('✅ 2. Legacy SERVERSTANDARD values are repaired before provisioning');

function upstreamFixture(year, availableNames) {
  return `#!/bin/sh
info(){ echo "$*" >&2; }
error(){ echo "$*" >&2; }
select_windows_image() {
    image_count=4
    all_image_names='${availableNames.join('\n')}'
    image_name='${expected[year]}'
    if [ "$image_count" = 1 ]; then
        image_name=$all_image_names
        iso_image_index=1
    else
        while true; do
            if matched_image_name=$(printf '%s\\n' "$all_image_names" | grep -Fix "$image_name"); then
                image_name=$matched_image_name
                iso_image_index=2
                break
            fi
            file=/image-name
            echo "interactive prompt reached" >&2
            exit 9
        done
    fi
    echo "SELECTED=$image_name"
}
modify_windows() {
    bats="windows-set-netconf-eth0.bat"
    if $use_gpo; then
        :
    else
        :
    fi
}
select_windows_image
`;
}

const media = {
  '2019': [
    'Windows Server 2019 Standard',
    'Windows Server 2019 Standard (Desktop Experience)',
    'Windows Server 2019 Datacenter (Desktop Experience)',
  ],
  '2022': [
    'Windows Server 2022 Standard Evaluation',
    'Windows Server 2022 Standard Evaluation (Desktop Experience)',
    'Windows Server 2022 Datacenter Evaluation (Desktop Experience)',
  ],
  '2025': [
    'Windows Server 2025 Standard Evaluation',
    'Windows Server 2025 Standard Evaluation (Desktop Experience)',
    'Windows Server 2025 Datacenter Evaluation (Desktop Experience)',
  ],
};

for (const year of Object.keys(expected)) {
  const result = applyRdpCompatPatch(upstreamFixture(year, media[year]));
  assert.strictEqual(result.applied, true, result.reason);
  assert.ok(result.patched.includes(IMAGE_PATCH_MARKER));
  assert.ok(result.patched.includes(IMAGE_ERROR_FILE));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rdp-server-${year}-`));
  const file = path.join(dir, 'trans.sh');
  fs.writeFileSync(file, result.patched, { mode: 0o700 });
  execFileSync('sh', ['-n', file]);
  const output = execFileSync('sh', [file], { encoding: 'utf8' });
  const desktop = media[year].find((name) => /Standard.*Desktop Experience/i.test(name));
  assert.ok(output.includes(`SELECTED=${desktop}`), `${year} selected wrong WIM: ${output}`);
  assert.ok(!/interactive prompt reached/i.test(output));
}
console.log('✅ 3. Runtime trans.sh resolves retail/Evaluation WIM labels to Standard Desktop Experience');

const orch = fs.readFileSync(path.join(__dirname, '..', 'src/provision/rdp/rdpOrchestrator.js'), 'utf8');
const ssh = fs.readFileSync(path.join(__dirname, '..', 'src/provision/rdp/rdpSSH.js'), 'utf8');
const progress = fs.readFileSync(path.join(__dirname, '..', 'src/provision/rdp/rdpProgress.js'), 'utf8');
const policy = require('../src/provision/rdp/windowsInstallPolicy');
assert.ok(orch.includes('probeWindowsInstallerState'));
assert.ok(orch.includes('RDP_WINDOWS_IMAGE_NAME_INVALID'));
assert.ok(orch.includes('modernServerPolicy'));
assert.ok(orch.includes('windows-client-parity') || policy.describeModernServerPolicy('Server 2022').profile === 'windows-client-parity');
assert.ok(ssh.includes('/rdp-image-selection-error'));
assert.ok(ssh.includes('RDP_SERVER_DESKTOP_IMAGE_NOT_FOUND'));
assert.strictEqual(policy.MODERN_SERVER_MAX_MINUTES, 25);
assert.strictEqual(policy.MODERN_SERVER_MAX_MS, 25 * 60 * 1000);
assert.strictEqual(policy.describeModernServerPolicy('Windows Server 2022').allowActiveGrace, false);
const orderModelPath = require.resolve('../src/models/Order');
const leasePath = require.resolve('../src/services/provisionLeaseService');
const i18nPath = require.resolve('../src/services/i18nService');
require.cache[orderModelPath] = { id: orderModelPath, filename: orderModelPath, loaded: true, exports: {} };
require.cache[leasePath] = { id: leasePath, filename: leasePath, loaded: true, exports: {} };
require.cache[i18nPath] = { id: i18nPath, filename: i18nPath, loaded: true, exports: {} };
process.env.RDP_TARGET_MINUTES = '25';
delete process.env.RDP_SERVER_TARGET_MINUTES;
const { targetMinutesForOrder } = require('../src/provision/rdp/rdpProgress');
assert.strictEqual(targetMinutesForOrder({ osVersion: 'Windows Server 2019' }), 25);
assert.strictEqual(targetMinutesForOrder({ osVersion: 'Windows Server 2022' }), 25);
assert.strictEqual(targetMinutesForOrder({ osVersion: 'Windows Server 2025' }), 25);
assert.strictEqual(targetMinutesForOrder({ osVersion: 'Windows 11 Pro' }), 25);
process.env.RDP_SERVER_TARGET_MINUTES = '90';
assert.strictEqual(targetMinutesForOrder({ osVersion: 'Windows Server 2022' }), 25, 'server target must remain capped at 25');
console.log('✅ 4. Server 2019/2022/2025 follow Windows-client timing: 25-minute maximum, no Server-only grace');

assert.ok(orch.includes("replace(/((?:password|passwd|pwd)"), 'failure-card password redaction missing');
console.log('✅ 5. Failure logs redact Windows/RDP passwords before Telegram delivery');

console.log('\nRevision 66 Windows Server RDP fix: all assertions passed.');
