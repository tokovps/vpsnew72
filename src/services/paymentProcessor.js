// Central "order became paid" pipeline. Signed payment webhooks and automatic
// server-side reconciliation funnel through this single function, so users never
// need to press a payment-check button and a paid order cannot provision twice.
//
// Contract:
//   processPaidOrder(bot, orderOrId, { gateway, gatewayRef, actor }) -> {
//     ok: bool, status: 'processed'|'already'|'not_found'|'not_waiting'|'error',
//     order?, error?,
//   }
//
// Idempotent: repeated calls for the same order return status='already' after
// the first successful invocation and never trigger a second provisioning run.
//
const Order = require('../models/Order');
const audit = require('./auditService');
const { tryLock, clearLock } = require('../utils/locks');
const { provisionOrder } = require('../provision/orchestrator');
const { provisionRdpOrder } = require('../provision/rdp/rdpOrchestrator');

async function notifyPaymentDetected(bot, order) {
  const telegram = bot && bot.telegram;
  if (!telegram || !order) return false;

  const totalIdr = Number.isFinite(Number(order.total))
    ? `Rp ${Math.round(Number(order.total)).toLocaleString('id-ID')}`
    : String(order.total || '-');
  const text = `━━━━━━━━━━━━━━━━━━
✅ *PEMBAYARAN TERDETEKSI*
━━━━━━━━━━━━━━━━━━

🧾 Invoice: \`${order.invoice}\`
📦 Produk: ${order.productName}
💰 Total: ${totalIdr}

⚙️ *Status: Mencari slot provider...*

_Jangan membayar ulang. Jika token sedang digunakan, order otomatis masuk antrean dan akan berjalan tanpa tindakan Admin._
━━━━━━━━━━━━━━━━━━`;
  const extra = { parse_mode: 'Markdown' };
  const chatId = order.progressChatId || order.userId;
  const messageId = order.progressMessageId;

  if (chatId && messageId && typeof telegram.editMessageCaption === 'function') {
    try {
      await telegram.editMessageCaption(chatId, messageId, undefined, text, extra);
      return true;
    } catch (_) {}
  }
  if (chatId && messageId && typeof telegram.editMessageText === 'function') {
    try {
      await telegram.editMessageText(chatId, messageId, undefined, text, extra);
      return true;
    } catch (_) {}
  }
  if (order.userId && typeof telegram.sendMessage === 'function') {
    try {
      await telegram.sendMessage(order.userId, text, extra);
      return true;
    } catch (_) {}
  }
  return false;
}

