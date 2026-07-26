// Catalog Service — realtime stock/status/eta + optional admin-triggered catalog delivery.
//
// Data sources (NO new DB tables/models — all existing):
//   • Setting document → prices, specs, and tier captions
//   • ProviderApi.count({ enabled:true, status:'READY' }) → stock number
//   • provisionQueue.stats() → queue running + pending for ETA
//
// Public API:
//   • getStock()            → { ready, statusLine, etaLine, statusEmoji }
//   • buildCatalogText(s?)  → full catalog text (Markdown)
//   • refreshChannel(bot,{notifyUsers:true}) → send catalog directly to bot users
//   • scheduleUpdate(bot)   → debounced trigger — safe to call from many hooks
//   • attachBot(bot)        → save bot ref so hooks with no ctx can trigger

const ProviderApi = require('../models/ProviderApi');
const Order = require('../models/Order');
const { getSettings, specOf } = require('./settingService');
const { provisionQueue } = require('../queues/provisionQueue');

let botRef = null;
function attachBot(b) { botRef = b; }
function getBot() { return botRef; }

// ---------------- Stock / Status / ETA (single source of truth) ----------------
// SUM of Quota Available across providers that are ENABLED and available to
// serve stock. INCLUDES 'LOCKED' (currently running an install) — locked
// providers still have quota; they're only temporarily busy, not out-of-stock.
// EXCLUDES: ERROR, QUOTA_FULL, SUSPENDED, USED, disabled providers, and any
// row with quotaAvailable <= 0.
//
// This separation was introduced to fix the bug where "Provider LOCKED"
// (Windows install in progress) was wrongly interpreted as "STOCK KOSONG".
async function getReservedOrderCount() {
  try {
    return await Order.countDocuments({
      status: { $in: ['waiting_payment', 'processing', 'rdp_processing'] },
      purchasePreflightStatus: 'passed',
      provisionStatus: { $nin: ['success', 'failed'] },
    });
  } catch (_) { return 0; }
}

async function getReadyQuotaSum() {
  try {
    const [rows, reserved] = await Promise.all([
      ProviderApi.find(
        { enabled: true, status: { $in: ['READY', 'LOCKED'] }, quotaAvailable: { $gt: 0 } },
        { quotaAvailable: 1 },
      ).lean(),
      getReservedOrderCount(),
    ]);
    const rawQuota = rows.reduce((sum, r) => sum + (Number(r.quotaAvailable) || 0), 0);
    // quotaAvailable is decremented only after a provisioning succeeds. Active
    // invoices/orders therefore reserve one future quota each so the queue can
    // never accept more paid orders than the provider pool can eventually make.
    return Math.max(0, rawQuota - reserved);
  } catch (_) { return 0; }
}

// Availability breakdown: distinguishes "stock exists but all providers busy"
// (all provisioning slots LOCKED) from "truly out of stock" (0 available).
// Used by Buy-menu guard to decide between "STOCK KOSONG" vs "ANTRIAN".
async function getProviderAvailability() {
  try {
    const [rows, reserved] = await Promise.all([
      ProviderApi.find(
        { enabled: true, status: { $in: ['READY', 'LOCKED'] }, quotaAvailable: { $gt: 0 } },
        { status: 1, quotaAvailable: 1 },
      ).lean(),
      getReservedOrderCount(),
    ]);
    let rawStock = 0, readyProviders = 0, lockedProviders = 0;
    for (const r of rows) {
      const q = Number(r.quotaAvailable) || 0;
      if (q <= 0) continue;
      rawStock += q;
      if (r.status === 'READY') readyProviders++;
      else if (r.status === 'LOCKED') lockedProviders++;
    }
    const stock = Math.max(0, rawStock - reserved);
    // allBusy is informational only. Buying remains enabled while sellable
    // quota exists; paid orders are queued behind the active token.
    const allBusy = stock > 0 && readyProviders === 0 && lockedProviders > 0;
    return { stock, rawStock, reserved, readyProviders, lockedProviders, allBusy };
  } catch (_) {
    return { stock: 0, rawStock: 0, reserved: 0, readyProviders: 0, lockedProviders: 0, allBusy: false };
  }
}

