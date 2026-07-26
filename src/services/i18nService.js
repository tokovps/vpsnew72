const fs = require('fs');
const path = require('path');
const Translation = require('../models/Translation');
const Setting = require('../models/Setting');
const User = require('../models/User');
const output = require('./outputLocalizationService');

const DEFAULT_LANGUAGE = 'id';

// Auto-discover two-letter language bundles. Drop `<code>.json` in this dir.
const LANGS = [];
const FILE_BUNDLES = {};
try {
  const files = fs.readdirSync(path.join(__dirname, '..', 'i18n')).sort();
  for (const f of files) {
    if (!/^[a-z]{2}\.json$/i.test(f)) continue;
    const code = f.replace(/\.json$/i, '').toLowerCase();
    try {
      FILE_BUNDLES[code] = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'i18n', f), 'utf8'));
      LANGS.push(code);
    } catch (e) { console.error(`i18n load ${f}:`, e.message); }
  }
} catch (_) {}
if (!LANGS.length) LANGS.push('en', 'id');
if (!LANGS.includes(DEFAULT_LANGUAGE)) LANGS.unshift(DEFAULT_LANGUAGE);

const BUILTIN = {};
for (const code of Object.keys(FILE_BUNDLES)) {
  for (const [key, value] of Object.entries(FILE_BUNDLES[code])) {
    BUILTIN[key] = BUILTIN[key] || {};
    BUILTIN[key][code] = value;
  }
}

function normalizeLanguage(value) {
  const code = String(value || '').trim().toLowerCase().slice(0, 2);
  return LANGS.includes(code) ? code : DEFAULT_LANGUAGE;
}

// Telegram provides an optional BCP-47-like language_code on each update.
// Indonesian is the installation fallback; every non-Indonesian locale uses
// the English UI so international users are served automatically.
function detectTelegramLanguage(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return DEFAULT_LANGUAGE;
  return raw === 'id' || raw.startsWith('id-') ? 'id' : 'en';
}

function interpolate(value, params = {}) {
  return String(value == null ? '' : value).replace(/\{([A-Za-z0-9_]+)\}/g, (_m, key) => (
    Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : `{${key}}`
  ));
}

// Synchronous bundle lookup for menus/keyboards. DB-managed translations are
// still supported by async t()/tMap(). Fallback order is requested → ID → EN.
function tr(key, lang = DEFAULT_LANGUAGE, params = {}) {
  const code = normalizeLanguage(lang);
  const values = BUILTIN[key] || {};
  return interpolate(values[code] || values.id || values.en || key, params);
}

// Seed missing translation keys/languages without overwriting admin edits.
async function ensureSeed() {
  const keys = Object.keys(BUILTIN);
  if (!keys.length) return;
  const docs = await Translation.find({ key: { $in: keys } }).lean();
  const existing = new Map(docs.map(doc => [doc.key, doc.values || {}]));
  const ops = [];
  for (const key of keys) {
    const current = existing.get(key);
    if (!current) {
      ops.push({ insertOne: { document: { key, values: BUILTIN[key] } } });
      continue;
    }
    const missing = {};
    for (const [lang, value] of Object.entries(BUILTIN[key])) {
      if (!current[lang]) missing[`values.${lang}`] = value;
    }
    if (Object.keys(missing).length) {
      ops.push({ updateOne: { filter: { key }, update: { $set: missing } } });
    }
  }
  if (ops.length) await Translation.bulkWrite(ops, { ordered: false });
}

async function t(key, lang = DEFAULT_LANGUAGE, params = {}) {
  const code = normalizeLanguage(lang);
  const doc = await Translation.findOne({ key }).lean();
  const values = (doc && doc.values) || BUILTIN[key] || {};
  return interpolate(values[code] || values.id || values.en || key, params);
}

async function tMap(keys, lang = DEFAULT_LANGUAGE) {
  const code = normalizeLanguage(lang);
  const docs = await Translation.find({ key: { $in: keys } }).lean();
  const map = Object.fromEntries(docs.map(d => [d.key, d.values || {}]));
  return Object.fromEntries(keys.map(key => {
    const values = map[key] || BUILTIN[key] || {};
    return [key, values[code] || values.id || values.en || key];
  }));
}

