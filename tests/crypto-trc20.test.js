'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cryptoPayment = require('../src/utils/cryptoTron');

assert.strictEqual(
  cryptoPayment.validTronAddress('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'),
  true,
  'official USDT TRC20 contract must pass Base58Check validation',
);
assert.strictEqual(cryptoPayment.validTronAddress('T-not-valid'), false);
assert.strictEqual(cryptoPayment.atomicToText('5003700'), '5.0037');
assert.strictEqual(cryptoPayment.usdToBaseAtomic(5.001).toString(), '5010000');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
const settings = fs.readFileSync(path.join(root, 'src/services/settingService.js'), 'utf8');
const bot = fs.readFileSync(path.join(root, 'src/Bot.js'), 'utf8');
const webhook = fs.readFileSync(path.join(root, 'src/webhooks/index.js'), 'utf8');

assert.ok(app.includes("require('./payments/cryptotrc20').startWatcher(bot)"));
assert.ok(settings.includes("key: 'cryptotrc20'"));
assert.ok(!settings.includes("key: 'binancepay'"));
assert.ok(bot.includes('crypto:(address|amount)'));
assert.ok(!webhook.includes('/webhook/binancepay'));
assert.ok(!webhook.includes('providers: list }'), 'status endpoint must not expose payment secrets');

const processor = fs.readFileSync(path.join(root, 'src/services/paymentProcessor.js'), 'utf8');
assert.ok(processor.includes('provisionOrder(bot, fresh)'));
assert.ok(processor.includes('provisionRdpOrder(bot, freshRdp)'));

console.log('✅ USDT TRC20 automatic payment checks passed');
