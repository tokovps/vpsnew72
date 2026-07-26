'use strict';

const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function fresh(rel) {
  const resolved = require.resolve(path.join(ROOT, rel));
  delete require.cache[resolved];
  return require(resolved);
}

async function testTranslationProtection() {
  const originalLoad = Module._load;
  let requestText = '';
  Module._load = function patched(request, parent, isMain) {
    if (request === 'axios') {
      return {
        post: async (_url, body) => {
          requestText = body.q;
          return {
            data: {
              data: {
                translations: [{ translatedText: `English: ${body.q}` }],
              },
            },
          };
        },
      };
    }
    if (request === './outputLocalizationService' && /broadcastTranslationService/.test(parent.filename)) {
      return { translateText: (text) => `LOCAL:${text}` };
    }
    return originalLoad(request, parent, isMain);
  };

  const oldKey = process.env.GOOGLE_TRANSLATE_API_KEY;
  process.env.GOOGLE_TRANSLATE_API_KEY = 'test-key';
  try {
    const svc = fresh('src/services/broadcastTranslationService.js');
    const wallet = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
    const source = `Promo hari ini https://example.com INV-ABC123 ${wallet} \`npm start\` Rp 10.000`;
    const result = await svc.translateIndonesianToEnglish(source, { provider: 'google' });
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.provider, 'google');
    assert.ok(!requestText.includes(wallet), 'wallet address must be protected before external translation');
    assert.ok(!requestText.includes('https://example.com'), 'URL must be protected before external translation');
    assert.ok(result.text.includes(wallet), 'wallet address must be restored exactly');
    assert.ok(result.text.includes('https://example.com'), 'URL must be restored exactly');
    assert.ok(result.text.includes('`npm start`'), 'code must be restored exactly');
    assert.ok(result.text.includes('Rp 10.000'), 'price must be restored exactly');

    const fallback = await svc.translateIndonesianToEnglish('Promo baru', { provider: 'local' });
    assert.strictEqual(fallback.ok, true);
    assert.strictEqual(fallback.requiresManualReview, false);
    assert.strictEqual(fallback.provider, 'built-in-fallback');
    assert.ok(/built-in best-effort/i.test(fallback.warning));
    assert.ok(/promotion/i.test(fallback.text), 'built-in fallback should translate common promo wording');
  } finally {
    if (oldKey == null) delete process.env.GOOGLE_TRANSLATE_API_KEY;
    else process.env.GOOGLE_TRANSLATE_API_KEY = oldKey;
    Module._load = originalLoad;
  }
}

