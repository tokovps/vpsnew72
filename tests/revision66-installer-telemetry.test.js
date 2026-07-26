'use strict';

const assert = require('assert');
const net = require('net');
const { NodeSSH } = require('node-ssh');
const { probeWindowsInstallerState } = require('../src/provision/rdp/rdpSSH');

(async () => {
  const original = {
    connect: NodeSSH.prototype.connect,
    execCommand: NodeSSH.prototype.execCommand,
    dispose: NodeSSH.prototype.dispose,
  };
  const attemptedUsers = [];
  let server;
  try {
    NodeSSH.prototype.connect = async function connect(opts) {
      attemptedUsers.push(opts.username);
      if (String(opts.username).toLowerCase() === 'root') throw new Error('Authentication failed');
      if (String(opts.username).toLowerCase() !== 'administrator') throw new Error('Authentication failed');
      return this;
    };
    NodeSSH.prototype.execCommand = async function execCommand() {
      return {
        code: 0,
        stderr: '',
        stdout: [
          '__RDP_META_BEGIN__',
          'uptime=321',
          'ID=alpine',
          '__RDP_ERROR_BEGIN__',
          'code=RDP_SERVER_DESKTOP_IMAGE_NOT_FOUND',
          'requested=Windows Server 2022 Standard (Desktop Experience)',
          'year=2022',
          'available=Windows Server 2022 Standard Evaluation',
          'available=Windows Server 2022 Standard Evaluation (Desktop Experience)',
          '__RDP_PROCESS_BEGIN__',
          '123 root 0:01 /bin/ash /trans.sh windows',
          '__RDP_LOG_BEGIN__',
          'Invalid image name: Windows Server 2022 Standard (Desktop Experience)',
          '__RDP_END__',
        ].join('\n'),
      };
    };
    NodeSSH.prototype.dispose = function dispose() {};

    server = net.createServer((socket) => socket.end());
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const probePort = server.address().port;

    const result = await probeWindowsInstallerState(
      '127.0.0.1',
      { username: 'root', password: 'x' },
      { timeoutMs: 500, port: probePort },
    );
    assert.strictEqual(result.reachable, true);
    assert.strictEqual(result.osFamily, 'alpine');
    assert.strictEqual(result.probeUsername.toLowerCase(), 'administrator');
    assert.strictEqual(result.invalidImageName, true);
    assert.strictEqual(result.errorCode, 'RDP_SERVER_DESKTOP_IMAGE_NOT_FOUND');
    assert.strictEqual(result.requestedImage, 'Windows Server 2022 Standard (Desktop Experience)');
    assert.strictEqual(result.active, true);
    assert.deepStrictEqual(result.availableImages, [
      'Windows Server 2022 Standard Evaluation',
      'Windows Server 2022 Standard Evaluation (Desktop Experience)',
    ]);
    assert.ok(attemptedUsers.includes('root') && attemptedUsers.some((u) => String(u).toLowerCase() === 'administrator'));
    console.log('✅ Installer telemetry detects Alpine image-selection failure and retries the installer SSH username');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    NodeSSH.prototype.connect = original.connect;
    NodeSSH.prototype.execCommand = original.execCommand;
    NodeSSH.prototype.dispose = original.dispose;
  }
})().catch((error) => {
  console.error(error.stack || error);
  process.exit(1);
});
