'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function termsChecks() {
  const bot = read('src/Bot.js');
  const order = read('src/handlers/orderHandler.js');
  const user = read('src/handlers/userHandler.js');
  const terms = read('src/utils/purchaseTerms.js');

  assert(bot.includes("bot.action('menu:vps'"));
  assert(bot.includes("handlePurchaseTermsStart(ctx, 'vps')"));
  assert(bot.includes("handlePurchaseTermsStart(ctx, 'rdp')"));
  assert(bot.includes('/^terms:agree:(vps|rdp)$/'));
  assert(bot.includes("bot.action('terms:decline'"));

  assert(user.includes('SYARAT & KETENTUAN PEMBELIAN'));
  assert(user.includes('✅ Saya Setuju'));
  assert(user.includes('❌ Saya Tidak Setuju'));
  assert(user.includes('Pembeli Wajib Melakukan Backup Data'));
  assert(user.includes('Dilarang untuk Aktivitas Ilegal'));
  assert(user.includes('Garansi dan Penggantian'));
  assert(user.includes('A Telegram media caption is limited to 1024 characters'));

  assert(terms.includes("action: 'purchase_terms_accepted'"));
  assert(terms.includes('PURCHASE_TERMS_TTL_MS = 30 * 60 * 1000'));
  assert(order.includes('acceptedPurchaseTermsSession(normalized)'));
  assert(order.includes('hasAcceptedPurchaseTerms(termsSession, category)'));
  assert(order.indexOf('Silakan setujui syarat dan ketentuan terlebih dahulu')
    < order.indexOf("action: 'buy_flow'"), 'terms gate must run before normal buy-flow session is created');
}

function queueChecks() {
  const capacity = read('src/services/provisionQueueCapacityService.js');
  const capacityModel = read('src/models/ProvisionQueueState.js');
  const orderHandler = read('src/handlers/orderHandler.js');
  const processor = read('src/services/paymentProcessor.js');
  const scheduler = read('src/queues/provisionQueue.js');
  const app = read('src/app.js');
  const orderService = read('src/services/orderService.js');
  const watcher = read('src/services/autogopayPaymentWatcher.js');

  assert(capacity.includes('const MAX_WAITING = 10'));
  assert(capacity.includes('$expr'));
  assert(capacity.includes('$size'));
  assert(capacity.includes("$push: { slots:"));
  assert(capacity.includes("$pull: { slots:"));
  assert(capacity.includes("{ status: 'waiting_payment' }"));
  assert(capacity.includes("provisionStatus: 'queued'"));
  assert(capacity.includes("status: { $in: ['processing', 'rdp_processing'] }"));
  assert(capacityModel.includes("_id: { type: String, default: 'global' }"));

  const createIndex = orderHandler.indexOf('orderService.createOrder');
  const reserveIndex = orderHandler.indexOf("provisionQueueCapacityService').reserve(order)");
  const paymentIndex = orderHandler.indexOf('renderPayment(ctx');
  assert(createIndex >= 0 && reserveIndex > createIndex && paymentIndex > reserveIndex,
    'queue slot must be reserved after order creation and before QR/payment rendering');

  assert(processor.includes('reserve(existing)'));
  assert(processor.includes("provisionStatus: 'queued'"));
  assert(processor.includes('queueEnqueuedAt: requestedAt'));
  assert(processor.includes("queueWaitReason: 'provider_busy_or_selecting'"));

  assert(scheduler.includes("releaseAdmissionSlot(entry.meta.orderId, 'provisioning_started')"));
  assert(scheduler.includes('reserveNextReadyApi'));
  assert(scheduler.includes('osVersion: String(meta.osVersion'));
  assert(app.includes('backfillActiveReservations()'));
  assert(orderService.includes('provisionQueueCapacityService'));
  assert(watcher.includes("release(order._id, 'autogopay_expired')"));
}


