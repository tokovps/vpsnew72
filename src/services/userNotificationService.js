// Direct user notification delivery.
//
// Every recipient is read from the existing User collection, which is filled
// when a Telegram account starts/joins the bot. Channel configuration is not
// consulted here. General all-user notifications can follow the configured
// auto-delete TTL, while manual broadcasts explicitly remain persistent.
// Private, safety-critical messages (credentials/progress) do not use this
// service and remain untouched.
const User = require('../models/User');
const Admin = require('../models/Admin');
const { config } = require('../config');
const { getSettings } = require('./settingService');
const i18n = require('./i18nService');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const DEFAULT_DELETE_AFTER_SECONDS = 3;

function boundedInteger(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(Math.floor(parsed), max));
}

// Fast, bounded batch delivery. The old implementation slept after every user,
// making a 500-user broadcast take more than a minute before network latency.
// Batches keep throughput near Telegram's normal global envelope while leaving
// headroom for interactive callbacks and provisioning updates.
const BROADCAST_BATCH_SIZE = boundedInteger(process.env.BROADCAST_BATCH_SIZE, 20, 1, 30);
const BROADCAST_BATCH_GAP_MS = boundedInteger(process.env.BROADCAST_BATCH_GAP_MS, 800, 0, 5_000);
const BROADCAST_PIN_BATCH_SIZE = boundedInteger(process.env.BROADCAST_PIN_BATCH_SIZE, 8, 1, 12);
const BROADCAST_PIN_BATCH_GAP_MS = boundedInteger(process.env.BROADCAST_PIN_BATCH_GAP_MS, 1_000, 0, 5_000);
const BROADCAST_API_GAP_MS = boundedInteger(process.env.BROADCAST_API_GAP_MS, 50, 0, 1_000);

async function adminNotificationExclusionIds() {
  const ids = new Set();
  const primaryAdminId = String(config.adminId || '').trim();
  if (primaryAdminId) ids.add(primaryAdminId);

  // Fail closed: if the admin registry cannot be read, do not continue an
  // all-user broadcast. Sending nothing is safer than leaking a public
  // receipt/notification into an administrator chat.
  const admins = await Admin.find({}, { telegramId: 1 }).lean();
  for (const admin of admins) {
    const telegramId = String(admin && admin.telegramId || '').trim();
    if (telegramId) ids.add(telegramId);
  }
  return ids;
}

async function notificationUsers() {
  return User.find(
    {
      blacklisted: { $ne: true },
      botBlocked: { $ne: true },
      role: { $ne: 'admin' },
    },
    { telegramId: 1, role: 1, language: 1, lastBroadcastPinnedMessageId: 1 },
  ).lean();
}

function retryAfterMs(err) {
  const seconds = Number(
    err && err.parameters && err.parameters.retry_after
      || err && err.response && err.response.parameters && err.response.parameters.retry_after
      || 0,
  );
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 60_000) : 0;
}

async function sendDirect(bot, telegramId, text, extra = {}) {
  if (!bot || !bot.telegram || typeof bot.telegram.sendMessage !== 'function') {
    throw new Error('bot.telegram.sendMessage is unavailable');
  }
  const localized = await i18n.localizeDirect(telegramId, text, extra);
  try {
    return await bot.telegram.sendMessage(telegramId, localized.text, localized.extra);
  } catch (err) {
    const waitMs = retryAfterMs(err);
    if (!waitMs) throw err;
    await sleep(waitMs);
    return bot.telegram.sendMessage(telegramId, localized.text, localized.extra);
  }
}

function isParseError(err) {
  const message = String(
    err && err.description
      || err && err.response && err.response.description
      || err && err.message
      || '',
  );
  return /can't parse entities|can't find end of the entity|parse entities/i.test(message);
}

function withoutParseMode(extra = {}) {
  const out = { ...extra };
  delete out.parse_mode;
  return out;
}

async function callWithTelegramRetry(operation, fallbackOperation) {
  try {
    return await operation();
  } catch (err) {
    if (isParseError(err) && fallbackOperation) return fallbackOperation();
    const waitMs = retryAfterMs(err);
    if (!waitMs) throw err;
    await sleep(waitMs);
    try {
      return await operation();
    } catch (retryErr) {
      if (isParseError(retryErr) && fallbackOperation) return fallbackOperation();
      throw retryErr;
    }
  }
}

