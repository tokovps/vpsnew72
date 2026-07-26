// Dedicated RDP Management admin handler. Active/suspended resources are scoped to lifecycle=rdp.
const { respondInSession } = require('../utils/safeEdit');
// Provides: dashboard stats, paginated list, detail view, actions (refresh/
// reboot/stop/start/delete/rebuild), search by invoice/telegram/ip/provider,
// and Health Check settings menu.
//
// Uses editMessage exclusively (single-message UX).
const { Markup } = require('telegraf');
const VpsInstance = require('../models/VpsInstance');
const Order = require('../models/Order');
const User = require('../models/User');
const providerActions = require('../providers/actions');
const ProviderApi = require('../models/ProviderApi');
const { answerCb, safeEditText } = require('../utils/safeEdit');
const { clearSession, getSession, openInputSession } = require('./sessionStore');
const settingService = require('../services/settingService');
const { getSettings, updateSetting } = settingService;
const { isPermanentProviderFailure, classifyProviderFailure } = require('../services/providerFailureClassifier');
const providerIncident = require('../services/providerIncidentService');
const { resolveWarranty, formatJakartaDate } = require('../services/warrantyService');
const claimService = require('../services/warrantyClaimService');
const {
  provisioningFilter: buildActiveRdpProvisioningFilter,
  queueFilter: buildRdpQueueFilter,
} = require('./rdpProvisioningAdminHandler');

const PAGE_SIZE = 8;
const SUSPENDED_PAGE_SIZE = 6;

// RDP yang dianggap "sudah tidak aktif" — tidak ditampilkan di daftar RDP Management.
const HIDDEN_STATUSES = ['deleted', 'terminated', 'destroyed', 'cancelled', 'suspended'];
const VISIBLE_FILTER = { lifecycle: 'rdp', status: { $nin: HIDDEN_STATUSES } };
const DO_SUSPENDED_FILTER = { lifecycle: 'rdp', status: 'suspended' };