async function userLang(userOrCtx) {
  if (userOrCtx && userOrCtx.state) {
    const stateLang = userOrCtx.state.language || (userOrCtx.state.user && userOrCtx.state.user.language);
    if (stateLang && LANGS.includes(String(stateLang).toLowerCase())) return normalizeLanguage(stateLang);
    if (userOrCtx.from && userOrCtx.from.id) {
      const found = await User.findOne({ telegramId: String(userOrCtx.from.id) }, { language: 1 }).lean().catch(() => null);
      if (found && found.language) return normalizeLanguage(found.language);
    }
  } else if (userOrCtx && userOrCtx.language) {
    return normalizeLanguage(userOrCtx.language);
  }
  const setting = await Setting.findOne({ key: 'global' }, { defaultLanguage: 1 }).lean().catch(() => null);
  return normalizeLanguage(setting && setting.defaultLanguage);
}

function setContextLanguage(ctx, lang) {
  const code = normalizeLanguage(lang);
  if (ctx && ctx.state) {
    ctx.state.language = code;
    if (ctx.state.user) ctx.state.user.language = code;
  }
  return code;
}

function languageName(lang, displayLang = DEFAULT_LANGUAGE) {
  const code = normalizeLanguage(lang);
  return tr(`language.${code}`, displayLang);
}

async function ensureIndonesianDefault() {
  const setting = await Setting.findOneAndUpdate(
    { key: 'global' },
    { $setOnInsert: { key: 'global' } },
    { new: true, upsert: true },
  );
  if (Number(setting.indonesianUiMigrationVersion || 0) >= 1
      && normalizeLanguage(setting.defaultLanguage) === DEFAULT_LANGUAGE) {
    return { migrated: false };
  }

  // Legacy versions forced English onto every profile without recording
  // whether the user selected it. Reset only automatic/legacy profiles to the
  // Indonesian default; manually selected language preferences stay intact.
  const users = await User.updateMany(
    { $or: [
      { languageMode: 'auto' },
      { languageMode: '' },
      { languageMode: null },
      { languageMode: { $exists: false } },
    ] },
    { $set: { language: DEFAULT_LANGUAGE, languageMode: 'auto' } },
  );
  await Setting.updateOne(
    { key: 'global' },
    { $set: { defaultLanguage: DEFAULT_LANGUAGE, indonesianUiMigrationVersion: 1 } },
  );
  directLanguageCache.clear();
  return { migrated: true, users: users.modifiedCount || 0 };
}

const directLanguageCache = new Map();

async function languageForTelegramId(telegramId) {
  const id = String(telegramId || '').trim();
  const cached = directLanguageCache.get(id);
  if (cached && cached.expiresAt > Date.now()) return cached.lang;
  let lang = DEFAULT_LANGUAGE;
  if (id) {
    const user = await User.findOne({ telegramId: id }, { language: 1 }).lean().catch(() => null);
    if (user && user.language) lang = normalizeLanguage(user.language);
    else {
      const setting = await Setting.findOne({ key: 'global' }, { defaultLanguage: 1 }).lean().catch(() => null);
      lang = normalizeLanguage(setting && setting.defaultLanguage);
    }
  }
  directLanguageCache.set(id, { lang, expiresAt: Date.now() + 5 * 60 * 1000 });
  return lang;
}

async function localizeDirect(telegramId, text, extra = {}) {
  const lang = await languageForTelegramId(telegramId);
  return {
    lang,
    text: output.translateText(text, lang),
    extra: output.localizeExtra(extra, lang) || {},
  };
}

function invalidateUserLanguage(telegramId) {
  directLanguageCache.delete(String(telegramId || '').trim());
}

function contextMiddleware() {
  return async (ctx, next) => {
    const lang = await userLang(ctx).catch(() => DEFAULT_LANGUAGE);
    setContextLanguage(ctx, lang);
    output.installContextWrappers(ctx);
    return next();
  };
}

async function upsertKey(key, values) {
  return Translation.findOneAndUpdate({ key }, { $set: { values } }, { new: true, upsert: true });
}

async function listAll() { return Translation.find({}).sort({ key: 1 }).lean(); }

module.exports = {
  DEFAULT_LANGUAGE,
  LANGS,
  tr,
  t,
  tMap,
  userLang,
  normalizeLanguage,
  detectTelegramLanguage,
  setContextLanguage,
  languageName,
  contextMiddleware,
  languageForTelegramId,
  localizeDirect,
  invalidateUserLanguage,
  ensureSeed,
  ensureIndonesianDefault,
  upsertKey,
  listAll,
  translateOutput: output.translateText,
  localizeExtra: output.localizeExtra,
  localizeMedia: output.localizeMedia,
  languageForContext: output.languageForContext,
};
