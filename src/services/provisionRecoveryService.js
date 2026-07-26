'use strict';

const Order = require('../models/Order');
const ProviderApi = require('../models/ProviderApi');
const providers = require('../providers');
const providerService = require('./providerService');
const lease = require('./provisionLeaseService');

const RECOVERY_GRACE_MS = Math.max(
  lease.LEASE_MS + 30_000,
  Number(process.env.PROVISION_RECOVERY_GRACE_MS || 5 * 60 * 1000),
);

const ACTIVE_RECOVERY_STATUSES = Object.freeze({
  vps: new Set(['processing']),
  rdp: new Set(['rdp_processing']),
});

/**
 * Startup recovery is deliberately fail-closed. A legacy/stale row with only
 * status=processing must never create infrastructure merely because the bot
 * restarted. The order must carry explicit paid + provisioning-intent markers
 * written by the current payment/reward pipeline.
 */
function isRecoveryEligible(order, now = new Date()) {
  if (!order || !order._id) return false;
  const category = String(order.category || '');
  const allowed = ACTIVE_RECOVERY_STATUSES[category];
  if (!allowed || !allowed.has(String(order.status || ''))) return false;
  if (order.autoProvision !== true) return false;
  if (!order.paidAt || !order.provisionRequestedAt) return false;
  if (String(order.purchasePreflightStatus || '') !== 'passed') return false;
  const provisionStatus = String(order.provisionStatus || '').trim();
  // Durable queued orders are owned by provisionQueue.restoreQueuedOrders().
  // They have no provider resource to clean and must not be mislabeled as a
  // crashed worker merely because they waited longer than the recovery grace.
  if (!provisionStatus || ['queued', 'success', 'failed'].includes(provisionStatus)) return false;
  if (order.vpsInstanceId || order.credentials) return false;

  const requestedMs = new Date(order.provisionRequestedAt).getTime();
  if (!Number.isFinite(requestedMs)) return false;
  if (now.getTime() - requestedMs < RECOVERY_GRACE_MS) return false;

  const leaseUntilMs = order.provisionLeaseUntil
    ? new Date(order.provisionLeaseUntil).getTime()
    : 0;
  if (Number.isFinite(leaseUntilMs) && leaseUntilMs > now.getTime()) return false;
  return true;
}

function recoveryQuery(now = new Date()) {
  const cutoff = new Date(now.getTime() - RECOVERY_GRACE_MS);
  return {
    autoProvision: true,
    paidAt: { $ne: null },
    provisionRequestedAt: { $ne: null, $lte: cutoff },
    purchasePreflightStatus: 'passed',
    credentials: { $in: ['', null] },
    vpsInstanceId: { $in: ['', null] },
    provisionStatus: { $nin: ['', 'queued', 'success', 'failed'] },
    $and: [
      { $or: [
        { category: 'vps', status: 'processing' },
        { category: 'rdp', status: 'rdp_processing' },
      ] },
      { $or: [
        { provisionLeaseUntil: null },
        { provisionLeaseUntil: { $lt: now } },
      ] },
    ],
  };
}

function cleanScalar(value, max = 300) {
  if (value == null) return '';
  return String(value).slice(0, max);
}

/**
 * Persist only the minimum non-secret provider fields required for cleanup.
 * Passwords, API tokens, private-key contents, and full provider payloads are
 * deliberately excluded.
 */
function buildCleanupContext(result = {}) {
  const raw = result && result.raw && typeof result.raw === 'object' ? result.raw : {};
  const safeRaw = {};
  for (const key of ['rg', 'vmName', 'keyName', 'dropletId', 'linodeId']) {
    if (raw[key] != null && raw[key] !== '') safeRaw[key] = cleanScalar(raw[key]);
  }
  return {
    instanceId: cleanScalar(result.instanceId),
    region: cleanScalar(result.region),
    sshKeyName: cleanScalar(result.sshKeyName),
    generatedSshKey: Boolean(result.privateKey),
    raw: safeRaw,
  };
}

function resourcesFromOrder(order, isRdp) {
  if (isRdp) {
    return {
      instanceId: cleanScalar(order.rdpInstanceId),
      region: cleanScalar(order.region),
      raw: {},
    };
  }
  const ctx = order.provisionProviderCleanupContext &&
    typeof order.provisionProviderCleanupContext === 'object'
    ? order.provisionProviderCleanupContext
    : {};
  return {
    instanceId: cleanScalar(order.provisionProviderInstanceId || ctx.instanceId),
    region: cleanScalar(ctx.region || order.region),
    sshKeyName: cleanScalar(ctx.sshKeyName),
    // AWS cleanup only checks whether a private key existed; no key material is
    // required to delete the generated key pair.
    privateKey: ctx.generatedSshKey ? '__generated_key__' : '',
    raw: ctx.raw && typeof ctx.raw === 'object' ? ctx.raw : {},
  };
}

