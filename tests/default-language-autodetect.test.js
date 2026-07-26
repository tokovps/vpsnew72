const assert = require('assert');
const Module = require('module');
const path = require('path');

function query(value) {
  return {
    lean: async () => value,
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
    catch: (reject) => Promise.resolve(value).catch(reject),
  };
}

const originalLoad = Module._load;
const users = new Map();
const User = {
  findOne({ telegramId }) { return query(users.get(String(telegramId)) || null); },
  async findOneAndUpdate({ telegramId }, update) {
    const id = String(telegramId);
    const next = { ...(users.get(id) || { telegramId: id }), ...update.$set };
    users.set(id, next);
    return { ...next };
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

Module._load = function patched(request, parent, isMain) {
  if (request === '../models/User') return User;
  if (request === '../models/Setting') return Setting;
  if (request === '../models/Translation') return Translation;
  return originalLoad.call(this, request, parent, isMain);
};

(async () => {
  try {
    const i18n = require(path.join(__dirname, '..', 'src/services/i18nService.js'));
    const userService = require(path.join(__dirname, '..', 'src/services/userService.js'));

    assert.strictEqual(i18n.DEFAULT_LANGUAGE, 'id');
    assert.strictEqual(i18n.normalizeLanguage('unknown'), 'id');
    assert.strictEqual(i18n.detectTelegramLanguage('id'), 'id');
    assert.strictEqual(i18n.detectTelegramLanguage('id-ID'), 'id');
    assert.strictEqual(i18n.detectTelegramLanguage('en-US'), 'en');
    assert.strictEqual(i18n.detectTelegramLanguage('de'), 'en');
    assert.strictEqual(i18n.detectTelegramLanguage(''), 'id');

    await userService.upsertUser({ id: 1, language_code: 'id', first_name: 'Indo' });
    await userService.upsertUser({ id: 2, language_code: 'en-US', first_name: 'Global' });
    await userService.upsertUser({ id: 3, first_name: 'Unknown' });
    assert.strictEqual(users.get('1').language, 'id');
    assert.strictEqual(users.get('2').language, 'en');
    assert.strictEqual(users.get('3').language, 'id');

    users.set('4', { telegramId: '4', language: 'id', languageMode: 'manual' });
    await userService.upsertUser({ id: 4, language_code: 'en', first_name: 'Manual' });
    assert.strictEqual(users.get('4').language, 'id', 'manual choice must not be overridden');

    console.log('default-language-autodetect.test.js: PASS');
  } finally {
    Module._load = originalLoad;
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
