const User = require('../models/User');
const Setting = require('../models/Setting');
const i18n = require('./i18nService');

async function installationDefaultLanguage() {
  try {
    const setting = await Setting.findOne({ key: 'global' }, { defaultLanguage: 1 }).lean();
    return i18n.normalizeLanguage(setting && setting.defaultLanguage);
  } catch (_) {
    return i18n.DEFAULT_LANGUAGE;
  }
}

async function upsertUser(from) {
  const telegramId = String(from.id);
  const existing = await User.findOne({ telegramId });
  const telegramLanguageCode = String(from.language_code || '').trim().toLowerCase();
  const data = {
    telegramId,
    username: from.username || '',
    name: [from.first_name, from.last_name].filter(Boolean).join(' '),
    telegramLanguageCode,
  };

  if (!existing) {
    data.firstSeenAt = new Date();
    data.languageMode = 'auto';
    data.language = telegramLanguageCode
      ? i18n.detectTelegramLanguage(telegramLanguageCode)
      : await installationDefaultLanguage();
  } else if (existing.languageMode !== 'manual') {
    // Automatic profiles follow Telegram's interface language on every
    // interaction. Unknown/missing locale codes keep the installation default.
    data.languageMode = 'auto';
    data.language = telegramLanguageCode
      ? i18n.detectTelegramLanguage(telegramLanguageCode)
      : i18n.normalizeLanguage(existing.language || await installationDefaultLanguage());
  }

  const user = await User.findOneAndUpdate(
    { telegramId },
    { $set: data },
    { upsert: true, new: true },
  );
  // Middleware needs to know whether this Telegram account was created by
  // the current update. Keep the marker outside the persisted schema.
  if (user && user.$locals) user.$locals.wasCreated = !existing;
  return user;
}

const countUsers = () => User.countDocuments();
const allUsers = () => User.find({}, { telegramId: 1 });

module.exports = { upsertUser, countUsers, allUsers, installationDefaultLanguage };
