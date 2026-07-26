'use strict';

// Realtime admin monitor for the automatic Windows RDP worker.
// Every value shown here comes from Order telemetry persisted by the real
// provisioning pipeline. This screen never increments progress or runs its own
// countdown.

const { Markup } = require('telegraf');
const Order = require('../models/Order');
const { answerCb, safeEditText } = require('../utils/safeEdit');
const sm = require('../provision/rdp/rdpStateMachine');
const timing = require('../provision/rdp/rdpTimingProfile');
const { formatJakartaDate } = require('../services/warrantyService');

const PAGE_SIZE = 7;
const ACTIVE_HEARTBEAT_MS = 5 * 60 * 1000;
const ACTIVE_RDP_STATES = sm.STATE_KEYS.filter((state) => !['QUEUED', 'COMPLETED', 'FAILED'].includes(state));

function escapeMd(value) {
  return String(value == null || value === '' ? '-' : value).replace(/[_*`[\]\\]/g, (char) => `\\${char}`);
}

function duration(ms) {
  const sec = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  if (sec < 60) return `${sec} detik`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} menit ${sec % 60} detik`;
  return `${Math.floor(min / 60)} jam ${min % 60} menit`;
}

function bar(pct) {
  const value = Math.max(0, Math.min(100, Number(pct) || 0));
  const filled = Math.round(value / 10);
  return `${'█'.repeat(filled)}${'░'.repeat(10 - filled)}`;
}

function provisioningFilter(now = Date.now()) {
  // Provisioning Realtime is intentionally strict: it is not a history page.
  // Queue rows, terminal jobs, legacy processing leftovers, and jobs whose
  // worker heartbeat has stopped are excluded at the database level.
  return {
    category: 'rdp',
    status: 'rdp_processing',
    provisionRequestedAt: { $ne: null },
    provisionStatus: { $nin: ['', 'queued', 'success', 'failed'] },
    rdpState: { $in: ACTIVE_RDP_STATES },
    provisionHeartbeatAt: { $gte: new Date(Number(now) - ACTIVE_HEARTBEAT_MS) },
  };
}

function isActiveProvisioning(order, now = Date.now()) {
  if (!order || String(order.category) !== 'rdp') return false;
  if (String(order.status) !== 'rdp_processing') return false;
  if (!order.provisionRequestedAt) return false;
  if (!ACTIVE_RDP_STATES.includes(String(order.rdpState || ''))) return false;
  if (['', 'queued', 'success', 'failed'].includes(String(order.provisionStatus || ''))) return false;
  if (!order.provisionHeartbeatAt) return false;
  const heartbeatAt = new Date(order.provisionHeartbeatAt).getTime();
  return Number.isFinite(heartbeatAt) && heartbeatAt >= Number(now) - ACTIVE_HEARTBEAT_MS;
}

function queueFilter() {
  return {
    category: 'rdp',
    status: { $in: ['processing', 'rdp_processing'] },
    $or: [{ provisionStatus: 'queued' }, { rdpState: 'QUEUED' }],
  };
}

function snapshot(order, now = Date.now()) {
  const stateKey = order.rdpState || 'QUEUED';
  const state = sm.describe(stateKey);
  const pct = Math.max(0, Math.min(100, Number(order.rdpProgressPct) || Number(state.pct) || 0));
  const started = order.rdpAttemptStartedAt || order.queueStartedAt || order.provisionRequestedAt || order.paidAt;
  const heartbeat = order.provisionHeartbeatAt || order.rdpStateAt || order.rdpFlowStageAt;
  const heartbeatMs = heartbeat ? now - new Date(heartbeat).getTime() : Number.POSITIVE_INFINITY;
  const heartbeatStatus = heartbeatMs <= 120000 ? '🟢 HIDUP' : heartbeatMs <= 300000 ? '🟡 TERLAMBAT' : '🔴 STALE';
  const finish = order.rdpFinishBy ? new Date(order.rdpFinishBy).getTime() : 0;
  const profile = timing.profileForOrder(order);
  let eta;
  if (!finish) eta = `target adaptif ± ${Number(order.rdpEstimateTargetMin) || profile.targetMin} menit`;
  else if (finish > now) eta = `± ${Math.max(1, Math.ceil((finish - now) / 60000))} menit lagi`;
  else eta = `melewati target ${Math.max(1, Math.floor((now - finish) / 60000))} menit — worker tetap dipantau`;
  return {
    stateKey,
    stateLabel: state.label,
    pct,
    profile: profile.label,
    elapsed: started ? duration(now - new Date(started).getTime()) : '-',
    heartbeat,
    heartbeatAge: heartbeat ? `${duration(heartbeatMs)} lalu` : 'belum ada',
    heartbeatStatus,
    eta,
    stageNo: Number(order.rdpFlowStage) || 0,
    stageLabel: order.rdpFlowStageLabel || state.label,
    stageStatus: order.rdpFlowStageStatus || 'running',
    stageReason: order.rdpFlowStageReason || '',
  };
}

async function renderProvisioningList(ctx, page = 1) {
  const now = Date.now();
  const filter = provisioningFilter(now);
  const total = await Order.countDocuments(filter);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  page = Math.min(Math.max(1, Number(page) || 1), pages);
  const items = await Order.find(filter).sort({ rdpAttemptStartedAt: 1, queueStartedAt: 1, paidAt: 1 })
    .skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean();
  const lines = items.map((o, i) => {
    const live = snapshot(o, now);
    const n = (page - 1) * PAGE_SIZE + i + 1;
    return `${n}. \`${escapeMd(o.invoice)}\` • @${escapeMd(o.username || '-')}` +
      `\n   🪟 ${escapeMd(o.osVersion || live.profile)} • *${live.pct.toFixed(2)}%*` +
      `\n   🔧 ${escapeMd(live.stageLabel)} • ${live.heartbeatStatus} (${escapeMd(live.heartbeatAge)})`;
  }).join('\n\n');
  const text =
`🚀 *PROVISIONING RDP REALTIME* — page ${page}/${pages}

${lines || '_(tidak ada instalasi RDP aktif dengan heartbeat worker yang hidup)_'}

_Hanya proses yang benar-benar aktif ditampilkan. Antrean, job gagal/selesai, dan heartbeat yang sudah stale tidak masuk daftar ini. Persentase serta ETA tetap dibaca dari telemetry worker asli. Panel admin tidak membuat progress sendiri._`;
  const rows = items.map((o, i) => {
    const live = snapshot(o, now);
    const n = (page - 1) * PAGE_SIZE + i + 1;
    return [Markup.button.callback(`${n}. ${o.invoice.slice(-8)} • ${live.pct.toFixed(1)}% • ${String(live.stageLabel).slice(0, 20)}`, `r:pd:${o._id}`)];
  });
  const nav = [];
  if (page > 1) nav.push(Markup.button.callback('⬅️', `r:prov:${page - 1}`));
  nav.push(Markup.button.callback(`${page}/${pages}`, 'noop'));
  if (page < pages) nav.push(Markup.button.callback('➡️', `r:prov:${page + 1}`));
  rows.push(nav);
  rows.push([Markup.button.callback('🔄 Refresh Realtime', `r:prov:${page}`)]);
  rows.push([Markup.button.callback('⬅️ RDP Management', 'r:home')]);
  await answerCb(ctx);
  return safeEditText(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(rows) });
}

async function renderProvisioningDetail(ctx, orderId) {
  const o = await Order.findOne({ _id: orderId, category: 'rdp' }).lean();
  if (!o) {
    await answerCb(ctx, 'Order RDP tidak ditemukan', true);
    return renderProvisioningList(ctx, 1);
  }
  if (o.provisionStatus === 'queued' || o.rdpState === 'QUEUED') return renderQueueDetail(ctx, orderId);
  const now = Date.now();
  if (!isActiveProvisioning(o, now)) {
    await answerCb(ctx, 'Proses ini sudah selesai, gagal, atau heartbeat worker sudah tidak aktif.', true);
    return renderProvisioningList(ctx, 1);
  }
  const live = snapshot(o, now);
  const provider = String(o.providerUsed || o.provisionProviderName || '-').toUpperCase();
  const instance = o.rdpInstanceId || o.provisionProviderInstanceId || '-';
  const ip = o.rdpPublicIp || o.provisionProviderPublicIp || o.publicIp || '-';
  const text =
`🚀 *DETAIL PROVISIONING RDP — REALTIME*

\`${bar(live.pct)}\` *${live.pct.toFixed(2)}%*

━━━━━━━━━━━━━━━━━━
🧾 Invoice        : \`${escapeMd(o.invoice)}\`
👤 User           : @${escapeMd(o.username || '-')} (\`${escapeMd(o.userId)}\`)
📦 Produk         : ${escapeMd(o.productName)}
🪟 OS Dipasang    : *${escapeMd(o.osVersion || live.profile)}*
🎯 Profil Waktu   : ${escapeMd(live.profile)}

📌 State Worker   : *${escapeMd(live.stateKey)}*
📝 Status State   : ${escapeMd(live.stateLabel)}
🕒 State Sejak    : ${formatJakartaDate(o.rdpStateAt)}

🔢 Flow Stage     : *${live.stageNo || '-'}*
🔧 Detail Tahap   : *${escapeMd(live.stageLabel)}*
📣 Status Tahap   : ${escapeMd(live.stageStatus)}
🕒 Tahap Sejak    : ${formatJakartaDate(o.rdpFlowStageAt)}
${live.stageReason ? `⚠️ Bukti/Alasan    : ${escapeMd(String(live.stageReason).slice(0, 280))}\n` : ''}
☁ Provider       : ${escapeMd(provider)}
🆔 Instance ID    : \`${escapeMd(instance)}\`
📍 IP Sementara   : \`${escapeMd(ip)}\`
🔁 Attempt        : *${Number(o.rdpAttempt) || 0}/${Number(o.rdpAttemptMax) || Number(o.rdpAttempt) || 0}*

⏳ Durasi Aktual  : *${escapeMd(live.elapsed)}*
⏱ ETA Adaptif    : *${escapeMd(live.eta)}*
💓 Worker         : ${live.heartbeatStatus} — ${escapeMd(live.heartbeatAge)}
🕒 Heartbeat      : ${formatJakartaDate(live.heartbeat)}
━━━━━━━━━━━━━━━━━━

_Snapshot ${formatJakartaDate(new Date(now))}. Refresh membaca ulang telemetry asli dari worker; tidak ada countdown palsu di halaman admin._`;
  await answerCb(ctx);
  return safeEditText(ctx, text, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([
      [Markup.button.callback('🔄 REFRESH REALTIME', `r:pd:${o._id}`)],
      [Markup.button.callback('⬅️ Daftar Provisioning', 'r:prov:1')],
    ]),
  });
}