// Unified status thresholds — SAME logic used by Admin Panel, Buy Menu, and
// Channel catalog. Based on SUM(quotaAvailable) of READY & ENABLED providers.
//   > 5  → 🟢 Online
//   1–5  → 🟡 Terbatas
//   0    → 🔴 Habis
function statusLine(ready) {
  if (ready > 5) return { emoji: '🟢', text: '🟢 Status Layanan : Online', short: '🟢 Status : Online' };
  if (ready >= 1) return { emoji: '🟡', text: '🟡 Status Layanan : Terbatas', short: '🟡 Status : Terbatas' };
  return { emoji: '🔴', text: '🔴 Status Layanan : Habis', short: '🔴 Status : Habis' };
}

function etaLine(ready, queueStats) {
  if (ready === 0) return '❌ Estimasi Aktivasi : Tidak Tersedia';
  const total = (queueStats.running || 0) + (queueStats.pending || 0);
  if (total === 0 && ready > 5) return '⚡ Estimasi Aktivasi : ±1 Menit';
  if (total >= 1 && total <= 5)  return '⚡ Estimasi Aktivasi : ±1-3 Menit';
  if (total >= 6 && total <= 10) return '⏳ Estimasi Aktivasi : ±3-5 Menit';
  if (total > 10)                return '⏳ Estimasi Aktivasi : ±5-10 Menit';
  return '⚡ Estimasi Aktivasi : ±1-3 Menit';
}

async function getStock() {
  // UNIFIED with Admin Panel logic: stock = SUM(quotaAvailable) across
  // provider APIs that are ENABLED and status === 'READY'.
  // Providers with status ERROR/LOCKED/DISABLED/SUSPENDED/QUOTA_FULL or
  // quotaAvailable === 0 are naturally excluded by the filter/sum.
  const ready = await getReadyQuotaSum();
  const qs = provisionQueue.stats();
  const st = statusLine(ready);
  return {
    ready,
    statusEmoji: st.emoji,
    statusLine: st.text,
    statusLineShort: st.short,
    stockLine: `${st.emoji} Stock Ready : ${ready}`,
    etaLine: etaLine(ready, qs),
    queue: qs,
  };
}

// Buy-menu specific stock: sum of quotaAvailable across READY providers.
// Uses the SAME statusLine() thresholds as Admin Panel & Channel — one source
// of truth to guarantee identical indicators everywhere.
async function getBuyMenuStock() {
  const av = await getProviderAvailability();
  const qs = provisionQueue.stats();
  const st = statusLine(av.stock);
  return {
    stock: av.stock,
    readyProviders: av.readyProviders,
    lockedProviders: av.lockedProviders,
    allBusy: av.allBusy,
    statusLine: st.text,
    stockLine: `${st.emoji} Stock Ready : ${av.stock}`,
    etaLine: etaLine(av.stock, qs),
    queue: qs,
  };
}

// ---------------- Catalog text builder ----------------
function rupiah(n) {
  if (!n && n !== 0) return 'Rp0';
  return 'Rp' + Number(n).toLocaleString('id-ID');
}

async function marketPrice(n) {
  const usd = await require('./currencyService').idrToUsdLive(n);
  return `${rupiah(n)} / $${usd.toFixed(2)}`;
}

// Parse a free-form spec string into a normalized compact line.
// Accepts flexible admin input like:
//   "2GB RAM\n2 CPU\n60GB SSD\n3TB BW"   or "2 CPU 2GB RAM 60 SSD 3 TB"
// Returns e.g. "2C • 2GB • 60SSD • 3TB BW"  (VPS) / drops BW segment when null.
function parseSpec(raw, { includeBw = true } = {}) {
  const s = String(raw || '').replace(/\r/g, '');
  const num = (re) => { const m = s.match(re); return m ? m[1] : null; };
  const cpu = num(/(\d+)\s*(?:c(?:pu|ore)?s?|vcpu)/i);
  const ram = num(/(\d+)\s*g\s*b?\s*(?:ram|memory|mem)?/i) || num(/(\d+)\s*g\b/i);
  const ssd = num(/(\d+)\s*g\s*b?\s*(?:ssd|nvme|disk|storage)/i);
  const bw  = num(/(\d+)\s*t\s*b?\s*(?:bw|bandwidth|traffic)?/i);
  const segs = [];
  if (cpu) segs.push(`${cpu}C`);
  if (ram) segs.push(`${ram}GB`);
  if (ssd) segs.push(`${ssd}SSD`);
  if (includeBw && bw) segs.push(`${bw}TB BW`);
  if (!segs.length) {
    // Fallback: collapse original spec into one line
    return s.split('\n').map(x => x.trim()).filter(Boolean).join(' • ');
  }
  return segs.join(' • ');
}

