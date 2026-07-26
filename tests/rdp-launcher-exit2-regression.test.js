const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const cfg = require('../src/provision/rdp/rdpConfig');

function argValue(args, flag) {
  const i = args.indexOf(flag);
  assert.ok(i >= 0, `missing ${flag}`);
  assert.ok(i + 1 < args.length, `missing value after ${flag}`);
  return args[i + 1];
}

(function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rdp-launcher-regression-'));
  const fakeBin = path.join(tmp, 'bin');
  fs.mkdirSync(fakeBin);
  const capture = path.join(tmp, 'args.bin');
  const stub = path.join(tmp, 'reinstall-stub.sh');
  const launcherPath = path.join(tmp, 'launcher.sh');

  const password = 'jY5KT=#j9^G*HxmV6T'; // exact shell-hostile shape seen in production
  const isoUrl = 'https://archive.org/download/Win10_22H2_English_x64v1/Win10_22H2_English_x64v1.iso';
  const scriptUrl = 'https://rdp-bot.example.com/reinstall-mirror/session/' + 'e'.repeat(64) + '/reinstall.sh';
  const args = {
    sub: 'windows', imageName: 'Windows 10 Pro', password,
    rdpPort: 3389, username: 'administrator', isoUrl, scriptUrl,
  };

  const outer = cfg.buildReinstallCommand(args);
  const launcher = cfg.buildReinstallLauncherScript(args);
  assert.ok(!outer.includes(password), 'outer SSH command leaked password');
  assert.ok(!launcher.includes(password), 'launcher source leaked raw password');
  assert.ok(!launcher.includes('& ;'), 'historical invalid & ; sequence returned');

  // Parse both shell layers exactly as production does.
  execFileSync('/bin/sh', ['-n', '-c', outer], { stdio: 'pipe' });
  fs.writeFileSync(launcherPath, launcher, { mode: 0o700 });
  execFileSync('/bin/bash', ['-n', launcherPath], { stdio: 'pipe' });

  // Fake curl copies a local upstream stub to the requested -o path.
  fs.writeFileSync(path.join(fakeBin, 'curl'), `#!/bin/sh\nout=''\nwhile [ $# -gt 0 ]; do\n  if [ "$1" = '-o' ]; then out="$2"; shift 2; continue; fi\n  shift\ndone\ncp "$RDP_TEST_STUB" "$out"\n`, { mode: 0o755 });

  let stubText = `#!/usr/bin/env bash\nprintf '%s\\0' "$@" > "$RDP_CAPTURE"\nexit 0\n`;
  stubText += '#'.repeat(60000);
  fs.writeFileSync(stub, stubText, { mode: 0o700 });

  const output = execFileSync('/bin/bash', [launcherPath], {
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH}`,
      RDP_TEST_STUB: stub,
      RDP_CAPTURE: capture,
      RDP_LAUNCHER_TEST_MODE: '1',
    },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.ok(output.includes('[rdp] script exit=0'));
  assert.ok(output.includes('test mode — reboot skipped'));

  const captured = fs.readFileSync(capture).toString('utf8').split('\0').filter(Boolean);
  assert.strictEqual(captured[0], 'windows');
  assert.strictEqual(argValue(captured, '--image-name'), 'Windows 10 Pro');
  assert.strictEqual(argValue(captured, '--iso'), isoUrl);
  assert.strictEqual(argValue(captured, '--lang'), 'en-us');
  assert.strictEqual(argValue(captured, '--username'), 'administrator');
  assert.strictEqual(argValue(captured, '--rdp-port'), '3389');
  assert.strictEqual(argValue(captured, '--password'), password);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('✅ Production exit=2 regression: POSIX outer shell + Bash launcher + exact special-character password PASS');
})();
