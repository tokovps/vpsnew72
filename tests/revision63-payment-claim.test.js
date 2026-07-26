'use strict';

const assert = require('assert');
const path = require('path');
const Module = require('module');

const root = path.join(__dirname, '..');

async function main() {
  const originalLoad = Module._load;
  let provisionCalls = 0;
  let atomicClaims = 0;
  let paymentConfirmations = 0;
  const order = {
    _id: '65fa9999',
    status: 'waiting_payment',
    category: 'vps',
    userId: '1001',
    username: 'buyer',
    name: 'Buyer',
    invoice: 'INV-63',
    productName: 'VPS MEDIUM',
    total: 10000,
    paymentGateway: 'autogopay',
    paymentGatewayRef: 'AGP-63',
    progressChatId: 1001,
    progressMessageId: 77,
  };

  const Order = {
    findById: async () => order,
    findOneAndUpdate: async (filter, update, options) => {
      atomicClaims += 1;
      assert.strictEqual(filter.status, 'waiting_payment');
      assert.strictEqual(options.new, true);
      if (order.status !== 'waiting_payment') return null;
      Object.assign(order, update.$set);
      return order;
    },
    findByIdAndUpdate: async (_id, update) => {
      Object.assign(order, update.$set || update);
      return order;
    },
  };

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === '../models/Order') return Order;
    if (request === './auditService') return { log: async () => { throw new Error('audit unavailable'); } };
    if (request === '../utils/locks') return { tryLock: () => true, clearLock: () => {} };
    if (request === '../provision/orchestrator') {
      return { provisionOrder: async () => { provisionCalls += 1; } };
    }
    if (request === '../provision/rdp/rdpOrchestrator') {
      return { provisionRdpOrder: async () => { throw new Error('not expected'); } };
    }
    if (request === './adminNotifyService') return { notifyActivity: () => {} };
    if (request === '../handlers/adminHandler') return { sendReceipt: async () => {} };
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    const processorPath = path.join(root, 'src/services/paymentProcessor.js');
    delete require.cache[require.resolve(processorPath)];
    const { processPaidOrder } = require(processorPath);

    const first = await processPaidOrder({ telegram: { editMessageCaption: async () => { paymentConfirmations += 1; } } }, order._id, {
      gateway: 'autogopay', gatewayRef: 'AGP-63', actor: 'test:webhook',
    });
    assert.strictEqual(first.status, 'processed');
    assert.strictEqual(order.status, 'processing');
    assert.strictEqual(order.provisionStatus, 'queued');
    assert(order.paidAt instanceof Date);
    assert.strictEqual(provisionCalls, 1);
    assert.strictEqual(atomicClaims, 1);
    assert.strictEqual(paymentConfirmations, 1, 'buyer must receive immediate paid confirmation');

    const second = await processPaidOrder({ telegram: { editMessageCaption: async () => { paymentConfirmations += 1; } } }, order._id, {
      gateway: 'autogopay', gatewayRef: 'AGP-63', actor: 'test:watcher',
    });
    assert.strictEqual(second.status, 'already');
    assert.strictEqual(provisionCalls, 1, 'duplicate callback must not provision twice');
    assert.strictEqual(atomicClaims, 1, 'already-claimed order must not attempt another atomic claim');
    assert.strictEqual(paymentConfirmations, 1, 'duplicate callbacks must not send duplicate paid confirmations');
  } finally {
    Module._load = originalLoad;
  }

  console.log('✅ Revision 63 atomic payment claim tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
