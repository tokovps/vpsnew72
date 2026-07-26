'use strict';

const assert = require('assert');
const Module = require('module');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function fresh(rel) {
  const resolved = require.resolve(path.join(ROOT, rel));
  delete require.cache[resolved];
  return require(resolved);
}

async function withNotificationService({ users, pinBehavior, replacePreviousPin = true }, test) {
  const originalLoad = Module._load;
  const updates = [];
  const User = {
    find: () => ({ lean: async () => users.map((user) => ({ ...user })) }),
    updateOne: async (query, update) => {
      updates.push({ query, update });
      return { acknowledged: true };
    },
  };
  const Admin = { find: () => ({ lean: async () => [] }) };

  Module._load = function patched(request, parent, isMain) {
    if (request === '../models/User' && /userNotificationService/.test(parent.filename)) return User;
    if (request === '../models/Admin' && /userNotificationService/.test(parent.filename)) return Admin;
    if (request === '../config' && /userNotificationService/.test(parent.filename)) return { config: { adminId: '999' } };
    if (request === './settingService' && /userNotificationService/.test(parent.filename)) {
      return { getSettings: async () => ({ userNotifyTTL: 0 }) };
    }
    if (request === './i18nService' && /userNotificationService/.test(parent.filename)) {
      return { localizeDirect: async (_id, text, extra) => ({ text, extra }) };
    }
    return originalLoad(request, parent, isMain);
  };

  const sent = [];
  const pinned = [];
  const unpinned = [];
  const events = [];
  let nextMessageId = 100;
  const bot = {
    telegram: {
      sendMessage: async (chatId, text, extra) => {
        nextMessageId += 1;
        sent.push({ chatId: String(chatId), text, extra, messageId: nextMessageId });
        events.push(`send:${chatId}`);
        return { message_id: nextMessageId };
      },
      pinChatMessage: async (chatId, messageId, extra) => {
        if (pinBehavior) await pinBehavior(String(chatId), messageId, extra);
        pinned.push({ chatId: String(chatId), messageId, extra });
        events.push(`pin:${chatId}`);
        return true;
      },
      unpinChatMessage: async (chatId, messageId) => {
        unpinned.push({ chatId: String(chatId), messageId });
        events.push(`unpin:${chatId}`);
        return true;
      },
      deleteMessage: async () => true,
    },
  };

  try {
    const svc = fresh('src/services/userNotificationService.js');
    const result = await svc.notifyAllUsers({
      bot,
      text: 'ANNOUNCEMENT',
      textsByLanguage: { id: 'PENGUMUMAN', en: 'ANNOUNCEMENT' },
      deleteAfterSeconds: 0,
      autoPin: true,
      replacePreviousPin,
    });
    await test({ result, sent, pinned, unpinned, updates, events });
  } finally {
    Module._load = originalLoad;
  }
}

async function testPinsAndSafelyReplacesOnlyBotPin() {
  await withNotificationService({
    users: [
      { telegramId: '101', role: 'user', language: 'id', lastBroadcastPinnedMessageId: 41 },
      { telegramId: '102', role: 'user', language: 'en', lastBroadcastPinnedMessageId: 0 },
    ],
  }, async ({ result, pinned, unpinned, updates, events }) => {
    assert.strictEqual(result.sent, 2);
    assert.strictEqual(result.failed, 0);
    assert.strictEqual(result.pinRequested, 2);
    assert.strictEqual(result.pinned, 2);
    assert.strictEqual(result.pinFailed, 0);
    assert.strictEqual(result.previousPinRemoved, 1);
    assert.strictEqual(result.previousPinRemoveFailed, 0);
    assert.strictEqual(result.byLanguage.id.pinned, 1);
    assert.strictEqual(result.byLanguage.en.pinned, 1);
    assert.deepStrictEqual(unpinned, [{ chatId: '101', messageId: 41 }]);
    assert.strictEqual(pinned.length, 2);
    assert.ok(pinned.every((entry) => entry.extra.disable_notification === true));
    assert.strictEqual(updates.length, 2);
    assert.deepStrictEqual(updates.map((entry) => entry.query.telegramId).sort(), ['101', '102']);
    assert.ok(updates.every((entry) => Number(entry.update.$set.lastBroadcastPinnedMessageId) > 0));
    const lastSend = Math.max(...events.map((event, index) => event.startsWith('send:') ? index : -1));
    const firstPinOperation = events.findIndex((event) => event.startsWith('pin:') || event.startsWith('unpin:'));
    assert.ok(firstPinOperation > lastSend, 'all messages must be delivered before the lower-priority pin phase starts');
  });
}

async function testPinFailureDoesNotFailBroadcast() {
  await withNotificationService({
    users: [
      { telegramId: '201', role: 'user', language: 'id', lastBroadcastPinnedMessageId: 0 },
      { telegramId: '202', role: 'user', language: 'en', lastBroadcastPinnedMessageId: 0 },
    ],
    pinBehavior: async (chatId) => {
      if (chatId === '202') throw new Error('pin denied');
    },
  }, async ({ result, updates }) => {
    assert.strictEqual(result.sent, 2, 'message delivery must remain successful');
    assert.strictEqual(result.failed, 0, 'pin failure must not count as send failure');
    assert.strictEqual(result.pinned, 1);
    assert.strictEqual(result.pinFailed, 1);
    assert.strictEqual(result.byLanguage.id.pinned, 1);
    assert.strictEqual(result.byLanguage.en.pinFailed, 1);
    assert.strictEqual(updates.length, 1, 'only successful pins are persisted');
    assert.strictEqual(updates[0].query.telegramId, '201');
  });
}

async function testKeepPreviousPinMode() {
  await withNotificationService({
    users: [
      { telegramId: '301', role: 'user', language: 'en', lastBroadcastPinnedMessageId: 77 },
    ],
    replacePreviousPin: false,
  }, async ({ result, unpinned }) => {
    assert.strictEqual(result.pinned, 1);
    assert.strictEqual(result.previousPinRemoved, 0);
    assert.strictEqual(unpinned.length, 0, 'old bot pin must be kept when replacement is disabled');
  });
}

(async () => {
  await testPinsAndSafelyReplacesOnlyBotPin();
  await testPinFailureDoesNotFailBroadcast();
  await testKeepPreviousPinMode();
  console.log('✅ Broadcast auto-pin, safe previous-pin replacement, and failure isolation passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
