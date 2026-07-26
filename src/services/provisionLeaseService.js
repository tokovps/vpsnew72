'use strict';

const crypto = require('crypto');
const Order = require('../models/Order');

const LEASE_MS = Math.max(60_000, Number(process.env.PROVISION_LEASE_MS || 3 * 60 * 1000));

function newRunId(prefix = 'run') {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
}

async function acquire(orderId, prefix = 'run') {
  const runId = newRunId(prefix);
  const now = new Date();
  const leaseUntil = new Date(Date.now() + LEASE_MS);
  const order = await Order.findOneAndUpdate({
    _id: orderId,
    $or: [
      { provisionLeaseUntil: null },
      { provisionLeaseUntil: { $lt: now } },
      { provisionRunId: '' },
    ],
  }, {
    $set: { provisionRunId: runId, provisionLeaseUntil: leaseUntil, provisionHeartbeatAt: now },
  }, { new: true });
  return order ? { ok: true, runId, order } : { ok: false, runId: '' };
}

async function heartbeat(orderId, runId) {
  if (!runId) return false;
  const r = await Order.updateOne({ _id: orderId, provisionRunId: runId }, {
    $set: { provisionHeartbeatAt: new Date(), provisionLeaseUntil: new Date(Date.now() + LEASE_MS) },
  });
  return Boolean(r.modifiedCount || r.matchedCount);
}

async function release(orderId, runId) {
  if (!runId) return false;
  const r = await Order.updateOne({ _id: orderId, provisionRunId: runId }, {
    $set: { provisionRunId: '', provisionLeaseUntil: null, provisionHeartbeatAt: new Date() },
  });
  return Boolean(r.modifiedCount || r.matchedCount);
}

module.exports = { LEASE_MS, newRunId, acquire, heartbeat, release };
