'use strict';
const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const User = require(path.join(ROOT, 'src/models/User'));
const Admin = require(path.join(ROOT, 'src/models/Admin'));
const { config } = require(path.join(ROOT, 'src/config'));
const settingService = require(path.join(ROOT, 'src/services/settingService'));

async function main() {
  const originalUserFind = User.find;
  const originalAdminFind = Admin.find;
  const originalAdminId = config.adminId;
  const originalGetSettings = settingService.getSettings;
  config.adminId = '999';
  settingService.getSettings = async () => ({ userNotifyTTL: 3 });
  User.find = () => ({ lean: async () => [
    { telegramId: '101', role: 'user' },
    { telegramId: '102', role: 'user' },
    { telegramId: '999', role: 'user' },
  ] });
  Admin.find = () => ({ lean: async () => [] });
  delete require.cache[require.resolve(path.join(ROOT, 'src/services/userNotificationService'))];
  const svc = require(path.join(ROOT, 'src/services/userNotificationService'));

  const sent = [];
  const deleted = [];
  const bot = { telegram: {
    sendMessage: async (chatId, text) => {
      sent.push({ chatId: String(chatId), text });
      return { message_id: sent.length + 100 };
    },
    deleteMessage: async (chatId, messageId) => {
      deleted.push({ chatId: String(chatId), messageId });
    },
  } };

  const realSetTimeout = global.setTimeout;
  const timeoutDelays = [];
  global.setTimeout = (fn, delay) => {
    timeoutDelays.push(Number(delay));
    Promise.resolve().then(fn);
    return { unref() {} };
  };

  try {
    const result = await svc.notifyAllUsers({ bot, text: 'broadcast' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(result.sent, 2);
    assert.strictEqual(result.deleteScheduled, 2);
    assert.strictEqual(result.deleteAfterSeconds, 3, 'default general user-notification auto-delete must be 3 seconds');
    assert.strictEqual(svc.DEFAULT_DELETE_AFTER_SECONDS, 3);
    assert.ok(timeoutDelays.filter((delay) => delay === 3000).length >= 2, 'every broadcast copy must schedule deletion after 3000 ms');
    assert.strictEqual(sent.length, 2);
    assert.ok(!sent.some((item) => item.chatId === '999'), 'primary admin must not receive all-user broadcast');
    assert.strictEqual(deleted.length, 2, 'every broadcast copy must be auto-deleted');

    deleted.length = 0;
    const privateResult = await svc.notifyUser({ bot, telegramId: '101', text: 'credentials' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(privateResult.deleteScheduled, false);
    assert.strictEqual(deleted.length, 0, 'private/credential-style delivery must remain persistent');
  } finally {
    global.setTimeout = realSetTimeout;
    User.find = originalUserFind;
    Admin.find = originalAdminFind;
    config.adminId = originalAdminId;
    settingService.getSettings = originalGetSettings;
  }

  const adminHandler = require('fs').readFileSync(path.join(ROOT, 'src/handlers/adminHandler.js'), 'utf8');
  assert.ok(/sendReceipt[\s\S]*notifyAllUsers\(/.test(adminHandler), 'payment/order receipts must broadcast to non-admin users');
  console.log('✅ general all-user notifications exclude admins and follow TTL; private messages remain persistent');
}

main().catch((err) => { console.error(err); process.exit(1); });
