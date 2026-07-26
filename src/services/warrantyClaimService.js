const crypto = require('crypto');
const Order = require('../models/Order');
const WarrantyClaim = require('../models/WarrantyClaim');
const settingService = require('./settingService');
const { resolveWarranty } = require('./warrantyService');
const { parseReplaceLimit, UNLIMITED_REPLACE } = require('../utils/warrantyClaimPolicy');

const SERVICE_STATUSES = ['success', 'rdp_completed'];
const ACTIVE_CLAIM_STATUSES = ['pending', 'processing'];

function adminQueueFilter() {
  return {
    $or: [
      { status: { $in: ACTIVE_CLAIM_STATUSES } },
      { status: 'completed', deliveryStatus: 'failed' },
    ],
  };
}

class ClaimError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ClaimError';
    this.code = code;
  }
}

function replaceUsedOf(order) {
  return Math.max(0, Number.parseInt(String(order && order.replaceUsed || 0), 10) || 0);
}

function replaceLimitOf(order, settings) {
  const numericSnapshot = parseReplaceLimit(order && order.replaceLimit);
  if (numericSnapshot !== 0) return numericSnapshot;
  // Legacy invoices did not have a numeric entitlement snapshot. Resolve them
  // from the new per-package policy first, then fall back to their old text.
  const liveText = order && settings
    ? settingService.replaceOf(settings, order.category, order.tier)
    : '';
  const liveLimit = parseReplaceLimit(liveText);
  if (liveLimit !== 0) return liveLimit;
  return parseReplaceLimit(order && order.replace);
}

function isUnlimitedLimit(value) {
  return Number(value) === UNLIMITED_REPLACE;
}

function productLabelOf(order) {
  if (order && order.productName) return String(order.productName);
  const category = String(order && order.category || 'vps').toUpperCase();
  const tier = String(order && order.tier || '-').toUpperCase();
  return `${category} ${tier}`;
}

function claimNumber() {
  const now = new Date(Date.now() + (7 * 60 * 60 * 1000));
  const yy = String(now.getUTCFullYear()).slice(-2);
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const tail = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `CLM-${yy}${mm}${dd}-${tail}`;
}

function assertOrderOwner(order, userId) {
  if (!order || String(order.userId) !== String(userId)) {
    throw new ClaimError('ORDER_NOT_FOUND', 'Layanan tidak ditemukan.');
  }
}

function evaluateOrder(order, settings, activeClaim = null, now = new Date()) {
  const warranty = resolveWarranty(settings, order, null, now);
  const replaceLimit = replaceLimitOf(order, settings);
  const replaceUsed = replaceUsedOf(order);
  const serviceReady = SERVICE_STATUSES.includes(String(order && order.status || ''));
  const replaceUnlimited = isUnlimitedLimit(replaceLimit);
  const hasQuota = replaceUnlimited || replaceLimit > replaceUsed;
  return {
    order,
    warranty,
    replaceLimit,
    replaceUsed,
    replaceUnlimited,
    remaining: replaceUnlimited ? null : Math.max(0, replaceLimit - replaceUsed),
    activeClaim,
    serviceReady,
    eligible: serviceReady && warranty.active && hasQuota && !activeClaim,
  };
}

async function listUserOptions(userId) {
  const [orders, settings] = await Promise.all([
    Order.find({
      userId: String(userId),
      status: { $in: SERVICE_STATUSES },
    }).sort({ paidAt: -1, createdAt: -1 }).lean(),
    settingService.getSettings(),
  ]);
  const orderIds = orders.map((order) => String(order._id));
  const activeClaims = orderIds.length
    ? await WarrantyClaim.find({
      orderId: { $in: orderIds },
      status: { $in: ACTIVE_CLAIM_STATUSES },
    }).sort({ submittedAt: 1 }).lean()
    : [];
  const byOrder = new Map(activeClaims.map((claim) => [String(claim.orderId), claim]));
  const evaluated = orders.map((order) => evaluateOrder(order, settings, byOrder.get(String(order._id)) || null));
  return {
    claimable: evaluated.filter((entry) => entry.eligible),
    active: evaluated.filter((entry) => entry.activeClaim),
    unavailable: evaluated.filter((entry) => !entry.eligible && !entry.activeClaim),
  };
}

async function getUserOrderEligibility(userId, orderId) {
  const [order, settings, activeClaim] = await Promise.all([
    Order.findById(orderId).lean(),
    settingService.getSettings(),
    WarrantyClaim.findOne({
      orderId: String(orderId),
      status: { $in: ACTIVE_CLAIM_STATUSES },
    }).lean(),
  ]);
  assertOrderOwner(order, userId);
  return evaluateOrder(order, settings, activeClaim);
}