function escapeMd(value) {
  return String(value == null || value === '' ? '-' : value).replace(/[_*`[\]\\]/g, (char) => `\\${char}`);
}

function cleanUsername(value) {
  return String(value || '').trim().replace(/^@+/, '');
}

function packageLabelOf(order, vps) {
  if (order && order.productName) return String(order.productName);
  const category = String(order && order.category || vps && vps.lifecycle || 'rdp').toUpperCase();
  const tier = String(order && order.tier || '-').toUpperCase();
  const slot = order && order.slot ? `Spec ${order.slot}` : 'Spec -';
  return `${category} ${tier} - ${slot}`;
}

function warrantyReplaceOf(settings, order, vps) {
  const category = String(order && order.category || vps && vps.lifecycle || 'rdp').toLowerCase();
  const tier = String(order && order.tier || '').toLowerCase();
  const live = tier && typeof settingService.replaceOf === 'function'
    ? settingService.replaceOf(settings, category, tier)
    : '';
  return String(live || order && order.replace || '-').trim() || '-';
}

function replaceEntitlementOf(settings, order) {
  const limit = claimService.replaceLimitOf(order, settings);
  const used = claimService.replaceUsedOf(order);
  const unlimited = claimService.isUnlimitedLimit(limit);
  return {
    limit,
    used,
    unlimited,
    remaining: unlimited ? null : Math.max(0, limit - used),
  };
}

function replaceRemainingLabel(entitlement) {
  if (entitlement.unlimited) return `Unlimited Replace (${entitlement.used}x sudah diproses)`;
  return `${entitlement.remaining}x Replace tersisa (${entitlement.used}/${entitlement.limit} terpakai)`;
}

function hasActiveWarrantyEntitlement(entry) {
  return Boolean(entry && entry.warranty && entry.warranty.active
    && entry.replaceEntitlement
    && (entry.replaceEntitlement.unlimited || entry.replaceEntitlement.remaining > 0));
}

function warrantyRemainingLabel(warranty, now = new Date()) {
  if (!warranty || !warranty.endsAt) return 'tidak tersedia';
  const diff = new Date(warranty.endsAt).getTime() - new Date(now).getTime();
  const days = Math.max(0, Math.ceil(Math.abs(diff) / (24 * 60 * 60 * 1000)));
  return diff >= 0 ? `${days} hari lagi` : `habis ${days} hari lalu`;
}

function suspendedModeMatch(entry) {
  return hasActiveWarrantyEntitlement(entry);
}

function contactUrlFor(entry) {
  if (entry.ownerUsername && /^[A-Za-z0-9_]{5,32}$/.test(entry.ownerUsername)) {
    return `https://t.me/${entry.ownerUsername}`;
  }
  return /^\d+$/.test(String(entry.ownerId || '')) ? `tg://user?id=${entry.ownerId}` : '';
}

async function loadSuspendedWarrantyEntries() {
  const [instances, settings] = await Promise.all([
    VpsInstance.find(DO_SUSPENDED_FILTER).sort({ managementHiddenAt: -1, createdAt: -1 }).lean(),
    getSettings(),
  ]);
  if (!instances.length) return [];

  const orderIds = [...new Set(instances.map((item) => String(item.orderId || '')).filter(Boolean))];
  const orders = orderIds.length
    ? await Order.find({ _id: { $in: orderIds } }, 'invoice username name userId category tier slot productName warranty replace replaceLimit replaceUsed warrantyClaimIds paidAt createdAt').lean()
    : [];
  const orderMap = Object.fromEntries(orders.map((order) => [String(order._id), order]));
  const userIds = [...new Set(instances.map((item) => {
    const order = orderMap[String(item.orderId)] || {};
    return String(order.userId || item.userId || '');
  }).filter(Boolean))];
  const apiIds = [...new Set(instances.map((item) => String(item.apiId || '')).filter(Boolean))];
  const [users, apis] = await Promise.all([
    userIds.length ? User.find({ telegramId: { $in: userIds } }, 'telegramId username name').lean() : [],
    apiIds.length ? ProviderApi.find({ _id: { $in: apiIds } }, 'label status lastError lastCheckAt').lean() : [],
  ]);
  const userMap = Object.fromEntries(users.map((user) => [String(user.telegramId), user]));
  const apiMap = Object.fromEntries(apis.map((api) => [String(api._id), api]));

  const entries = instances.map((vps) => {
    const order = orderMap[String(vps.orderId)] || {};
    const ownerId = String(order.userId || vps.userId || '');
    const user = userMap[ownerId] || {};
    const ownerUsername = cleanUsername(user.username || order.username);
    const warranty = resolveWarranty(settings, order, vps);
    const replaceEntitlement = replaceEntitlementOf(settings, order);
    return {
      vps,
      order,
      user,
      api: apiMap[String(vps.apiId)] || {},
      ownerId,
      ownerUsername,
      ownerName: user.name || order.name || '',
      warranty,
      replaceEntitlement,
    };
  });

  // Active warranties first, then closest expiry first so urgent guarantees
  // appear at the top of the admin queue.
  return entries.sort((a, b) => {
    const aActive = hasActiveWarrantyEntitlement(a);
    const bActive = hasActiveWarrantyEntitlement(b);
    if (aActive !== bActive) return aActive ? -1 : 1;
    const aEnd = a.warranty.endsAt ? new Date(a.warranty.endsAt).getTime() : Number.MAX_SAFE_INTEGER;
    const bEnd = b.warranty.endsAt ? new Date(b.warranty.endsAt).getTime() : Number.MAX_SAFE_INTEGER;
    if (aEnd !== bEnd) return aEnd - bEnd;
    return new Date(b.vps.managementHiddenAt || b.vps.createdAt || 0) - new Date(a.vps.managementHiddenAt || a.vps.createdAt || 0);
  });
}

let managementRefreshInFlight = null;
function refreshManagementSnapshotInBackground() {
  if (!managementRefreshInFlight) {
    // Never make the RDP Management menu wait up to 20 seconds for provider
    // health checks. Render the database snapshot immediately and refresh it
    // in the background for the next view. The detail Refresh button remains
    // the explicit live-check path.
    managementRefreshInFlight = Promise.resolve()
      .then(() => require('../health/vpsHealth').checkAllVps())
      .catch(() => null)
      .finally(() => { managementRefreshInFlight = null; });
  }
  return managementRefreshInFlight;
}

async function renderHome(ctx) {
  refreshManagementSnapshotInBackground();

  // Keep the dashboard counter and the realtime list on exactly the same
  // active-worker definition. The previous loose `$or` filter counted old
  // failed rows whenever their rdpState was left on an installation state.
  // A provisioning job is now counted only when its status/state are
  // non-terminal AND its worker heartbeat is still live.
  const now = Date.now();
  const provisioningFilter = buildActiveRdpProvisioningFilter(now);
  const queueFilter = buildRdpQueueFilter();
  const [total, running, provisioning, queued, stopped, failed, suspended, deleted] = await Promise.all([
    VpsInstance.countDocuments(VISIBLE_FILTER),
    VpsInstance.countDocuments({ lifecycle: 'rdp', status: 'running' }),
    Order.countDocuments(provisioningFilter),
    Order.countDocuments(queueFilter),
    VpsInstance.countDocuments({ lifecycle: 'rdp', status: 'stopped' }),
    Order.countDocuments({ category: 'rdp', $or: [{ provisionStatus: 'failed' }, { rdpState: 'FAILED' }, { status: 'failed' }] }),
    VpsInstance.countDocuments(DO_SUSPENDED_FILTER),
    VpsInstance.countDocuments({ lifecycle: 'rdp', status: { $in: ['deleted', 'terminated', 'destroyed', 'cancelled'] } }),
  ]);
  const text =
`🖥 *RDP MANAGEMENT — TERPISAH DARI VPS*

━━━━━━━━━━━━━━━━━━
📦 RDP Aktif      : *${total}*
🟢 Running        : *${running}*
🚀 Provisioning   : *${provisioning}*
⏳ Dalam Antrean  : *${queued}*
⚪ Stopped        : *${stopped}*
🔴 Failed         : *${failed}*
⛔ Suspended      : *${suspended}*
🗑 Deleted        : *${deleted}*
━━━━━━━━━━━━━━━━━━

_Provisioning realtime membaca state, stage, progress, heartbeat, dan ETA yang dipersist langsung oleh worker instalasi RDP. Tidak memakai timer palsu dari panel admin._`;
  const kb = Markup.inlineKeyboard([
    [Markup.button.callback(`🚀 Provisioning Realtime (${provisioning})`, 'r:prov:1')],
    [Markup.button.callback(`⏳ Antrean RDP (${queued})`, 'r:queue:1')],
    [Markup.button.callback(`🖥 RDP Aktif (${total})`, 'r:list:1')],
    [Markup.button.callback(`⛔ RDP Suspended & Garansi (${suspended})`, 'r:susp:home')],
    [Markup.button.callback('🔍 Cari RDP', 'r:search')],
    [Markup.button.callback('❤️ Health Check Settings', 'r:hc:settings')],
    [Markup.button.callback('🔄 Refresh Dashboard', 'r:home')],
    [Markup.button.callback('⬅️ Menu Layanan', 'a:section:service')],
  ]);
  await answerCb(ctx);
  return safeEditText(ctx, text, { parse_mode: 'Markdown', ...kb });
}

async function renderSuspendedHome(ctx) {
  const entries = await loadSuspendedWarrantyEntries();
  const active = entries.filter(hasActiveWarrantyEntitlement).length;
  const text =
`⛔ *RDP SUSPENDED & GARANSI*

━━━━━━━━━━━━━━━━━━
🛡 Garansi Aktif : *${active}*
━━━━━━━━━━━━━━━━━━

_Hanya RDP suspend yang masa garansinya masih aktif dan masih memiliki sisa replace yang ditampilkan. Pengajuan dan pengiriman data pengganti diproses dari menu Claim Admin._`;
  const rows = [
    [Markup.button.callback(`🛡 Garansi Aktif (${active})`, 'r:sl:active:1')],
    [Markup.button.callback('⬅️ Back', 'r:home')],
  ];
  await answerCb(ctx);
  return safeEditText(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(rows) });
}