const CIRCLED = ['①', '②', '③'];

// Build monospace-aligned block for a tier. Uses backtick code fencing so
// spacing is preserved on Android/iOS/Desktop equally.
async function tierBlock(s, category, tier, stock) {
  const icon = category === 'vps' ? '💻' : '🖥';
  const catLabel = category === 'vps' ? 'VPS' : 'RDP';
  const includeBw = category === 'vps';
  const promoSvc = require('./promoService');
  // Collect rows
  const rows = [];
  let anyDiscount = false;
  for (const slot of [1, 2, 3]) {
    const info = specOf(s, category, tier, slot);
    const compact = parseSpec(info.spec, { includeBw });
    const orig = info.price || 0;
    const r = orig > 0 ? await promoSvc.applyToPrice(orig, category, tier) : { discounted: 0, original: 0, promo: null };
    let priceStr;
    if (r.promo && r.discounted !== r.original) {
      anyDiscount = true;
      priceStr = `${await marketPrice(r.discounted)} 🔥`;
    } else {
      priceStr = await marketPrice(orig);
    }
    rows.push({ num: CIRCLED[slot - 1], compact, price: priceStr });
  }
  const specColWidth = Math.max(...rows.map(r => r.compact.length));
  const rowWidth = Math.max(38, specColWidth + 14);
  const table = rows.map(r => {
    const left = `${r.num} ${r.compact}`;
    const pad = Math.max(2, rowWidth - left.length - r.price.length);
    return `${left}${' '.repeat(pad)}${r.price}`;
  }).join('\n');

  return [
    `${icon} *${catLabel} ${tier.toUpperCase()}*${anyDiscount ? '  🎉 PROMO' : ''}`,
    '',
    `📦 Stock : ${stock.ready}`,
    stock.statusLineShort,
    '',
    '```',
    table,
    '```',
  ].join('\n');
}

async function buildCatalogText(s) {
  if (!s) s = await getSettings();
  const stock = await getStock();
  const SEP = '━━━━━━━━━━━━━━━━━━━━━━';
  const parts = ['🚀 *TOKO VPS & RDP*', '', SEP];
  // Prepend promo block if any active
  try {
    const promoBlock = await require('./promoService').homeBlockText();
    if (promoBlock) { parts.push(promoBlock); parts.push(SEP); }
  } catch (_) {}
  for (const cat of ['vps', 'rdp']) {
    for (const tier of ['low', 'basic', 'medium']) {
      parts.push(await tierBlock(s, cat, tier, stock));
      parts.push(SEP);
    }
  }
  parts.push('');
  parts.push(stock.etaLine);
  parts.push('');
  parts.push('🕒 _Update Otomatis_');
  return parts.join('\n');
}

// ---------------- Direct user catalog delivery ----------------
async function refreshChannel(bot, options = {}) {
  const b = bot || botRef;
  if (!b) return { ok: false, error: 'bot not attached' };
  // Automatic refresh hooks must not spam every user every five minutes.
  // The user-facing catalog is rendered from live data whenever the bot menu
  // is opened. A DM broadcast happens only on an explicit admin request.
  if (!options.notifyUsers) {
    return { ok: true, directMode: true, skipped: 'automatic-refresh-no-broadcast' };
  }

  const s = await getSettings();
  const text = await buildCatalogText(s);
  return require('./userNotificationService').notifyAllUsers({
    bot: b,
    text,
    extra: { parse_mode: 'Markdown', disable_web_page_preview: true },
  });
}

// ---------------- Debounced trigger ----------------
let _pendingTimer = null;
function scheduleUpdate(bot) {
  if (bot) attachBot(bot);
  if (_pendingTimer) return;
  _pendingTimer = setTimeout(async () => {
    _pendingTimer = null;
    try { await refreshChannel(botRef); } catch (e) { console.error('catalog refresh:', e.message); }
  }, 3000);
}

// Periodic safety refresh every 5 minutes to reflect quota changes even without hook.
function startPeriodic(intervalMs = 5 * 60 * 1000) {
  setInterval(() => { if (botRef) refreshChannel(botRef).catch(() => {}); }, intervalMs);
}



module.exports = {
  getStock, getBuyMenuStock, getProviderAvailability, getReservedOrderCount, buildCatalogText, refreshChannel, scheduleUpdate,
  attachBot, getBot, startPeriodic,
};