async function queueCapacityBehaviorCheck() {
  const capacityPath = path.join(root, 'src/services/provisionQueueCapacityService.js');
  const originalLoad = Module._load;
  const state = { _id: 'global', slots: [] };
  const clone = () => ({ _id: state._id, slots: state.slots.map((slot) => ({ ...slot })) });
  const query = (factory) => ({ lean: async () => factory() });

  const stateModel = {
    db: { readyState: 1 },
    updateOne: async () => ({}),
    findOne: (filter) => query(() => {
      const id = filter && filter['slots.orderId'];
      return state.slots.some((slot) => slot.orderId === id) ? clone() : null;
    }),
    findOneAndUpdate: (filter, update) => query(() => {
      const id = update && update.$push && update.$push.slots && update.$push.slots.orderId;
      if (!id || state.slots.some((slot) => slot.orderId === id) || state.slots.length >= 10) return null;
      state.slots.push({ ...update.$push.slots });
      return clone();
    }),
    findById: () => query(() => clone()),
    findByIdAndUpdate: (_id, update) => query(() => {
      const matcher = update && update.$pull && update.$pull.slots && update.$pull.slots.orderId;
      if (typeof matcher === 'string') {
        state.slots = state.slots.filter((slot) => slot.orderId !== matcher);
      } else if (matcher && Array.isArray(matcher.$in)) {
        const remove = new Set(matcher.$in.map(String));
        state.slots = state.slots.filter((slot) => !remove.has(String(slot.orderId)));
      }
      return clone();
    }),
  };
  const orderModel = {
    findByIdAndUpdate: async () => ({}),
    find: (filter) => ({
      select: () => ({
        lean: async () => {
          const ids = filter && filter._id && Array.isArray(filter._id.$in) ? filter._id.$in : [];
          return ids.map((id) => ({ _id: id }));
        },
      }),
    }),
  };

  Module._load = function patchedLoad(request, parent, isMain) {
    if (parent && parent.filename === capacityPath) {
      if (request === '../models/ProvisionQueueState') return stateModel;
      if (request === '../models/Order') return orderModel;
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  delete require.cache[require.resolve(capacityPath)];
  try {
    const capacity = require(capacityPath);
    for (let i = 1; i <= 10; i += 1) {
      const result = await capacity.reserve({ _id: `order-${i}`, userId: `user-${i}`, invoice: `INV-${i}` });
      assert.strictEqual(result.ok, true);
      assert.strictEqual(result.position, i);
    }
    const full = await capacity.reserve({ _id: 'order-11', userId: 'user-11' });
    assert.strictEqual(full.ok, false);
    assert.strictEqual(full.reason, 'queue_full');

    const duplicate = await capacity.reserve({ _id: 'order-1', userId: 'user-1' });
    assert.strictEqual(duplicate.ok, true);
    assert.strictEqual(duplicate.existing, true);
    assert.strictEqual(state.slots.length, 10);

    const released = await capacity.release('order-5', 'test_started');
    assert.strictEqual(released.used, 9);
    const admitted = await capacity.reserve({ _id: 'order-11', userId: 'user-11' });
    assert.strictEqual(admitted.ok, true);
    assert.strictEqual(state.slots.length, 10);

    const stats = await capacity.stats();
    assert.deepStrictEqual(stats, { used: 10, available: 0, max: 10 });
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve(capacityPath)];
  }
}

function timingProfileChecks() {
  const timing = require(path.join(root, 'src/provision/rdp/rdpTimingProfile.js'));
  const expected = new Map([
    ['Windows Server 2012 R2', 'server-2012-r2'],
    ['Windows 10 Original', 'win10-original'],
    ['Windows 10 Superlite', 'win10-superlite'],
    ['Windows 10 All In One', 'win10-aio'],
    ['Tiny10 (23H2)', 'tiny10-23h2'],
    ['Windows 11 Original', 'win11-original'],
    ['Windows 11 Superlite', 'win11-superlite'],
    ['Windows 11 All In One', 'win11-aio'],
    ['Tiny11', 'tiny11'],
  ]);

  for (const [label, id] of expected) {
    const profile = timing.resolveProfile(label);
    assert.strictEqual(profile.id, id, `${label} must resolve to ${id}`);
    assert(profile.targetMin >= profile.minMin && profile.targetMin <= profile.maxMin,
      `${label} target must stay inside its operational range`);
    assert(timing.expectedStateMs(profile, 'WINDOWS_INSTALLING', profile.targetMin) > 20_000);
  }
  assert.strictEqual(new Set([...expected.values()]).size, 9);

  // Verify the actual renderer target selector uses every OS profile instead
  // of the old one-size-fits-all RDP_TARGET_MINUTES value.
  const progressPath = require.resolve('../src/provision/rdp/rdpProgress');
  const orderModelPath = require.resolve('../src/models/Order');
  const leasePath = require.resolve('../src/services/provisionLeaseService');
  const i18nPath = require.resolve('../src/services/i18nService');
  require.cache[orderModelPath] = { id: orderModelPath, filename: orderModelPath, loaded: true, exports: {} };
  require.cache[leasePath] = { id: leasePath, filename: leasePath, loaded: true, exports: {} };
  require.cache[i18nPath] = { id: i18nPath, filename: i18nPath, loaded: true, exports: {} };
  delete require.cache[progressPath];
  process.env.RDP_TARGET_MINUTES = '99';
  const { targetMinutesForOrder } = require(progressPath);
  for (const [label] of expected) {
    const profile = timing.resolveProfile(label);
    assert.strictEqual(targetMinutesForOrder({ osVersion: label }), profile.targetMin,
      `${label} must use its own adaptive baseline, not the generic target`);
  }
  assert.strictEqual(targetMinutesForOrder({ osVersion: 'Windows Server 2016' }), 99,
    'an unrelated legacy edition must keep the existing generic setting');
  delete process.env.RDP_TARGET_MINUTES;
}

function liveProgressChecks() {
  const progress = read('src/provision/rdp/rdpProgress.js');
  const timing = read('src/provision/rdp/rdpTimingProfile.js');
  const stateMachine = read('src/provision/rdp/rdpStateMachine.js');
  const queue = read('src/queues/provisionQueue.js');
  const rdpOrchestrator = read('src/provision/rdp/rdpOrchestrator.js');
  const model = read('src/models/Order.js');

  assert(progress.includes('async function calibrateTarget()'));
  assert(progress.includes('rdpActualDurationSec'));
  assert(progress.includes('rdpCompletedAt'));
  assert(progress.includes('function livePct()'));
  assert(progress.includes('expectedStateMs'));
  assert(progress.includes('0.985 * (elapsedRatio / (elapsedRatio + 0.30))'));
  assert(progress.includes("displayedPct.toFixed(2)"));
  assert(progress.includes("Number(process.env.RDP_PROGRESS_TICK_MS) || 5000"));
  assert(progress.includes('runtime.spinnerIdx++'));
  assert(progress.includes("'▓'"));
  assert(progress.includes('(Number(next.pct) || floor + 1) - 0.2'));
  assert(progress.includes('median'));
  assert(progress.includes('melewati target'));

  assert(timing.includes("id: 'server-2012-r2'"));
  assert(timing.includes("id: 'tiny10-23h2'"));
  assert(timing.includes("id: 'tiny11'"));
  assert(stateMachine.includes('evidence-backed progress'));
  assert(queue.includes("resolveProfile(osVersion)"));
  assert(rdpOrchestrator.includes('osVersion: order.osVersion ||'));
  assert(model.includes('rdpEstimateProfile'));
  assert(model.includes('rdpEstimateTargetMin'));
  assert(model.includes('rdpActualDurationSec'));
}

(async () => {
  termsChecks();
  queueChecks();
  await queueCapacityBehaviorCheck();
  timingProfileChecks();
  liveProgressChecks();
  console.log('✅ Revision 68 queue, purchase terms, and live OS-aware RDP progress tests passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
