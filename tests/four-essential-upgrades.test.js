'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { buildPublicReceipt, maskInvoice } = require('../src/services/publicReceiptService');
const catalog = require('../src/provision/rdp/osCatalog');
const recovery = require('../src/services/provisionRecoveryService');

(function testReceiptMasking() {
  const order = {
    invoice: 'INV-SECRET-123456', userId: '998877', username: 'buyer', name: 'Private Buyer',
    productName: 'RDP BASIC - Spec 1', category: 'rdp', tier: 'basic',
    cpu: 2, ramMb: 4096, diskGb: 60, bwTb: 3,
    description: '4GB RAM\n2 CPU\n60GB SSD\nPassword: DontLeak123!\nIP: 203.0.113.99',
    region: 'Singapore', osType: 'windows', osVersion: 'Windows Server 2022',
    total: 150000, publicIp: '203.0.113.99', credentials: 'Password: DontLeak123!',
    generatedPassword: 'DontLeak123!', createdAt: new Date('2026-07-18T00:00:00Z'),
  };
  const text = buildPublicReceipt(order, 'success');
  assert(text.includes(maskInvoice(order.invoice)));
  assert(text.includes('`@buyer`'), 'public transaction receipt must identify the purchaser by Telegram username');
  for (const secret of ['INV-SECRET-123456', '998877', 'Private Buyer', '203.0.113.99', 'DontLeak123!']) {
    assert(!text.includes(secret), `public receipt leaked ${secret}`);
  }
})();

(function testOsStableDisabled() {
  const labels = ['Windows Server 2022', 'Windows Server 2025'];
  const statuses = {
    [catalog.statusKey('windows', labels[0])]: catalog.STATUS_STABLE,
    [catalog.statusKey('windows', labels[1])]: catalog.STATUS_DISABLED,
  };
  assert.deepStrictEqual(catalog.withStableStatus(labels, statuses, 'windows'), [labels[0]]);
})();

(function testRecoveryResetIsNonDestructive() {
  const patch = recovery.resetPatch({ category: 'rdp' });
  assert.strictEqual(patch.status, 'rdp_processing');
  assert.strictEqual(patch.provisionStatus, 'queued');
  assert.strictEqual(patch.rdpState, '');
  assert.strictEqual(patch.rdpInstanceId, '');
  assert.strictEqual(patch.provisionProviderCleanupContext, null);
})();

(function testCleanupContextContainsNoSecrets() {
  const ctx = recovery.buildCleanupContext({
    instanceId: 'vm-123', region: 'eastus', sshKeyName: 'generated-key',
    privateKey: 'PRIVATE-KEY-MUST-NOT-BE-PERSISTED', password: 'Secret123!',
    raw: { rg: 'rg-safe', vmName: 'vm-safe', token: 'provider-token', password: 'Secret123!' },
  });
  const serialized = JSON.stringify(ctx);
  assert(serialized.includes('rg-safe'));
  assert(serialized.includes('vm-123'));
  assert(!serialized.includes('PRIVATE-KEY-MUST-NOT-BE-PERSISTED'));
  assert(!serialized.includes('Secret123!'));
  assert(!serialized.includes('provider-token'));
})();

(function testWiring() {
  const app = fs.readFileSync(path.join(__dirname, '../src/app.js'), 'utf8');
  const orderHandler = fs.readFileSync(path.join(__dirname, '../src/handlers/orderHandler.js'), 'utf8');
  const vps = fs.readFileSync(path.join(__dirname, '../src/provision/orchestrator.js'), 'utf8');
  const rdp = fs.readFileSync(path.join(__dirname, '../src/provision/rdp/rdpOrchestrator.js'), 'utf8');
  assert(app.includes('recoverInterruptedOrders'));
  assert(app.includes('periodic-recovery'));
  assert(orderHandler.includes('purchasePreflightChecks'));
  assert(orderHandler.includes('provisionRequestedAt'));
  assert(orderHandler.includes('Fail closed for both VPS and RDP'));
  assert(vps.includes('provisionLease.acquire'));
  assert(vps.includes('provisionProviderCleanupContext'));
  assert(rdp.includes('provisionLease.acquire'));
})();

console.log('four-essential-upgrades.test.js: PASS');
