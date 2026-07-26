// Express routes for payment webhooks (mounted from src/app.js).
//
// AutoGoPay's official callback URL example is exactly /webhook. The legacy
// /webhook/autogopay route remains available so existing deployments do not
// break, but the canonical URL shown to the admin is /webhook.
const express = require('express');
const paymentConfig = require('../services/paymentConfigService');
const Order = require('../models/Order');
const autogopay = require('../payments/autogopay');
const audit = require('../services/auditService');
const { processPaidOrder } = require('../services/paymentProcessor');

const AUTOGOPAY_PATHS = ['/webhook', '/webhook/autogopay'];

// Duplicate delivery is handled by the persistent, idempotent processPaidOrder pipeline.

function resolveBot(botOrGetter) {
  return typeof botOrGetter === 'function' ? botOrGetter() : botOrGetter;
}

async function waitForBot(botOrGetter, timeoutMs = 30_000) {
  const started = Date.now();
  let bot = resolveBot(botOrGetter);
  while (!bot && typeof botOrGetter === 'function' && Date.now() - started < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    bot = resolveBot(botOrGetter);
  }
  return bot;
}

function validPaidStatus(status) {
  return autogopay.isPaidStatus(status);
}

async function resolveOrder(body) {
  const tx = autogopay.parseTransaction(body);
  let order = tx.externalId ? await Order.findById(tx.externalId).catch(() => null) : null;
  if (!order && tx.id) {
    order = await Order.findOne({
      paymentGateway: 'autogopay',
      paymentGatewayRef: String(tx.id),
    }).catch(() => null);
  }
  return order;
}

async function processAutogopayEvent(botOrGetter, body) {
  const tx = autogopay.parseTransaction(body);
  const eventId = String(tx.id || body.event_id || '');
  const status = tx.status;

  console.log('[webhook:autogopay] accepted', {
    event: body.event || '',
    id: eventId,
    status,
  });

  // Dashboard verification may send a signed probe that does not belong to an
  // order. That is a valid webhook request and must not be answered with 404.
  if (!eventId) {
    await audit.log('payment.webhook.probe', {
      actor: 'webhook:autogopay',
      message: body.event || 'signed callback probe',
    }).catch(() => {});
    return { ok: true, status: 'probe' };
  }

  const order = await resolveOrder(body);
  if (!order) {
    console.warn('[webhook:autogopay] valid signed callback has no local order:', eventId);
    await audit.log('payment.webhook.unmatched', {
      actor: 'webhook:autogopay',
      refId: eventId,
      message: `event=${body.event || '-'} status=${status || '-'}`,
    }).catch(() => {});
    return { ok: true, status: 'unmatched' };
  }

  // Optional amount cross-check. AutoGoPay sends an integer IDR amount. A
  // mismatched amount is never allowed to mark an order as paid.
  const hasCallbackAmount = tx.amount !== '' && tx.amount !== null && tx.amount !== undefined;
  const callbackAmount = Number(tx.amount);
  const expectedAmount = Number(order.total);
  if (hasCallbackAmount && Number.isFinite(callbackAmount) && Number.isFinite(expectedAmount)
      && callbackAmount !== expectedAmount) {
    const reason = `amount mismatch tx=${callbackAmount} order=${expectedAmount}`;
    console.error('[webhook:autogopay]', reason, eventId);
    return { ok: false, status: 'amount_mismatch', error: reason };
  }

  if (!validPaidStatus(status)) {
    return { ok: true, status: status || 'ignored' };
  }

  const bot = await waitForBot(botOrGetter);
  if (!bot) {
    return { ok: false, status: 'bot_not_ready', error: 'Telegram bot belum siap saat callback diterima' };
  }

  const result = await processPaidOrder(bot, order._id, {
    gateway: 'autogopay',
    gatewayRef: eventId || order.paymentGatewayRef,
    actor: 'webhook:autogopay',
  });
  console.log('[webhook:autogopay] processPaidOrder ->', result.status);
  // A second concurrent callback may see the per-order lock as busy while the
  // first callback is already doing the real work. Treat that as accepted.
  if (result.status === 'busy') return { ...result, ok: true };
  return result;
}

function router(botOrGetter) {
  const r = express.Router();

  // Preserve exact bytes for HMAC verification. This middleware is mounted
  // before Telegram and provider routes, just as in prior revisions.
  r.use(express.json({
    limit: '1mb',
    verify: (req, _res, buf) => { req.rawBody = Buffer.from(buf); },
  }));

  r.get('/webhook/status', async (_req, res) => {
    const list = await paymentConfig.listAll();
    const providers = list.map((item) => ({
      provider: item.provider,
      enabled: Boolean(item.enabled),
      lastCallbackAt: item.lastCallbackAt || null,
      successCount: Number(item.successCount || 0),
      failedCount: Number(item.failedCount || 0),
      lastTestAt: item.lastTestAt || null,
      lastTestOk: Boolean(item.lastTestOk),
    }));
    res.json({ ok: true, providers });
  });

  // A simple GET/HEAD readiness response makes the configured URL testable in
  // a browser and by the admin panel. Real callbacks still require POST plus a
  // valid HMAC signature.
  const readiness = (_req, res) => res.status(200).json({
    success: true,
    provider: 'autogopay',
    endpoint: '/webhook',
    accepts: 'POST',
  });
  for (const path of AUTOGOPAY_PATHS) {
    r.get(path, readiness);
    r.head(path, (_req, res) => res.sendStatus(200));
  }

  r.get('/payment/success', (_req, res) => {
    res.status(200).type('html').send(`<!doctype html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pembayaran Diterima</title></head><body style="font-family:system-ui;padding:32px;text-align:center">
<h2>✅ Pembayaran diterima</h2><p>VPS/RDP diproses otomatis. Silakan kembali ke Telegram dan tunggu kredensial dikirim oleh bot.</p>
</body></html>`);
  });

  const handleAutogopay = async (req, res) => {
    try {
      const cfg = await paymentConfig.get('autogopay');
      const verification = autogopay.verifyWebhook(req.rawBody || Buffer.alloc(0), req.headers, cfg);
      if (!verification.ok) {
        console.warn('[webhook:autogopay] rejected:', verification.reason);
        await paymentConfig.markCallback('autogopay', false, verification.reason).catch(() => {});
        return res.status(401).json({ success: false, error: verification.reason });
      }

      // AutoGoPay requires HTTP 200 within 10 seconds. Acknowledge immediately
      // after signature verification, then run order matching/provisioning in
      // the background. Unknown verification transaction IDs also remain 200.
      res.status(200).json({ success: true });

      const body = req.body || {};
      setImmediate(async () => {
        try {
          const result = await processAutogopayEvent(botOrGetter, body);
          if (result && result.ok === false) {
            await paymentConfig.markCallback('autogopay', false, result.error || result.status || 'processing failed').catch(() => {});
          } else {
            await paymentConfig.markCallback('autogopay', true).catch(() => {});
          }
        } catch (error) {
          const message = error && error.message ? error.message : String(error);
          console.error('[webhook:autogopay] background processing error:', message);
          await paymentConfig.markCallback('autogopay', false, message).catch(() => {});
        }
      });
      return undefined;
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      console.error('[webhook:autogopay] handler error:', message);
      if (!res.headersSent) return res.status(500).json({ success: false, error: 'internal error' });
      return undefined;
    }
  };

  for (const path of AUTOGOPAY_PATHS) {
    r.post(path, handleAutogopay);
  }

  return r;
}

module.exports = {
  AUTOGOPAY_PATHS,
  router,
  processAutogopayEvent,
  validPaidStatus,
};