function eligibilityError(entry) {
  if (!entry.serviceReady) return new ClaimError('SERVICE_NOT_READY', 'Layanan belum selesai atau sudah tidak aktif.');
  if (!entry.warranty.active) return new ClaimError('WARRANTY_EXPIRED', 'Masa garansi layanan ini sudah berakhir.');
  if (entry.replaceLimit === 0) return new ClaimError('NO_REPLACE_POLICY', 'Paket ini tidak memiliki kuota replace.');
  if (!entry.replaceUnlimited && entry.replaceUsed >= entry.replaceLimit) return new ClaimError('REPLACE_EXHAUSTED', 'Kuota replace layanan ini sudah habis.');
  if (entry.activeClaim) return new ClaimError('ACTIVE_CLAIM_EXISTS', 'Claim untuk invoice ini masih menunggu atau sedang diproses.');
  return new ClaimError('NOT_ELIGIBLE', 'Layanan ini belum dapat diklaim.');
}

async function createClaim(userId, orderId) {
  const entry = await getUserOrderEligibility(userId, orderId);
  if (!entry.eligible) throw eligibilityError(entry);
  const order = entry.order;
  // Freeze the resolved package entitlement on legacy orders at their first
  // claim so later admin setting changes cannot move quota between invoices.
  if (parseReplaceLimit(order.replaceLimit) === 0) {
    await Order.updateOne({ _id: order._id, $or: [{ replaceLimit: { $exists: false } }, { replaceLimit: 0 }] }, {
      $set: { replaceLimit: entry.replaceLimit },
    }).catch(() => {});
  }
  const payload = {
    orderId: String(order._id),
    invoice: order.invoice,
    userId: String(order.userId),
    username: order.username || '',
    name: order.name || '',
    category: order.category,
    tier: order.tier,
    productName: productLabelOf(order),
    status: 'pending',
    activeOrderKey: String(order._id),
    replaceLimitSnapshot: entry.replaceLimit,
    replaceUsedBefore: entry.replaceUsed,
    warrantyEndsAt: entry.warranty.endsAt,
    submittedAt: new Date(),
  };

  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      return await WarrantyClaim.create({ ...payload, claimNo: claimNumber() });
    } catch (error) {
      if (error && error.code === 11000) {
        const existing = await WarrantyClaim.findOne({
          orderId: String(order._id),
          status: { $in: ACTIVE_CLAIM_STATUSES },
        });
        if (existing) throw new ClaimError('ACTIVE_CLAIM_EXISTS', 'Claim untuk invoice ini masih aktif.');
        continue;
      }
      throw error;
    }
  }
  throw new ClaimError('CLAIM_NUMBER_FAILED', 'Nomor claim gagal dibuat. Silakan coba lagi.');
}

async function getUserClaim(userId, claimId) {
  const claim = await WarrantyClaim.findById(claimId).lean();
  if (!claim || String(claim.userId) !== String(userId)) {
    throw new ClaimError('CLAIM_NOT_FOUND', 'Claim tidak ditemukan.');
  }
  return claim;
}

async function countActiveClaims() {
  return WarrantyClaim.countDocuments(adminQueueFilter());
}

async function listAdminClaims(page = 1, pageSize = 6) {
  const filter = adminQueueFilter();
  const total = await WarrantyClaim.countDocuments(filter);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages);
  const items = await WarrantyClaim.find(filter)
    .sort({ status: 1, submittedAt: 1 })
    .skip((safePage - 1) * pageSize)
    .limit(pageSize)
    .lean();
  return { items, total, totalPages, page: safePage };
}

async function getClaimWithOrder(claimId) {
  const claim = await WarrantyClaim.findById(claimId).lean();
  if (!claim) throw new ClaimError('CLAIM_NOT_FOUND', 'Claim tidak ditemukan.');
  const [order, settings] = await Promise.all([
    Order.findById(claim.orderId).lean(),
    settingService.getSettings(),
  ]);
  if (!order) throw new ClaimError('ORDER_NOT_FOUND', 'Order claim tidak ditemukan.');
  return { claim, order, eligibility: evaluateOrder(order, settings, claim.status === 'pending' || claim.status === 'processing' ? claim : null) };
}

function actorLabel(from) {
  if (!from) return 'admin';
  return from.username ? `@${from.username} (${from.id})` : String(from.id || 'admin');
}