async function testLanguageAwareDelivery() {
  const originalLoad = Module._load;
  const User = {
    find: () => ({ lean: async () => [
      { telegramId: '101', role: 'user', language: 'id' },
      { telegramId: '102', role: 'user', language: 'en' },
    ] }),
  };
  const Admin = { find: () => ({ lean: async () => [] }) };
  Module._load = function patched(request, parent, isMain) {
    if (request === '../models/User' && /userNotificationService/.test(parent.filename)) return User;
    if (request === '../models/Admin' && /userNotificationService/.test(parent.filename)) return Admin;
    if (request === '../config' && /userNotificationService/.test(parent.filename)) return { config: { adminId: '999' } };
    if (request === './settingService' && /userNotificationService/.test(parent.filename)) return { getSettings: async () => ({ userNotifyTTL: 3 }) };
    if (request === './i18nService' && /userNotificationService/.test(parent.filename)) {
      return { localizeDirect: async (_id, text, extra) => ({ text, extra }) };
    }
    return originalLoad(request, parent, isMain);
  };

  try {
    const svc = fresh('src/services/userNotificationService.js');
    const messages = [];
    const photos = [];
    const bot = { telegram: {
      sendMessage: async (chatId, text, extra) => {
        messages.push({ chatId: String(chatId), text, extra });
        return { message_id: messages.length };
      },
      sendPhoto: async (chatId, fileId, extra) => {
        photos.push({ chatId: String(chatId), fileId, extra });
        return { message_id: photos.length + 10 };
      },
      deleteMessage: async () => {},
    } };

    const variants = { id: 'PENGUMUMAN ID', en: 'ANNOUNCEMENT EN' };
    const textResult = await svc.notifyAllUsers({
      bot,
      text: variants.en,
      textsByLanguage: variants,
      extra: { parse_mode: 'Markdown' },
      deleteAfterSeconds: 0,
    });
    assert.strictEqual(textResult.sent, 2);
    assert.strictEqual(textResult.byLanguage.id.sent, 1);
    assert.strictEqual(textResult.byLanguage.en.sent, 1);
    assert.strictEqual(messages.find((x) => x.chatId === '101').text, variants.id);
    assert.strictEqual(messages.find((x) => x.chatId === '102').text, variants.en);

    const mediaResult = await svc.notifyAllUsers({
      bot,
      text: variants.en,
      textsByLanguage: variants,
      media: { type: 'photo', fileId: 'photo-file-id' },
      extra: { parse_mode: 'Markdown' },
      deleteAfterSeconds: 0,
    });
    assert.strictEqual(mediaResult.sent, 2);
    assert.strictEqual(photos.find((x) => x.chatId === '101').extra.caption, variants.id);
    assert.strictEqual(photos.find((x) => x.chatId === '102').extra.caption, variants.en);
    assert.ok(photos.every((x) => x.fileId === 'photo-file-id'));
  } finally {
    Module._load = originalLoad;
  }
}

async function testBroadcastPersistenceAndVariants() {
  const originalLoad = Module._load;
  const saved = [];
  let deliveryPayload;
  Module._load = function patched(request, parent, isMain) {
    if (request === '../models/Broadcast' && /broadcastService/.test(parent.filename)) {
      return { create: async (doc) => { saved.push(doc); return doc; } };
    }
    if (request === '../config' && /broadcastService/.test(parent.filename)) return { config: { adminId: '999' } };
    if (request === './broadcastTranslationService' && /broadcastService/.test(parent.filename)) {
      return { translateIndonesianToEnglish: async () => ({ ok: true, text: 'English auto', provider: 'mock', error: '' }) };
    }
    if (request === './userNotificationService' && /broadcastService/.test(parent.filename)) {
      return {
        notifyAllUsers: async (payload) => {
          deliveryPayload = payload;
          return {
            sent: 2,
            failed: 0,
            deleteScheduled: 0,
            pinned: 2,
            pinFailed: 0,
            previousPinRemoved: 1,
            previousPinRemoveFailed: 0,
            byLanguage: { id: { sent: 1, failed: 0, pinned: 1, pinFailed: 0 }, en: { sent: 1, failed: 0, pinned: 1, pinFailed: 0 } },
          };
        },
      };
    }
    return originalLoad(request, parent, isMain);
  };

  try {
    const svc = fresh('src/services/broadcastService.js');
    const result = await svc.sendBroadcast({
      bot: {},
      message: 'Promo Indonesia',
      messageEn: 'English promotion',
      adminId: '777',
      autoTranslate: true,
      translationProvider: 'manual',
      media: { type: 'video', fileId: 'video-id' },
      autoPin: true,
      replacePreviousPin: true,
    });
    assert.strictEqual(result.sent, 2);
    assert.ok(deliveryPayload.textsByLanguage.id.includes('PENGUMUMAN'));
    assert.ok(deliveryPayload.textsByLanguage.en.includes('ANNOUNCEMENT'));
    assert.ok(deliveryPayload.textsByLanguage.id.includes('Promo Indonesia'));
    assert.ok(deliveryPayload.textsByLanguage.en.includes('English promotion'));
    assert.deepStrictEqual(deliveryPayload.media, { type: 'video', fileId: 'video-id' });
    assert.strictEqual(deliveryPayload.deleteAfterSeconds, 0);
    assert.strictEqual(deliveryPayload.autoPin, true);
    assert.strictEqual(deliveryPayload.replacePreviousPin, true);
    assert.strictEqual(saved[0].messageEn, 'English promotion');
    assert.strictEqual(saved[0].translationProvider, 'manual');
    assert.strictEqual(saved[0].sentId, 1);
    assert.strictEqual(saved[0].sentEn, 1);
    assert.strictEqual(saved[0].autoPin, true);
    assert.strictEqual(saved[0].pinned, 2);
    assert.strictEqual(saved[0].previousPinRemoved, 1);
  } finally {
    Module._load = originalLoad;
  }
}