async function renderSuspendedList(ctx, mode = 'active', page = 1) {
  mode = 'active';
  const allEntries = await loadSuspendedWarrantyEntries();
  const entries = allEntries.filter(suspendedModeMatch);
  const total = entries.length;
  const totalPages = Math.max(1, Math.ceil(total / SUSPENDED_PAGE_SIZE));
  page = Math.min(Math.max(1, Number(page) || 1), totalPages);
  const pageEntries = entries.slice((page - 1) * SUSPENDED_PAGE_SIZE, page * SUSPENDED_PAGE_SIZE);

  const lines = pageEntries.map((entry, index) => {
    const number = (page - 1) * SUSPENDED_PAGE_SIZE + index + 1;
    const owner = entry.ownerUsername ? `@${escapeMd(entry.ownerUsername)}` : `ID ${escapeMd(entry.ownerId)}`;
    const product = entry.order.productName || `${String(entry.order.category || entry.vps.lifecycle || 'rdp').toUpperCase()} ${String(entry.order.tier || '').toUpperCase()} Spec ${entry.order.slot || '-'}`;
    return `${number}. 👤 *${owner}*\n   🧾 \`${escapeMd(entry.order.invoice || entry.vps.orderId)}\` • ${escapeMd(product)}\n   📍 \`${escapeMd(entry.vps.publicIp || '-')}\` • ✅ ${escapeMd(warrantyRemainingLabel(entry.warranty))}\n   ♻️ ${escapeMd(replaceRemainingLabel(entry.replaceEntitlement))}`;
  }).join('\n\n');

  const text =
`🛡 *GARANSI AKTIF RDP SUSPEND* — page ${page}/${totalPages}

${lines || '_(tidak ada RDP pada kategori ini)_'}

_Daftar otomatis mengikuti sisa replace pada invoice. Setelah Claim Admin selesai memproses replace terakhir, RDP otomatis hilang dari daftar ini._`;

  const rows = pageEntries.map((entry, index) => {
    const number = (page - 1) * SUSPENDED_PAGE_SIZE + index + 1;
    const owner = entry.ownerUsername ? `@${entry.ownerUsername}` : `ID ${entry.ownerId || '-'}`;
    const urgency = warrantyRemainingLabel(entry.warranty).replace(' hari lagi', 'h');
    const quota = entry.replaceEntitlement.unlimited ? 'unlimited' : `${entry.replaceEntitlement.remaining}x`;
    return [Markup.button.callback(
      `${number}. ${owner.slice(0, 18)} • ${quota} • ${urgency}`,
      `r:sd:${entry.vps._id}:active:${page}`,
    )];
  });
  const nav = [];
  if (page > 1) nav.push(Markup.button.callback('⬅️', `r:sl:active:${page - 1}`));
  nav.push(Markup.button.callback(`${page}/${totalPages}`, 'noop'));
  if (page < totalPages) nav.push(Markup.button.callback('➡️', `r:sl:active:${page + 1}`));
  rows.push(nav);
  rows.push([Markup.button.callback('⬅️ Menu Suspended', 'r:susp:home')]);
  await answerCb(ctx);
  return safeEditText(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(rows) });
}

