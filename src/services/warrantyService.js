// Warranty date resolver for VPS Management.
// The package tier selected by the user remains the anchor. The warranty
// duration is read fresh from global Settings on every admin view so an admin
// change is reflected immediately without rewriting old orders.

const WARRANTY_SETTING_KEYS = {
  low: 'tierWarrantyLow',
  basic: 'tierWarrantyBasic',
  medium: 'tierWarrantyMedium',
};

function parseWarrantyDays(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.min(3650, Math.floor(value)));
  }
  const match = String(value == null ? '' : value).match(/\d+/);
  if (!match) return 0;
  const days = Number.parseInt(match[0], 10);
  return Number.isFinite(days) ? Math.max(0, Math.min(3650, days)) : 0;
}

function purchaseDateOf(order, vps) {
  const candidates = [
    order && order.paidAt,
    order && order.createdAt,
    vps && vps.createdAt,
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const date = new Date(candidate);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return null;
}

function resolveWarranty(settings, order, vps, now = new Date()) {
  const tier = String(order && order.tier || '').toLowerCase();
  const settingKey = WARRANTY_SETTING_KEYS[tier] || '';
  const currentLabel = settingKey && settings ? settings[settingKey] : '';
  const snapshotLabel = order && order.warranty || '';
  const label = currentLabel || snapshotLabel || '';
  const days = currentLabel ? parseWarrantyDays(currentLabel) : parseWarrantyDays(snapshotLabel);
  const purchasedAt = purchaseDateOf(order, vps);
  const endsAt = purchasedAt && days > 0
    ? new Date(purchasedAt.getTime() + days * 24 * 60 * 60 * 1000)
    : null;
  const nowDate = now instanceof Date ? now : new Date(now);
  return {
    tier,
    label,
    days,
    purchasedAt,
    endsAt,
    active: Boolean(endsAt && !Number.isNaN(nowDate.getTime()) && nowDate <= endsAt),
    source: currentLabel ? 'settings-live' : snapshotLabel ? 'order-snapshot' : 'none',
  };
}

function formatJakartaDate(value, withTime = true) {
  if (!value) return '-';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
  }).format(date);
}

module.exports = {
  WARRANTY_SETTING_KEYS,
  parseWarrantyDays,
  purchaseDateOf,
  resolveWarranty,
  formatJakartaDate,
};