async function startProcessing(claimId, admin) {
  const claim = await WarrantyClaim.findOneAndUpdate({
    _id: claimId,
    status: 'pending',
  }, {
    $set: {
      status: 'processing',
      processingAt: new Date(),
      processingBy: actorLabel(admin),
    },
  }, { new: true });
  if (claim) return claim;
  const existing = await WarrantyClaim.findById(claimId);
  if (!existing) throw new ClaimError('CLAIM_NOT_FOUND', 'Claim tidak ditemukan.');
  if (existing.status === 'processing') return existing;
  throw new ClaimError('CLAIM_NOT_PENDING', 'Claim ini sudah tidak berada di antrean menunggu.');
}

async function rejectClaim(claimId, admin, reason) {
  const cleanReason = String(reason || '').trim().slice(0, 500);
  if (!cleanReason) throw new ClaimError('REASON_REQUIRED', 'Alasan penolakan wajib diisi.');
  const claim = await WarrantyClaim.findOneAndUpdate({
    _id: claimId,
    status: { $in: ACTIVE_CLAIM_STATUSES },
  }, {
    $set: {
      status: 'rejected',
      rejectedAt: new Date(),
      rejectedBy: actorLabel(admin),
      rejectReason: cleanReason,
    },
    $unset: { activeOrderKey: 1 },
  }, { new: true });
  if (!claim) throw new ClaimError('CLAIM_NOT_ACTIVE', 'Claim sudah selesai atau sudah ditolak.');
  return claim;
}

function credentialSummary(credentials) {
  if (!credentials || !credentials.ip) return '';
  return [
    `IP: ${credentials.ip}`,
    `Username: ${credentials.username}`,
    `Password: ${credentials.password}`,
    `Port: ${credentials.port}`,
  ].join('\n');
}

function normalizeReplacementPayload(replacement) {
  const source = typeof replacement === 'string'
    ? { message: replacement }
    : (replacement || {});
  const credentials = source.credentials || source;
  const hasCredentials = Boolean(
    credentials
    && credentials.ip
    && credentials.username
    && credentials.password
    && Number(credentials.port) > 0,
  );
  const structured = hasCredentials ? {
    ip: String(credentials.ip).trim(),
    username: String(credentials.username).trim(),
    password: String(credentials.password),
    port: Number(credentials.port),
  } : null;
  const message = String(source.message || credentialSummary(structured) || '').trim();
  if (!message) throw new ClaimError('REPLACEMENT_MESSAGE_REQUIRED', 'Pesan untuk user tidak boleh kosong.');
  if (message.length > 3500) throw new ClaimError('REPLACEMENT_MESSAGE_TOO_LONG', 'Pesan maksimal 3500 karakter.');
  return { message, credentials: structured };
}

async function prepareClaimDelivery(claimId, replacement) {
  const payload = normalizeReplacementPayload(replacement);
  const set = {
    replacementMessage: payload.message,
    deliveryStatus: '',
    deliveredAt: null,
    deliveryError: '',
  };
  if (payload.credentials) {
    set.replacementIp = payload.credentials.ip;
    set.replacementUsername = payload.credentials.username;
    set.replacementPassword = payload.credentials.password;
    set.replacementPort = payload.credentials.port;
  }
  const update = { $set: set };
  if (!payload.credentials) {
    update.$unset = {
      replacementIp: 1,
      replacementUsername: 1,
      replacementPassword: 1,
      replacementPort: 1,
    };
  }
  const claim = await WarrantyClaim.findOneAndUpdate({
    _id: claimId,
    status: 'processing',
  }, update, { new: true });
  if (claim) return claim;
  const existing = await WarrantyClaim.findById(claimId);
  if (!existing) throw new ClaimError('CLAIM_NOT_FOUND', 'Claim tidak ditemukan.');
  if (existing.status === 'completed') return existing;
  throw new ClaimError('CLAIM_NOT_PROCESSING', 'Claim harus berstatus sedang diproses.');
}