async function renderSuspendedDetail(ctx, vpsId, mode = 'active', page = 1) {
  const entries = await loadSuspendedWarrantyEntries();
  const entry = entries.find((item) => String(item.vps._id) === String(vpsId));
  if (!entry || !hasActiveWarrantyEntitlement(entry)) {
    await answerCb(ctx, 'Garansi aktif atau sisa replace RDP ini sudah tidak tersedia.', true);
    return renderSuspendedList(ctx, 'active', page);
  }
  const { vps, order, api, warranty, replaceEntitlement } = entry;
  const owner = entry.ownerUsername ? `@${escapeMd(entry.ownerUsername)}` : '-';
  const warrantyStatus = warranty.endsAt
    ? warranty.active ? `✅ AKTIF — ${warrantyRemainingLabel(warranty)}` : `⌛ BERAKHIR — ${warrantyRemainingLabel(warranty)}`
    : '⚠️ TIDAK TERSEDIA';
  const product = packageLabelOf(order, vps);
  const settings = await getSettings();
  const replaceText = warrantyReplaceOf(settings, order, vps);
  const reason = String(vps.providerError || api.lastError || 'Token/akun provider tidak dapat diakses').slice(0, 350);
  const text =
`⛔ *DETAIL RDP SUSPENDED / GARANSI*

━━━━━━━━━━━━━━━━━━
👤 Username       : *${owner}*
🪪 Nama           : ${escapeMd(entry.ownerName || '-')}
🆔 Telegram ID    : \`${escapeMd(entry.ownerId)}\`

🧾 Invoice        : \`${escapeMd(order.invoice || vps.orderId)}\`
📦 Paket          : ${escapeMd(product)}
🏷 Kategori       : ${escapeMd(String(order.category || vps.lifecycle || 'rdp').toUpperCase())}
📊 Tier / Spec    : ${escapeMd(String(order.tier || '-').toUpperCase())} / ${escapeMd(order.slot || '-')}

☁ Provider       : ${escapeMd(String(vps.provider || api.provider || '-').toUpperCase())}
🔑 Label Token    : ${escapeMd(api.label || '-')}
📌 Status Token   : ${escapeMd(api.status || 'SUSPENDED')}
🆔 Instance ID    : \`${escapeMd(vps.instanceId || '-')}\`
📍 Public IP      : \`${escapeMd(vps.publicIp || '-')}\`
🌍 Region         : ${escapeMd(vps.region || '-')}
🖥 OS             : ${escapeMd(vps.osLabel || '-')}
📛 Size           : \`${escapeMd(vps.size || order.sizeSlug || '-')}\`

🛒 Tanggal Beli  : ${formatJakartaDate(warranty.purchasedAt)}
🛡 Lama Garansi  : ${warranty.days ? `${warranty.days} hari` : '-'}
📆 Garansi Akhir : ${formatJakartaDate(warranty.endsAt)}
♻️ Paket Replace  : *${escapeMd(replaceText)}*
♻️ Sisa Replace   : *${escapeMd(replaceRemainingLabel(replaceEntitlement))}*
📣 Status Garansi: *${escapeMd(warrantyStatus)}*

⛔ Suspended Pada : ${formatJakartaDate(vps.managementHiddenAt || vps.lastHealthAt)}
⚠️ Penyebab       : ${escapeMd(reason)}
━━━━━━━━━━━━━━━━━━

_User mengajukan Claim/Replace dari menu user. Admin memproses dan mengirim data pengganti hanya dari menu Claim Admin. Daftar ini otomatis hilang saat sisa replace habis atau masa garansi berakhir._`;

  const rows = [];
  const contactUrl = contactUrlFor(entry);
  if (contactUrl) rows.push([Markup.button.url('💬 Hubungi Pemilik', contactUrl)]);
  rows.push([Markup.button.callback('🛡 Buka Menu Claim Admin', 'a:claim:list:1')]);
  rows.push([Markup.button.callback('⬅️ Kembali ke Daftar', `r:sl:active:${page}`)]);
  await answerCb(ctx);
  return safeEditText(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(rows) });
}

async function updateSuspendedWarrantyStatus(ctx, nextStatus, vpsId, mode = 'active', page = 1) {
  // Backward compatibility for buttons from old Telegram messages. Warranty
  // processing is now centralized in the Claim Admin queue and this legacy
  // callback must never mutate a separate per-instance status again.
  await answerCb(ctx, 'Proses garansi sekarang dilakukan dari menu Claim Admin.', true);
  return renderSuspendedDetail(ctx, vpsId, 'active', page);
}

async function renderList(ctx, page = 1) {
  refreshManagementSnapshotInBackground();
  const filter = { ...VISIBLE_FILTER };
  const total = await VpsInstance.countDocuments(filter);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  page = Math.min(Math.max(1, page), totalPages);
  const items = await VpsInstance.find(filter).sort({ createdAt: -1 }).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean();
  const orderIds = items.map(i => i.orderId);
  const [orders, settings] = await Promise.all([
    Order.find({ _id: { $in: orderIds } }, 'invoice username userId category tier slot productName warranty replace paidAt createdAt').lean(),
    getSettings(),
  ]);
  const oMap = Object.fromEntries(orders.map(o => [String(o._id), o]));

  const lines = items.map((v, i) => {
    const o = oMap[String(v.orderId)] || {};
    const idx = (page - 1) * PAGE_SIZE + i + 1;
    const warranty = resolveWarranty(settings, o, v);
    const username = o.username ? `@${o.username}` : String(o.userId || '-');
    const warrantyEnd = warranty.endsAt ? formatJakartaDate(warranty.endsAt, false) : '-';
    const packageLabel = packageLabelOf(o, v);
    const replaceText = warrantyReplaceOf(settings, o, v);
    return `${idx}. \`${o.invoice || v.orderId.slice(0,8)}\` • ${escapeMd(username)} • ${escapeMd(packageLabel)} • ♻️ ${escapeMd(replaceText)} • ${statusIcon(v.status)} • 🛡 ${warrantyEnd}`;
  }).join('\n');

  const text =
`📋 *DAFTAR RDP* — page ${page}/${totalPages} (${total} total)

${lines || '_(kosong)_'}

_Pilih RDP untuk detail:_`;

  const rows = items.map((v, i) => {
    const o = oMap[String(v.orderId)] || {};
    const idx = (page - 1) * PAGE_SIZE + i + 1;
    const username = o.username ? `@${o.username}` : String(o.userId || '-');
    return [Markup.button.callback(`${idx}. ${username.slice(0, 18)} • ${v.provider}`, `r:d:${v._id}`)];
  });
  const nav = [];
  if (page > 1) nav.push(Markup.button.callback('⬅️', `r:list:${page - 1}`));
  nav.push(Markup.button.callback(`${page}/${totalPages}`, 'noop'));
  if (page < totalPages) nav.push(Markup.button.callback('➡️', `r:list:${page + 1}`));
  rows.push(nav);
  rows.push([Markup.button.callback('⬅️ Back', 'r:home')]);
  await answerCb(ctx);
  return safeEditText(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(rows) });
}

