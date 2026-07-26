'use strict';

// Webhook-first AutoGoPay payment watcher.
//
// The signed webhook remains the fastest source of truth. This watcher is a
// server-side safety net for Render cold starts, brief network failures, or a
// callback that AutoGoPay could not deliver. Newly-created QRIS invoices are
// checked after one second and then continuously at the configured one-second
// cadence until they become paid, expired, cancelled, or leave waiting_payment.
//
// processPaidOrder() remains the single idempotent payment-acceptance pipeline,
// so a webhook and this watcher may race safely without provisioning twice.

const Order = require('../models/Order');
const autogopay = require('../payments/autogopay');
const { processPaidOrder } = require('./paymentProcessor');

function boundedInt(value, fallback, min, max) {
  const parsed = Number.parseInt(String(value == null ? '' : value), 10);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

// One second is intentionally the hard minimum. A lower value creates request
// overlap and can trigger gateway throttling without improving user-visible
// detection. Operators may raise the interval through the environment.
const FAST_POLL_INTERVAL_MS = boundedInt(process.env.AUTOGOPAY_POLL_MS, 1_000, 1_000, 30_000);
const INITIAL_CHECK_DELAY_MS = 1_000;
const SWEEP_INTERVAL_MS = boundedInt(process.env.AUTOGOPAY_SWEEP_MS, 5_000, 1_000, 60_000);
const MIN_RECHECK_MS = Math.max(850, FAST_POLL_INTERVAL_MS - 150);
const BATCH_LIMIT = boundedInt(process.env.AUTOGOPAY_BATCH_LIMIT, 100, 1, 500);
const CONCURRENCY = boundedInt(process.env.AUTOGOPAY_CONCURRENCY, 8, 1, 25);
const STARTUP_SWEEP_DELAY_MS = 500;

let botRef = null;
let intervalRef = null;
let startupTimerRef = null;
let sweepRunning = false;
const scheduledChecks = new Map();
const inFlightChecks = new Map();

function attachBot(bot) {
  botRef = bot || null;
}

function isPendingStatus(status) {
  return ['pending', 'waiting', 'unpaid', 'created', 'process', 'processing', ''].includes(
    String(status || '').toLowerCase(),
  );
}

function recheckCutoff(now = new Date()) {
  return new Date(now.getTime() - MIN_RECHECK_MS);
}

function pendingQuery(now = new Date()) {
  return {
    status: 'waiting_payment',
    paymentGateway: 'autogopay',
    paymentGatewayRef: { $nin: ['', null] },
    $or: [
      { paymentLastCheckedAt: null },
      { paymentLastCheckedAt: { $exists: false } },
      { paymentLastCheckedAt: { $lte: recheckCutoff(now) } },
    ],
  };
}

async function markCheck(orderId, patch = {}) {
  const safeStatus = String(patch.status || '').slice(0, 80);
  const safeError = String(patch.error || '').slice(0, 300);
  const update = {
    $set: {
      paymentLastCheckedAt: new Date(),
      paymentLastStatus: safeStatus,
      paymentLastError: safeError,
    },
    $inc: { paymentCheckCount: 1 },
  };
  return Order.findByIdAndUpdate(orderId, update).catch(() => null);
}

async function runCheckOne(orderOrId, { bot = botRef, actor = 'autogopay:auto-reconcile' } = {}) {
  const order = orderOrId && orderOrId._id
    ? orderOrId
    : await Order.findById(orderOrId).catch(() => null);

  if (!order) return { ok: false, status: 'not_found' };
  if (order.status !== 'waiting_payment') return { ok: true, status: 'already' };
  if (order.paymentGateway !== 'autogopay' || !order.paymentGatewayRef) {
    return { ok: false, status: 'not_autogopay' };
  }

  const response = await autogopay.getStatus(order.paymentGatewayRef);
  if (!response.ok) {
    await markCheck(order._id, { status: 'check_error', error: response.error || 'status check failed' });
    return {
      ok: false,
      status: 'check_error',
      error: response.error || 'status check failed',
      httpStatus: response.status,
      kind: response.kind,
    };
  }

  const tx = response.transaction || autogopay.parseTransaction(response.data || {});
  const status = tx.status || 'pending';
  await markCheck(order._id, { status, error: '' });

  if (!autogopay.isPaidStatus(status)) {
    if (['expire', 'expired', 'cancel', 'cancelled'].includes(status)) {
      const cancelled = await Order.findOneAndUpdate(
        { _id: order._id, status: 'waiting_payment' },
        { $set: {
          status: 'cancelled',
          paymentLastCheckedAt: new Date(),
          paymentLastStatus: status,
          paymentLastError: '',
        } },
        { new: true },
      ).catch(() => null);
      if (cancelled) {
        require('./provisionQueueCapacityService').release(order._id, 'autogopay_expired').catch(() => {});
      }
      return { ok: true, status: 'cancelled', transaction: tx };
    }
    return { ok: true, status: isPendingStatus(status) ? 'pending' : status, transaction: tx };
  }

  if (!bot) {
    return { ok: false, status: 'bot_not_ready', error: 'Telegram bot belum siap' };
  }

  const result = await processPaidOrder(bot, order._id, {
    gateway: 'autogopay',
    gatewayRef: tx.id || order.paymentGatewayRef,
    actor,
  });

  // A concurrent signed webhook may already own the per-order payment claim.
  if (result.status === 'busy') return { ...result, ok: true };
  return result;
}

// Prevent the initial one-second timer, the recovery sweep, and a webhook-era
// retry from sending overlapping /qris/status requests for the same invoice in
// this process. Cross-process duplicate provisioning remains blocked by the
// MongoDB waiting_payment -> processing atomic claim.
async function checkOne(orderOrId, opts = {}) {
  const id = String(orderOrId && orderOrId._id ? orderOrId._id : orderOrId || '');
  if (!id) return { ok: false, status: 'not_found' };
  const active = inFlightChecks.get(id);
  if (active) return active;

  const task = runCheckOne(orderOrId, opts).finally(() => {
    if (inFlightChecks.get(id) === task) inFlightChecks.delete(id);
  });
  inFlightChecks.set(id, task);
  return task;
}

function shouldContinueWatching(result) {
  if (!result) return true;
  return !['processed', 'already', 'cancelled', 'not_found', 'not_autogopay'].includes(result.status);
}

function nextDelayFor(result) {
  // Back off briefly only when the gateway explicitly rate-limits or the
  // network is failing. Normal pending invoices retain the one-second cadence.
  if (result && Number(result.httpStatus) === 429) return Math.max(3_000, FAST_POLL_INTERVAL_MS);
  if (result && result.status === 'check_error') return Math.max(2_000, FAST_POLL_INTERVAL_MS);
  if (result && result.status === 'bot_not_ready') return Math.max(2_000, FAST_POLL_INTERVAL_MS);
  return FAST_POLL_INTERVAL_MS;
}

function scheduleOrderCheck(orderId, delayMs = INITIAL_CHECK_DELAY_MS) {
  const id = String(orderId || '');
  if (!id) return null;

  const previous = scheduledChecks.get(id);
  if (previous) clearTimeout(previous);

  const timer = setTimeout(async () => {
    scheduledChecks.delete(id);
    let result;
    try {
      result = await checkOne(id, { bot: botRef, actor: 'autogopay:auto-invoice-watch' });
    } catch (error) {
      result = { ok: false, status: 'check_error', error: error && error.message };
      console.error('[autogopay-watcher] active check error:', error && error.message);
    }

    if (shouldContinueWatching(result)) {
      scheduleOrderCheck(id, nextDelayFor(result));
    }
  }, Math.max(1_000, Number(delayMs) || INITIAL_CHECK_DELAY_MS));

  if (typeof timer.unref === 'function') timer.unref();
  scheduledChecks.set(id, timer);
  return timer;
}

async function mapWithConcurrency(items, limit, worker) {
  const queue = items.slice();
  const results = [];
  const count = Math.max(1, Math.min(Number(limit) || 1, queue.length || 1));
  const runners = Array.from({ length: count }, async () => {
    while (queue.length) {
      const item = queue.shift();
      try { results.push(await worker(item)); }
      catch (error) {
        results.push({ ok: false, status: 'error', error: error && error.message ? error.message : String(error) });
      }
    }
  });
  await Promise.all(runners);
  return results;
}

async function sweep({ bot = botRef, limit = BATCH_LIMIT } = {}) {
  if (sweepRunning) return { ok: true, status: 'busy', scanned: 0, processed: 0 };
  sweepRunning = true;
  try {
    const orders = await Order.find(pendingQuery(new Date()))
      .sort({ paymentLastCheckedAt: 1, createdAt: 1 })
      .limit(Math.max(1, Number(limit) || BATCH_LIMIT));

    const results = await mapWithConcurrency(orders, CONCURRENCY, async (order) => {
      const result = await checkOne(order, { bot });
      if (shouldContinueWatching(result)) scheduleOrderCheck(order._id, nextDelayFor(result));
      return result;
    });
    return {
      ok: true,
      status: 'completed',
      scanned: orders.length,
      processed: results.filter((item) => ['processed', 'already'].includes(item.status)).length,
      pending: results.filter((item) => item.status === 'pending').length,
      failed: results.filter((item) => item.ok === false && item.status !== 'busy').length,
      results,
    };
  } finally {
    sweepRunning = false;
  }
}

function start(bot, intervalMs = SWEEP_INTERVAL_MS) {
  attachBot(bot);
  if (intervalRef) return intervalRef;

  // Catch payments completed while Render was restarting or sleeping, then
  // promote every still-pending invoice into its own one-second active watch.
  startupTimerRef = setTimeout(() => {
    startupTimerRef = null;
    sweep({ bot: botRef }).catch((error) =>
      console.error('[autogopay-watcher] startup sweep error:', error && error.message));
  }, STARTUP_SWEEP_DELAY_MS);
  if (typeof startupTimerRef.unref === 'function') startupTimerRef.unref();

  intervalRef = setInterval(() => {
    sweep({ bot: botRef }).catch((error) =>
      console.error('[autogopay-watcher] recovery sweep error:', error && error.message));
  }, Math.max(1_000, Number(intervalMs) || SWEEP_INTERVAL_MS));
  if (typeof intervalRef.unref === 'function') intervalRef.unref();
  return intervalRef;
}

function stop() {
  if (startupTimerRef) clearTimeout(startupTimerRef);
  startupTimerRef = null;
  if (intervalRef) clearInterval(intervalRef);
  intervalRef = null;
  for (const timer of scheduledChecks.values()) clearTimeout(timer);
  scheduledChecks.clear();
}

module.exports = {
  FAST_POLL_INTERVAL_MS,
  INITIAL_CHECK_DELAY_MS,
  SWEEP_INTERVAL_MS,
  MIN_RECHECK_MS,
  BATCH_LIMIT,
  CONCURRENCY,
  attachBot,
  pendingQuery,
  checkOne,
  sweep,
  scheduleOrderCheck,
  start,
  stop,
  _isPendingStatus: isPendingStatus,
  _shouldContinueWatching: shouldContinueWatching,
  _nextDelayFor: nextDelayFor,
};
