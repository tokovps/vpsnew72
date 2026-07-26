'use strict';

// Realtime queue estimator.
//
// The active RDP ETA is read from the same persisted fields used by the live
// provisioning card (`rdpFinishBy`, `rdpProgressPct`, `rdpState`). Queued jobs
// are then simulated against the actual provider-token lanes, so a refresh does
// not use an unrelated/fake countdown.

const Order = require('../models/Order');
const ProviderApi = require('../models/ProviderApi');
const timingProfile = require('../provision/rdp/rdpTimingProfile');

function clampInt(value, min, max, fallback = min) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

function orderProviderId(order = {}) {
  return String(order.rdpApiId || order.provisionProviderApiId || order.apiUsedId || '');
}

function queuedDurationMinutes(order = {}) {
  if (String(order.category) === 'rdp') {
    const profile = timingProfile.profileForOrder(order);
    return timingProfile.clampTarget(profile, Number(order.rdpEstimateTargetMin) || profile.targetMin);
  }
  // VPS provisioning is normally short. Keep the old operational ceiling while
  // letting a persisted/provider average take precedence when available.
  return clampInt(order.queueExpectedDurationMin || 5, 1, 30, 5);
}

function activeRdpEta(order = {}, now = Date.now()) {
  const targetMin = clampInt(
    order.rdpEstimateTargetMin || timingProfile.profileForOrder(order).targetMin,
    1,
    180,
    30,
  );
  const pct = Math.max(0, Math.min(100, Number(order.rdpProgressPct) || 0));
  const finishBy = order.rdpFinishBy ? new Date(order.rdpFinishBy).getTime() : 0;

  if (finishBy > now) {
    const minutes = Math.max(1, Math.ceil((finishBy - now) / 60000));
    return {
      minutes,
      etaText: minutes === 1 ? '± 1 menit lagi' : `± ${minutes} menit lagi`,
      overdue: false,
      targetMin,
      pct,
    };
  }

  if (finishBy > 0) {
    const overMin = Math.max(1, Math.floor((now - finishBy) / 60000));
    // Numeric fallback is only used internally for lane simulation. The user is
    // told honestly that the active install has exceeded its target.
    const remainingByProgress = Math.max(1, Math.ceil(targetMin * Math.max(0.03, (100 - pct) / 100)));
    return {
      minutes: remainingByProgress,
      etaText: `melewati target ${overMin} menit — proses tetap dipantau`,
      overdue: true,
      overMin,
      targetMin,
      pct,
    };
  }

  const elapsedStart = order.rdpAttemptStartedAt
    ? new Date(order.rdpAttemptStartedAt).getTime()
    : (order.queueStartedAt ? new Date(order.queueStartedAt).getTime() : now);
  const elapsedMin = Math.max(0, Math.floor((now - elapsedStart) / 60000));
  const minutes = Math.max(1, targetMin - elapsedMin);
  return {
    minutes,
    etaText: minutes === 1 ? '± 1 menit lagi' : `± ${minutes} menit lagi`,
    overdue: false,
    targetMin,
    pct,
  };
}

function activeVpsEta(order = {}, provider = {}, now = Date.now()) {
  const providerAvgMin = Number(provider.avgDurationMs) > 0
    ? Math.ceil(Number(provider.avgDurationMs) / 60000)
    : 0;
  const targetMin = clampInt(providerAvgMin || 5, 1, 30, 5);
  const startedAt = order.queueStartedAt
    ? new Date(order.queueStartedAt).getTime()
    : (order.provisionRequestedAt ? new Date(order.provisionRequestedAt).getTime() : now);
  const elapsedMin = Math.max(0, Math.floor((now - startedAt) / 60000));
  const minutes = Math.max(1, targetMin - elapsedMin);
  return {
    minutes,
    etaText: minutes === 1 ? '± 1 menit lagi' : `± ${minutes} menit lagi`,
    overdue: elapsedMin >= targetMin,
    targetMin,
    pct: 0,
  };
}

function activeEta(order = {}, provider = {}, now = Date.now()) {
  return String(order.category) === 'rdp'
    ? activeRdpEta(order, now)
    : activeVpsEta(order, provider, now);
}

function eligibleLaneIds(order, lanes) {
  const preferred = new Set((order.preferredApiIds || []).map(String).filter(Boolean));
  let candidates = lanes;
  if (String(order.category) === 'rdp') {
    candidates = candidates.filter((lane) => lane.provider === 'digitalocean');
  }
  if (preferred.size) {
    const strict = candidates.filter((lane) => preferred.has(lane.apiId));
    if (strict.length) return strict.map((lane) => lane.apiId);
  }
  return candidates.map((lane) => lane.apiId);
}

function formatWait(minutes, activeInfo = null) {
  const m = Math.max(0, Math.ceil(Number(minutes) || 0));
  if (activeInfo && activeInfo.overdue && m <= activeInfo.minutes) {
    return 'menunggu proses aktif selesai — proses sedang melewati target';
  }
  if (m <= 0) return 'segera setelah token dikunci';
  if (m === 1) return '± 1 menit';
  return `± ${m} menit`;
}

