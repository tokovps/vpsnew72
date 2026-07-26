// User-facing Settings menu: profile shortcuts, currency, and language picker.
const { Markup } = require('telegraf');
const { safeEditText, answerCb } = require('../utils/safeEdit');
const User = require('../models/User');
const currencyService = require('../services/currencyService');
const i18n = require('../services/i18nService');

async function currentLanguage(ctx, user = null) {
  return i18n.normalizeLanguage(
    (ctx.state && ctx.state.language)
      || (user && user.language)
      || await i18n.userLang(ctx),
  );
}

async function showSettings(ctx) {
  const user = await User.findOne({ telegramId: String(ctx.from.id) });
  const lang = await currentLanguage(ctx, user);
  const cur = (user && user.currency) || i18n.tr('common.not_set', lang);
  const kb = Markup.inlineKeyboard([
    [Markup.button.callback(i18n.tr('menu.profile', lang), 'pf:show')],
    [Markup.button.callback(i18n.tr('menu.reward', lang), 'rw:menu'), Markup.button.callback(i18n.tr('menu.referral', lang), 'rf:menu')],
    [Markup.button.callback(i18n.tr('menu.achievement', lang), 'ach:menu'), Markup.button.callback(i18n.tr('menu.leaderboard', lang), 'lb:menu')],
    [Markup.button.callback(`${i18n.tr('menu.currency', lang)}: ${cur}`, 'u:cur:menu')],
    [Markup.button.callback(`${i18n.tr('menu.language', lang)}: ${i18n.languageName(lang, lang)}`, 'u:lang:menu')],
    [Markup.button.callback(i18n.tr('common.back', lang), 'menu:home')],
  ]);
  await answerCb(ctx);
  return safeEditText(ctx,
    `⚙️ *${i18n.tr('settings.title', lang)}*\n\n${i18n.tr('settings.description', lang)}`,
    { parse_mode: 'Markdown', ...kb },
  );
}

async function showCurrencyPicker(ctx) {
  const lang = await currentLanguage(ctx);
  const list = await currencyService.enabledList();
  const rows = [];
  for (let i = 0; i < list.length; i += 3) {
    rows.push(list.slice(i, i + 3).map(c => Markup.button.callback(`${c.symbol || ''} ${c.code}`, `u:cur:set:${c.code}`)));
  }
  rows.push([Markup.button.callback(i18n.tr('common.back', lang), 'menu:settings')]);
  await answerCb(ctx);
  const description = lang === 'id'
    ? 'Harga akan ditampilkan sesuai mata uang yang dipilih.'
    : 'Prices will be displayed in your selected currency.';
  return safeEditText(ctx,
    `💱 *${lang === 'id' ? 'PILIH MATA UANG' : 'CHOOSE CURRENCY'}*\n\n${description}`,
    { parse_mode: 'Markdown', ...Markup.inlineKeyboard(rows) },
  );
}

async function setCurrency(ctx, code) {
  await User.findOneAndUpdate({ telegramId: String(ctx.from.id) }, { $set: { currency: code } }, { upsert: true });
  await answerCb(ctx, `✅ ${code}`);
  return showSettings(ctx);
}

async function showLanguagePicker(ctx) {
  const user = await User.findOne({ telegramId: String(ctx.from.id) });
  const lang = await currentLanguage(ctx, user);
  const automatic = !user || user.languageMode !== 'manual';
  const rows = [[
    Markup.button.callback(`${automatic ? '✅ ' : ''}${i18n.tr('language.auto', lang)}`, 'u:lang:auto'),
  ]];
  rows.push(...i18n.LANGS.map(code => [
    Markup.button.callback(`${!automatic && code === lang ? '✅ ' : ''}${i18n.languageName(code, lang)}`, `u:lang:set:${code}`),
  ]));
  rows.push([Markup.button.callback(i18n.tr('common.back', lang), 'menu:settings')]);
  await answerCb(ctx);
  return safeEditText(ctx,
    `🌐 *${lang === 'id' ? 'PILIH BAHASA' : 'CHOOSE LANGUAGE'}*

${i18n.tr('pick.language', lang)}`,
    { parse_mode: 'Markdown', ...Markup.inlineKeyboard(rows) },
  );
}

async function setLanguage(ctx, lang) {
  const raw = String(lang || '').trim().toLowerCase();
  if (!i18n.LANGS.includes(raw)) {
    await answerCb(ctx, 'Unsupported language', true);
    return showLanguagePicker(ctx);
  }
  const code = i18n.normalizeLanguage(raw);
  await User.findOneAndUpdate(
    { telegramId: String(ctx.from.id) },
    { $set: { language: code, languageMode: 'manual' } },
    { upsert: true, new: true },
  );
  i18n.setContextLanguage(ctx, code);
  i18n.invalidateUserLanguage(ctx.from.id);
  await answerCb(ctx, i18n.tr('settings.language_changed', code));
  return showSettings(ctx);
}

async function setAutoLanguage(ctx) {
  const code = i18n.detectTelegramLanguage(ctx.from && ctx.from.language_code);
  await User.findOneAndUpdate(
    { telegramId: String(ctx.from.id) },
    { $set: {
      language: code,
      languageMode: 'auto',
      telegramLanguageCode: String(ctx.from.language_code || '').trim().toLowerCase(),
    } },
    { upsert: true, new: true },
  );
  i18n.setContextLanguage(ctx, code);
  i18n.invalidateUserLanguage(ctx.from.id);
  await answerCb(ctx, i18n.tr('settings.language_auto', code));
  return showSettings(ctx);
}

module.exports = {
  showSettings, showCurrencyPicker, setCurrency,
  showLanguagePicker, setLanguage, setAutoLanguage,
};