function statusIcon(st) {
  if (st === 'running') return '🟢 running';
  if (st === 'stopped') return '⚪ stopped';
  if (st === 'terminated' || st === 'destroyed') return '🗑 terminated';
  if (st === 'suspended') return '⛔ suspended';
  if (st === 'unknown') return '⚠️ unknown';
  if (st === 'error' || st === 'offline') return '🔴 ' + st;
  return '🟡 ' + (st || 'unknown');
}

async function renderDetail(ctx, vpsId) {
  const v = await VpsInstance.findOne({ _id: vpsId, lifecycle: 'rdp' }).lean();
  if (!v) { await answerCb(ctx, 'RDP tidak ditemukan', true); return; }
  const o = await Order.findById(v.orderId).lean();
  const inv = (o && o.invoice) || '-';
  const uname = (o && o.username) || '-';
  const uid = (o && o.userId) || v.userId || '-';
  // Read current warranty settings on every detail view. Existing orders stay
  // anchored to their selected tier, while the end date follows the latest
  // admin-configured warranty days in real time.
  const currentSettings = await getSettings();
  const warrantyInfo = resolveWarranty(currentSettings, o, v);
  const warrantyStatus = warrantyInfo.endsAt
    ? warrantyInfo.active ? '✅ aktif' : '⚠️ berakhir'
    : '— tidak tersedia';
  const packageLabel = packageLabelOf(o, v);
  const replaceText = warrantyReplaceOf(currentSettings, o, v);

  // Live provider read. A failed API call must never leave a stale green
  // `running` status on screen. Permanent access failures quarantine the API
  // and hide its RDP records; temporary failures produce `unknown`.
  let live = null;
  let liveSource = 'db-snapshot';
  let statusOverride = null;
  let healthAt = v.lastHealthAt;
  try {
    const api = await ProviderApi.findById(v.apiId);
    if (!api) {
      statusOverride = 'unknown';
      liveSource = 'provider-missing';
      healthAt = new Date();
      await VpsInstance.updateOne({ _id: v._id }, { $set: {
        status: 'unknown', lastHealthAt: healthAt,
        lastHealthStatus: 'provider_api_missing',
        providerError: 'ProviderApi record tidak ditemukan',
      } });
    } else {
      const adapter = require('../providers').get(v.provider);
      if (adapter && typeof adapter.getInstance === 'function') {
        const inst = await adapter.getInstance(api, v.instanceId);
        if (inst && inst.exists) {
          const mappedStatus = inst.status === 'active' ? 'running' : inst.status === 'off' ? 'stopped' : inst.status;
          live = { ...inst, status: mappedStatus };
          liveSource = 'provider-api';
          healthAt = new Date();
          await VpsInstance.updateOne({ _id: v._id }, { $set: {
            status: mappedStatus || 'unknown',
            publicIp: inst.publicIp || v.publicIp || '',
            region: inst.region || v.region || '',
            size: inst.sizeSlug || v.size || '',
            lastHealthAt: healthAt,
            lastHealthStatus: mappedStatus || 'unknown',
            providerError: '',
          } });
        } else if (inst && inst.error) {
          const classification = classifyProviderFailure(inst.errorMeta || inst.error);
          healthAt = new Date();
          if (classification.permanent) {
            await providerIncident.suspendProviderAccess(api, inst.errorMeta || inst.error, {
              source: 'rdp-management-detail',
            });
            statusOverride = 'suspended';
            liveSource = 'provider-suspended';
          } else {
            statusOverride = 'unknown';
            liveSource = 'provider-unreachable';
            await VpsInstance.updateOne({ _id: v._id }, { $set: {
              status: 'unknown', lastHealthAt: healthAt,
              lastHealthStatus: 'api_unreachable',
              providerError: classification.message.slice(0, 500),
            } });
          }
        } else if (inst && ['destroyed', 'gone'].includes(inst.status)) {
          statusOverride = 'destroyed';
          liveSource = 'provider-api';
          healthAt = new Date();
          await VpsInstance.updateOne({ _id: v._id }, { $set: {
            status: 'destroyed', lastHealthAt: healthAt, lastHealthStatus: 'destroyed',
          } });
        }
      } else {
        const acts = providerActions.forProvider(v.provider);
        const result = acts ? await acts.getStatus(api, v) : { ok: false, error: 'Provider action tidak tersedia' };
        healthAt = new Date();
        if (result.ok) {
          statusOverride = result.status;
          liveSource = 'provider-api';
          await VpsInstance.updateOne({ _id: v._id }, { $set: {
            status: result.status, lastHealthAt: healthAt,
            lastHealthStatus: result.status, providerError: '',
          } });
        } else {
          const classification = classifyProviderFailure(result.errorMeta || result.error);
          if (classification.permanent) {
            await providerIncident.suspendProviderAccess(api, result.errorMeta || result.error, {
              source: 'rdp-management-detail',
            });
            statusOverride = 'suspended';
            liveSource = 'provider-suspended';
          } else {
            statusOverride = 'unknown';
            liveSource = 'provider-unreachable';
            await VpsInstance.updateOne({ _id: v._id }, { $set: {
              status: 'unknown', lastHealthAt: healthAt,
              lastHealthStatus: 'api_unreachable',
              providerError: classification.message.slice(0, 500),
            } });
          }
        }
      }
    }
  } catch (error) {
    const classification = classifyProviderFailure(error);
    healthAt = new Date();
    if (classification.permanent && v.apiId) {
      await providerIncident.suspendProviderAccess(v.apiId, error, { source: 'rdp-management-detail' });
      statusOverride = 'suspended';
      liveSource = 'provider-suspended';
    } else {
      statusOverride = 'unknown';
      liveSource = 'provider-unreachable';
      await VpsInstance.updateOne({ _id: v._id }, { $set: {
        status: 'unknown', lastHealthAt: healthAt,
        lastHealthStatus: 'api_unreachable',
        providerError: classification.message.slice(0, 500),
      } }).catch(() => {});
    }
  }

  // Field resolution priority: LIVE (DO API) → Order.verified* → Order.parsed
  const liveOr = (path, fallback) => (live && (live[path] || live[path] === 0) ? live[path] : fallback);
  const cpuVal    = liveOr('vcpus',    (o && o.verifiedVcpus)    || (o && o.cpu)    || null);
  const ramMbVal  = liveOr('memoryMb', (o && o.verifiedMemoryMb) || (o && o.ramMb)  || null);
  const diskGbVal = liveOr('diskGb',   (o && o.verifiedDiskGb)   || (o && o.diskGb) || null);
  const sizeSlug  = liveOr('sizeSlug', (o && o.verifiedSizeSlug) || v.size || '-');
  const regionVal = liveOr('region',   v.region || '-');
  const statusVal = statusOverride || liveOr('status', v.status);
  const ipVal     = liveOr('publicIp', v.publicIp || '');
  const bw = (o && o.bwTb) ? `${o.bwTb} TB` : '-';

  const cpuLine  = cpuVal    ? `${cpuVal} vCPU`  : '-';
  const ramLine  = ramMbVal  ? `${(ramMbVal / 1024).toFixed(ramMbVal % 1024 === 0 ? 0 : 1)} GB (${ramMbVal} MB)` : '-';
  const diskLine = diskGbVal ? `${diskGbVal} GB` : '-';

  const authLine = v.password ? `🔑 Password       : \`${v.password}\`` : '';
  const sourceLine = liveSource === 'provider-api'
    ? `🛰 Sumber Data    : LIVE dari ${v.provider.toUpperCase()} API`
    : liveSource === 'provider-suspended'
      ? '⛔ Sumber Data    : AKUN/TOKEN PROVIDER SUSPENDED — dikeluarkan dari daftar aktif'
      : liveSource === 'provider-unreachable'
        ? '⚠️ Sumber Data    : Provider API sementara tidak dapat diverifikasi'
        : liveSource === 'provider-missing'
          ? '⚠️ Sumber Data    : Provider API sudah tidak tersedia di database'
          : '🛰 Sumber Data    : Snapshot database';
  const text =
`🖥 *DETAIL RDP*

━━━━━━━━━━━━━━━━━━
🧾 Invoice        : \`${inv}\`
🆔 Telegram ID    : \`${uid}\`
👤 Username       : @${uname}
📦 Paket          : ${escapeMd(packageLabel)}
📊 Tier / Spec    : ${String(o && o.tier || '-').toUpperCase()} / ${o && o.slot || '-'}

☁ Provider       : ${v.provider.toUpperCase()}
🆔 Instance ID    : \`${v.instanceId}\`
🌍 Region         : ${regionVal}
🖥 OS             : ${v.osLabel}
📛 Size Slug      : \`${sizeSlug}\`
⚡ CPU            : ${cpuLine}
💾 RAM            : ${ramLine}
💿 Disk           : ${diskLine}
🌐 Bandwidth      : ${bw}

📍 Public IP      : \`${ipVal || '-'}\`
👤 Login User     : \`${v.username}\`
${authLine}
🔌 RDP Port       : 3389

📌 Status         : ${statusIcon(statusVal)}
${sourceLine}
🕒 Last Health    : ${healthAt ? new Date(healthAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) : '-'}
🛒 Tanggal Beli  : ${formatJakartaDate(warrantyInfo.purchasedAt)}
🛡 Lama Garansi  : ${warrantyInfo.days ? `${warrantyInfo.days} hari` : '-'} (${warrantyStatus})
📆 Garansi Akhir : ${formatJakartaDate(warrantyInfo.endsAt)}
♻️ Replace Garansi: ${escapeMd(replaceText)}
📅 Created        : ${new Date(v.createdAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}
━━━━━━━━━━━━━━━━━━`;
  const inactive = ['suspended', 'terminated', 'destroyed', 'deleted'].includes(statusVal);
  const kb = statusVal === 'suspended'
    ? Markup.inlineKeyboard([
      [Markup.button.callback('🛡 Buka Detail & Proses Garansi', `r:sd:${v._id}:all:1`)],
      [Markup.button.callback('⬅️ Menu RDP Suspended', 'r:susp:home')],
    ])
    : inactive
      ? Markup.inlineKeyboard([[Markup.button.callback('⬅️ Kembali ke Daftar Aktif', 'r:list:1')]])
      : Markup.inlineKeyboard([
      [Markup.button.callback('🔄 Refresh Status', `r:a:refresh:${v._id}`),
       Markup.button.callback('🔁 Reboot', `r:a:reboot:${v._id}`)],
      [Markup.button.callback('⏹ Stop', `r:a:stop:${v._id}`),
       Markup.button.callback('▶ Start', `r:a:start:${v._id}`)],
      [Markup.button.callback('🗑 Delete RDP', `r:a:delete:${v._id}`)],
      [Markup.button.callback('⬅️ Back', 'r:list:1')],
    ]);
  await answerCb(ctx);
  return safeEditText(ctx, text, { parse_mode: 'Markdown', ...kb });
}

