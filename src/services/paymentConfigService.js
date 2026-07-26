const PaymentConfig = require('../models/PaymentConfig');
const audit = require('./auditService');

const KNOWN = ['autogopay', 'cryptotrc20'];
const DEFAULT_WALLET = String(process.env.CRYPTO_TRC20_WALLET || '').trim();
const USDT_TRC20_CONTRACT = String(process.env.USDT_TRC20_CONTRACT || 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t').trim();

async function ensureSeed() {
  await PaymentConfig.findOneAndUpdate(
    { provider: 'autogopay' },
    { $setOnInsert: { provider: 'autogopay' } },
    { upsert: true, new: true },
  );

  const legacy = await PaymentConfig.findOne({ provider: 'binancepay' }).lean();
  const existing = await PaymentConfig.findOneAndUpdate(
    { provider: 'cryptotrc20' },
    {
      $setOnInsert: {
        provider: 'cryptotrc20',
        enabled: Boolean(DEFAULT_WALLET) && (legacy ? Boolean(legacy.enabled) : true),
        walletAddress: DEFAULT_WALLET,
        network: 'TRC20',
        tokenContract: USDT_TRC20_CONTRACT,
        apiKey: process.env.TRONGRID_API_KEY || '',
      },
    },
    { upsert: true, new: true },
  );
  const patch = {};
  if (!existing.walletAddress && DEFAULT_WALLET) patch.walletAddress = DEFAULT_WALLET;
  if (!existing.network) patch.network = 'TRC20';
  if (!existing.tokenContract) patch.tokenContract = USDT_TRC20_CONTRACT;
  if (!existing.apiKey && process.env.TRONGRID_API_KEY) patch.apiKey = process.env.TRONGRID_API_KEY;
  if (Object.keys(patch).length) {
    await PaymentConfig.updateOne({ _id: existing._id }, { $set: patch });
  }

  if (legacy && legacy.enabled) {
    await PaymentConfig.updateOne({ _id: legacy._id }, { $set: { enabled: false } });
  }
}

async function get(provider) {
  return PaymentConfig.findOneAndUpdate(
    { provider },
    { $setOnInsert: { provider } },
    { new: true, upsert: true },
  );
}

async function update(provider, patch) {
  return PaymentConfig.findOneAndUpdate({ provider }, { $set: patch }, { new: true, upsert: true });
}

async function toggle(provider) {
  const config = await get(provider);
  return update(provider, { enabled: !config.enabled });
}

async function markCallback(provider, ok, err = '') {
  const patch = { lastCallbackAt: new Date() };
  const inc = ok ? { successCount: 1 } : { failedCount: 1 };
  if (!ok) patch.lastError = String(err).slice(0, 300);
  const config = await PaymentConfig.findOneAndUpdate(
    { provider },
    { $set: patch, $inc: inc },
    { new: true, upsert: true },
  );
  await audit.log(ok ? 'payment.monitor.ok' : 'payment.monitor.fail', {
    actor: `payment:${provider}`,
    message: err,
  });
  return config;
}

async function listAll() {
  return PaymentConfig.find({ provider: { $in: KNOWN } }).lean();
}

module.exports = {
  KNOWN,
  DEFAULT_WALLET,
  USDT_TRC20_CONTRACT,
  ensureSeed,
  get,
  update,
  toggle,
  markCallback,
  listAll,
};
