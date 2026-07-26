'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.join(__dirname, '..');
const managementPath = path.join(root, 'src/handlers/rdpManagementHandler.js');
const monitorPath = path.join(root, 'src/handlers/rdpProvisioningAdminHandler.js');
const managementSource = fs.readFileSync(managementPath, 'utf8');

// Regression: the dashboard must reuse the same strict live-worker filter as
// the realtime provisioning page. The previous loose rdpState-only branch
// caused failed historical rows to be counted as active provisioning.
assert(managementSource.includes('provisioningFilter: buildActiveRdpProvisioningFilter'));
assert(managementSource.includes('const provisioningFilter = buildActiveRdpProvisioningFilter(now);'));
assert(managementSource.includes('const queueFilter = buildRdpQueueFilter();'));
assert(!managementSource.includes("{ rdpState: { $exists: true, $nin: ['', 'QUEUED', 'COMPLETED', 'FAILED'] } }"));

const originalLoad = Module._load;
Module._load = function patched(request, parent, isMain) {
  if (parent && parent.filename === monitorPath) {
    if (request === 'telegraf') {
      return { Markup: { button: { callback() {} }, inlineKeyboard: (rows) => rows } };
    }
    if (request === '../models/Order') return {};
    if (request === '../utils/safeEdit') return { answerCb() {}, safeEditText() {} };
    if (request === '../services/warrantyService') return { formatJakartaDate: () => '-' };
  }
  return originalLoad.call(this, request, parent, isMain);
};

delete require.cache[require.resolve(monitorPath)];
try {
  const monitor = require(monitorPath);
  const now = Date.now();
  const live = {
    category: 'rdp',
    status: 'rdp_processing',
    provisionRequestedAt: new Date(now - 60_000),
    provisionStatus: 'creating',
    rdpState: 'WINDOWS_INSTALLING',
    provisionHeartbeatAt: new Date(now - 5_000),
  };

  assert.strictEqual(monitor.isActiveProvisioning(live, now), true);
  assert.strictEqual(
    monitor.isActiveProvisioning({ ...live, provisionStatus: 'failed' }, now),
    false,
    'old failed provisionStatus must never be counted even when rdpState is still installing',
  );
  assert.strictEqual(
    monitor.isActiveProvisioning({ ...live, rdpState: 'FAILED' }, now),
    false,
    'terminal FAILED state must never be counted',
  );
  assert.strictEqual(
    monitor.isActiveProvisioning({ ...live, status: 'failed' }, now),
    false,
    'failed order status must never be counted',
  );
  assert.strictEqual(
    monitor.isActiveProvisioning({
      ...live,
      provisionHeartbeatAt: new Date(now - monitor.ACTIVE_HEARTBEAT_MS - 1),
    }, now),
    false,
    'old/stale worker telemetry must never be counted',
  );

  const filter = monitor.provisioningFilter(now);
  assert.strictEqual(filter.status, 'rdp_processing');
  assert(filter.provisionStatus.$nin.includes('failed'));
  assert(!filter.rdpState.$in.includes('FAILED'));
  assert.strictEqual(filter.provisionHeartbeatAt.$gte.getTime(), now - monitor.ACTIVE_HEARTBEAT_MS);
} finally {
  Module._load = originalLoad;
  delete require.cache[require.resolve(monitorPath)];
}

console.log('✅ Revision 74 phantom RDP provisioning dashboard regression tests passed');
