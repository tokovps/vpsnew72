// FINAL SPEED/INTEGRITY TESTS — bounded ISO probe, no duplicate full download.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { NodeSSH } = require('node-ssh');

function withScriptedSSH(overrides, fn) {
  const orig = {
    connect: NodeSSH.prototype.connect,
    execCommand: NodeSSH.prototype.execCommand,
    dispose: NodeSSH.prototype.dispose,
  };
  const calls = [];
  NodeSSH.prototype.connect = async function () { return this; };
  NodeSSH.prototype.dispose = function () {};
  NodeSSH.prototype.execCommand = async function (cmd) {
    calls.push(cmd);
    for (const o of overrides) if (o.match.test(cmd)) return o.result(cmd);
    if (/1\.1\.1\.1\/cdn-cgi\/trace/.test(cmd)) return { stdout: '200', stderr: '', code: 0 };
    if (/getent hosts|nslookup/.test(cmd)) return { stdout: '1.2.3.4 example.test\n', stderr: '', code: 0 };
    if (/\/tmp\/reinstall\.sh/.test(cmd) && /__SIZE__/.test(cmd)) {
      return { stdout: '#!/usr/bin/env bash fake\n__SIZE__=60000', stderr: '', code: 0 };
    }
    if (/rdp-trans\.sh/.test(cmd) && /__NET__/.test(cmd)) {
      return { stdout: '__NET__=100 __FINAL__=120 __GPO__=130', stderr: '', code: 0 };
    }
    if (/windows-rdp-finalize\.ps1/.test(cmd) && /__SIZE__/.test(cmd)) {
      return { stdout: '__SIZE__=9000', stderr: '', code: 0 };
    }
    if (/windows-rdp-finalize\.bat/.test(cmd) && /__MAXLINE__/.test(cmd)) {
      return { stdout: '__MAXLINE__=280', stderr: '', code: 0 };
    }
    if (/__EXIT__=\$code/.test(cmd)) {
      return { stdout: '__EXIT__=0\nHTTP/1.1 206 Partial Content\ncontent-length: 4294967296\ncontent-type: application/octet-stream', stderr: '', code: 0 };
    }
    if (/rdp-iso-probe\.bin/.test(cmd)) {
      return { stdout: '__SIZE__=1048576\n__SIG__=CD001', stderr: '', code: 0 };
    }
    if (/df -BM/.test(cmd)) return { stdout: '4096', stderr: '', code: 0 };
    return { stdout: '', stderr: '', code: 0 };
  };
  return Promise.resolve().then(() => fn(calls)).finally(() => {
    NodeSSH.prototype.connect = orig.connect;
    NodeSSH.prototype.execCommand = orig.execCommand;
    NodeSSH.prototype.dispose = orig.dispose;
  });
}

const target = {
  imageName: 'Windows Server 2022 Standard (Desktop Experience)',
  displayName: 'Windows Server 2022 Standard',
  isoUrl: 'https://example.test/windows.iso',
  filename: 'windows.iso',
  sizeBytes: 4 * 1024 * 1024 * 1024,
  checksum: { type: 'sha256', value: 'a'.repeat(64), source: 'test metadata' },
};

async function testBoundedProbeAndNoFullDownload() {
  const wi = require('../src/provision/rdp/windowsInstaller');
  await withScriptedSSH([], async (calls) => {
    const result = await wi.precheckOnVps('1.2.3.4', { password: 'x' }, target, {});
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.localIsoPath, null);
    assert.match(result.integrityMode, /bounded-signature-probe/);
    const probe = calls.find((c) => /rdp-iso-probe\.bin/.test(c));
    assert.ok(probe, 'bounded ISO signature probe must run');
    assert.ok(probe.includes('-r 0-1048575'), 'probe must request at most first 1 MiB');
    assert.ok(!calls.some((c) => /max-time 2700/.test(c)), 'precheck must not download a full ISO');
    assert.ok(!calls.some((c) => /curl[^\n]*-o ['"]?\/(?:root|tmp)\/[^\s'"]+\.iso(?:['"]|\s)/.test(c)), 'precheck must not cache a multi-GB ISO');
    const checksum = result.results.find((r) => r.name === 'iso_checksum');
    assert.ok(checksum && checksum.skipped === true, 'full hash must be intentionally skipped to avoid duplicate download');
  });
  console.log('✅ R11.1: precheck reads only a bounded 1 MiB signature probe; no duplicate full ISO download');
}

