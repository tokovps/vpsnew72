// Quarantines VpsInstance records belonging to a ProviderApi that is confirmed
// permanently inaccessible (invalid token, suspended/locked/closed account).
//
// The provider API cannot prove whether the remote resource still exists, so
// we must not label it `deleted`. Records are marked `suspended` and hidden
// from the active VPS Management list while order/transaction history remains.
const VpsInstance = require('../models/VpsInstance');

const HIDDEN_STATUSES = ['deleted', 'terminated', 'destroyed', 'cancelled', 'suspended'];

async function quarantineDeadProviderApi(apiId, errorMessage = '') {
  if (!apiId) return { cleaned: 0 };
  const now = new Date();
  const filter = { apiId: String(apiId), status: { $nin: HIDDEN_STATUSES } };
  const r = await VpsInstance.updateMany(filter, {
    $set: {
      status: 'suspended',
      lastHealthAt: now,
      lastHealthStatus: 'provider_suspended',
      providerError: String(errorMessage || '').slice(0, 500),
      managementHiddenAt: now,
      managementHiddenReason: 'provider_suspended',
    },
  });
  return { cleaned: (r && (r.modifiedCount || r.nModified)) || 0 };
}

// Backward-compatible alias for old callers/tests.
async function cleanupDeadProviderApi(apiId, errorMessage = '') {
  return quarantineDeadProviderApi(apiId, errorMessage);
}

module.exports = { quarantineDeadProviderApi, cleanupDeadProviderApi, HIDDEN_STATUSES };
