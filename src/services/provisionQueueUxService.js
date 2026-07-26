'use strict';

const Order = require('../models/Order');
const i18n = require('./i18nService');
const etaService = require('./provisionQueueEtaService');

function formatEstimate(minMinutes, maxMinutes) {
  const min = Math.max(0, Math.round(Number(minMinutes) || 0));
  const max = Math.max(min, Math.round(Number(maxMinutes) || min));
  if (min <= 0) return 'Segera';
  if (min === max) return `±${min} Menit`;
  return `${min}–${max} Menit`;
}

function checkedAtWib(value) {
  const date = value ? new Date(value) : new Date();
  return date.toLocaleTimeString('id-ID', {
    hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Jakarta',
  });
}

function queueKeyboard(orderId) {
  const { Markup } = require('telegraf');
  return Markup.inlineKeyboard([
    [Markup.button.callback('🔄 CHECK / REFRESH ESTIMASI', `queue:check:${orderId}`)],
  ]);
}

async function editAnchor(bot, order, text, extra = {}) {
  const telegram = bot && bot.telegram;
  if (!telegram || !order) return false;
  const localized = await i18n.localizeDirect(order.userId, text, {
    parse_mode: 'Markdown',
    ...extra,
  });
  const chatId = order.progressChatId || order.userId;
  const messageId = order.progressMessageId;

  if (chatId && messageId && typeof telegram.editMessageCaption === 'function') {
    try {
      await telegram.editMessageCaption(chatId, messageId, undefined, localized.text, localized.extra);
      return true;
    } catch (_) {}
  }
  if (chatId && messageId && typeof telegram.editMessageText === 'function') {
    try {
      await telegram.editMessageText(chatId, messageId, undefined, localized.text, localized.extra);
      return true;
    } catch (_) {}
  }
  if (order.userId && typeof telegram.sendMessage === 'function') {
    try {
      const sent = await telegram.sendMessage(order.userId, localized.text, localized.extra);
      if (sent && sent.chat && sent.message_id) {
        order.progressChatId = sent.chat.id;
        order.progressMessageId = sent.message_id;
        await Order.findByIdAndUpdate(order._id, {
          $set: { progressChatId: sent.chat.id, progressMessageId: sent.message_id },
        }).catch(() => {});
      }
      return true;
    } catch (_) {}
  }
  return false;
}

function buildQueueText(order, snapshot) {
  const position = Math.max(1, Number(snapshot.position) || Number(order.queuePosition) || 1);
  const total = Math.max(position, Number(snapshot.totalQueued) || position);
  const running = Math.max(0, Number(snapshot.running) || 0);
  const waitText = snapshot.estimateText
    || formatEstimate(snapshot.estimateMin, snapshot.estimateMax);

  let liveBlock = `🛠 Proses aktif di depan : *${running} pesanan*`;
  if (snapshot.frontOrderId) {
    const activeLabel = snapshot.frontOsVersion || snapshot.frontProductName || 'Provisioning server';
    const progress = Math.max(0, Math.min(100, Number(snapshot.frontProgressPct) || 0));
    liveBlock = `🛠 Sedang provisioning : *${activeLabel}*\n` +
      `📊 Progress realtime    : *${progress.toFixed(2)}%*\n` +
      `⏱ ETA proses aktif     : *${snapshot.frontEtaText || '-'}*`;
  } else if (snapshot.providerReadyNow) {
    liveBlock = '✅ Token provider tersedia dan antrean sedang dipanggil.';
  }

  return `━━━━━━━━━━━━━━━━━━
✅ *PEMBAYARAN BERHASIL — MASUK ANTREAN*
━━━━━━━━━━━━━━━━━━

🧾 Invoice : \`${order.invoice}\`
📦 Produk  : ${order.productName}
💳 Status  : Lunas

📍 Posisi antrean       : *#${position} dari ${total}*
🕒 Estimasi giliran Anda: *${waitText}*

${liveBlock}

🔄 Update terakhir: *${checkedAtWib(snapshot.checkedAt)} WIB*

Tekan tombol *CHECK / REFRESH ESTIMASI* untuk membaca progress provisioning terbaru dan menghitung ulang waktu antrean secara realtime.
Anda tidak perlu membayar ulang atau menghubungi Admin.
━━━━━━━━━━━━━━━━━━`;
}