async function testInvalidPayloadRejected() {
  const wi = require('../src/provision/rdp/windowsInstaller');
  const realSetTimeout = global.setTimeout;
  global.setTimeout = (fn, _ms, ...args) => realSetTimeout(fn, 0, ...args);
  try {
    await withScriptedSSH([
      { match: /rdp-iso-probe\.bin/, result: () => ({ stdout: '__SIZE__=4096\n__SIG__=', stderr: 'HTML response', code: 1 }) },
    ], async () => {
      await assert.rejects(
        () => wi.precheckOnVps('1.2.3.4', { password: 'x' }, target, {}),
        (err) => err.code === 'PRECHECK_ISO_SIGNATURE' && /bukan ISO|Probe ISO tidak valid/.test(err.message)
      );
    });
  } finally {
    global.setTimeout = realSetTimeout;
  }
  console.log('✅ R11.2: HTML/truncated/non-ISO payload is rejected before reinstall dispatch');
}


async function testTransPatchContractIgnoresLaterOfflineNetworkReference() {
  const wi = require('../src/provision/rdp/windowsInstaller');
  await withScriptedSSH([], async (calls) => {
    await wi.precheckOnVps('1.2.3.4', { password: 'x' }, target, {});
    const remoteCmd = calls.find((c) => /rdp-trans\.sh/.test(c) && /__MARKER__/.test(c));
    assert.ok(remoteCmd, 'trans.sh contract command must be emitted');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rdp-trans-contract-'));
    const fixture = path.join(dir, 'trans.sh');
    fs.writeFileSync(fixture, [
      '#!/bin/ash',
      'select_windows_image() {',
      '  image_count=4',
      '  all_image_names="Windows Server 2022 Standard Evaluation (Desktop Experience)"',
      '  if [ "$image_count" = 1 ]; then',
      '    image_name=$all_image_names',
      '  else',
      '    while true; do',
      "      if matched_image_name=$(printf '%s\\n' \"$all_image_names\" | grep -Fix \"$image_name\"); then break; fi",
      '      file=/image-name',
      '    done',
      '  fi',
      '}',
      'modify_windows() {',
      '  bats="$bats windows-set-netconf-eth0.bat"',
      '  # PATCH-MARKER:rdp-server-desktop-image-v1',
      '  # PATCH-MARKER:windows-rdp-finalize-v3-after-network',
      '  download $confhome/windows-rdp-finalize.ps1 $os_dir/windows-rdp-finalize.ps1',
      '  download $confhome/windows-rdp-finalize.bat $os_dir/windows-rdp-finalize.bat',
      '  bats="$bats windows-rdp-finalize.bat"',
      '  if $use_gpo; then',
      '    :',
      '  fi',
      '}',
      '',
      '# unrelated offline/WIM path much later in upstream trans.sh',
      'create_win_set_netconf_script /wim/windows-set-netconf-eth9.bat',
      '',
    ].join('\n'));

    const localCmd = remoteCmd.replace(
      /^curl -fsSL --max-time 45 -o \/tmp\/rdp-trans\.sh "[^"]+" && /,
      `cp '${fixture}' /tmp/rdp-trans.sh && `
    );
    assert.notStrictEqual(localCmd, remoteCmd, 'test must replace only the download prefix');
    const output = execFileSync('/bin/sh', ['-c', localCmd], { encoding: 'utf8' });
    const m = /__NET__=(\d+) __MARKER__=(\d+) __FINAL__=(\d+) __BAT__=(\d+) __GPO__=(\d+)/.exec(output);
    assert.ok(m, `contract counters missing: ${output}`);
    const [, net, marker, final, bat, gpo] = m.map(Number);
    assert.ok(net < marker && marker <= final && final <= bat && bat < gpo,
      `unsafe ordering: NET=${net} MARKER=${marker} FINAL=${final} BAT=${bat} GPO=${gpo}`);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  console.log('✅ R11.4: trans.sh contract scopes network ordering before the marker and ignores later WIM references');
}

async function testStagingDiskFloor() {
  const wi = require('../src/provision/rdp/windowsInstaller');
  await withScriptedSSH([
    { match: /df -BM/, result: () => ({ stdout: '1024', stderr: '', code: 0 }) },
  ], async () => {
    await assert.rejects(
      () => wi.precheckOnVps('1.2.3.4', { password: 'x' }, target, {}),
      (err) => err.code === 'PRECHECK_DISK_SPACE' && /butuh ≥ 2048/.test(err.message)
    );
  });
  console.log('✅ R11.3: minimum staging free-space gate remains enforced without caching the ISO');
}

(async () => {
  await testBoundedProbeAndNoFullDownload();
  await testInvalidPayloadRejected();
  await testStagingDiskFloor();
  await testTransPatchContractIgnoresLaterOfflineNetworkReference();
  console.log('\nFINAL speed/integrity tests: 4/4 PASSED');
})().catch((e) => { console.error('❌ TEST FAILED:', e && e.stack || e); process.exit(1); });