async function finalizeDeliveredClaim(claimId, admin) {
  const claim = await WarrantyClaim.findById(claimId);
  if (!claim) throw new ClaimError('CLAIM_NOT_FOUND', 'Claim tidak ditemukan.');
  if (claim.status === 'completed') return claim;
  if (claim.status !== 'processing') throw new ClaimError('CLAIM_NOT_PROCESSING', 'Claim harus berstatus sedang diproses.');
  if (!String(claim.replacementMessage || '').trim()) {
    throw new ClaimError('REPLACEMENT_MESSAGE_REQUIRED', 'Pesan replace belum diisi.');
  }

  const [order, settings] = await Promise.all([
    Order.findById(claim.orderId),
    settingService.getSettings(),
  ]);
  if (!order) throw new ClaimError('ORDER_NOT_FOUND', 'Order claim tidak ditemukan.');

  // A claim submitted during the warranty period remains valid while an admin
  // is processing it, even if the calendar warranty expires in the meantime.
  const submittedAt = new Date(claim.submittedAt);
  const warrantyEndsAt = new Date(claim.warrantyEndsAt);
  if (Number.isNaN(submittedAt.getTime()) || Number.isNaN(warrantyEndsAt.getTime()) || submittedAt > warrantyEndsAt) {
    throw new ClaimError('WARRANTY_EXPIRED', 'Claim diajukan setelah masa garansi berakhir.');
  }

  const snapshotLimit = parseReplaceLimit(claim.replaceLimitSnapshot);
  const limit = snapshotLimit !== 0 ? snapshotLimit : replaceLimitOf(order, settings);
  if (limit === 0) throw new ClaimError('NO_REPLACE_POLICY', 'Kuota replace paket tidak tersedia.');
  const unlimited = isUnlimitedLimit(limit);
  const claimKey = String(claim._id);
  const replacementPatch = {
    replaceLimit: limit,
    lastWarrantyClaimId: claimKey,
    lastReplacedAt: new Date(),
  };

  // Free text is always accepted. When the message also follows the legacy
  // four-line credential format, keep updating instance metadata as before.
  if (claim.replacementIp) {
    replacementPatch.publicIp = claim.replacementIp;
    replacementPatch.generatedPassword = claim.replacementPassword;
    replacementPatch.credentials = credentialSummary({
      ip: claim.replacementIp,
      username: claim.replacementUsername,
      password: claim.replacementPassword,
      port: claim.replacementPort,
    });
    if (order.category === 'rdp') replacementPatch.rdpPublicIp = claim.replacementIp;
  }

  const consumeFilter = {
    _id: order._id,
    warrantyClaimIds: { $ne: claimKey },
  };
  if (!unlimited) consumeFilter.$expr = { $lt: [{ $ifNull: ['$replaceUsed', 0] }, limit] };

  let updatedOrder = await Order.findOneAndUpdate(consumeFilter, {
    $inc: { replaceUsed: 1 },
    $addToSet: { warrantyClaimIds: claimKey },
    $set: replacementPatch,
  }, { new: true });

  if (!updatedOrder) {
    updatedOrder = await Order.findById(order._id);
    const alreadyConsumed = (updatedOrder && updatedOrder.warrantyClaimIds || []).map(String).includes(claimKey);
    if (!alreadyConsumed) throw new ClaimError('REPLACE_EXHAUSTED', 'Kuota replace invoice ini sudah habis.');
  }

  return WarrantyClaim.findByIdAndUpdate(claim._id, {
    $set: {
      status: 'completed',
      completedAt: new Date(),
      completedBy: actorLabel(admin),
      deliveryStatus: 'sent',
      deliveredAt: new Date(),
      deliveryError: '',
    },
    $unset: { activeOrderKey: 1 },
  }, { new: true });
}

// Backward-compatible helper for internal callers/tests. The interactive admin
// flow uses prepare -> Telegram delivery -> finalize so quota is consumed only
// after the replacement message has actually been sent successfully.
async function completeClaim(claimId, admin, replacement) {
  await prepareClaimDelivery(claimId, replacement);
  return finalizeDeliveredClaim(claimId, admin);
}

async function markDelivery(claimId, ok, errorMessage = '') {
  return WarrantyClaim.findByIdAndUpdate(claimId, {
    $set: {
      deliveryStatus: ok ? 'sent' : 'failed',
      deliveredAt: ok ? new Date() : null,
      deliveryError: ok ? '' : String(errorMessage || 'Pengiriman gagal').slice(0, 500),
    },
  }, { new: true });
}

module.exports = {
  ClaimError,
  SERVICE_STATUSES,
  ACTIVE_CLAIM_STATUSES,
  adminQueueFilter,
  parseReplaceLimit,
  replaceUsedOf,
  replaceLimitOf,
  isUnlimitedLimit,
  productLabelOf,
  evaluateOrder,
  listUserOptions,
  getUserOrderEligibility,
  createClaim,
  getUserClaim,
  countActiveClaims,
  listAdminClaims,
  getClaimWithOrder,
  startProcessing,
  rejectClaim,
  normalizeReplacementPayload,
  prepareClaimDelivery,
  finalizeDeliveredClaim,
  completeClaim,
  markDelivery,
};
