'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function staticChecks() {
  const bot = read('src/Bot.js');
  const orderHandler = read('src/handlers/orderHandler.js');
  const queue = read('src/queues/provisionQueue.js');
  const provider = read('src/services/providerService.js');
  const catalog = read('src/services/catalogService.js');
  const model = read('src/models/Order.js');
  const processor = read('src/services/paymentProcessor.js');
  const vps = read('src/provision/orchestrator.js');
  const rdp = read('src/provision/rdp/rdpOrchestrator.js');
  const app = read('src/app.js');

  assert(!bot.includes('if (st.allBusy)'), 'busy provider must no longer block Buy VPS/RDP');
  assert(orderHandler.includes('purchasePreflightPool'), 'invoice preflight must include temporarily LOCKED tokens');
  assert(orderHandler.includes('getBuyMenuStock'), 'confirm flow must re-check sellable quota');
  assert(queue.includes('Shared, provider-aware provisioning scheduler'));
  assert(queue.includes('reserveNextReadyApi'));
  assert(queue.includes('restoreQueuedOrders'));
  assert(provider.includes('releaseApiIfOwned'));
  assert(provider.includes('triggerProvisionQueue'));
  assert(catalog.includes('rawQuota - reserved'), 'active invoice/order reservations must prevent overselling');
  assert(model.includes('queuePosition'));
  assert(model.includes('queueWaitEstimateMin'));
  assert(processor.includes('Mencari slot provider'));
  assert(vps.includes('async (reservedApi)'));
  assert(rdp.includes('async (reservedApi)'));
  assert(rdp.includes('strictPreferred: Array.isArray(order.preferredApiIds)'));
  assert(app.includes('restoreQueuedOrders(bot)'));
}

async function behaviorCheck() {
  const queuePath = path.join(root, 'src/queues/provisionQueue.js');
  const originalLoad = Module._load;
  let tokenReady = true;
  let tokenOwner = '';
  const updates = [];

  const providerServiceStub = {
    reserveNextReadyApi: async ({ orderId }) => {
      if (!tokenReady) return null;
      tokenReady = false;
      tokenOwner = String(orderId);
      return { _id: 'api-1', provider: 'digitalocean', status: 'LOCKED' };
    },
    releaseApiIfOwned: async (_apiId, orderId) => {
      if (tokenOwner === String(orderId)) {
        tokenOwner = '';
        tokenReady = true;
        return { _id: 'api-1', status: 'READY' };
      }
      return null;
    },
  };
  const orderStub = {
    findOneAndUpdate: async (...args) => { updates.push(args); return {}; },
    findByIdAndUpdate: async (...args) => { updates.push(args); return {}; },
  };
  const providerApiStub = {
    countDocuments: async () => tokenReady ? 0 : 1,
  };
  const uxStub = {
    notifyQueued: async () => true,
    notifyStarting: async () => true,
  };

  Module._load = function patchedLoad(request, parent, isMain) {
    if (parent && parent.filename === queuePath) {
      if (request === '../services/providerService') return providerServiceStub;
      if (request === '../models/Order') return orderStub;
      if (request === '../models/ProviderApi') return providerApiStub;
      if (request === '../services/provisionQueueUxService') return uxStub;
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  delete require.cache[require.resolve(queuePath)];
  try {
    const { ProviderAwareQueue } = require(queuePath);
    const scheduler = new ProviderAwareQueue({ maxConcurrency: 5, retryMs: 500 });
    let releaseFirst;
    const firstHold = new Promise((resolve) => { releaseFirst = resolve; });
    let firstStarted = false;
    let secondStarted = false;

    const first = scheduler.push(async (api) => {
      firstStarted = true;
      assert.strictEqual(String(api._id), 'api-1');
      await firstHold;
    }, { orderId: 'order-rdp', category: 'rdp' });

    const second = scheduler.push(async (api) => {
      secondStarted = true;
      assert.strictEqual(String(api._id), 'api-1');
    }, { orderId: 'order-vps', category: 'vps' });

    await sleep(80);
    assert.strictEqual(firstStarted, true, 'first paid order must start on the only READY token');
    assert.strictEqual(secondStarted, false, 'VPS must wait instead of failing while RDP owns the token');
    assert.strictEqual(scheduler.stats().running, 1);
    assert.strictEqual(scheduler.stats().pending, 1);

    releaseFirst();
    await first;
    await sleep(80);
    assert.strictEqual(secondStarted, true, 'next paid order must auto-start immediately after token release');
    await second;
    assert.strictEqual(scheduler.stats().pending, 0);
    assert(updates.length > 0, 'queue state/position must be persisted');
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve(queuePath)];
  }
}

(async () => {
  await staticChecks();
  await behaviorCheck();
  console.log('✅ Revision 65 paid provider-aware queue tests passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
