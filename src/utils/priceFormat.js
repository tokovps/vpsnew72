// Product prices remain stored in IDR as the single source of truth.
// User-facing prices always include IDR + live USD, so admin price/promo edits
// automatically update both currencies without maintaining duplicate fields.
const User = require('../models/User');
const currencyService = require('../services/currencyService');
const { rupiah } = require('./format');

async function getUserCurrencyCode(ctx) {
  if (!ctx || !ctx.from) return 'IDR';
  const user = await User.findOne({ telegramId: String(ctx.from.id) }).lean();
  return (user && user.currency) || 'IDR';
}

async function formatForUser(ctx, amountIdr) {
  const code = await getUserCurrencyCode(ctx);
  if (!code || code === 'IDR') return rupiah(amountIdr);
  try {
    const converted = await currencyService.convert(amountIdr, 'IDR', code);
    const currency = await currencyService.getByCode(code);
    return currencyService.format(converted, currency);
  } catch (_) {
    return rupiah(amountIdr);
  }
}

function formatDualPrice(amountIdr, amountUsd) {
  return `${rupiah(amountIdr)} / $${Number(amountUsd || 0).toFixed(2)}`;
}

async function formatIdrUsd(amountIdr) {
  const usd = await currencyService.idrToUsdLive(amountIdr);
  return formatDualPrice(amountIdr, usd);
}

async function formatMarketPrice(ctx, amountIdr) {
  const dual = await formatIdrUsd(amountIdr);
  const code = await getUserCurrencyCode(ctx);
  if (!code || ['IDR', 'USD'].includes(code)) return dual;
  try {
    const converted = await currencyService.convert(amountIdr, 'IDR', code);
    const currency = await currencyService.getByCode(code);
    return `${dual} / ${currencyService.format(converted, currency)}`;
  } catch (_) {
    return dual;
  }
}

async function idrToUsd(amountIdr) {
  return currencyService.idrToUsdLive(amountIdr);
}

module.exports = {
  formatForUser,
  formatIdrUsd,
  formatDualPrice,
  formatMarketPrice,
  getUserCurrencyCode,
  idrToUsd,
};
