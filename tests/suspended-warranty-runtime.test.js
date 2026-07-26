const assert = require('assert');
const Module = require('module');
const path = require('path');

const handlerPath = path.join(__dirname, '..', 'src', 'handlers', 'vpsManagementHandler.js');
const warrantyService = require('../src/services/warrantyService');

const now = new Date();
const recent = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);
const expired = new Date(now.getTime() - 45 * 24 * 60 * 60 * 1000);
const ids = ['64b000000000000000000001', '64b000000000000000000002', '64b000000000000000000003', '64b000000000000000000004'];
const orderIds = ['64c000000000000000000001', '64c000000000000000000002', '64c000000000000000000003', '64c000000000000000000004'];
const apiId = '64d000000000000000000001';

const instances = ids.map((id, index) => ({
  _id: id,
  orderId: orderIds[index],
  userId: String(1000 + index),
  provider: 'digitalocean',
  apiId,
  status: 'suspended',
  instanceId: `instance-${index + 1}`,
  publicIp: `203.0.113.${index + 1}`,
  region: 'sgp1',
  osLabel: 'Ubuntu 22.04',
  size: 's-2vcpu-2gb',
  lifecycle: 'vps',
  providerError: 'provider suspended',
  managementHiddenAt: now,
  createdAt: index === 3 ? expired : recent,
}));

const orders = [
  { _id: orderIds[0], invoice: 'INV-1X-HABIS', userId: '1000', username: 'habis', name: 'Habis', category: 'vps', tier: 'low', slot: 1, productName: 'VPS LOW', warranty: '30 Hari', replace: '1x Replace', replaceLimit: 1, replaceUsed: 1, paidAt: recent, createdAt: recent },
  { _id: orderIds[1], invoice: 'INV-2X-SISA1', userId: '1001', username: 'sisa_satu', name: 'Sisa', category: 'vps', tier: 'medium', slot: 1, productName: 'VPS MEDIUM', warranty: '30 Hari', replace: '2x Replace', replaceLimit: 2, replaceUsed: 1, paidAt: recent, createdAt: recent },
  { _id: orderIds[2], invoice: 'INV-UNLIMITED', userId: '1002', username: 'unlimited_user', name: 'Unlimited', category: 'vps', tier: 'medium', slot: 2, productName: 'VPS UNLIMITED', warranty: '30 Hari', replace: 'Unlimited Replace', replaceLimit: -1, replaceUsed: 5, paidAt: recent, createdAt: recent },
  { _id: orderIds[3], invoice: 'INV-EXPIRED', userId: '1003', username: 'expired_user', name: 'Expired', category: 'vps', tier: 'medium', slot: 3, productName: 'VPS EXPIRED', warranty: '30 Hari', replace: '2x Replace', replaceLimit: 2, replaceUsed: 0, paidAt: expired, createdAt: expired },
];
const users = orders.map((order) => ({ telegramId: order.userId, username: order.username, name: order.name }));
const apis = [{ _id: apiId, label: 'DO Account', status: 'SUSPENDED', lastError: 'account suspended' }];

function leanResult(value) { return { lean: async () => value }; }
function sortedLeanResult(value) { return { sort() { return this; }, lean: async () => value }; }

let lastRender = null;
const answers = [];
const safeEdit = {
  respondInSession: async () => {},
  answerCb: async (_ctx, text) => { if (text) answers.push(text); },
  safeEditText: async (_ctx, text, extra) => { lastRender = { text, extra }; return lastRender; },
};
const Markup = {
  button: {
    callback: (text, callback_data) => ({ text, callback_data }),
    url: (text, url) => ({ text, url }),
  },
  inlineKeyboard: (inline_keyboard) => ({ reply_markup: { inline_keyboard } }),
};
const claimService = {
  replaceLimitOf: (order) => Number(order.replaceLimit) || 0,
  replaceUsedOf: (order) => Number(order.replaceUsed) || 0,
  isUnlimitedLimit: (limit) => Number(limit) === -1,
};
const mocks = {
  telegraf: { Markup },
  '../utils/safeEdit': safeEdit,
  '../models/VpsInstance': { find: () => sortedLeanResult(instances), countDocuments: async () => 0 },
  '../models/Order': { find: () => leanResult(orders), countDocuments: async () => 0 },
  '../models/User': { find: () => leanResult(users) },
  '../models/ProviderApi': { find: () => leanResult(apis) },
  '../providers/actions': { forProvider: () => null },
  './sessionStore': { clearSession() {}, getSession() { return null; }, openInputSession() {} },
  '../services/settingService': { getSettings: async () => ({ tierWarrantyLow: '30 Hari', tierWarrantyMedium: '30 Hari' }), replaceOf: (_s, _c, tier) => tier === 'low' ? '1x Replace' : '2x Replace', updateSetting: async () => {} },
  '../services/providerFailureClassifier': { isPermanentProviderFailure: () => false, classifyProviderFailure: () => ({ permanent: false, message: '' }) },
  '../services/providerIncidentService': { suspendProviderAccess: async () => ({}) },
  '../services/warrantyService': warrantyService,
  '../services/warrantyClaimService': claimService,
};

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
  return originalLoad.call(this, request, parent, isMain);
};

delete require.cache[handlerPath];
const handler = require(handlerPath);

(async () => {
  const ctx = { from: { id: 999, username: 'admin' } };
  await handler.renderSuspendedHome(ctx);
  const homeButtons = lastRender.extra.reply_markup.inline_keyboard.flat();
  assert.deepStrictEqual(homeButtons.map((button) => button.text), ['🛡 Garansi Aktif (2)', '⬅️ Back']);

  await handler.renderSuspendedList(ctx, 'active', 1);
  assert(lastRender.text.includes('@sisa\\_satu'));
  assert(lastRender.text.includes('1x Replace tersisa'));
  assert(lastRender.text.includes('@unlimited\\_user'));
  assert(lastRender.text.includes('Unlimited Replace'));
  assert(!lastRender.text.includes('INV-1X-HABIS'));
  assert(!lastRender.text.includes('INV-EXPIRED'));

  await handler.renderSuspendedDetail(ctx, ids[1], 'active', 1);
  assert(lastRender.text.includes('Sisa Replace'));
  assert(lastRender.text.includes('1x Replace tersisa'));
  const detailButtons = lastRender.extra.reply_markup.inline_keyboard.flat();
  assert(detailButtons.some((button) => button.text === '🛡 Buka Menu Claim Admin' && button.callback_data === 'a:claim:list:1'));
  assert(!detailButtons.some((button) => /Mulai Proses|Tandai Garansi/.test(button.text)));

  await handler.updateSuspendedWarrantyStatus(ctx, 'completed', ids[1], 'active', 1);
  assert(answers.some((text) => text.includes('Claim Admin')));
  assert.strictEqual(orders[1].replaceUsed, 1, 'legacy callback must not consume or mutate quota');

  console.log('✅ Suspended warranty quota runtime rendering: PASS');
})().finally(() => {
  Module._load = originalLoad;
  delete require.cache[handlerPath];
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
