'use strict';

// Shared, provider-aware provisioning scheduler.
//
// VPS and RDP deliberately share this scheduler because they consume the same
// ProviderApi tokens. A paid order stays queued while every compatible token is
// LOCKED and starts automatically as soon as one becomes READY. The scheduler
// reserves the provider atomically before launching the orchestrator, so a busy
// token never turns into a false "provisioning failed" result.

let sequence = 0;

function envInt(name, fallback, min = 1, max = 20) {
  const n = Number.parseInt(process.env[name] || '', 10);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

function durationFor(osVersion = '') {
  const { resolveProfile, clampTarget } = require('../provision/rdp/rdpTimingProfile');
  const profile = resolveProfile(osVersion);
  return clampTarget(profile, profile.targetMin);
}

async function releaseAdmissionSlot(orderId, reason) {
  try {
    const capacity = require('../services/provisionQueueCapacityService');
    await capacity.release(orderId, reason).catch(() => {});
  } catch (_) {
    // Unit tests can load the in-memory scheduler without installing mongoose.
    // Production has the model available and performs the durable release.
  }
}


class ProviderAwareQueue {
  constructor({ maxConcurrency = 5, retryMs = 1000 } = {}) {
    this.maxConcurrency = maxConcurrency;
    this.retryMs = retryMs;
    this.pending = [];
    this.running = new Map();
    this.draining = false;
    this.retryTimer = null;
    this.bot = null;
  }

  attachBot(bot) {
    if (bot) this.bot = bot;
  }

  _existing(orderId) {
    if (!orderId) return null;
    const pending = this.pending.find((entry) => entry.meta.orderId === orderId);
    if (pending) return pending;
    for (const state of this.running.values()) {
      if (state.entry.meta.orderId === orderId) return state.entry;
    }
    return null;
  }

  push(taskFn, meta = {}) {
    if (typeof taskFn !== 'function') return Promise.reject(new TypeError('taskFn must be a function'));
    const normalized = {
      orderId: meta.orderId ? String(meta.orderId) : '',
      category: String(meta.category || 'vps').toLowerCase() === 'rdp' ? 'rdp' : 'vps',
      preferredApiIds: Array.isArray(meta.preferredApiIds) ? meta.preferredApiIds.map(String) : [],
      allowedProviders: Array.isArray(meta.allowedProviders)
        ? meta.allowedProviders.map((value) => String(value).toLowerCase()).filter(Boolean)
        : [],
      strictPreferred: Boolean(meta.strictPreferred),
      bot: meta.bot || this.bot || null,
      invoice: String(meta.invoice || ''),
      osVersion: String(meta.osVersion || ''),
      expectedDurationMin: durationFor(String(meta.osVersion || '')),
    };

    const existing = this._existing(normalized.orderId);
    if (existing) return existing.promise;

    let resolvePromise;
    let rejectPromise;
    const promise = new Promise((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });
    const entry = {
      id: `pq-${Date.now()}-${++sequence}`,
      taskFn,
      meta: normalized,
      enqueuedAt: new Date(),
      resolve: resolvePromise,
      reject: rejectPromise,
      promise,
    };
    this.pending.push(entry);
    // Persist first, then calculate positions/ETA from MongoDB. Running both in
    // parallel could briefly render a fake #1/zero-minute card before the paid
    // order existed in the durable queue query.
    this._persistQueued(entry)
      .then(() => this._refreshPositions())
      .catch((error) => console.warn('[provision-queue] persist/refresh queued skipped:', error && error.message));
    this.kick();
    return promise;
  }

  kick() {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    setImmediate(() => this._drain().catch((error) =>
      console.error('[provision-queue] drain error:', error && error.message)));
  }

  _scheduleRetry() {
    if (this.retryTimer || !this.pending.length) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this._drain().catch((error) =>
        console.error('[provision-queue] retry drain error:', error && error.message));
    }, this.retryMs);
    if (typeof this.retryTimer.unref === 'function') this.retryTimer.unref();
  }

  async _persistQueued(entry) {
    if (!entry.meta.orderId) return;
    const Order = require('../models/Order');
    await Order.findOneAndUpdate(
      {
        _id: entry.meta.orderId,
        provisionStatus: { $in: ['', 'queued'] },
      },
      {
        $set: {
          provisionStatus: 'queued',
          queueEnqueuedAt: entry.enqueuedAt,
          queueStartedAt: null,
          queueWaitReason: 'provider_busy',
          provisionHeartbeatAt: new Date(),
        },
      },
    );
  }

  async _reserve(entry) {
    // Generic tasks are supported for unit tests/internal callers and do not
    // consume a ProviderApi token.
    if (!entry.meta.orderId) return { generic: true, _id: '' };
    const providerService = require('../services/providerService');
    return providerService.reserveNextReadyApi({
      orderId: entry.meta.orderId,
      providers: entry.meta.allowedProviders,
      preferredApiIds: entry.meta.preferredApiIds,
      strictPreferred: entry.meta.strictPreferred,
    });
  }

  async _markStarting(entry, reserved) {
    if (!entry.meta.orderId) return true;
    const Order = require('../models/Order');
    const providerId = reserved && reserved._id ? String(reserved._id) : '';
    const patch = {
      provisionStatus: 'starting',
      queuePosition: 0,
      queueStartedAt: new Date(),
      queueWaitReason: '',
      provisionHeartbeatAt: new Date(),
    };
    if (entry.meta.category === 'rdp') patch.rdpApiId = providerId;
    else patch.provisionProviderApiId = providerId;
    const expectedStatus = entry.meta.category === 'rdp' ? 'rdp_processing' : 'processing';
    const updated = await Order.findOneAndUpdate(
      { _id: entry.meta.orderId, status: expectedStatus, provisionStatus: 'queued' },
      { $set: patch },
      { new: true },
    ).catch(() => null);
    if (!updated) {
      await releaseAdmissionSlot(entry.meta.orderId, 'order_no_longer_queued');
      return false;
    }
    // The order is no longer waiting; free its admission slot immediately so
    // another buyer can generate QRIS while provisioning continues.
    await releaseAdmissionSlot(entry.meta.orderId, 'provisioning_started');
    const ux = require('../services/provisionQueueUxService');
    await ux.notifyStarting(entry.meta.bot || this.bot, entry.meta.orderId).catch(() => {});
    return true;
  }

  async _releaseReservation(entry, reserved) {
    if (!entry.meta.orderId || !reserved || !reserved._id || reserved.generic) return;
    const providerService = require('../services/providerService');
    await providerService.releaseApiIfOwned(reserved._id, entry.meta.orderId, {
      reason: 'queue task ended without consuming reservation',
    }).catch(() => {});
  }

  async _start(entry, reserved) {
    const startAllowed = await this._markStarting(entry, reserved);
    if (!startAllowed) {
      await this._releaseReservation(entry, reserved);
      entry.resolve({ ok: false, status: 'order_no_longer_queued' });
      this._refreshPositions().catch(() => {});
      this.kick();
      return;
    }
    this.running.set(entry.id, { entry, reserved, startedAt: new Date() });
    this._refreshPositions().catch(() => {});

    Promise.resolve()
      .then(() => entry.taskFn(reserved && !reserved.generic ? reserved : null))
      .then(entry.resolve, entry.reject)
      .finally(async () => {
        await this._releaseReservation(entry, reserved);
        this.running.delete(entry.id);
        await this._refreshPositions().catch(() => {});
        this.kick();
      });
  }

  async _drain() {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.pending.length && this.running.size < this.maxConcurrency) {
        let selectedIndex = -1;
        let reservation = null;

        // Resource-aware FIFO: prefer the oldest order that can use a READY
        // token. A later VPS may pass a blocked RDP only when it can use a
        // different compatible provider that would otherwise sit idle.
        for (let index = 0; index < this.pending.length; index += 1) {
          const candidate = this.pending[index];
          reservation = await this._reserve(candidate);
          if (reservation) {
            selectedIndex = index;
            break;
          }
        }

        if (selectedIndex < 0) {
          this._scheduleRetry();
          break;
        }

        const [entry] = this.pending.splice(selectedIndex, 1);
        await this._start(entry, reservation);
      }
    } finally {
      this.draining = false;
      if (this.pending.length) this._scheduleRetry();
    }
  }

  _stats(category = '') {
    const wanted = category ? String(category) : '';
    const pending = wanted
      ? this.pending.filter((entry) => entry.meta.category === wanted).length
      : this.pending.length;
    let running = 0;
    for (const state of this.running.values()) {
      if (!wanted || state.entry.meta.category === wanted) running += 1;
    }
    return { running, pending, concurrency: this.maxConcurrency };
  }

  stats(category = '') {
    if (category) return this._stats(category);
    const all = this._stats();
    return {
      ...all,
      vps: this._stats('vps'),
      rdp: this._stats('rdp'),
    };
  }

  async _lockedProviderCount() {
    try {
      const ProviderApi = require('../models/ProviderApi');
      return await ProviderApi.countDocuments({
        enabled: true,
        status: 'LOCKED',
        quotaAvailable: { $gt: 0 },
      });
    } catch (_) {
      return 0;
    }
  }

  async _refreshPositions() {
    const orderEntries = this.pending.filter((entry) => entry.meta.orderId);
    if (!orderEntries.length) return;
    const Order = require('../models/Order');
    const etaService = require('../services/provisionQueueEtaService');
    const ux = require('../services/provisionQueueUxService');

    // Keep FIFO positions durable first. The ETA service then simulates actual
    // provider-token lanes using these paid queued rows plus active RDP progress.
    for (let index = 0; index < orderEntries.length; index += 1) {
      const entry = orderEntries[index];
      await Order.findOneAndUpdate(
        { _id: entry.meta.orderId, provisionStatus: 'queued' },
        { $set: {
          queuePosition: index + 1,
          queueWaitReason: 'provider_busy',
          provisionHeartbeatAt: new Date(),
        } },
      ).catch(() => {});
    }

    for (const entry of orderEntries) {
      const snapshot = await etaService.calculate(entry.meta.orderId, { persist: true }).catch(() => null);
      if (!snapshot) continue;
      await ux.notifyQueued(entry.meta.bot || this.bot, entry.meta.orderId, { snapshot }).catch(() => {});
    }
  }
}

