const assert = require('assert');
const Module = require('module');
const path = require('path');

const users = new Map([['1001', { telegramId: '1001', language: 'id', languageMode: 'auto', currency: 'IDR' }]]);
let lastEdit = null;
let lastAnswer = null;
const answers = [];

function query(value) {
  return {
    lean: async () => (value ? { ...value } : value),
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
    catch: (reject) => Promise.resolve(value).catch(reject),
  };
}

const User = {
  findOne(filter) {
    return query(users.get(String(filter.telegramId)) || null);
  },
  async findOneAndUpdate(filter, update, options = {}) {
    const id = String(filter.telegramId);
    const current = users.get(id) || { telegramId: id };
    const next = { ...current, ...((update && update.$set) || {}) };
    users.set(id, next);
    return options.new ? { ...next } : { ...current };
  },
  async updateMany() { return { modifiedCount: 0 }; },
};

const Setting = {
  findOne() { return query({ key: 'global', defaultLanguage: 'id', indonesianUiMigrationVersion: 1 }); },
  async findOneAndUpdate() { return { key: 'global', defaultLanguage: 'id', indonesianUiMigrationVersion: 1 }; },
  async updateOne() { return { acknowledged: true }; },
};

const Translation = {
  findOne() { return query(null); },
  find() { return query([]); },
  async bulkWrite() { return { acknowledged: true }; },
  async findOneAndUpdate() { return null; },
};

const Markup = {
  button: {
    callback(text, callback_data) { return { text, callback_data }; },
  },
  inlineKeyboard(rows) { return { reply_markup: { inline_keyboard: rows } }; },
};

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  const parentFile = parent && parent.filename ? parent.filename : '';
  if (request === 'telegraf') return { Markup };
  if (request.endsWith('/models/User') || request === '../models/User') return User;
  if (request.endsWith('/models/Setting') || request === '../models/Setting') return Setting;
  if (request.endsWith('/models/Translation') || request === '../models/Translation') return Translation;
  if (request === '../utils/safeEdit') {
    return {
      async safeEditText(ctx, text, extra) {
        lastEdit = { text, extra };
        return lastEdit;
      },
      async answerCb(ctx, text, alert) {
        lastAnswer = { text, alert };
        answers.push(lastAnswer);
      },
    };
  }
  if (request === '../services/currencyService') {
    return { enabledList: async () => [{ code: 'IDR', symbol: 'Rp' }, { code: 'USD', symbol: '$' }] };
  }
  return originalLoad.call(this, request, parent, isMain);
};

(async () => {
  try {
    const handlerPath = path.join(__dirname, '..', 'src', 'handlers', 'userSettingsHandler.js');
    const i18nPath = path.join(__dirname, '..', 'src', 'services', 'i18nService.js');
    delete require.cache[require.resolve(handlerPath)];
    delete require.cache[require.resolve(i18nPath)];
    const handler = require(handlerPath);

    const ctx = { from: { id: 1001, language_code: 'id' }, state: { language: 'id', user: users.get('1001') } };

    await handler.setLanguage(ctx, 'en');
    assert.strictEqual(users.get('1001').language, 'en', 'language must persist to user profile');
    assert.strictEqual(users.get('1001').languageMode, 'manual');
    assert.strictEqual(ctx.state.language, 'en', 'active context must update immediately');
    assert.ok(answers.some(x => /Language changed to English/i.test(String(x.text || ''))));
    assert.match(lastEdit.text, /\*SETTINGS\*/);
    assert.match(lastEdit.text, /Manage your profile/);
    const englishButtons = lastEdit.extra.reply_markup.inline_keyboard.flat().map(x => x.text);
    assert.ok(englishButtons.some(x => /Language:.*English/.test(x)), 'English selection must be visible immediately');
    assert.ok(englishButtons.some(x => /Back/.test(x)), 'settings buttons must render in English');

    await handler.setLanguage(ctx, 'id');
    assert.strictEqual(users.get('1001').language, 'id');
    assert.strictEqual(users.get('1001').languageMode, 'manual');
    assert.strictEqual(ctx.state.language, 'id');
    assert.ok(answers.some(x => /Bahasa diubah ke Indonesia/i.test(String(x.text || ''))));
    assert.match(lastEdit.text, /\*PENGATURAN\*/);
    const indonesianButtons = lastEdit.extra.reply_markup.inline_keyboard.flat().map(x => x.text);
    assert.ok(indonesianButtons.some(x => /Bahasa:.*Indonesia/.test(x)));
    assert.ok(indonesianButtons.some(x => /Kembali/.test(x)));


    ctx.from.language_code = 'en-US';
    await handler.setAutoLanguage(ctx);
    assert.strictEqual(users.get('1001').language, 'en');
    assert.strictEqual(users.get('1001').languageMode, 'auto');
    assert.strictEqual(ctx.state.language, 'en');
    assert.ok(answers.some(x => /follows Telegram/i.test(String(x.text || ''))));

    ctx.from.language_code = 'id';
    await handler.setAutoLanguage(ctx);
    assert.strictEqual(users.get('1001').language, 'id');
    assert.strictEqual(users.get('1001').languageMode, 'auto');
    assert.strictEqual(ctx.state.language, 'id');

    console.log('user-language-runtime.test.js: PASS');
  } finally {
    Module._load = originalLoad;
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
