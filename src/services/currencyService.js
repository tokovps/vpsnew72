const axios = require('axios');
const Currency = require('../models/Currency');
const Setting = require('../models/Setting');
const audit = require('./auditService');

const DEFAULTS = [
  { code: 'USD', name: 'US Dollar', symbol: '$',  rate: 1,      isBase: true },
  { code: 'IDR', name: 'Rupiah',    symbol: 'Rp', rate: 15800 },
  { code: 'EUR', name: 'Euro',      symbol: '€',  rate: 0.92 },
  { code: 'SGD', name: 'SG Dollar', symbol: 'S$', rate: 1.34 },
  { code: 'JPY', name: 'Yen',       symbol: '¥',  rate: 155 },
  { code: 'MYR', name: 'Ringgit',   symbol: 'RM', rate: 4.7 },
  { code: 'PHP', name: 'Peso',      symbol: '₱',  rate: 58 },
  { code: 'THB', name: 'Baht',      symbol: '฿',  rate: 36 },
];

const LIVE_RATE_MAX_AGE_MS = 15 * 60 * 1000;
let syncPromise = null;
let lastSyncAttemptAt = 0;

async function ensureSeed() {
  const count = await Currency.countDocuments();
  if (count > 0) return;
  await Currency.insertMany(DEFAULTS);
}

async function list() { return Currency.find({}).sort({ isBase: -1, code: 1 }).lean(); }
async function enabledList() { return Currency.find({ enabled: true }).sort({ isBase: -1, code: 1 }).lean(); }
async function getByCode(code) { return Currency.findOne({ code: String(code || '').toUpperCase() }); }

async function upsert(code, patch) {
  return Currency.findOneAndUpdate(
    { code: String(code).toUpperCase() },
    { $set: patch },
    { new: true, upsert: true },
  );
}

async function remove(code) {
  const currency = await Currency.findOne({ code: String(code).toUpperCase() });
  if (!currency || currency.isBase) return null;
  await Currency.deleteOne({ _id: currency._id });
  return currency;
}

async function convert(amount, from, to) {
  const [source, target] = await Promise.all([getByCode(from), getByCode(to)]);
  if (!source || !target) return amount;
  const usd = Number(amount || 0) / (source.rate || 1);
  return usd * (target.rate || 1);
}

async function fromUsd(amountUsd, to) {
  const target = await getByCode(to);
  if (!target) return amountUsd;
  return Number(amountUsd || 0) * (target.rate || 1);
}

async function toUsd(amount, from) {
  const source = await getByCode(from);
  if (!source) return amount;
  return Number(amount || 0) / (source.rate || 1);
}

function format(amount, currency) {
  const n = Math.round(Number(amount || 0) * 100) / 100;
  const symbol = currency && currency.symbol ? currency.symbol : '';
  const code = currency && currency.code ? currency.code : '';
  return `${symbol ? `${symbol} ` : ''}${n.toLocaleString('en-US')}${code ? ` ${code}` : ''}`;
}

async function fetchLatestRates() {
  const settings = await Setting.findOne({ key: 'global' }).lean();
  const apiKey = String((settings && settings.exchangeApiKey) || '').trim();
  const url = apiKey
    ? `https://v6.exchangerate-api.com/v6/${apiKey}/latest/USD`
    : 'https://open.er-api.com/v6/latest/USD';
  const response = await axios.get(url, { timeout: 20000 });
  const rates = response.data && (response.data.conversion_rates || response.data.rates);
  if (!rates || typeof rates !== 'object' || !Number(rates.IDR)) {
    throw new Error('No valid USD/IDR rate returned');
  }
  return rates;
}

async function syncAuto() {
  if (syncPromise) return syncPromise;
  syncPromise = (async () => {
    lastSyncAttemptAt = Date.now();
    try {
      const rates = await fetchLatestRates();
      const currencies = await Currency.find({});
      const now = new Date();
      let updated = 0;
      for (const currency of currencies) {
        if (currency.isBase) continue;
        const rate = Number(rates[currency.code]);
        if (!Number.isFinite(rate) || rate <= 0) continue;
        currency.rate = rate;
        currency.updatedFrom = 'auto';
        currency.lastUpdatedAt = now;
        await currency.save();
        updated += 1;
      }
      await Setting.findOneAndUpdate(
        { key: 'global' },
        { $set: { exchangeLastSyncAt: now.toISOString(), exchangeLastError: '' } },
      );
      await audit.log('currency.sync', { message: `synced ${Object.keys(rates).length} rates` });
      return { ok: true, count: Object.keys(rates).length, updated, rates };
    } catch (error) {
      await Setting.findOneAndUpdate(
        { key: 'global' },
        { $set: { exchangeLastError: String(error.message).slice(0, 300) } },
      );
      await audit.log('currency.sync.fail', { message: error.message });
      return { ok: false, error: error.message };
    } finally {
      syncPromise = null;
    }
  })();
  return syncPromise;
}

async function getLiveIdrPerUsd(maxAgeMs = LIVE_RATE_MAX_AGE_MS) {
  const idr = await getByCode('IDR');
  const updatedAt = idr && idr.lastUpdatedAt ? new Date(idr.lastUpdatedAt).getTime() : 0;
  const isFresh = idr && idr.updatedFrom === 'auto' && updatedAt > Date.now() - maxAgeMs;
  if (isFresh && Number(idr.rate) > 0) return Number(idr.rate);

  // Throttle failed upstream attempts while keeping the last known rate usable.
  if (Date.now() - lastSyncAttemptAt > 60 * 1000) {
    const result = await syncAuto();
    if (result.ok && result.rates && Number(result.rates.IDR) > 0) {
      return Number(result.rates.IDR);
    }
  }
  return idr && Number(idr.rate) > 0 ? Number(idr.rate) : 15800;
}

async function idrToUsdLive(amountIdr) {
  const rate = await getLiveIdrPerUsd();
  return Number(amountIdr || 0) / rate;
}

function startAutoSync(intervalMs = 30 * 60 * 1000) {
  const run = async () => {
    try {
      const settings = await Setting.findOne({ key: 'global' }).lean();
      if (!settings || settings.exchangeMode === 'auto') await syncAuto();
    } catch (error) {
      console.error('[currency] auto sync:', error.message);
    }
  };
  run();
  const timer = setInterval(run, Math.max(5 * 60 * 1000, intervalMs));
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

module.exports = {
  ensureSeed,
  list,
  enabledList,
  getByCode,
  upsert,
  remove,
  convert,
  fromUsd,
  toUsd,
  format,
  syncAuto,
  getLiveIdrPerUsd,
  idrToUsdLive,
  startAutoSync,
};