const scheduler = new ProviderAwareQueue({
  maxConcurrency: envInt('PROVISION_MAX_CONCURRENCY', 5, 1, 20),
  retryMs: envInt('PROVISION_QUEUE_RETRY_MS', 1000, 500, 30_000),
});

function lane(category) {
  return {
    push(taskFn, meta = {}) {
      return scheduler.push(taskFn, { ...meta, category });
    },
    stats() {
      return scheduler.stats(category);
    },
    kick() {
      return scheduler.kick();
    },
    attachBot(bot) {
      return scheduler.attachBot(bot);
    },
  };
}

const vpsProvisionQueue = lane('vps');
const rdpProvisionQueue = lane('rdp');
const provisionQueue = {
  push(taskFn, meta = {}) { return scheduler.push(taskFn, meta); },
  stats() { return scheduler.stats(); },
  kick() { return scheduler.kick(); },
  attachBot(bot) { return scheduler.attachBot(bot); },
};

async function restoreQueuedOrders(bot, { limit = 200 } = {}) {
  scheduler.attachBot(bot);
  const Order = require('../models/Order');
  const orders = await Order.find({
    autoProvision: true,
    paidAt: { $ne: null },
    provisionRequestedAt: { $ne: null },
    purchasePreflightStatus: 'passed',
    provisionStatus: 'queued',
    vpsInstanceId: { $in: ['', null] },
    credentials: { $in: ['', null] },
    $or: [
      { category: 'vps', status: 'processing' },
      { category: 'rdp', status: 'rdp_processing' },
    ],
  }).sort({ queueEnqueuedAt: 1, paidAt: 1, createdAt: 1 }).limit(limit);

  for (const order of orders) {
    if (order.category === 'rdp') {
      require('../provision/rdp/rdpOrchestrator').provisionRdpOrder(bot, order).catch((error) =>
        console.error('[provision-queue] restore RDP error:', error && error.message));
    } else {
      require('../provision/orchestrator').provisionOrder(bot, order).catch((error) =>
        console.error('[provision-queue] restore VPS error:', error && error.message));
    }
  }
  return { restored: orders.length };
}

module.exports = {
  ProviderAwareQueue,
  provisionQueue,
  vpsProvisionQueue,
  rdpProvisionQueue,
  getProvisionQueueStats: () => scheduler.stats(),
  restoreQueuedOrders,
};