async function testAdminWorkflowStateMachine() {
  const originalLoad = Module._load;
  const sessionStorePath = path.join(ROOT, 'src/handlers/sessionStore.js');
  delete require.cache[require.resolve(sessionStorePath)];
  const sessionStore = require(sessionStorePath);
  const keyboard = () => ({ reply_markup: { inline_keyboard: [] } });
  const keyboardStub = new Proxy({}, {
    get: (_target, key) => key === 'broadcastPreviewMenu' ? keyboard : keyboard,
  });
  const edits = [];
  let queuedPayload;
  Module._load = function patched(request, parent, isMain) {
    if (request === '../keyboards/admin' && /adminHandler/.test(parent.filename)) return keyboardStub;
    if (request === '../utils/safeEdit' && /adminHandler/.test(parent.filename)) {
      return {
        safeEditText: async (_ctx, text) => { edits.push(text); },
        answerCb: async () => {},
        respondInSession: async (_ctx, text) => { edits.push(text); },
        respondSaved: async (_ctx, text) => { edits.push(text); },
      };
    }
    if (request === './sessionStore' && /adminHandler/.test(parent.filename)) return sessionStore;
    if (request === './adminPanelStore' && /adminHandler/.test(parent.filename)) return { getPanel: () => null };
    if (request === '../services/orderService' && /adminHandler/.test(parent.filename)) return {};
    if (request === '../services/userService' && /adminHandler/.test(parent.filename)) return { countUsers: async () => 0 };
    if (request === '../services/settingService' && /adminHandler/.test(parent.filename)) {
      return {
        getSettings: async () => ({}),
        updateSetting: async () => ({}),
        BANNER_SCOPES: {}, CAPTION_SCOPES: {},
        specOf: () => '', vpsOsFamilies: () => [], allPaymentMethods: () => [], paymentMethodByKey: () => null,
      };
    }
    if (request === '../utils/format' && /adminHandler/.test(parent.filename)) {
      return { rupiah: (x) => String(x), statusLabel: (x) => String(x) };
    }
    if (request === '../services/broadcastTranslationService' && /adminHandler/.test(parent.filename)) {
      return { translateIndonesianToEnglish: async () => ({ ok: true, text: 'Automatic English', provider: 'mock', error: '' }) };
    }
    if (request === '../services/broadcastJobService' && /adminHandler/.test(parent.filename)) {
      return {
        enqueueBroadcastJob: ({ payload }) => {
          queuedPayload = payload;
          return { id: 'job-test', status: 'queued', queuePosition: 1 };
        },
      };
    }
    if (request === '../services/adminNotifyService' && /adminHandler/.test(parent.filename)) return { notifyRaw: () => {} };
    return originalLoad(request, parent, isMain);
  };

  const ctx = {
    from: { id: 700 },
    chat: { id: 700 },
    callbackQuery: { message: { chat: { id: 700 }, message_id: 50 } },
    telegram: {
      editMessageText: async (_chat, _msg, _inline, text) => { edits.push(text); },
      sendMessage: async (_chat, text) => { edits.push(text); },
    },
  };

  try {
    const handler = fresh('src/handlers/adminHandler.js');
    await handler.startBroadcast(ctx);
    assert.strictEqual(sessionStore.getSession(700).action, 'admin_broadcast_input');

    await handler.prepareBroadcastDraft(ctx, { message: 'Promo Indonesia' });
    let session = sessionStore.getSession(700);
    assert.strictEqual(session.action, 'admin_broadcast_preview');
    assert.strictEqual(session.englishText, 'Automatic English');
    assert.strictEqual(session.translationReady, true);
    assert.strictEqual(session.autoPin, undefined);
    assert.strictEqual(session.replacePreviousPin, undefined);

    await handler.toggleBroadcastTranslation(ctx);
    session = sessionStore.getSession(700);
    assert.strictEqual(session.autoTranslate, false);
    await handler.toggleBroadcastTranslation(ctx);
    assert.strictEqual(sessionStore.getSession(700).autoTranslate, true);

    await handler.startEditBroadcastEnglish(ctx);
    assert.strictEqual(sessionStore.getSession(700).action, 'admin_broadcast_edit_en');
    const textCtx = {
      ...ctx,
      callbackQuery: null,
      message: { message_id: 51, text: 'Manual English' },
      deleteMessage: async () => {},
    };
    await handler.handleAdminText(textCtx, {});
    session = sessionStore.getSession(700);
    assert.strictEqual(session.action, 'admin_broadcast_preview');
    assert.strictEqual(session.englishText, 'Manual English');
    assert.strictEqual(session.translationProvider, 'manual');

    await handler.sendBroadcastDraft(ctx, {});
    assert.strictEqual(sessionStore.getSession(700), null);
    assert.strictEqual(queuedPayload.message, 'Promo Indonesia');
    assert.strictEqual(queuedPayload.messageEn, 'Manual English');
    assert.strictEqual(queuedPayload.autoTranslate, true);
    assert.strictEqual(queuedPayload.autoPin, true);
    assert.strictEqual(queuedPayload.replacePreviousPin, false);
    assert.ok(edits.some((x) => /PRATINJAU BROADCAST/.test(x)));
    assert.ok(edits.some((x) => /Broadcast masuk antrean pengiriman/.test(x)));
  } finally {
    sessionStore.clearSession(700);
    Module._load = originalLoad;
  }
}

