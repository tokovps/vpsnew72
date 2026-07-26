// Handles permanent provider-access incidents in one place.
//
// A suspended/closed account or invalid token does not prove that the cloud
// resource was destroyed. Therefore records are quarantined as `suspended`
// (hidden from the active VPS Management list) instead of falsely marking them
// `deleted`. Order and transaction history remain intact for audit/recovery.
const ProviderApi = require('../models/ProviderApi');
const VpsInstance = require('../models/VpsInstance');
const audit = require('./auditService');
const adminNotify = require('./adminNotifyService');
const { classifyProviderFailure } = require('./providerFailureClassifier');

const MANAGEMENT_HIDDEN_STATUSES = ['deleted', 'terminated', 'destroyed', 'cancelled', 'suspended'];

function escapeMarkdown(value) {
  return String(value || '-').replace(/[_*`[\]]/g, (char) => `\\${char}`);
}

async function suspendProviderAccess(apiOrId, error, { source = 'provider-health' } = {}) {
  const apiId = String((apiOrId && apiOrId._id) || apiOrId || '');
  if (!apiId) return { handled: false, affected: 0 };

  const classification = classifyProviderFailure(error);
  if (!classification.permanent) {
    return { handled: false, affected: 0, classification };
  }

  const now = new Date();
  const current = await ProviderApi.findById(apiId);
  if (!current) return { handled: false, affected: 0, classification };

  const alreadySuspended = current.status === 'SUSPENDED';
  const previousError = String(current.lastError || '');
  const errorMessage = classification.message.slice(0, 500);

  current.status = 'SUSPENDED';
  current.suspendedUntil = null;
  current.lockedAt = null;
  current.lastCheckAt = now;
  current.lastError = errorMessage;
  await current.save();

  const activeInstanceFilter = { apiId, status: { $nin: MANAGEMENT_HIDDEN_STATUSES } };
  let affectedVps = 0;
  let affectedRdp = 0;
  const hasScopedCounts = typeof VpsInstance.countDocuments === 'function';
  if (hasScopedCounts) {
    [affectedVps, affectedRdp] = await Promise.all([
      VpsInstance.countDocuments({ ...activeInstanceFilter, lifecycle: 'vps' }),
      VpsInstance.countDocuments({ ...activeInstanceFilter, lifecycle: 'rdp' }),
    ]);
  }
  const result = await VpsInstance.updateMany(
    activeInstanceFilter,
    {
      $set: {
        status: 'suspended',
        lastHealthAt: now,
        lastHealthStatus: 'provider_suspended',
        providerError: errorMessage,
        managementHiddenAt: now,
        managementHiddenReason: 'provider_suspended',
      },
    },
  );
  const affected = Number((result && (result.modifiedCount || result.nModified)) || 0);
  if (!hasScopedCounts) affectedVps = affected;

  const errorChanged = previousError !== errorMessage;
  if (!alreadySuspended || errorChanged || affected > 0) {
    const providerName = escapeMarkdown(String(current.provider || '-').toUpperCase());
    const label = current.label ? ` (${escapeMarkdown(current.label)})` : '';
    await adminNotify.notifyRaw(
`━━━━━━━━━━━━━━
⛔ *${providerName} ACCOUNT/TOKEN SUSPENDED*

☁️ Provider: *${providerName}*${label}
🆔 API ID: \`${current._id}\`
🔎 Sumber: ${escapeMarkdown(source)}
⚠️ Error: ${escapeMarkdown(errorMessage.slice(0, 260))}
🗂 VPS dikeluarkan dari daftar aktif: *${affectedVps}*
🖥 RDP dikeluarkan dari daftar aktif: *${affectedRdp}*
📦 Total resource terdampak: *${affected}*

_Token/account tidak akan dipakai untuk create baru. Data order tetap disimpan untuk audit._
━━━━━━━━━━━━━━`);
  }

  await audit.log('provider.access_suspended', {
    refId: current._id,
    message: `${source}: ${classification.kind}; hidden_vps=${affectedVps}; hidden_rdp=${affectedRdp}; total=${affected}; ${errorMessage}`,
  });
  try { require('./catalogService').scheduleUpdate(); } catch (_) {}

  return { handled: true, affected, affectedVps, affectedRdp, classification, provider: current };
}

module.exports = { suspendProviderAccess, MANAGEMENT_HIDDEN_STATUSES };
