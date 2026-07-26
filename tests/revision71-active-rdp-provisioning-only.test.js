'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.join(__dirname, '..');
const modulePath = path.join(root, 'src/handlers/rdpProvisioningAdminHandler.js');
const source = fs.readFileSync(modulePath, 'utf8');

assert(source.includes('ACTIVE_HEARTBEAT_MS = 5 * 60 * 1000'));
assert(source.includes("status: 'rdp_processing'"));
assert(source.includes("rdpState: { $in: ACTIVE_RDP_STATES }"));
assert(source.includes("provisionHeartbeatAt: { $gte:"));
assert(source.includes('Antrean, job gagal/selesai, dan heartbeat yang sudah stale tidak masuk daftar ini'));
assert(source.includes('Proses ini sudah selesai, gagal, atau heartbeat worker sudah tidak aktif.'));

const originalLoad = Module._load;
Module._load = function patched(request, parent, isMain) {
  if (parent && parent.filename === modulePath) {
    if (request === 'telegraf') {
      return { Markup: { button: { callback() {} }, inlineKeyboard: (rows) => rows } };
    }
    if (request === '../models/Order') return {};
    if (request === '../utils/safeEdit') return { answerCb() {}, safeEditText() {} };
    if (request === '../services/warrantyService') return { formatJakartaDate: () => '-' };
  }
  return originalLoad.call(this, request, parent, isMain);
};

delete require.cache[require.resolve(modulePath)];
try {
  const monitor = require(modulePath);
  const now = Date.now();
  const base = {
    category: 'rdp',
    status: 'rdp_processing',
    provisionRequestedAt: new Date(now - 60_000),
    provisionStatus: 'starting',
    rdpState: 'WINDOWS_INSTALLING',
    provisionHeartbeatAt: new Date(now - 10_000),
  };

  assert.strictEqual(monitor.isActiveProvisioning(base, now), true, 'live RDP must be visible');
  assert.strictEqual(monitor.isActiveProvisioning({ ...base, provisionStatus: 'queued', rdpState: 'QUEUED' }, now), false, 'queue must not appear in provisioning');
  assert.strictEqual(monitor.isActiveProvisioning({ ...base, provisionStatus: 'failed', rdpState: 'FAILED' }, now), false, 'failed job must be hidden');
  assert.strictEqual(monitor.isActiveProvisioning({ ...base, provisionStatus: 'success', rdpState: 'COMPLETED' }, now), false, 'completed job must be hidden');
  assert.strictEqual(monitor.isActiveProvisioning({ ...base, provisionHeartbeatAt: new Date(now - monitor.ACTIVE_HEARTBEAT_MS - 1) }, now), false, 'stale job must be hidden');
  assert.strictEqual(monitor.isActiveProvisioning({ ...base, status: 'processing' }, now), false, 'legacy processing leftovers must be hidden');
  assert.strictEqual(monitor.isActiveProvisioning({ ...base, provisionHeartbeatAt: null }, now), false, 'missing heartbeat must be hidden');

  const filter = monitor.provisioningFilter(now);
  assert.strictEqual(filter.category, 'rdp');
  assert.strictEqual(filter.status, 'rdp_processing');
  assert.deepStrictEqual(filter.rdpState.$in, monitor.ACTIVE_RDP_STATES);
  assert.strictEqual(filter.provisionHeartbeatAt.$gte.getTime(), now - monitor.ACTIVE_HEARTBEAT_MS);
  assert(filter.provisionStatus.$nin.includes('queued'));
  assert(filter.provisionStatus.$nin.includes('failed'));
  assert(filter.provisionStatus.$nin.includes('success'));

  const queue = monitor.queueFilter();
  assert.deepStrictEqual(queue.status.$in, ['processing', 'rdp_processing']);
} finally {
  Module._load = originalLoad;
  delete require.cache[require.resolve(modulePath)];
}

console.log('✅ Revision 71 active-only RDP provisioning monitor tests passed');