async function doAction(ctx, action, vpsId) {
  const v = await VpsInstance.findOne({ _id: vpsId, lifecycle: 'rdp' });
  if (!v) { await answerCb(ctx, 'RDP tidak ditemukan', true); return; }
  const api = await ProviderApi.findById(v.apiId);
  if (!api) { await answerCb(ctx, 'Provider API tidak ditemukan', true); return; }
  const acts = providerActions.forProvider(v.provider);
  if (!acts) { await answerCb(ctx, 'Provider tidak didukung', true); return; }

  let result;
  if (action === 'refresh') {
    result = await acts.getStatus(api, v);
    if (result.ok) {
      v.status = result.status;
      v.lastHealthAt = new Date();
      v.lastHealthStatus = result.status;
      v.providerError = '';
      await v.save();
    } else {
      const failure = classifyProviderFailure(result.errorMeta || result.error);
      if (!failure.permanent) {
        v.status = 'unknown';
        v.lastHealthAt = new Date();
        v.lastHealthStatus = 'api_unreachable';
        v.providerError = failure.message.slice(0, 500);
        await v.save();
      }
    }
  } else if (action === 'reboot') { result = await acts.reboot(api, v); }
  else if (action === 'stop')   { result = await acts.stop(api, v);   if (result.ok) { v.status = 'stopped'; await v.save(); } }
  else if (action === 'start')  { result = await acts.start(api, v);  if (result.ok) { v.status = 'running'; await v.save(); } }
  else if (action === 'delete') {
    result = await acts.del(api, v);
    // Bugfix: if the provider account itself is permanently dead (invalid
    // token / unauthorized / suspended / closed), the provider API call
    // will NEVER succeed — the droplet cannot be reached, but it also can't
    // be reached to keep blocking cleanup. In that case skip provider API
    // deletion and fall back to a DB-only removal so the record doesn't
    // stay stuck in RDP Management forever.
    let dbOnlyCleanup = false;
    if (!result.ok && isPermanentProviderFailure(result.errorMeta || result.error)) {
      await providerIncident.suspendProviderAccess(api, result.errorMeta || result.error, {
        source: 'rdp-management-delete',
      });
      dbOnlyCleanup = true;
      result = { ok: true };
    }
    if (result.ok) {
      // Tandai RDP sebagai 'deleted' — supaya langsung hilang dari daftar
      // RDP Management. Data order/transaksi tetap utuh di DB (Order tidak
      // dihapus). Status detail juga di-flush.
      v.status = 'deleted';
      v.lastHealthAt = new Date();
      v.lastHealthStatus = dbOnlyCleanup ? 'provider_dead' : 'deleted';
      await v.save();
      // Setelah delete: langsung balik ke list (bukan render detail RDP yang
      // sudah hilang) supaya admin tidak bingung.
      await answerCb(ctx, dbOnlyCleanup
        ? '🗑 RDP dihapus dari database (provider tidak aktif/API tidak dapat dihubungi)'
        : '🗑 RDP berhasil dihapus');
      return renderList(ctx, 1);
    }
  }
  else { result = { ok: false, error: 'unknown action' }; }

  if (!result.ok && isPermanentProviderFailure(result.errorMeta || result.error)) {
    await providerIncident.suspendProviderAccess(api, result.errorMeta || result.error, {
      source: `vps-management-${action}`,
    });
    await answerCb(ctx, '⛔ Akun/token provider suspended. RDP dikeluarkan dari daftar aktif.', true);
    return renderList(ctx, 1);
  }

  await answerCb(ctx, result.ok ? '✅ OK' : ('❌ ' + (result.error || '').slice(0, 60)), true);
  return renderDetail(ctx, vpsId);
}