async function renderQueueList(ctx, page = 1) {
  const filter = queueFilter();
  const total = await Order.countDocuments(filter);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  page = Math.min(Math.max(1, Number(page) || 1), pages);
  const items = await Order.find(filter).sort({ queueEnqueuedAt: 1, paidAt: 1 })
    .skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean();
  const lines = items.map((o, i) => {
    const n = (page - 1) * PAGE_SIZE + i + 1;
    const estimate = o.queueWaitEstimateMax
      ? `${o.queueWaitEstimateMin || 0}-${o.queueWaitEstimateMax} menit`
      : o.queueFrontEtaText || 'dihitung saat refresh';
    return `${n}. \`${escapeMd(o.invoice)}\` • posisi *${Number(o.queuePosition) || n}/10*` +
      `\n   🪟 ${escapeMd(o.osVersion || o.productName)} • ⏱ ${escapeMd(estimate)}`;
  }).join('\n\n');
  const text = `⏳ *ANTREAN RDP* — page ${page}/${pages}\n\n${lines || '_(antrean kosong)_'}\n\n_Urutan berdasarkan waktu pembayaran terverifikasi._`;
  const rows = items.map((o, i) => [[Markup.button.callback(`${(page - 1) * PAGE_SIZE + i + 1}. Pos ${o.queuePosition || i + 1} • ${o.invoice.slice(-8)}`, `r:qd:${o._id}`)]]).flat();
  const nav = [];
  if (page > 1) nav.push(Markup.button.callback('⬅️', `r:queue:${page - 1}`));
  nav.push(Markup.button.callback(`${page}/${pages}`, 'noop'));
  if (page < pages) nav.push(Markup.button.callback('➡️', `r:queue:${page + 1}`));
  rows.push(nav);
  rows.push([Markup.button.callback('🔄 Refresh Antrean', `r:queue:${page}`)]);
  rows.push([Markup.button.callback('⬅️ RDP Management', 'r:home')]);
  await answerCb(ctx);
  return safeEditText(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(rows) });
}

