// CONFHOME MIRROR — WINDOWS FINALIZER ORDERING TESTS
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  applyRdpCompatPatch,
  BAT_FILENAME,
  PS1_FILENAME,
  PATCH_MARKER,
} = require('../src/provision/rdp/confhomeMirror/transShPatch');
const { rewriteConfhome } = require('../src/provision/rdp/confhomeMirror/reinstallShPatch');

const FIXTURE_TRANS_SH = `
select_windows_image() {
    image_count=4
    all_image_names="Windows Server 2022 Standard Evaluation
Windows Server 2022 Standard Evaluation (Desktop Experience)"
    if [ "$image_count" = 1 ]; then
        image_name=$all_image_names
    else
        while true; do
            if matched_image_name=$(printf '%s\n' "$all_image_names" | grep -Fix "$image_name"); then
                break
            fi
            file=/image-name
        done
    fi
}

modify_windows() {
    local os_dir=$1
    info "Modify Windows"
    bats=

    if is_allow_ping; then
        download $confhome/windows-allow-ping.bat $os_dir/windows-allow-ping.bat
        bats="$bats windows-allow-ping.bat"
    fi

    download $confhome/windows-resize.bat $os_dir/windows-resize.bat
    bats="$bats windows-resize.bat"

    for ethx in $(get_eths); do
        create_win_set_netconf_script $os_dir/windows-set-netconf-$ethx.bat
        bats="$bats windows-set-netconf-$ethx.bat"
    done

    if [ "$distro" = "windows" ]; then
        bats="$bats windows-set-user-password-never-expires.bat"
    fi

    if $use_gpo; then
        echo gpo
    else
        echo setupcomplete
    fi
}
`;

const result1 = applyRdpCompatPatch(FIXTURE_TRANS_SH);
assert.strictEqual(result1.applied, true, result1.reason);
assert.ok(result1.patched.includes(PATCH_MARKER));
assert.ok(result1.patched.includes(`download $confhome/${PS1_FILENAME} $os_dir/${PS1_FILENAME}`));
assert.ok(result1.patched.includes(`download $confhome/${BAT_FILENAME} $os_dir/${BAT_FILENAME}`));
assert.ok(result1.patched.includes(`bats="$bats ${BAT_FILENAME}"`));

const idxNetwork = result1.patched.lastIndexOf('windows-set-netconf-');
const idxPassword = result1.patched.lastIndexOf('windows-set-user-password-never-expires.bat');
const idxPs1 = result1.patched.indexOf(PS1_FILENAME);
const idxBat = result1.patched.indexOf(BAT_FILENAME);
const idxGpo = result1.patched.indexOf('if $use_gpo; then');
assert.ok(idxNetwork < idxPs1, 'finalizer must be injected after network configuration scripts');
assert.ok(idxPassword < idxPs1, 'finalizer must be injected after other Windows setup scripts');
assert.ok(idxPs1 < idxBat && idxBat < idxGpo, 'PS1/BAT must be appended immediately before SetupComplete/GPO dispatch');
console.log('✅ 1. Finalizer is ordered after network scripts, preventing SetupComplete callback deadlock');

const result2 = applyRdpCompatPatch(result1.patched);
assert.strictEqual(result2.applied, true);
assert.strictEqual(result2.patched, result1.patched, 'patch must be idempotent');
console.log('✅ 2. Patch is idempotent');

const unsafeFixture = `
modify_windows() {
    bats=
    if $use_gpo; then echo gpo; fi
}
`;
const result3 = applyRdpCompatPatch(unsafeFixture);
assert.strictEqual(result3.applied, false);
assert.strictEqual(result3.patched, unsafeFixture);
assert.match(result3.reason, /network configuration|anchor/i);
console.log('✅ 3. Missing safe network anchor fails closed; malformed trans.sh is never served');

const FIXTURE_REINSTALL_SH = `#!/usr/bin/env bash
set -eE
confhome=https://raw.githubusercontent.com/bin456789/reinstall/main
confhome_cn=https://cnb.cool/bin456789/reinstall/-/git/raw/main
SCRIPT_VERSION=4BACD833-A585-23BA-6CBB-9AA4E08E0004
echo "rest of the script is untouched"
`;
const mirrorBase = 'https://bot.example.com/reinstall-mirror/session/' + 'a'.repeat(64);
const r4a = rewriteConfhome(FIXTURE_REINSTALL_SH, mirrorBase);
assert.strictEqual(r4a.applied, true);
assert.ok(r4a.patched.includes(`confhome=${mirrorBase}`));
assert.ok(r4a.patched.includes(`confhome_cn=${mirrorBase}`));
assert.ok(r4a.patched.includes('SCRIPT_VERSION=4BACD833-A585-23BA-6CBB-9AA4E08E0004'));
assert.ok(r4a.patched.includes('echo "rest of the script is untouched"'));
const r4b = rewriteConfhome(r4a.patched, mirrorBase);
assert.strictEqual(r4b.patched, r4a.patched);
console.log('✅ 4. confhome rewrite is scoped and idempotent');

const r4c = rewriteConfhome(FIXTURE_REINSTALL_SH, '');
assert.strictEqual(r4c.applied, false);
assert.strictEqual(r4c.patched, FIXTURE_REINSTALL_SH);
console.log('✅ 5. Invalid mirror URL is rejected');

const compatBat = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'provision', 'rdp', 'confhomeMirror', 'assets', 'windows-fix-rdp-compat.bat'),
  'utf8'
);
for (const valueName of ['AllowEncryptionOracle', 'SecurityLayer', 'fDenyTSConnections']) {
  assert.ok(compatBat.includes('reg query') && compatBat.includes(valueName));
}
console.log('✅ 6. Existing compatibility BAT remains audited/idempotent');

console.log('\nAll confhome-mirror finalizer ordering tests passed.');
