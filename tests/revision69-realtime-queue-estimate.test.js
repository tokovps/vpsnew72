'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function sourceChecks() {
  const bot = read('src/Bot.js');
  const ux = read('src/services/provisionQueueUxService.js');
  const eta = read('src/services/provisionQueueEtaService.js');
  const queue = read('src/queues/provisionQueue.js');
  const model = read('src/models/Order.js');
  const precheck = read('src/services/rdpOsAvailabilityService.js');
  const user = read('src/handlers/userHandler.js');

  assert(bot.includes('/^queue:check:([a-f0-9]+)$/'));
  assert(bot.includes('refreshFromCallback'));
  assert(ux.includes('CHECK / REFRESH ESTIMASI'));
  assert(ux.includes('Progress realtime'));
  assert(ux.includes('ETA proses aktif'));
  assert(ux.includes('Estimasi giliran Anda'));
  assert(ux.includes('force: true'));

  assert(eta.includes('rdpFinishBy'));
  assert(eta.includes('rdpProgressPct'));
  assert(eta.includes('rdpState'));
  assert(eta.includes('activeRdpEta'));
  assert(eta.includes('eligibleLaneIds'));
  assert(queue.includes("require('../services/provisionQueueEtaService')"));
  assert(queue.includes('etaService.calculate'));

  assert(model.includes('queueWaitEstimateAt'));
  assert(model.includes('queueFrontProgressPct'));
  assert(model.includes('queueFrontEtaText'));

  // Busy tokens remain part of purchase/precheck capacity. Precheck is still
  // present, but it no longer turns a LOCKED provisioning token into false
  // stock-out that blocks QRIS.
  assert(precheck.includes('providerService.purchasePreflightPool'));
  assert(precheck.includes('base.providerBusy'));
  assert(precheck.includes("status: String(api.status || '')"));
  assert(user.includes('Provider sedang digunakan'));
  assert(user.includes('QRIS tidak diblokir'));
}

function etaBehaviorCheck() {
  const etaPath = path.join(root, 'src/services/provisionQueueEtaService.js');
  const originalLoad = Module._load;
  Module._load = function patched(request, parent, isMain) {
    if (parent && parent.filename === etaPath) {
      if (request === '../models/Order' || request === '../models/ProviderApi') return {};
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  delete require.cache[require.resolve(etaPath)];
  try {
    const eta = require(etaPath);
    const now = Date.now();
    const live = eta.activeRdpEta({
      osVersion: 'Windows 11 Original',
      rdpEstimateTargetMin: 32,
      rdpProgressPct: 68.25,
      rdpFinishBy: new Date(now + 7.2 * 60000),
    }, now);
    assert.strictEqual(live.minutes, 8);
    assert.strictEqual(live.etaText, '± 8 menit lagi');
    assert.strictEqual(live.pct, 68.25);

    const overdue = eta.activeRdpEta({
      osVersion: 'Windows 11 Original',
      rdpEstimateTargetMin: 32,
      rdpProgressPct: 92,
      rdpFinishBy: new Date(now - 3.4 * 60000),
    }, now);
    assert.strictEqual(overdue.overdue, true);
    assert(overdue.etaText.includes('melewati target 3 menit'));
    assert(overdue.minutes >= 1);
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve(etaPath)];
  }
}

async function busyPrecheckBehaviorCheck() {
  const servicePath = path.join(root, 'src/services/rdpOsAvailabilityService.js');
  const originalLoad = Module._load;
  Module._load = function patched(request, parent, isMain) {
    if (parent && parent.filename === servicePath) {
      if (request === './providerService') return { purchasePreflightPool: async () => [] };
      if (request === '../providers') return { get: () => ({}) };
      if (request === '../provision/rdp/windowsInstaller') return {};
      if (request === '../utils/specMapping') return {};
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  delete require.cache[require.resolve(servicePath)];
  try {
    const service = require(servicePath);
    const events = [];
    const capable = await service.checkProviderCapacity(
      { region: 'sgp1', sizeSlug: 's-2vcpu-4gb' },
      {
        livePool: async () => [{ _id: 'locked-api', status: 'LOCKED' }],
        adapter: {
          checkRdpCapacity: async () => ({ region: 'sgp1', size: 's-2vcpu-4gb', image: 'ubuntu-22-04-x64' }),
        },
        onProgress: (event) => events.push(event),
      },
    );
    assert.strictEqual(capable.length, 1);
    assert.strictEqual(capable[0].status, 'LOCKED');
    const readyEvent = events.find((event) => event.type === 'provider_ready');
    assert(readyEvent && readyEvent.allBusy === true);
    const capacityEvent = events.find((event) => event.type === 'capacity_ready');
    assert(capacityEvent && capacityEvent.allBusy === true);
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve(servicePath)];
  }
}

(async () => {
  sourceChecks();
  etaBehaviorCheck();
  await busyPrecheckBehaviorCheck();
  console.log('✅ Revision 69 realtime queue ETA, refresh button, and nonblocking busy-token precheck tests passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