async function renderQueueDetail(ctx, orderId) {
  const o = await Order.findOne({ _id: orderId, category: 'rdp' }).lean();
  if (!o) {
    await answerCb(ctx, 'Order antrean tidak ditemukan', true);
    return renderQueueList(ctx, 1);
  }
  if (o.provisionStatus !== 'queued' && o.rdpState !== 'QUEUED') {
    await answerCb(ctx, 'Order sudah keluar dari antrean. Menampilkan proses terbaru.');
    return renderProvisioningDetail(ctx, orderId);
  }
  const estimate = o.queueWaitEstimateMax
    ? `${o.queueWaitEstimateMin || 0}-${o.queueWaitEstimateMax} menit`
    : o.queueFrontEtaText || '-';
  const text =
`⏳ *DETAIL ANTREAN RDP*

━━━━━━━━━━━━━━━━━━
🧾 Invoice         : \`${escapeMd(o.invoice)}\`
👤 User            : @${escapeMd(o.username || '-')} (\`${escapeMd(o.userId)}\`)
📦 Produk          : ${escapeMd(o.productName)}
🪟 OS              : *${escapeMd(o.osVersion || '-')}*
📍 Posisi Antrean  : *${Number(o.queuePosition) || '-'} / 10*
🕒 Masuk Antrean   : ${formatJakartaDate(o.queueEnqueuedAt || o.paidAt)}
⚠️ Alasan Menunggu : ${escapeMd(o.queueWaitReason || 'provider/token sedang digunakan')}
⏱ Estimasi Giliran: *${escapeMd(estimate)}*

🚀 Proses Terdepan : \`${escapeMd(o.queueFrontInvoice || '-')}\`
🪟 OS Terdepan     : ${escapeMd(o.queueFrontOsVersion || '-')}
📊 Progress Depan  : *${Number(o.queueFrontProgressPct || 0).toFixed(2)}%*
🔧 State Depan     : ${escapeMd(o.queueFrontState || '-')}
⏱ ETA Depan       : ${escapeMd(o.queueFrontEtaText || '-')}
🕒 Estimasi Update : ${formatJakartaDate(o.queueWaitEstimateAt)}
━━━━━━━━━━━━━━━━━━`;
  await answerCb(ctx);
  return safeEditText(ctx, text, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([
      [Markup.button.callback('🔄 Refresh Status Antrean', `r:qd:${o._id}`)],
      [Markup.button.callback('⬅️ Daftar Antrean', 'r:queue:1')],
    ]),
  });
}

module.exports = {
  renderProvisioningList,
  renderProvisioningDetail,
  renderQueueList,
  renderQueueDetail,
  snapshot,
  provisioningFilter,
  queueFilter,
  isActiveProvisioning,
  ACTIVE_HEARTBEAT_MS,
  ACTIVE_RDP_STATES,
};