async function unpinPreviousBroadcast(bot, telegramId, messageId) {
  if (!messageId) return { attempted: false, ok: true };
  if (!bot || !bot.telegram || typeof bot.telegram.unpinChatMessage !== 'function') {
    return { attempted: true, ok: false, error: 'bot.telegram.unpinChatMessage is unavailable' };
  }
  try {
    await callWithTelegramRetry(() => bot.telegram.unpinChatMessage(telegramId, messageId));
    return { attempted: true, ok: true };
  } catch (err) {
    return {
      attempted: true,
      ok: false,
      error: String(err && (err.description || err.message) || 'unpinChatMessage failed'),
    };
  }
}

async function pinBroadcastMessage(bot, telegramId, messageId) {
  if (!messageId) return { ok: false, error: 'Broadcast message_id is missing' };
  if (!bot || !bot.telegram || typeof bot.telegram.pinChatMessage !== 'function') {
    return { ok: false, error: 'bot.telegram.pinChatMessage is unavailable' };
  }
  try {
    await callWithTelegramRetry(() => bot.telegram.pinChatMessage(
      telegramId,
      messageId,
      { disable_notification: true },
    ));
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: String(err && (err.description || err.message) || 'pinChatMessage failed'),
    };
  }
}

async function rememberPinnedBroadcast(telegramId, messageId) {
  if (!User || typeof User.updateOne !== 'function') return false;
  try {
    await User.updateOne(
      { telegramId: String(telegramId) },
      { $set: { lastBroadcastPinnedMessageId: Number(messageId), lastBroadcastPinnedAt: new Date() } },
    );
    return true;
  } catch (_) {
    // Pinning already succeeded in Telegram. A database write failure should
    // not turn the delivery into a failed broadcast.
    return false;
  }
}

async function sendPrepared(bot, telegramId, text, extra = {}, media = null) {
  if (!bot || !bot.telegram) throw new Error('bot.telegram is unavailable');

  if (!media) {
    if (typeof bot.telegram.sendMessage !== 'function') {
      throw new Error('bot.telegram.sendMessage is unavailable');
    }
    return callWithTelegramRetry(
      () => bot.telegram.sendMessage(telegramId, text, extra),
      () => bot.telegram.sendMessage(telegramId, text, withoutParseMode(extra)),
    );
  }

  const type = String(media.type || '').toLowerCase();
  const fileId = media.fileId || media.file_id || media.media;
  if (!fileId) throw new Error('Broadcast media file_id is missing');
  const mediaExtra = { ...extra };
  if (text) mediaExtra.caption = text;

  const method = type === 'video' ? 'sendVideo' : type === 'document' ? 'sendDocument' : 'sendPhoto';
  if (typeof bot.telegram[method] !== 'function') {
    throw new Error(`bot.telegram.${method} is unavailable`);
  }
  return callWithTelegramRetry(
    () => bot.telegram[method](telegramId, fileId, mediaExtra),
    () => bot.telegram[method](telegramId, fileId, withoutParseMode(mediaExtra)),
  );
}

async function configuredUserDeleteAfterSeconds() {
  try {
    const settings = await getSettings();
    const seconds = Number(settings && settings.userNotifyTTL);
    if (Number.isInteger(seconds) && seconds >= 0 && seconds <= 86_400) return seconds;
  } catch (_) {
    // Database/settings failure must not stop the notification itself.
  }
  return DEFAULT_DELETE_AFTER_SECONDS;
}

function scheduleDelete(bot, telegramId, messageId, deleteAfterSeconds = DEFAULT_DELETE_AFTER_SECONDS) {
  const seconds = Number(deleteAfterSeconds);
  if (!bot || !bot.telegram || typeof bot.telegram.deleteMessage !== 'function') return false;
  if (!messageId || !Number.isFinite(seconds) || seconds <= 0) return false;

  const timer = setTimeout(() => {
    Promise.resolve(bot.telegram.deleteMessage(telegramId, messageId)).catch(() => {});
  }, Math.max(1, seconds) * 1000);
  if (timer && typeof timer.unref === 'function') timer.unref();
  return true;
}

