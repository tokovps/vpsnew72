'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const http = require('http');

const root = path.resolve(__dirname, '..');

function requestJson(port, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: pathname, timeout: 2000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(body) }); }
        catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('request timeout')));
  });
}

async function waitForHealth(port, child) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`app exited early with ${child.exitCode}`);
    try { return await requestJson(port, '/health'); } catch (_) {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('health endpoint did not bind within 8 seconds');
}

(async () => {
  assert.ok(fs.existsSync(path.join(root, '.npmrc')));
  assert.ok(fs.existsSync(path.join(root, 'render.yaml')));
  assert.ok(!fs.existsSync(path.join(root, 'Dockerfile')), 'Native Render Web Service package must not contain Dockerfile');
  const renderYaml = fs.readFileSync(path.join(root, 'render.yaml'), 'utf8');
  assert.match(renderYaml, /runtime:\s*node/);
  assert.doesNotMatch(renderYaml, /runtime:\s*docker|dockerfilePath|Dockerfile/i);

  const port = 19000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ['src/app.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      BOT_TOKEN: '',
      ADMIN_ID: '',
      ADMIN_USERNAME: '',
      MONGODB_URI: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });

  try {
    const response = await waitForHealth(port, child);
    assert.strictEqual(response.status, 503);
    assert.strictEqual(response.body.phase, 'fatal');
    assert.match(response.body.error, /Missing required environment variables/);
  } finally {
    child.kill('SIGTERM');
  }

  console.log('Render native Web Service smoke test PASS: Node runtime, early port binding, and visible configuration errors.');
})().catch((error) => {
  console.error(error.stack || error);
  process.exit(1);
});
