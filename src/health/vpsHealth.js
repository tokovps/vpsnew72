// VPS Auto Health Check.
// Periodically polls active VPS records, updates their real provider status,
// and reports provider-account incidents to admins.
const VpsInstance = require('../models/VpsInstance');
const ProviderApi = require('../models/ProviderApi');
const Order = require('../models/Order');
const providerActions = require('../providers/actions');
const { getSettings } = require('../services/settingService');
const { config } = require('../config');
const audit = require('../services/auditService');
const { classifyProviderFailure } = require('../services/providerFailureClassifier');
const providerIncident = require('../services/providerIncidentService');

let botRef = null;
let timerRef = null;

function attachBot(bot) { botRef = bot; }

async function notifyAdmin(text) {
  if (!botRef || !config.adminId) return;
  try { await botRef.telegram.sendMessage(config.adminId, text, { parse_mode: 'Markdown' }); } catch (_) {}
}

async function checkAllVps() {
  const active = await VpsInstance.find({
    status: { $nin: ['deleted', 'terminated', 'destroyed', 'cancelled', 'suspended'] },
  }).lean();
  const handledPermanentApis = new Set();
  const notifiedTransientApis = new Set();
  let alerts = 0;
  let suspended = 0;

  for (const v of active) {
    if (!v.apiId || !v.instanceId) continue;
    if (handledPermanentApis.has(String(v.apiId))) continue;

    const api = await ProviderApi.findById(v.apiId);
    if (!api) {
      await VpsInstance.findByIdAndUpdate(v._id, {
        $set: {
          status: 'unknown',
          lastHealthAt: new Date(),
          lastHealthStatus: 'provider_api_missing',
          providerError: 'ProviderApi record tidak ditemukan',
        },
      });
      continue;
    }

    const acts = providerActions.forProvider(v.provider);
    if (!acts) continue;
    const r = await acts.getStatus(api, v).catch(e => ({ ok: false, error: e.message }));
    const now = new Date();

    if (r.ok) {
      const patch = {
        status: r.status,
        lastHealthAt: now,
        lastHealthStatus: r.status,
        providerError: '',
      };
      await VpsInstance.findByIdAndUpdate(v._id, { $set: patch });

      if (['stopped', 'offline', 'terminated', 'error'].includes(r.status) && v.status === 'running') {
        alerts++;
        const o = await Order.findById(v.orderId).lean();
        const serviceLabel = v.lifecycle === 'rdp' ? 'RDP' : 'VPS';
        const managementLabel = v.lifecycle === 'rdp' ? 'RDP Management' : 'VPS Management';
        await notifyAdmin(
`🚨 *${serviceLabel} ALERT*

Invoice  : \`${(o && o.invoice) || '-'}\`
User     : @${(o && o.username) || '-'} (\`${v.userId}\`)
Provider : ${v.provider.toUpperCase()}
IP       : \`${v.publicIp}\`

Status   : *${r.status.toUpperCase()}*

_Silakan lakukan pengecekan via /admin → ${managementLabel}._`);
        await audit.log('vps.alert', { refId: v._id, message: `${v.provider} ${r.status}` });
      }
      continue;
    }

    const classification = classifyProviderFailure(r.errorMeta || r.error);
    if (classification.permanent) {
      handledPermanentApis.add(String(v.apiId));
      const incident = await providerIncident.suspendProviderAccess(api, r.errorMeta || r.error, {
        source: 'vps-health',
      });
      suspended += incident.affected || 0;
      alerts++;
      continue;
    }

    // A temporary API outage is not proof that the VPS is still running. Mark
    // it UNKNOWN so the admin never sees stale green status, but keep it in the
    // list because deleting/hiding on timeout or rate-limit would be unsafe.
    await VpsInstance.findByIdAndUpdate(v._id, {
      $set: {
        status: 'unknown',
        lastHealthAt: now,
        lastHealthStatus: 'api_unreachable',
        providerError: classification.message.slice(0, 500),
      },
    });
    const transientKey = String(v.apiId);
    if (v.lastHealthStatus !== 'api_unreachable' && !notifiedTransientApis.has(transientKey)) {
      notifiedTransientApis.add(transientKey);
      alerts++;
      await require('../services/adminNotifyService').notifyRaw(
`━━━━━━━━━━━━━━
⚠️ *STATUS ${v.lifecycle === 'rdp' ? 'RDP' : 'VPS'} TIDAK DAPAT DIVERIFIKASI*

☁️ Provider: *${String(v.provider || '-').toUpperCase()}*
🆔 Instance: \`${v.instanceId}\`
📍 IP: \`${v.publicIp || '-'}\`
⚠️ Error: ${classification.message.slice(0, 220)}

_Status diubah menjadi UNKNOWN, bukan RUNNING. VPS tidak dihapus karena error bersifat sementara._
━━━━━━━━━━━━━━`);
    }
  }

  return { checked: active.length, alerts, suspended };
}

async function loop() {
  try {
    const s = await getSettings();
    if ((s.vpsHealthCheckEnabled || 'on') !== 'on') return;
    await checkAllVps();
  } catch (e) { console.error('vpsHealth loop:', e.message); }
}

async function start() {
  const s = await getSettings();
  const mins = parseInt(s.healthCheckIntervalMinutes, 10) || 15;
  if (timerRef) clearInterval(timerRef);
  timerRef = setInterval(loop, Math.max(1, mins) * 60 * 1000);
  if (typeof timerRef.unref === 'function') timerRef.unref();
  console.log(`✅ VPS Health Check scheduled every ${mins} minute(s)`);
}

async function restart() { await start(); }

module.exports = { attachBot, start, restart, checkAllVps };
