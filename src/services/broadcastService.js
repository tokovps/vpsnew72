// Shared Broadcast sender.
//
// Broadcasts are translated once per announcement and then delivered using
// the language saved on each User document. Manual broadcasts are persistent
// and do not follow the general user auto-delete TTL configured in Admin Panel.
const Broadcast = require('../models/Broadcast');
const { config } = require('../config');
const { translateIndonesianToEnglish } = require('./broadcastTranslationService');

function announcementText(language, message) {
  const heading = language === 'id' ? '📢 *PENGUMUMAN*' : '📢 *ANNOUNCEMENT*';
  const body = String(message == null ? '' : message).trim();
  return body ? `${heading}\n\n${body}` : heading;
}

async function sendBroadcast({
  bot,
  message,
  messageEn,
  adminId,
  autoTranslate = true,
  translationProvider = '',
  translationError = '',
  media = null,
  autoPin = true,
  replacePreviousPin = false,
}) {
  const sourceMessage = String(message == null ? '' : message);
  let englishMessage = String(messageEn == null ? '' : messageEn);
  let translated = Boolean(messageEn != null);
  let provider = String(translationProvider || '').trim();
  let error = String(translationError || '').trim();
  let translationReady = true;

  if (!autoTranslate) {
    englishMessage = sourceMessage;
    provider = provider || 'disabled';
    translated = false;
  } else if (!translated) {
    const result = await translateIndonesianToEnglish(sourceMessage);
    englishMessage = result.text;
    provider = result.provider;
    error = result.error || result.warning || '';
    translationReady = result.ok;
    translated = true;
  }

  // Direct/internal callers do not have the Admin preview screen. The
  // deterministic built-in fallback is delivered immediately when an
  // external provider is unavailable; broadcasts are never blocked.
  if (autoTranslate && !englishMessage && sourceMessage) englishMessage = sourceMessage;

  const textsByLanguage = {
    id: announcementText('id', sourceMessage),
    en: announcementText('en', englishMessage),
  };
  const delivery = await require('./userNotificationService').notifyAllUsers({
    // PENGUMUMAN / ANNOUNCEMENT variants are intentionally persistent.
    bot,
    text: textsByLanguage.en,
    textsByLanguage,
    media,
    extra: { parse_mode: 'Markdown' },
    deleteAfterSeconds: 0,
    autoPin: Boolean(autoPin),
    replacePreviousPin: Boolean(replacePreviousPin),
  });
  await Broadcast.create({
    adminId: String(adminId || config.adminId),
    message: sourceMessage,
    messageEn: englishMessage,
    autoTranslated: Boolean(autoTranslate),
    translationReady,
    translationProvider: provider,
    translationError: error,
    mediaType: media && media.type || '',
    mediaFileId: media && (media.fileId || media.file_id) || '',
    autoPin: Boolean(autoPin),
    replacePreviousPin: Boolean(replacePreviousPin),
    pinned: delivery.pinned || 0,
    pinFailed: delivery.pinFailed || 0,
    previousPinRemoved: delivery.previousPinRemoved || 0,
    previousPinRemoveFailed: delivery.previousPinRemoveFailed || 0,
    sent: delivery.sent,
    failed: delivery.failed,
    sentId: delivery.byLanguage && delivery.byLanguage.id && delivery.byLanguage.id.sent || 0,
    sentEn: delivery.byLanguage && delivery.byLanguage.en && delivery.byLanguage.en.sent || 0,
  });
  return {
    sent: delivery.sent,
    failed: delivery.failed,
    byLanguage: delivery.byLanguage,
    deleteScheduled: delivery.deleteScheduled,
    autoPin: Boolean(autoPin),
    replacePreviousPin: Boolean(replacePreviousPin),
    pinned: delivery.pinned || 0,
    pinFailed: delivery.pinFailed || 0,
    previousPinRemoved: delivery.previousPinRemoved || 0,
    previousPinRemoveFailed: delivery.previousPinRemoveFailed || 0,
    messageEn: englishMessage,
    translationReady,
    translationProvider: provider,
    translationError: error,
  };
}

module.exports = { announcementText, sendBroadcast };