async function cleanupPartial(order) {
  const isRdp = order.category === 'rdp';
  const apiId = isRdp ? order.rdpApiId : order.provisionProviderApiId;
  const resources = resourcesFromOrder(order, isRdp);
  const instanceId = resources.instanceId;

  if (!apiId) {
    return {
      cleaned: !instanceId,
      apiId: '',
      instanceId,
      warning: instanceId ? 'ProviderApi untuk resource sementara tidak tersimpan' : '',
    };
  }

  const api = await ProviderApi.findById(apiId);
  if (!api) {
    return {
      cleaned: !instanceId,
      apiId,
      instanceId,
      warning: instanceId ? 'ProviderApi tidak ditemukan; resource belum aman untuk diulang' : 'ProviderApi tidak ditemukan',
    };
  }

  if (instanceId) {
    const adapter = providers.get(api.provider);
    if (!adapter || typeof adapter.cleanup !== 'function') {
      return { cleaned: false, apiId, instanceId, warning: 'Adapter cleanup tidak tersedia' };
    }
    await adapter.cleanup(api, resources);
  }

  await providerService.unlockApi(apiId, { reason: 'restart recovery' }).catch(() => {});
  return { cleaned: true, apiId, instanceId };
}

function resetPatch(order) {
  const common = {
    provisionStatus: 'queued',
    provisionError: '',
    provisionRunId: '',
    provisionLeaseUntil: null,
    provisionHeartbeatAt: new Date(),
    provisionRecoveryNote: 'Dilanjutkan otomatis setelah restart service',
    provisionProviderApiId: '',
    provisionProviderName: '',
    provisionProviderInstanceId: '',
    provisionProviderPublicIp: '',
    provisionProviderCleanupContext: null,
  };
  if (order.category !== 'rdp') return common;
  return {
    ...common,
    status: 'rdp_processing',
    rdpState: '',
    rdpStateAt: null,
    rdpProgressPct: 0,
    rdpFinishBy: null,
    rdpAttempt: 0,
    rdpAttemptMax: 0,
    rdpAttemptStartedAt: null,
    rdpApiId: '',
    rdpInstanceId: '',
    rdpPublicIp: '',
    rdpReadyTokenHash: '',
    rdpReadyTokenExpiresAt: null,
    rdpReadyAt: null,
    rdpReadyEvidence: null,
  };
}

async function recoverOne(bot, order) {
  // Re-check the hydrated document immediately before claiming. This closes
  // races with payment cancellation, successful delivery, or a live worker.
  const current = await Order.findById(order && order._id);
  if (!isRecoveryEligible(current, new Date())) {
    return { ok: false, status: 'not_eligible' };
  }
  order = current;
  const claim = await lease.acquire(order._id, 'recovery');
  if (!claim.ok) return { ok: false, status: 'claimed_elsewhere' };
  let released = false;
  try {
    const cleaned = await cleanupPartial(order);
    if (!cleaned.cleaned) {
      await Order.findByIdAndUpdate(order._id, {
        $set: { provisionRecoveryNote: `Recovery menunggu cleanup aman: ${cleaned.warning || 'unknown'}` },
      });
      return { ok: false, status: 'cleanup_pending', cleaned };
    }

    await Order.findByIdAndUpdate(order._id, {
      $set: resetPatch(order),
      $inc: { provisionRecoveryCount: 1 },
      $push: { provisionSteps: '🟡 Worker pulih setelah restart — provisioning dilanjutkan aman' },
    });

    // Release the recovery claim immediately before queueing. The normal
    // orchestrator then acquires a fresh worker lease for the same paid order.
    await lease.release(order._id, claim.runId);
    released = true;
    const fresh = await Order.findById(order._id);
    if (!fresh) return { ok: false, status: 'order_missing_after_reset' };

    if (order.category === 'rdp') {
      require('../provision/rdp/rdpOrchestrator').provisionRdpOrder(bot, fresh).catch((e) =>
        console.error('[recovery] RDP requeue error:', e && e.message));
    } else {
      require('../provision/orchestrator').provisionOrder(bot, fresh).catch((e) =>
        console.error('[recovery] VPS requeue error:', e && e.message));
    }
    return { ok: true, status: 'requeued', cleaned };
  } finally {
    if (!released) await lease.release(order._id, claim.runId).catch(() => {});
  }
}

async function recoverInterruptedOrders(bot, { limit = 100 } = {}) {
  const now = new Date();
  const orders = await Order.find(recoveryQuery(now)).sort({ updatedAt: 1 }).limit(limit);

  const results = [];
  for (const order of orders) {
    try { results.push(await recoverOne(bot, order)); }
    catch (e) {
      console.error('[recovery] order failed:', order.invoice, e && e.message);
      results.push({ ok: false, status: 'error', error: e && e.message });
    }
  }
  return {
    scanned: orders.length,
    requeued: results.filter((r) => r.ok).length,
    pending: results.filter((r) => !r.ok).length,
    results,
  };
}

module.exports = {
  RECOVERY_GRACE_MS,
  isRecoveryEligible,
  recoveryQuery,
  buildCleanupContext,
  resourcesFromOrder,
  cleanupPartial,
  resetPatch,
  recoverOne,
  recoverInterruptedOrders,
};
