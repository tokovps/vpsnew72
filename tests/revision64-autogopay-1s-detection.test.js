'use strict';

const assert = require('assert');
const path = require('path');
const Module = require('module');

const root = path.join(__dirname, '..');

async function main() {
  const originalLoad = Module._load;
  const originalSetTimeout = global.setTimeout;
  const originalClearTimeout = global.clearTimeout;
  const previousPoll = process.env.AUTOGOPAY_POLL_MS;
  const previousSweep = process.env.AUTOGOPAY_SWEEP_MS;

  const timers = [];
  const order = {
    _id: '64-fast-order',
    status: 'waiting_payment',
    paymentGateway: 'autogopay',
    paymentGatewayRef: 'AGP-FAST-64',
  };

  const Order = {
    findById: async () => order,
    findByIdAndUpdate: async () => order,
    findOneAndUpdate: async () => order,
    find: () => ({
      sort() { return this; },
      limit: async () => [order],
    }),
  };
  const autogopay = {
    getStatus: async () => ({
      ok: true,
      transaction: { id: order.paymentGatewayRef, status: 'pending', amount: '', externalId: '' },
    }),
    parseTransaction: () => ({ id: order.paymentGatewayRef, status: 'pending', amount: '', externalId: '' }),
    isPaidStatus: () => false,
  };

  process.env.AUTOGOPAY_POLL_MS = '100'; // must be clamped to the safe 1-second floor
  process.env.AUTOGOPAY_SWEEP_MS = '100';

  global.setTimeout = (fn, delay) => {
    const timer = { fn, delay, unref() {} };
    timers.push(timer);
    return timer;
  };
  global.clearTimeout = () => {};

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === '../models/Order') return Order;
    if (request === '../payments/autogopay') return autogopay;
    if (request === './paymentProcessor') {
      return { processPaidOrder: async () => ({ ok: true, status: 'processed' }) };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    const watcherPath = path.join(root, 'src/services/autogopayPaymentWatcher.js');
    delete require.cache[require.resolve(watcherPath)];
    const watcher = require(watcherPath);

    assert.strictEqual(watcher.FAST_POLL_INTERVAL_MS, 1000);
    assert.strictEqual(watcher.INITIAL_CHECK_DELAY_MS, 1000);
    assert.strictEqual(watcher.SWEEP_INTERVAL_MS, 5000,
      'invalid sweep values must fall back to the safe recovery interval');
    assert.strictEqual(watcher._nextDelayFor({ ok: true, status: 'pending' }), 1000);
    assert.strictEqual(watcher._nextDelayFor({ ok: false, status: 'check_error' }), 2000);
    assert.strictEqual(watcher._nextDelayFor({ ok: false, status: 'check_error', httpStatus: 429 }), 3000);

    watcher.scheduleOrderCheck(order._id);
    assert.strictEqual(timers.length, 1);
    assert.strictEqual(timers[0].delay, 1000, 'first QRIS status check must start after one second');

    await timers[0].fn();
    assert.strictEqual(timers.length, 2,
      'a pending invoice must schedule the next automatic status check');
    assert.strictEqual(timers[1].delay, 1000,
      'normal pending invoices must continue at the one-second cadence');

    const query = watcher.pendingQuery(new Date('2026-07-23T12:00:00Z'));
    assert.strictEqual(query.status, 'waiting_payment');
    assert.strictEqual(query.paymentGateway, 'autogopay');

    watcher.stop();
  } finally {
    Module._load = originalLoad;
    global.setTimeout = originalSetTimeout;
    global.clearTimeout = originalClearTimeout;
    if (previousPoll === undefined) delete process.env.AUTOGOPAY_POLL_MS;
    else process.env.AUTOGOPAY_POLL_MS = previousPoll;
    if (previousSweep === undefined) delete process.env.AUTOGOPAY_SWEEP_MS;
    else process.env.AUTOGOPAY_SWEEP_MS = previousSweep;
  }

  console.log('✅ Revision 64 AutoGoPay one-second detection tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