function testAdminWiring() {
  const bot = fs.readFileSync(path.join(ROOT, 'src/Bot.js'), 'utf8');
  const handler = fs.readFileSync(path.join(ROOT, 'src/handlers/adminHandler.js'), 'utf8');
  const mediaHandler = fs.readFileSync(path.join(ROOT, 'src/handlers/adminPhotoHandler.js'), 'utf8');
  assert.ok(bot.includes("a:broadcast:toggle"));
  assert.ok(bot.includes("a:broadcast:retry"));
  assert.ok(bot.includes("a:broadcast:edit-en"));
  assert.ok(!bot.includes("a:broadcast:pin-toggle"));
  assert.ok(!bot.includes("a:broadcast:replace-pin"));
  assert.ok(bot.includes("a:broadcast:send"));
  assert.ok(bot.includes("bot.on('video'"));
  assert.ok(!handler.includes('For safety, sending is blocked'));
  assert.ok(handler.includes('Siap dikirim'));
  assert.ok(handler.includes('(session.englishText || session.sourceText')); 
  assert.ok(handler.includes("translationProvider: 'manual'"));
  assert.ok(!handler.includes('toggleBroadcastPin'));
  assert.ok(!handler.includes('toggleBroadcastReplacePin'));
  assert.ok(handler.includes('Sematan Lama: TETAP DISIMPAN'));
  assert.ok(handler.includes('broadcastJobService'));
  assert.ok(handler.includes('Broadcast masuk antrean pengiriman'));
  assert.ok(mediaHandler.includes("s.action === 'admin_broadcast_input'"));
  assert.ok(mediaHandler.includes("type: 'video'"));
}

(async () => {
  await testTranslationProtection();
  await testLanguageAwareDelivery();
  await testBroadcastPersistenceAndVariants();
  await testAdminWorkflowStateMachine();
  testAdminWiring();
  console.log('✅ Broadcast auto-translation, instant-send fallback, language routing, and media captions passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