async function calculate(orderOrId, { persist = true, now = Date.now() } = {}) {
  const order = orderOrId && orderOrId._id
    ? orderOrId
    : await Order.findById(orderOrId);
  if (!order) return null;

  const [queuedOrders, providers, activeOrders] = await Promise.all([
    Order.find({
      status: { $in: ['processing', 'rdp_processing'] },
      provisionStatus: 'queued',
      paidAt: { $ne: null },
    }).sort({ queueEnqueuedAt: 1, paidAt: 1, createdAt: 1 }).lean(),
    ProviderApi.find({
      enabled: true,
      status: { $in: ['READY', 'LOCKED'] },
      quotaAvailable: { $gt: 0 },
    }).lean(),
    Order.find({
      status: { $in: ['processing', 'rdp_processing'] },
      paidAt: { $ne: null },
      provisionStatus: { $nin: ['', 'queued', 'success', 'failed'] },
    }).lean(),
  ]);

  const activeByProvider = new Map();
  for (const active of activeOrders) {
    const providerId = orderProviderId(active);
    if (providerId) activeByProvider.set(providerId, active);
  }

  const lanes = providers.map((provider) => {
    const apiId = String(provider._id);
    const active = activeByProvider.get(apiId) || null;
    const activeInfo = active ? activeEta(active, provider, now) : null;
    const fallbackBusyMin = provider.status === 'LOCKED'
      ? clampInt(Number(provider.avgDurationMs) > 0 ? Number(provider.avgDurationMs) / 60000 : 20, 1, 90, 20)
      : 0;
    return {
      apiId,
      provider: String(provider.provider || ''),
      availableAtMin: activeInfo ? activeInfo.minutes : fallbackBusyMin,
      active,
      activeInfo,
    };
  });

  // A paid queued order should normally always have at least one captured
  // provider. Keep a virtual lane as a safe degradation during deployment or a
  // transient DB race, rather than returning a fake zero-minute estimate.
  if (!lanes.length) {
    lanes.push({
      apiId: 'virtual-unavailable',
      provider: String(order.category) === 'rdp' ? 'digitalocean' : 'unknown',
      availableAtMin: 20,
      active: null,
      activeInfo: null,
    });
  }

  let targetPosition = 0;
  let waitMinutes = 0;
  let selectedLane = null;
  const targetId = String(order._id);

  for (let index = 0; index < queuedOrders.length; index += 1) {
    const queued = queuedOrders[index];
    const ids = new Set(eligibleLaneIds(queued, lanes));
    const eligible = lanes.filter((lane) => ids.has(lane.apiId));
    const pool = eligible.length ? eligible : lanes;
    pool.sort((a, b) => a.availableAtMin - b.availableAtMin || a.apiId.localeCompare(b.apiId));
    const lane = pool[0];

    if (String(queued._id) === targetId) {
      targetPosition = index + 1;
      waitMinutes = Math.max(0, lane.availableAtMin);
      selectedLane = lane;
      break;
    }

    lane.availableAtMin += queuedDurationMinutes(queued);
  }

  if (!targetPosition) {
    targetPosition = Math.max(1, Number(order.queuePosition) || queuedOrders.length + 1);
    const ids = new Set(eligibleLaneIds(order, lanes));
    const eligible = lanes.filter((lane) => ids.has(lane.apiId));
    selectedLane = (eligible.length ? eligible : lanes)
      .sort((a, b) => a.availableAtMin - b.availableAtMin)[0];
    waitMinutes = Math.max(0, selectedLane.availableAtMin);
  }

  const front = selectedLane && selectedLane.active;
  const frontInfo = selectedLane && selectedLane.activeInfo;
  const snapshot = {
    position: targetPosition,
    totalQueued: queuedOrders.length,
    running: activeOrders.length,
    estimateMin: Math.max(0, Math.ceil(waitMinutes)),
    estimateMax: Math.max(1, Math.ceil(waitMinutes) + (frontInfo && frontInfo.overdue ? 5 : 2)),
    estimateText: formatWait(waitMinutes, frontInfo),
    checkedAt: new Date(now),
    providerReadyNow: waitMinutes <= 0,
    frontOrderId: front ? String(front._id) : '',
    frontInvoice: front ? String(front.invoice || '') : '',
    frontCategory: front ? String(front.category || '') : '',
    frontProductName: front ? String(front.productName || '') : '',
    frontOsVersion: front ? String(front.osVersion || '') : '',
    frontProgressPct: front ? Number(front.rdpProgressPct || 0) : 0,
    frontState: front ? String(front.rdpState || front.provisionStatus || '') : '',
    frontEtaText: frontInfo ? frontInfo.etaText : '',
    frontOverdue: Boolean(frontInfo && frontInfo.overdue),
  };

  if (persist && order._id) {
    await Order.findByIdAndUpdate(order._id, { $set: {
      queuePosition: snapshot.position,
      queueWaitEstimateMin: snapshot.estimateMin,
      queueWaitEstimateMax: snapshot.estimateMax,
      queueWaitEstimateAt: snapshot.checkedAt,
      queueFrontOrderId: snapshot.frontOrderId,
      queueFrontInvoice: snapshot.frontInvoice,
      queueFrontOsVersion: snapshot.frontOsVersion,
      queueFrontProgressPct: snapshot.frontProgressPct,
      queueFrontState: snapshot.frontState,
      queueFrontEtaText: snapshot.frontEtaText,
      provisionHeartbeatAt: new Date(now),
    } }).catch(() => {});
  }

  return snapshot;
}

module.exports = {
  calculate,
  activeRdpEta,
  activeVpsEta,
  queuedDurationMinutes,
  formatWait,
};
