const assert = require('assert');
const Module = require('module');
const path = require('path');

process.env.BROADCAST_BATCH_SIZE = '20';
process.env.BROADCAST_BATCH_GAP_MS = '0';

const users = Array.from({ length: 520 }, (_, index) => ({
  telegramId: String(10_000 + index),
  role: 'user',
  language: index % 5 === 0 ? 'en' : 'id',
  lastBroadcastPinnedMessageId: 0,
}));

const User = {
  find: () => ({ lean: async () => users.map((user) => ({ ...user })) }),
  updateOne: async () => ({ acknowledged: true }),
};
const Admin = { find: () => ({ lean: async () => [] }) };
const originalLoad = Module._load;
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
  return originalLoad.call(this, request, parent, isMain);
};

(async () => {
  let active = 0;
  let maxActive = 0;
  const captions = new Map();
  const bot = {
    telegram: {
      sendPhoto: async (chatId, _fileId, extra) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        captions.set(String(chatId), extra.caption);
        await new Promise((resolve) => setTimeout(resolve, 2));
        active -= 1;
        return { message_id: Number(chatId) };
      },
      deleteMessage: async () => true,
    },
  };

  try {
    const servicePath = path.join(__dirname, '..', 'src/services/userNotificationService.js');
    delete require.cache[require.resolve(servicePath)];
    const service = require(servicePath);
    const started = Date.now();
    const result = await service.notifyAllUsers({
      bot,
      text: 'EN',
      textsByLanguage: { id: 'SUBTITLE-ID', en: 'SUBTITLE-EN' },
      media: { type: 'photo', fileId: 'photo-id' },
      deleteAfterSeconds: 0,
      autoPin: false,
    });
    const elapsed = Date.now() - started;

    assert.strictEqual(result.sent, 520);
    assert.strictEqual(result.failed, 0);
    assert.strictEqual(result.byLanguage.id.sent, 416);
    assert.strictEqual(result.byLanguage.en.sent, 104);
    assert.strictEqual(result.batchSize, 20);
    assert.ok(maxActive >= 10, `expected parallel batches, max concurrency=${maxActive}`);
    assert.ok(elapsed < 2_000, `500+ mocked users should not be serialized, elapsed=${elapsed}ms`);
    assert.strictEqual(captions.get('10000'), 'SUBTITLE-EN');
    assert.strictEqual(captions.get('10001'), 'SUBTITLE-ID');

    console.log('broadcast-fast-batch.test.js: PASS');
  } finally {
    Module._load = originalLoad;
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