async function startSearch(ctx) {
  openInputSession(ctx, { action: 'rdp_search', returnTo: 'r:home' });
  await answerCb(ctx);
  return safeEditText(ctx,
`🔍 *CARI RDP*

Kirim kata kunci pencarian. Bot akan mencocokkan pada:
• Invoice
• Telegram ID / Username (boleh @username)
• Public IP
• Provider (aws/digitalocean/linode/azure)
• Nama OS Windows
• Instance ID`,
    { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Back', 'r:home')]]) });
}

async function handleSearchText(ctx, q) {
  const sess = getSession(ctx.from.id);
  if (!sess || sess.action !== 'rdp_search') return false;
  clearSession(ctx.from.id);
  const normalizedQuery = String(q || '').trim().replace(/^@+/, '');
  const rx = new RegExp(normalizedQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const orders = await Order.find({ $or: [{ invoice: rx }, { userId: rx }, { username: rx }] }, '_id invoice username userId category tier slot productName warranty replace paidAt createdAt').lean();
  const orderIds = orders.map(o => String(o._id));
  const items = await VpsInstance.find({
    ...VISIBLE_FILTER,
    $or: [
      { publicIp: rx }, { provider: rx }, { instanceId: rx },
      { orderId: { $in: orderIds } },
    ],
  }).limit(20).lean();
  if (!items.length) {
    try { await ctx.deleteMessage(ctx.message.message_id); } catch (_) {}
    await respondInSession(ctx, `🔍 Tidak ada hasil untuk: \`${q}\``, { parse_mode: 'Markdown' });
    return true;
  }
  try { await ctx.deleteMessage(ctx.message.message_id); } catch (_) {}
  const orderMap = Object.fromEntries((await Order.find(
    { _id: { $in: items.map(i => i.orderId) } },
    'invoice username userId category tier slot productName warranty replace paidAt createdAt',
  ).lean()).map(o => [String(o._id), o]));
  const rows = items.map(v => {
    const order = orderMap[String(v.orderId)] || {};
    const username = order.username ? `@${order.username}` : String(order.userId || '-');
    return [Markup.button.callback(
      `${username.slice(0, 20)} • ${v.provider} • ${v.publicIp}`,
      `r:d:${v._id}`,
    )];
  });
  rows.push([Markup.button.callback('⬅️ Back', 'r:home')]);
  await respondInSession(ctx, `🔍 *Hasil* (${items.length}):`, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(rows) });
  return true;
}

async function renderHcSettings(ctx) {
  const s = await getSettings();
  const cur = parseInt(s.healthCheckIntervalMinutes, 10) || 15;
  const enabled = (s.vpsHealthCheckEnabled || 'on') === 'on';
  const text =
`❤️ *HEALTH CHECK SETTINGS*

Status  : ${enabled ? '🟢 Aktif' : '🔴 Nonaktif'}
Interval: *${cur} menit*

_Engine health-check provider digunakan bersama, tetapi daftar ini hanya menampilkan lifecycle RDP. Bot memeriksa status RDP aktif secara live. Akun/token suspend akan ditandai SUSPENDED, admin diberi notifikasi, dan RDP terkait dikeluarkan dari daftar aktif. Gangguan jaringan sementara menjadi UNKNOWN, bukan RUNNING._`;
  const rows = [
    [Markup.button.callback(enabled ? '🔴 Nonaktifkan' : '🟢 Aktifkan', 'r:hc:tog')],
  ];
  const opts = [5, 10, 15, 30, 60];
  rows.push(opts.map(n => Markup.button.callback(`${cur === n ? '✅ ' : ''}${n}m`, `r:hc:set:${n}`)));
  rows.push([Markup.button.callback('✏️ Custom (menit)', 'r:hc:custom')]);
  rows.push([Markup.button.callback('▶ Run Now', 'r:hc:run')]);
  rows.push([Markup.button.callback('⬅️ Back', 'r:home')]);
  await answerCb(ctx);
  return safeEditText(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(rows) });
}

async function setHcInterval(ctx, minutes) {
  const n = parseInt(minutes, 10);
  if (!Number.isFinite(n) || n < 1) { await answerCb(ctx, 'Nilai tidak valid', true); return; }
  await updateSetting({ healthCheckIntervalMinutes: n });
  require('./adminPanelStore'); // ensure loaded
  const vpsHealth = require('../health/vpsHealth');
  vpsHealth.restart();
  await answerCb(ctx, `✅ Interval → ${n} menit`);
  return renderHcSettings(ctx);
}

async function toggleHc(ctx) {
  const s = await getSettings();
  const next = (s.vpsHealthCheckEnabled || 'on') === 'on' ? 'off' : 'on';
  await updateSetting({ vpsHealthCheckEnabled: next });
  require('../health/vpsHealth').restart();
  await answerCb(ctx, next === 'on' ? '🟢 Diaktifkan' : '🔴 Dinonaktifkan');
  return renderHcSettings(ctx);
}

async function runHcNow(ctx) {
  await answerCb(ctx, '⏳ Running...');
  const r = await require('../health/vpsHealth').checkAllVps();
  return safeEditText(ctx,
    `❤️ *HEALTH CHECK — MANUAL RUN*\n\nDiperiksa: *${r.checked}*\nAlert/perubahan: *${r.alerts}*\nRDP suspended/hidden: *${r.suspended || 0}*\n\n_Status sudah disinkronkan dan notifikasi penting dikirim ke admin._`,
    { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Back', 'r:home')]]) });
}

async function startCustomHc(ctx) {
  openInputSession(ctx, { action: 'rdp_hc_custom', returnTo: 'r:hc:settings' });
  await answerCb(ctx);
  return safeEditText(ctx,
    '✏️ Kirim interval baru (menit, angka integer ≥ 1):',
    { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Back', 'r:hc:settings')]]) });
}

async function handleCustomHcText(ctx, t) {
  const sess = getSession(ctx.from.id);
  if (!sess || sess.action !== 'rdp_hc_custom') return false;
  const returnTo = sess.returnTo || 'r:hc:settings';
  clearSession(ctx.from.id);
  const n = parseInt(String(t).replace(/\D/g, ''), 10);
  const { respondSaved } = require('../utils/safeEdit');
  if (!Number.isFinite(n) || n < 1) { await respondSaved(ctx, '⚠️ Nilai tidak valid — tekan Kembali dan coba lagi.', returnTo); return true; }
  await updateSetting({ healthCheckIntervalMinutes: n });
  require('../health/vpsHealth').restart();
  await respondSaved(ctx, `✅ Interval Health Check diatur ke *${n} menit*.`, returnTo);
  return true;
}

module.exports = {
  renderHome, renderList, renderDetail, doAction,
  renderSuspendedHome, renderSuspendedList, renderSuspendedDetail, updateSuspendedWarrantyStatus,
  startSearch, handleSearchText,
  renderHcSettings, setHcInterval, toggleHc, runHcNow, startCustomHc, handleCustomHcText,
};