async function notifyAllUsers({
  bot,
  text,
  textsByLanguage = null,
  extra = {},
  extrasByLanguage = null,
  media = null,
  excludeIds = [],
  deleteAfterSeconds,
  autoPin = false,
  replacePreviousPin = true,
}) {
  const resolvedDeleteAfterSeconds = deleteAfterSeconds == null
    ? await configuredUserDeleteAfterSeconds()
    : Number(deleteAfterSeconds);
  const excluded = new Set((excludeIds || []).map((id) => String(id).trim()).filter(Boolean));
  const adminIds = await adminNotificationExclusionIds();
  for (const adminId of adminIds) excluded.add(adminId);

  const users = await notificationUsers();
  const recipients = users.filter((user) => {
    const telegramId = String(user.telegramId || '').trim();
    const role = String(user.role || '').trim().toLowerCase();
    return telegramId && role !== 'admin' && !excluded.has(telegramId);
  });

  const totals = {
    sent: 0,
    failed: 0,
    deleteScheduled: 0,
    pinRequested: 0,
    pinned: 0,
    pinFailed: 0,
    previousPinRemoved: 0,
    previousPinRemoveFailed: 0,
    messageIds: [],
    byLanguage: {
      id: { sent: 0, failed: 0, pinned: 0, pinFailed: 0 },
      en: { sent: 0, failed: 0, pinned: 0, pinFailed: 0 },
    },
  };

  const pinQueue = [];

  async function deliverMessage(user) {
    const telegramId = String(user.telegramId || '').trim();
    // Missing/legacy values follow the installation default: Indonesian.
    const language = String(user.language || 'id').toLowerCase().startsWith('en') ? 'en' : 'id';
    const preparedText = textsByLanguage
      ? String(textsByLanguage[language] ?? textsByLanguage.id ?? textsByLanguage.en ?? '')
      : String(text == null ? '' : text);
    const preparedExtra = extrasByLanguage
      ? (extrasByLanguage[language] || extrasByLanguage.id || extrasByLanguage.en || extra || {})
      : extra;

    try {
      // Pre-translated variants must bypass the legacy runtime rule translator;
      // ordinary notifications keep the existing per-user localization path.
      const result = textsByLanguage || media
        ? await sendPrepared(bot, telegramId, preparedText, preparedExtra, media)
        : await sendDirect(bot, telegramId, preparedText, preparedExtra);
      totals.sent += 1;
      totals.byLanguage[language].sent += 1;

      if (!result || result.message_id == null) return;
      const messageId = result.message_id;
      totals.messageIds.push({ telegramId, messageId, language });
      if (scheduleDelete(bot, telegramId, messageId, resolvedDeleteAfterSeconds)) {
        totals.deleteScheduled += 1;
      }
      if (autoPin) pinQueue.push({ user, telegramId, messageId, language });
    } catch (_) {
      // A user may have blocked/stopped the bot. One failed DM must never stop
      // delivery to the remaining users.
      totals.failed += 1;
      totals.byLanguage[language].failed += 1;
    }
  }

  async function pinDelivered({ user, telegramId, messageId, language }) {
    totals.pinRequested += 1;
    await sleep(BROADCAST_API_GAP_MS);
    const previousMessageId = Number(user.lastBroadcastPinnedMessageId || 0);
    if (replacePreviousPin && previousMessageId && previousMessageId !== Number(messageId)) {
      const unpinResult = await unpinPreviousBroadcast(bot, telegramId, previousMessageId);
      if (unpinResult.ok) totals.previousPinRemoved += 1;
      else if (unpinResult.attempted) totals.previousPinRemoveFailed += 1;
      await sleep(BROADCAST_API_GAP_MS);
    }

    const pinResult = await pinBroadcastMessage(bot, telegramId, messageId);
    if (pinResult.ok) {
      totals.pinned += 1;
      totals.byLanguage[language].pinned += 1;
      await rememberPinnedBroadcast(telegramId, messageId);
    } else {
      totals.pinFailed += 1;
      totals.byLanguage[language].pinFailed += 1;
    }
  }

  // Phase 1 prioritizes actual message delivery. Pinning is deliberately kept
  // out of this loop so a default auto-pin broadcast does not hold back later
  // recipients. With the defaults, 500 users receive the message in roughly
  // twenty seconds before the lower-priority pin phase finishes in the queue.
  for (let offset = 0; offset < recipients.length; offset += BROADCAST_BATCH_SIZE) {
    const batch = recipients.slice(offset, offset + BROADCAST_BATCH_SIZE);
    await Promise.all(batch.map(deliverMessage));
    if (offset + BROADCAST_BATCH_SIZE < recipients.length && BROADCAST_BATCH_GAP_MS > 0) {
      await sleep(BROADCAST_BATCH_GAP_MS);
    } else if (offset + BROADCAST_BATCH_SIZE < recipients.length) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  // Phase 2 performs Telegram pin/unpin calls under a separate conservative
  // rate envelope. This still runs in the detached broadcast job, so normal
  // user callbacks and provisioning work remain responsive.
  if (autoPin) {
    for (let offset = 0; offset < pinQueue.length; offset += BROADCAST_PIN_BATCH_SIZE) {
      const batch = pinQueue.slice(offset, offset + BROADCAST_PIN_BATCH_SIZE);
      await Promise.all(batch.map(pinDelivered));
      if (offset + BROADCAST_PIN_BATCH_SIZE < pinQueue.length && BROADCAST_PIN_BATCH_GAP_MS > 0) {
        await sleep(BROADCAST_PIN_BATCH_GAP_MS);
      } else if (offset + BROADCAST_PIN_BATCH_SIZE < pinQueue.length) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    }
  }

  return {
    ok: true,
    total: totals.sent + totals.failed,
    sent: totals.sent,
    failed: totals.failed,
    byLanguage: totals.byLanguage,
    deleteScheduled: totals.deleteScheduled,
    deleteAfterSeconds: Number.isFinite(resolvedDeleteAfterSeconds) ? resolvedDeleteAfterSeconds : 0,
    autoPin: Boolean(autoPin),
    replacePreviousPin: Boolean(replacePreviousPin),
    pinRequested: totals.pinRequested,
    pinned: totals.pinned,
    pinFailed: totals.pinFailed,
    previousPinRemoved: totals.previousPinRemoved,
    previousPinRemoveFailed: totals.previousPinRemoveFailed,
    messageIds: totals.messageIds,
    batchSize: BROADCAST_BATCH_SIZE,
    batchGapMs: BROADCAST_BATCH_GAP_MS,
    pinBatchSize: autoPin ? BROADCAST_PIN_BATCH_SIZE : 0,
    pinBatchGapMs: autoPin ? BROADCAST_PIN_BATCH_GAP_MS : 0,
  };
}

// Owner-only/private delivery remains persistent by default. This is used for
// data that must not disappear or be broadcast, such as credentials.
async function notifyUser({ bot, telegramId, text, extra = {}, deleteAfterSeconds = 0 }) {
  try {
    const result = await sendDirect(bot, String(telegramId), text, extra);
    const messageId = result && result.message_id;
    const deleteScheduled = scheduleDelete(bot, String(telegramId), messageId, deleteAfterSeconds);
    return { ok: true, sent: 1, failed: 0, messageId, deleteScheduled };
  } catch (err) {
    return {
      ok: false,
      sent: 0,
      failed: 1,
      error: (err && err.description) || (err && err.message) || 'sendMessage failed',
    };
  }
}

module.exports = {
  DEFAULT_DELETE_AFTER_SECONDS,
  BROADCAST_BATCH_SIZE,
  BROADCAST_BATCH_GAP_MS,
  BROADCAST_PIN_BATCH_SIZE,
  BROADCAST_PIN_BATCH_GAP_MS,
  configuredUserDeleteAfterSeconds,
  adminNotificationExclusionIds,
  notificationUsers,
  notifyAllUsers,
  notifyUser,
  scheduleDelete,
  pinBroadcastMessage,
  unpinPreviousBroadcast,
  rememberPinnedBroadcast,
};