async function processPaidOrder(bot, orderOrId, opts = {}) {
  const id = typeof orderOrId === 'string' || typeof orderOrId === 'number'
    ? String(orderOrId)
    : String(orderOrId && orderOrId._id);
  if (!id) return { ok: false, status: 'not_found' };

  // Fast in-process serialization. The MongoDB conditional claim below is the
  // cross-process source of truth when webhook and watcher race each other.
  const lockKey = `paid:${id}`;
  if (!tryLock(lockKey, 15000)) {
    return { ok: false, status: 'busy' };
  }

  try {
    const existing = await Order.findById(id);
    if (!existing) return { ok: false, status: 'not_found' };

    if (existing.status !== 'waiting_payment') {
      // Already claimed once — normal for webhook retries, automatic status
      // reconciliation, or an old inline button still present in chat history.
      return { ok: true, status: 'already', order: existing };
    }

    // New invoices already hold an admission reservation. This idempotent
    // fallback covers invoices created immediately before this revision was
    // deployed, so a paid webhook still enters the same durable queue path.
    const admission = await require('./provisionQueueCapacityService').reserve(existing);
    if (!admission.ok) {
      console.error('[processPaidOrder] paid order has no queue admission slot', id);
      return { ok: false, status: 'queue_full', error: 'Antrean provisioning maksimal 10 pengguna sudah penuh' };
    }

    const requestedAt = new Date();
    const patch = {
      status: 'processing',
      paidAt: requestedAt,
      autoProvision: true,
      provisionStatus: 'queued',
      queueEnqueuedAt: requestedAt,
      queueWaitReason: 'provider_busy_or_selecting',
      paymentLastCheckedAt: requestedAt,
      paymentLastStatus: 'paid',
      paymentLastError: '',
      // Recovery is opt-in. Only this explicit marker authorizes a future boot
      // sweep to resume the order; old/stale `processing` rows are ignored.
      provisionRequestedAt: requestedAt,
    };
    if (opts.gateway)    patch.paymentGateway = opts.gateway;
    if (opts.gatewayRef) patch.paymentGatewayRef = opts.gatewayRef;

    // Atomic state transition: only one worker across every Render instance can
    // move this order from waiting_payment to processing.
    const claimed = await Order.findOneAndUpdate(
      { _id: existing._id, status: 'waiting_payment' },
      { $set: patch },
      { new: true },
    );
    if (!claimed) {
      const current = await Order.findById(existing._id);
      return { ok: true, status: 'already', order: current || existing };
    }

    const order = claimed;
    await audit.log('payment.paid', {
      refId: order._id,
      message: opts.gateway || order.paymentGateway || 'unknown',
      actor: opts.actor || 'processPaidOrder',
    }).catch((error) => {
      // Audit storage must never prevent a paid order from provisioning.
      console.warn('[processPaidOrder] audit log skipped:', error && error.message);
    });

    const fresh = order;
    console.log('[processPaidOrder] paid → provisioning', String(fresh._id),
      { gateway: fresh.paymentGateway, ref: fresh.paymentGatewayRef, via: opts.actor });

    // Admin activity notify — payment success (auto-delete)
    try {
      require('./adminNotifyService').notifyActivity(
        { telegramId: fresh.userId, username: fresh.username, firstName: fresh.userName || fresh.firstName },
        `Pembayaran BERHASIL (${(fresh.paymentGateway || opts.gateway || '-').toUpperCase()})`,
        { '🧾 Invoice:': `\`${fresh.invoice}\``, '📦 Paket:': fresh.productName, '💰 Total:': String(fresh.total) },
      );
    } catch (_) {}

    // Confirm the payment to the buyer immediately, before the provisioning
    // queue starts. This prevents a paid customer from mistaking queue time for
    // a failed payment and from paying a second time or contacting admin.
    await notifyPaymentDetected(bot, fresh).catch((error) =>
      console.warn('[processPaidOrder] payment confirmation skipped:', error && error.message));

    // ═══ RDP is now FULL AUTO — reinstall Linux → Windows via SSH. ═══
    // The old manual admin-delivery flow is DEPRECATED but kept accessible
    // for legacy orders already in pending_admin status.
    if (order.category === 'rdp') {
      await Order.findByIdAndUpdate(order._id, { $set: { status: 'rdp_processing' } });
      const freshRdp = await Order.findById(order._id);
      console.log('[processPaidOrder] RDP paid → AUTO provisioning', String(freshRdp._id));

      // Fire-and-forget — the RDP orchestrator owns the single-message UX
      // and sends the credentials card only after Windows is fully validated.
      if (bot) {
        provisionRdpOrder(bot, freshRdp).catch((err) =>
          console.error('[processPaidOrder] provisionRdpOrder error:', err && err.message));
      }

      // Send receipt to channel (paid, not yet delivered)
      try {
        const { sendReceipt } = require('../handlers/adminHandler');
        await sendReceipt(bot, freshRdp, 'paid');
      } catch (_) {}

      return { ok: true, status: 'processed', order: freshRdp };
    }

    // ═══ Legacy manual-delivery RDP branch removed — RDP now full-auto. ═══

    // Fire-and-forget. The orchestrator sends the "VPS SIAP DIGUNAKAN" message
    // to the user on success and marks the order failed otherwise.
    if (bot) {
      provisionOrder(bot, fresh).catch((err) =>
        console.error('[processPaidOrder] provisionOrder error:', err && err.message));
    }
    return { ok: true, status: 'processed', order: fresh };
  } catch (err) {
    console.error('[processPaidOrder] error:', err && err.message);
    return { ok: false, status: 'error', error: err && err.message };
  } finally {
    clearLock(lockKey);
  }
}

module.exports = { processPaidOrder };
