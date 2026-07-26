'use strict';

// Models are loaded lazily. Production loads the normal Mongoose models;
// dependency-light unit tests can still exercise the payment/queue pipeline
// without installing MongoDB packages and simply use the safe skipped mode.
let ProvisionQueueState = null;
let Order = null;

function loadModels() {
  if (ProvisionQueueState && Order) return true;
  try {
    ProvisionQueueState = require('../models/ProvisionQueueState');
    Order = require('../models/Order');
    return true;
  } catch (_) {
    return false;
  }
}

// Business requirement: never allow more than ten customers to wait for a
// provisioning token. Waiting-payment invoices reserve a potential queue slot,
// so simultaneous QRIS payments cannot overflow the paid queue.
const MAX_WAITING = 10;
const STATE_ID = 'global';
const LIVE_WAITING_OR = [
  { status: 'waiting_payment' },
  { status: { $in: ['processing', 'rdp_processing'] }, provisionStatus: 'queued' },
];

function dbReady() {
  return Boolean(loadModels() && ProvisionQueueState.db && ProvisionQueueState.db.readyState === 1);
}

async function ensureState() {
  try {
    await ProvisionQueueState.updateOne(
      { _id: STATE_ID },
      { $setOnInsert: { slots: [] } },
      { upsert: true },
    );
  } catch (error) {
    // Two Render instances can create the singleton at the same instant.
    // E11000 only means the other instance won that harmless race.
    if (!error || Number(error.code) !== 11000) throw error;
  }
}

async function reserve(orderOrId, meta = {}) {
  if (!dbReady()) return { ok: true, skipped: true, max: MAX_WAITING };
  const orderId = String(orderOrId && orderOrId._id ? orderOrId._id : orderOrId || '');
  if (!orderId) return { ok: false, reason: 'invalid_order', max: MAX_WAITING };
  const userId = String(meta.userId || (orderOrId && orderOrId.userId) || '');
  const invoice = String(meta.invoice || (orderOrId && orderOrId.invoice) || '');

  await ensureState();
  const existing = await ProvisionQueueState.findOne({ _id: STATE_ID, 'slots.orderId': orderId }).lean();
  if (existing) {
    const index = existing.slots.findIndex((slot) => String(slot.orderId) === orderId);
    return { ok: true, existing: true, position: index + 1, used: existing.slots.length, max: MAX_WAITING };
  }

  const updated = await ProvisionQueueState.findOneAndUpdate(
    {
      _id: STATE_ID,
      'slots.orderId': { $ne: orderId },
      $expr: { $lt: [{ $size: { $ifNull: ['$slots', []] } }, MAX_WAITING] },
    },
    {
      $push: { slots: { orderId, userId, invoice, reservedAt: new Date() } },
    },
    { new: true },
  ).lean();

  if (!updated) {
    const current = await ProvisionQueueState.findById(STATE_ID).lean();
    const duplicateIndex = current && current.slots
      ? current.slots.findIndex((slot) => String(slot.orderId) === orderId)
      : -1;
    if (duplicateIndex >= 0) {
      return { ok: true, existing: true, position: duplicateIndex + 1, used: current.slots.length, max: MAX_WAITING };
    }
    return { ok: false, reason: 'queue_full', used: current && current.slots ? current.slots.length : MAX_WAITING, max: MAX_WAITING };
  }

  const position = updated.slots.findIndex((slot) => String(slot.orderId) === orderId) + 1;
  await Order.findByIdAndUpdate(orderId, {
    $set: { queueSlotReservedAt: new Date(), queueSlotReleasedAt: null },
  }).catch(() => {});
  return { ok: true, position, used: updated.slots.length, max: MAX_WAITING };
}

async function release(orderOrId, reason = '') {
  if (!dbReady()) return { ok: true, skipped: true };
  const orderId = String(orderOrId && orderOrId._id ? orderOrId._id : orderOrId || '');
  if (!orderId) return { ok: false, reason: 'invalid_order' };
  const result = await ProvisionQueueState.findByIdAndUpdate(
    STATE_ID,
    { $pull: { slots: { orderId } } },
    { new: true },
  ).lean().catch(() => null);
  await Order.findByIdAndUpdate(orderId, {
    $set: { queueSlotReleasedAt: new Date(), queueSlotReleaseReason: String(reason || '').slice(0, 120) },
  }).catch(() => {});
  return { ok: true, used: result && result.slots ? result.slots.length : 0, max: MAX_WAITING };
}

async function stats() {
  if (!dbReady()) return { used: 0, available: MAX_WAITING, max: MAX_WAITING };
  await cleanupStale();
  const state = await ProvisionQueueState.findById(STATE_ID).lean();
  const used = state && Array.isArray(state.slots) ? state.slots.length : 0;
  return { used, available: Math.max(0, MAX_WAITING - used), max: MAX_WAITING };
}

async function cleanupStale() {
  if (!dbReady()) return { released: 0 };
  await ensureState();
  const state = await ProvisionQueueState.findById(STATE_ID).lean();
  const slots = state && Array.isArray(state.slots) ? state.slots : [];
  if (!slots.length) return { released: 0 };
  const ids = slots.map((slot) => slot.orderId);
  const live = await Order.find({
    _id: { $in: ids },
    $or: LIVE_WAITING_OR,
  }).select({ _id: 1 }).lean();
  const keep = new Set(live.map((row) => String(row._id)));
  const stale = ids.filter((id) => !keep.has(String(id)));
  if (!stale.length) return { released: 0 };
  await ProvisionQueueState.findByIdAndUpdate(STATE_ID, {
    $pull: { slots: { orderId: { $in: stale } } },
  });
  return { released: stale.length };
}


async function backfillActiveReservations({ limit = MAX_WAITING } = {}) {
  if (!dbReady()) return { reserved: 0, skipped: true };
  await cleanupStale();
  const cap = Math.max(1, Math.min(MAX_WAITING, Number(limit) || MAX_WAITING));

  // Paid queued orders always receive priority during a deployment/restart.
  // Remaining capacity is then filled by still-unpaid invoices.
  const paidQueued = await Order.find({
    status: { $in: ['processing', 'rdp_processing'] },
    provisionStatus: 'queued',
  }).sort({ queueEnqueuedAt: 1, paidAt: 1, createdAt: 1 }).limit(cap);
  const remaining = Math.max(0, cap - paidQueued.length);
  const waitingPayment = remaining
    ? await Order.find({ status: 'waiting_payment' }).sort({ createdAt: 1 }).limit(remaining)
    : [];

  let reserved = 0;
  for (const order of [...paidQueued, ...waitingPayment]) {
    const result = await reserve(order);
    if (result.ok) reserved += 1;
  }
  return { reserved };
}

module.exports = { MAX_WAITING, reserve, release, stats, cleanupStale, backfillActiveReservations };
