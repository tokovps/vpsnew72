'use strict';

const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function fresh(rel) {
  const resolved = require.resolve(path.join(ROOT, rel));
  delete require.cache[resolved];
  return require(resolved);
}

function testSimpleAdminUiAndForcedPolicy() {
  const keyboard = read('src/keyboards/admin.js');
  const handler = read('src/handlers/adminHandler.js');
  const bot = read('src/Bot.js');
  const model = read('src/models/Broadcast.js');

  assert.ok(keyboard.includes('✅ Kirim & Sematkan'));
  assert.ok(!keyboard.includes('a:broadcast:pin-toggle'));
  assert.ok(!keyboard.includes('a:broadcast:replace-pin'));
  assert.ok(!bot.includes('a:broadcast:pin-toggle'));
  assert.ok(!bot.includes('a:broadcast:replace-pin'));
  assert.ok(handler.includes('Semat Otomatis: AKTIF'));
  assert.ok(handler.includes('Sematan Lama: TETAP DISIMPAN'));
  assert.ok(handler.includes('autoPin: true'));
  assert.ok(handler.includes('replacePreviousPin: false'));
  assert.ok(model.includes('autoPin: { type: Boolean, default: true }'));
  assert.ok(model.includes('replacePreviousPin: { type: Boolean, default: false }'));
}

async function testBroadcastDefaultsAutoPinWithoutRemovingOldPins() {
  const originalLoad = Module._load;
  const saved = [];
  let notificationPayload;

  Module._load = function patched(request, parent, isMain) {
    if (request === '../models/Broadcast' && /broadcastService/.test(parent.filename)) {
      return { create: async (doc) => { saved.push(doc); return doc; } };
    }
    if (request === '../config' && /broadcastService/.test(parent.filename)) {
      return { config: { adminId: '999' } };
    }
    if (request === './broadcastTranslationService' && /broadcastService/.test(parent.filename)) {
      return { translateIndonesianToEnglish: async () => ({ ok: true, text: 'English', provider: 'mock' }) };
    }
    if (request === './userNotificationService' && /broadcastService/.test(parent.filename)) {
      return {
        notifyAllUsers: async (payload) => {
          notificationPayload = payload;
          return {
            sent: 1,
            failed: 0,
            deleteScheduled: 0,
            pinned: 1,
            pinFailed: 0,
            previousPinRemoved: 0,
            previousPinRemoveFailed: 0,
            byLanguage: {
              id: { sent: 1, failed: 0, pinned: 1, pinFailed: 0 },
              en: { sent: 0, failed: 0, pinned: 0, pinFailed: 0 },
            },
          };
        },
      };
    }
    return originalLoad(request, parent, isMain);
  };

  try {
    const { sendBroadcast } = fresh('src/services/broadcastService.js');
    const result = await sendBroadcast({
      bot: {},
      message: 'Promo otomatis disematkan',
      messageEn: 'Automatically pinned promo',
      adminId: '777',
    });

    assert.strictEqual(notificationPayload.autoPin, true);
    assert.strictEqual(notificationPayload.replacePreviousPin, false);
    assert.strictEqual(notificationPayload.deleteAfterSeconds, 0);
    assert.strictEqual(result.autoPin, true);
    assert.strictEqual(result.replacePreviousPin, false);
    assert.strictEqual(saved[0].autoPin, true);
    assert.strictEqual(saved[0].replacePreviousPin, false);
  } finally {
    Module._load = originalLoad;
  }
}

(async () => {
  testSimpleAdminUiAndForcedPolicy();
  await testBroadcastDefaultsAutoPinWithoutRemovingOldPins();
  console.log('✅ Revision 61: broadcasts auto-pin and keep previous pinned broadcasts');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
