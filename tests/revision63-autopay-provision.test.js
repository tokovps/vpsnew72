'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

async function main() {
  const keyboardSource = read('src/keyboards/user.js');
  const userSource = read('src/handlers/userHandler.js');
  const botSource = read('src/Bot.js');
  const appSource = read('src/app.js');
  const processorSource = read('src/services/paymentProcessor.js');
  const orderSource = read('src/models/Order.js');
  const webhookSource = read('src/webhooks/index.js');

  assert(!keyboardSource.includes("Markup.button.callback('🔄 Cek Status'"),
    'new payment keyboards must not require a manual status button');
  assert(!userSource.includes("rows.push([Markup.button.callback('🔄 Cek Status'"),
    'AutoGoPay invoice screen must not render a manual status button');
  assert(userSource.includes('Pembayaran dipantau otomatis setiap ±1 detik'));
  assert(userSource.includes("scheduleOrderCheck(o._id, 1_000)"));
  assert(keyboardSource.includes('payment:open:${orderId}'));
  assert(botSource.includes('payment:open:([a-f0-9]+)'));
  assert(appSource.includes("require('./services/autogopayPaymentWatcher').start(bot)"));
  assert(processorSource.includes("{ _id: existing._id, status: 'waiting_payment' }"),
    'payment acceptance must use an atomic waiting_payment claim');
  assert(processorSource.includes('{ new: true }'));
  assert(orderSource.includes('paymentLastCheckedAt'));
  assert(orderSource.includes('paymentCheckCount'));
  assert(webhookSource.includes('VPS/RDP diproses otomatis'));

  const originalLoad = Module._load;
  let gatewayStatus = 'paid';
  let processorCalls = 0;
  const updates = [];
  const order = {
    _id: '65fa1234',
    status: 'waiting_payment',
    paymentGateway: 'autogopay',
    paymentGatewayRef: 'AGP-123',
  };

  const orderStub = {
    findById: async () => order,
    findByIdAndUpdate: async (id, update) => { updates.push({ id, update }); return order; },
    findOneAndUpdate: async (filter, update) => { updates.push({ filter, update }); return order; },
    find: () => ({
      sort() { return this; },
      limit: async () => [order],
    }),
  };
  const autogopayStub = {
    getStatus: async () => ({
      ok: true,
      data: { transaction_id: 'AGP-123', status: gatewayStatus },
      transaction: { id: 'AGP-123', status: gatewayStatus, amount: '', externalId: '' },
    }),
    parseTransaction: (data) => ({
      id: data.transaction_id || '', status: data.status || '', amount: data.amount || '', externalId: '',
    }),
    isPaidStatus: (status) => ['paid', 'settlement', 'success', 'completed'].includes(String(status).toLowerCase()),
  };
  const processorStub = {
    processPaidOrder: async (_bot, id, opts) => {
      processorCalls += 1;
      assert.strictEqual(String(id), order._id);
      assert.strictEqual(opts.gateway, 'autogopay');
      return { ok: true, status: 'processed' };
    },
  };

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === '../models/Order') return orderStub;
    if (request === '../payments/autogopay') return autogopayStub;
    if (request === './paymentProcessor') return processorStub;
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    const watcherPath = path.join(root, 'src/services/autogopayPaymentWatcher.js');
    delete require.cache[require.resolve(watcherPath)];
    const watcher = require(watcherPath);

    const paid = await watcher.checkOne(order, { bot: { telegram: {} } });
    assert.strictEqual(paid.status, 'processed');
    assert.strictEqual(processorCalls, 1);
    assert(updates.some((entry) => entry.update.$set.paymentLastStatus === 'paid'));

    gatewayStatus = 'pending';
    const pending = await watcher.checkOne(order, { bot: { telegram: {} } });
    assert.strictEqual(pending.status, 'pending');
    assert.strictEqual(processorCalls, 1, 'pending invoices must not provision');

    gatewayStatus = 'expire';
    const expired = await watcher.checkOne(order, { bot: { telegram: {} } });
    assert.strictEqual(expired.status, 'cancelled');
    assert.strictEqual(processorCalls, 1, 'expired invoices must not provision');
    assert(updates.some((entry) => entry.filter && entry.update.$set.status === 'cancelled'));

    const query = watcher.pendingQuery(new Date('2026-07-23T12:00:00Z'));
    assert.strictEqual(query.status, 'waiting_payment');
    assert.strictEqual(query.paymentGateway, 'autogopay');
    assert(query.$or.length >= 2);

    gatewayStatus = 'settlement';
    const sweep = await watcher.sweep({ bot: { telegram: {} }, limit: 5 });
    assert.strictEqual(sweep.scanned, 1);
    assert.strictEqual(sweep.processed, 1);
    assert.strictEqual(processorCalls, 2);

    watcher.stop();
  } finally {
    Module._load = originalLoad;
  }

  console.log('✅ Revision 63 automatic QRIS provisioning tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