async function notifyQueued(bot, orderId, info = {}) {
  if (!bot || !orderId) return false;
  const order = await Order.findById(orderId);
  if (!order) return false;
  if (!['processing', 'rdp_processing'].includes(String(order.status))) return false;
  if (String(order.provisionStatus) !== 'queued') return false;

  const snapshot = info.snapshot || await etaService.calculate(order, { persist: true });
  if (!snapshot) return false;
  const force = Boolean(info.force);
  const now = Date.now();
  const lastAt = order.queueLastNotifiedAt ? new Date(order.queueLastNotifiedAt).getTime() : 0;
  const unchanged = Number(order.queueLastNotifiedPosition) === Number(snapshot.position)
    && Number(order.queueLastNotifiedRunning) === Number(snapshot.running)
    && Number(order.queueWaitEstimateMin) === Number(snapshot.estimateMin)
    && Math.abs(Number(order.queueFrontProgressPct || 0) - Number(snapshot.frontProgressPct || 0)) < 0.5;

  // Automatic queue refreshes are rate-limited. A user-initiated CHECK always
  // bypasses this guard and edits immediately.
  if (!force && unchanged && now - lastAt < 30_000) return false;

  const edited = await editAnchor(
    bot,
    order,
    buildQueueText(order, snapshot),
    queueKeyboard(String(order._id)),
  );
  if (edited) {
    await Order.findByIdAndUpdate(order._id, {
      $set: {
        queueLastNotifiedPosition: snapshot.position,
        queueLastNotifiedRunning: snapshot.running,
        queueLastNotifiedAt: new Date(),
      },
    }).catch(() => {});
  }
  return edited;
}

async function refreshFromCallback(ctx, orderId) {
  const order = await Order.findById(orderId);
  if (!order || String(order.userId) !== String(ctx.from && ctx.from.id)) {
    await ctx.answerCbQuery('Pesanan tidak ditemukan', { show_alert: true }).catch(() => {});
    return false;
  }

  if (String(order.provisionStatus) !== 'queued') {
    const label = String(order.provisionStatus || order.status || 'diproses');
    await ctx.answerCbQuery(`Status sekarang: ${label}`, { show_alert: false }).catch(() => {});
    return false;
  }

  const callbackMessage = ctx.callbackQuery && ctx.callbackQuery.message;
  if (callbackMessage && callbackMessage.chat && callbackMessage.message_id) {
    order.progressChatId = callbackMessage.chat.id;
    order.progressMessageId = callbackMessage.message_id;
    await Order.findByIdAndUpdate(order._id, { $set: {
      progressChatId: callbackMessage.chat.id,
      progressMessageId: callbackMessage.message_id,
    } }).catch(() => {});
  }

  await ctx.answerCbQuery('🔄 Menghitung ulang estimasi realtime...').catch(() => {});
  const bot = ctx.telegram ? { telegram: ctx.telegram } : null;
  const snapshot = await etaService.calculate(order, { persist: true });
  await notifyQueued(bot, order._id, { force: true, snapshot });
  return true;
}

async function notifyStarting(bot, orderId) {
  if (!bot || !orderId) return false;
  const order = await Order.findById(orderId);
  if (!order) return false;
  if (['success', 'failed'].includes(String(order.provisionStatus))) return false;

  const text = `━━━━━━━━━━━━━━━━━━
🚀 *GILIRAN ANDA — PROVISIONING DIMULAI*
━━━━━━━━━━━━━━━━━━

🧾 Invoice : \`${order.invoice}\`
📦 Produk  : ${order.productName}

Token provider sudah tersedia dan order Anda telah keluar dari antrean.
Bot sedang memulai proses provisioning otomatis.

_Status berikutnya akan diperbarui pada pesan ini._
━━━━━━━━━━━━━━━━━━`;
  return editAnchor(bot, order, text, { reply_markup: { inline_keyboard: [] } });
}

module.exports = {
  notifyQueued,
  notifyStarting,
  refreshFromCallback,
  formatEstimate,
  buildQueueText,
};
