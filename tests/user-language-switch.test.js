const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  translateText,
  localizeReplyMarkup,
} = require('../src/services/outputLocalizationService');

function read(rel) {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

(function englishOutputTranslation() {
  const source = `⚙️ *PENGATURAN*\n\nKelola profil, reward, referral, pencapaian, dan preferensi akun Anda:`;
  const result = translateText(source, 'en');
  assert.match(result, /\*SETTINGS\*/);
  assert.match(result, /Manage your profile/);
  assert.doesNotMatch(result, /PENGATURAN|Kelola|pencapaian/);

  const payment = translateText('📋 Salin Alamat\n🔄 Cek Status\n❌ Batalkan Pesanan', 'en');
  assert.match(payment, /Copy Address/);
  assert.match(payment, /Check Status/);
  assert.match(payment, /Cancel Order/);

  const protectedText = 'Invoice: `Pesanan Admin dan Anda`\n```\nPassword: Admin dan Anda\n```\nPesanan Anda telah selesai!';
  const protectedResult = translateText(protectedText, 'en');
  assert.match(protectedResult, /`Pesanan Admin dan Anda`/);
  assert.match(protectedResult, /Password: Admin dan Anda/);
  assert.match(protectedResult, /Your Order Is Complete!/);
})();

(function indonesianOutputIsPreserved() {
  const source = '⚙️ PENGATURAN — ⬅️ Kembali';
  assert.strictEqual(translateText(source, 'id'), source);
})();

(function callbackDataIsNeverTranslated() {
  const markup = {
    inline_keyboard: [[
      { text: '⬅️ Kembali', callback_data: 'menu:home' },
      { text: '📞 Hubungi Admin', url: 'https://t.me/example_admin' },
    ]],
  };
  const localized = localizeReplyMarkup(markup, 'en');
  assert.strictEqual(localized.inline_keyboard[0][0].text, '⬅️ Back');
  assert.strictEqual(localized.inline_keyboard[0][0].callback_data, 'menu:home');
  assert.strictEqual(localized.inline_keyboard[0][1].text, '📞 Contact Administrator');
  assert.strictEqual(localized.inline_keyboard[0][1].url, 'https://t.me/example_admin');
})();

(function wiringAndDefaults() {
  const bot = read('src/Bot.js');
  const app = read('src/app.js');
  const userModel = read('src/models/User.js');
  const settingModel = read('src/models/Setting.js');
  const settingsHandler = read('src/handlers/userSettingsHandler.js');
  const safeEdit = read('src/utils/safeEdit.js');
  const userService = read('src/services/userService.js');
  const vpsOrchestrator = read('src/provision/orchestrator.js');
  const rdpProgress = read('src/provision/rdp/rdpProgress.js');

  assert.match(bot, /i18nService'\)\.contextMiddleware\(\)/);
  assert.match(app, /i18n\.ensureIndonesianDefault\(\)/);
  assert.match(userModel, /language:\s*\{[^\n]+default:\s*'id'/);
  assert.match(settingModel, /defaultLanguage:\s*'id'/);
  assert.match(settingModel, /indonesianUiMigrationVersion/);
  assert.match(settingsHandler, /i18n\.setContextLanguage\(ctx, code\)/);
  assert.match(settingsHandler, /languageMode: 'manual'/);
  assert.match(settingsHandler, /setAutoLanguage/);
  assert.match(settingsHandler, /return showSettings\(ctx\)/);
  assert.match(safeEdit, /translateOutput/);
  assert.match(safeEdit, /localizeExtra/);
  assert.match(userService, /defaultLanguage/);
  assert.match(userService, /data\.language/);
  assert.match(vpsOrchestrator, /i18n\.localizeDirect/);
  assert.match(rdpProgress, /i18n\.localizeDirect/);
  assert.match(bot, /u:lang:auto/);
  assert.match(bot, /u:lang:set:/);
})();

(function bundlesHaveEnglishAndIndonesian() {
  const en = JSON.parse(read('src/i18n/en.json'));
  const id = JSON.parse(read('src/i18n/id.json'));
  for (const key of ['menu.orders', 'menu.settings', 'settings.title', 'settings.language_changed', 'language.auto', 'settings.language_auto']) {
    assert.ok(en[key], `missing en key ${key}`);
    assert.ok(id[key], `missing id key ${key}`);
  }
  assert.strictEqual(en['settings.title'], 'SETTINGS');
  assert.strictEqual(id['settings.title'], 'PENGATURAN');
})();

console.log('user-language-switch.test.js: PASS');
