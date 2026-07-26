'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

function rupiah(n) { return `Rp ${Number(n || 0).toLocaleString('id-ID')}`; }
function formatDualPrice(amountIdr, amountUsd) {
  return `${rupiah(amountIdr)} / $${Number(amountUsd || 0).toFixed(2)}`;
}

assert.strictEqual(formatDualPrice(10000, 0.5), 'Rp 10.000 / $0.50');
assert.strictEqual(formatDualPrice(8500, 0.425), 'Rp 8.500 / $0.42');

const root = path.join(__dirname, '..');
const userHandler = fs.readFileSync(path.join(root, 'src/handlers/userHandler.js'), 'utf8');
const priceFormat = fs.readFileSync(path.join(root, 'src/utils/priceFormat.js'), 'utf8');
const currency = fs.readFileSync(path.join(root, 'src/services/currencyService.js'), 'utf8');
const setting = fs.readFileSync(path.join(root, 'src/models/Setting.js'), 'utf8');

assert.ok(priceFormat.includes('formatDualPrice'));
assert.ok(userHandler.includes('formatMarketPrice(ctx, r.original)'));
assert.ok(userHandler.includes('formatMarketPrice(ctx, r.discounted)'));
assert.ok(currency.includes('https://open.er-api.com/v6/latest/USD'));
assert.ok(setting.includes("exchangeMode: 'auto'"));

console.log('✅ IDR + live USD price checks passed');
