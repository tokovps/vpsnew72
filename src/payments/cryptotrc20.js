'use strict';

const axios = require('axios');
const crypto = require('crypto');
const Order = require('../models/Order');
const paymentConfig = require('../services/paymentConfigService');
const { processPaidOrder } = require('../services/paymentProcessor');

const { validTronAddress, atomicToText, usdToBaseAtomic } = require('../utils/cryptoTron');

const TRONGRID_BASE = 'https://api.trongrid.io';
const DEFAULT_EXPIRY_MS = 30 * 60 * 1000;
const MAX_SCAN_ORDERS = 100;
let timer = null;
let running = false;

async function getConfig() {
  const cfg = await paymentConfig.get('cryptotrc20');
  return {
    enabled: Boolean(cfg.enabled),
    walletAddress: String(cfg.walletAddress || process.env.CRYPTO_TRC20_WALLET || '').trim(),
    contract: String(cfg.tokenContract || process.env.USDT_TRC20_CONTRACT || paymentConfig.USDT_TRC20_CONTRACT).trim(),
    apiKey: String(cfg.apiKey || process.env.TRONGRID_API_KEY || '').trim(),
  };
}

function requestHeaders(apiKey) {
  return apiKey ? { 'TRON-PRO-API-KEY': apiKey } : {};
}

async function allocateAmount(orderId, amountUsd, walletAddress) {
  const base = usdToBaseAtomic(amountUsd);
  const digest = crypto.createHash('sha256').update(String(orderId)).digest();
  const start = digest.readUInt32BE(0) % 9999;
  const now = new Date();

  for (let i = 0; i < 9999; i += 1) {
    // 0.000001 .. 0.009999 USDT; enough uniqueness without materially changing price.
    const code = ((start + i) % 9999) + 1;
    const atomic = base + BigInt(code);
    const busy = await Order.exists({
      status: 'waiting_payment',
      paymentGateway: 'cryptotrc20',
      cryptoWalletAddress: walletAddress,
      cryptoExpectedAmountAtomic: atomic.toString(),
      cryptoInvoiceExpiresAt: { $gt: now },
    });
    if (!busy) return atomic;
  }
  throw new Error('Semua kode nominal crypto sedang digunakan. Coba lagi beberapa menit.');
}

async function createInvoice({ orderId, amountUsd }) {
  const cfg = await getConfig();
  if (!cfg.enabled) throw new Error('Pembayaran USDT TRC20 sedang nonaktif');
  if (!validTronAddress(cfg.walletAddress)) throw new Error('Alamat wallet USDT TRC20 belum valid');

  const order = await Order.findById(orderId);
  if (!order || order.status !== 'waiting_payment') throw new Error('Order tidak valid untuk pembayaran');

  if (order.cryptoExpectedAmountAtomic && order.cryptoInvoiceExpiresAt && order.cryptoInvoiceExpiresAt > new Date()) {
    return {
      ok: true,
      data: {
        reference: order.paymentGatewayRef,
        walletAddress: order.cryptoWalletAddress,
        amount: order.cryptoExpectedAmount,
        amountAtomic: order.cryptoExpectedAmountAtomic,
        expiresAt: order.cryptoInvoiceExpiresAt,
      },
    };
  }

  const atomic = await allocateAmount(orderId, amountUsd, cfg.walletAddress);
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + DEFAULT_EXPIRY_MS);
  const reference = `TRC20-${String(order.invoice || orderId)}`;
  const amount = atomicToText(atomic);

  await Order.findByIdAndUpdate(orderId, {
    $set: {
      paymentMethod: 'cryptotrc20',
      paymentGateway: 'cryptotrc20',
      paymentGatewayRef: reference,
      cryptoWalletAddress: cfg.walletAddress,
      cryptoNetwork: 'TRC20',
      cryptoTokenContract: cfg.contract,
      cryptoExpectedAmount: amount,
      cryptoExpectedAmountAtomic: atomic.toString(),
      cryptoInvoiceCreatedAt: createdAt,
      cryptoInvoiceExpiresAt: expiresAt,
      cryptoTxId: undefined,
      cryptoDetectedAt: null,
      cryptoLastCheckedAt: null,
      paymentQrUrl: '',
      paymentCheckoutUrl: '',
      paymentExpiryTime: expiresAt.toISOString(),
      autoProvision: true,
    },
  });

  return {
    ok: true,
    data: {
      reference,
      walletAddress: cfg.walletAddress,
      amount,
      amountAtomic: atomic.toString(),
      expiresAt,
    },
  };
}

async function fetchIncoming(minTimestamp = 0) {
  const cfg = await getConfig();
  if (!validTronAddress(cfg.walletAddress)) throw new Error('Alamat wallet USDT TRC20 tidak valid');
  if (!validTronAddress(cfg.contract)) throw new Error('Kontrak token USDT TRC20 tidak valid');

  const response = await axios.get(`${TRONGRID_BASE}/v1/accounts/${cfg.walletAddress}/transactions/trc20`, {
    params: {
      only_confirmed: true,
      only_to: true,
      limit: 200,
      order_by: 'block_timestamp,desc',
      min_timestamp: Math.max(0, Number(minTimestamp) || 0),
      contract_address: cfg.contract,
    },
    headers: requestHeaders(cfg.apiKey),
    timeout: 20000,
  });

  const list = response.data && Array.isArray(response.data.data) ? response.data.data : [];
  return list.filter((tx) => (
    String(tx.to || '') === cfg.walletAddress
    && String((tx.token_info && tx.token_info.address) || '') === cfg.contract
    && String(tx.type || '').toLowerCase() === 'transfer'
  ));
}

async function claimTransaction(bot, order, tx, actor) {
  const txid = String(tx.transaction_id || '');
  if (!txid) return { ok: false, status: 'invalid_tx' };

  try {
    const claimed = await Order.findOneAndUpdate({
      _id: order._id,
      status: 'waiting_payment',
      $or: [
        { cryptoTxId: { $exists: false } },
        { cryptoTxId: null },
        { cryptoTxId: '' },
      ],
    }, {
      $set: {
        cryptoTxId: txid,
        cryptoDetectedAt: new Date(Number(tx.block_timestamp) || Date.now()),
        cryptoLastCheckedAt: new Date(),
        paymentGatewayRef: txid,
      },
    }, { new: true });

    let payable = claimed;
    if (!payable) {
      const existing = await Order.findById(order._id);
      if (!existing || existing.status !== 'waiting_payment' || existing.cryptoTxId !== txid) {
        return { ok: true, status: 'already' };
      }
      payable = existing;
    }
    const result = await processPaidOrder(bot, payable._id, {
      gateway: 'cryptotrc20',
      gatewayRef: txid,
      actor,
    });
    if (result && ['processed', 'already'].includes(result.status)) {
      await paymentConfig.markCallback('cryptotrc20', true).catch(() => {});
    }
    return result;
  } catch (error) {
    if (error && error.code === 11000) return { ok: false, status: 'tx_already_used' };
    throw error;
  }
}

function transactionMatches(order, tx) {
  if (String(tx.value) !== String(order.cryptoExpectedAmountAtomic)) return false;
  const txTime = Number(tx.block_timestamp || 0);
  const from = new Date(order.cryptoInvoiceCreatedAt || order.createdAt).getTime() - 30000;
  const until = order.cryptoInvoiceExpiresAt
    ? new Date(order.cryptoInvoiceExpiresAt).getTime() + 120000
    : Number.MAX_SAFE_INTEGER;
  return txTime >= from && txTime <= until;
}

async function checkOrder(bot, orderOrId, actor = 'check:cryptotrc20') {
  const order = typeof orderOrId === 'object' ? orderOrId : await Order.findById(orderOrId);
  if (!order) return { ok: false, status: 'not_found' };
  if (order.status !== 'waiting_payment') return { ok: true, status: 'already' };
  if (!order.cryptoExpectedAmountAtomic) return { ok: false, status: 'invoice_missing' };
  if (order.cryptoInvoiceExpiresAt && order.cryptoInvoiceExpiresAt < new Date()) {
    return { ok: false, status: 'expired' };
  }

  const minTimestamp = Math.max(0, new Date(order.cryptoInvoiceCreatedAt || order.createdAt).getTime() - 30000);
  const transactions = await fetchIncoming(minTimestamp);
  const tx = transactions.find((item) => transactionMatches(order, item));
  await Order.updateOne({ _id: order._id }, { $set: { cryptoLastCheckedAt: new Date() } });
  if (!tx) return { ok: true, status: 'pending' };
  return claimTransaction(bot, order, tx, actor);
}

async function scan(bot) {
  if (running) return;
  running = true;
  try {
    const cfg = await getConfig();
    if (!cfg.enabled || !validTronAddress(cfg.walletAddress)) return;

    const pending = await Order.find({
      status: 'waiting_payment',
      paymentGateway: 'cryptotrc20',
      cryptoExpectedAmountAtomic: { $ne: '' },
      cryptoInvoiceExpiresAt: { $gt: new Date() },
    }).sort({ cryptoInvoiceCreatedAt: 1 }).limit(MAX_SCAN_ORDERS);

    if (!pending.length) return;
    const minTimestamp = Math.max(0, new Date(pending[0].cryptoInvoiceCreatedAt || pending[0].createdAt).getTime() - 30000);
    const transactions = await fetchIncoming(minTimestamp);
    const byAmount = new Map();
    for (const tx of transactions) {
      const amount = String(tx.value);
      if (!byAmount.has(amount)) byAmount.set(amount, []);
      byAmount.get(amount).push(tx);
    }

    for (const order of pending) {
      const candidates = byAmount.get(String(order.cryptoExpectedAmountAtomic)) || [];
      const tx = candidates.find((item) => transactionMatches(order, item));
      if (!tx) continue;
      const result = await claimTransaction(bot, order, tx, 'watcher:cryptotrc20');
      if (result && ['processed', 'already'].includes(result.status)) {
        const remaining = candidates.filter((item) => item !== tx);
        byAmount.set(String(order.cryptoExpectedAmountAtomic), remaining);
      }
    }

    await paymentConfig.update('cryptotrc20', { lastCallbackAt: new Date(), lastError: '' });
  } catch (error) {
    console.error('[cryptotrc20] watcher:', error && error.message);
    await paymentConfig.markCallback('cryptotrc20', false, error && error.message).catch(() => {});
  } finally {
    running = false;
  }
}

function startWatcher(bot, intervalMs = Number(process.env.CRYPTO_POLL_MS || 15000)) {
  if (timer) return timer;
  const ms = Math.max(5000, intervalMs || 15000);
  timer = setInterval(() => scan(bot), ms);
  if (typeof timer.unref === 'function') timer.unref();
  const firstScan = setTimeout(() => scan(bot), 3000);
  if (typeof firstScan.unref === 'function') firstScan.unref();
  return timer;
}

async function testConnection() {
  const cfg = await getConfig();
  const walletOk = validTronAddress(cfg.walletAddress);
  const contractOk = validTronAddress(cfg.contract);
  const checks = [
    { ok: cfg.enabled, label: cfg.enabled ? 'Metode aktif' : 'Metode nonaktif' },
    { ok: walletOk, label: walletOk ? 'Alamat wallet TRC20 valid' : 'Alamat wallet TRC20 tidak valid' },
    { ok: contractOk, label: contractOk ? 'Kontrak USDT valid' : 'Kontrak USDT tidak valid' },
    { ok: Boolean(cfg.apiKey), label: cfg.apiKey ? 'TronGrid API key tersedia' : 'TronGrid API key belum diisi (opsional)' },
  ];

  if (!walletOk || !contractOk) {
    const error = !walletOk ? 'wallet invalid' : 'contract invalid';
    await paymentConfig.update('cryptotrc20', { lastTestAt: new Date(), lastTestOk: false, lastError: error });
    return { ok: false, error, checks };
  }

  try {
    await fetchIncoming(Date.now() - 60000);
    checks.push({ ok: true, label: 'TronGrid dapat dihubungi' });
    await paymentConfig.update('cryptotrc20', { lastTestAt: new Date(), lastTestOk: true, lastError: '' });
    return { ok: true, checks };
  } catch (error) {
    checks.push({ ok: false, label: `TronGrid gagal: ${String(error.message).slice(0, 80)}` });
    await paymentConfig.update('cryptotrc20', {
      lastTestAt: new Date(),
      lastTestOk: false,
      lastError: String(error.message).slice(0, 200),
    });
    return { ok: false, error: error.message, checks };
  }
}

module.exports = {
  createInvoice,
  fetchIncoming,
  checkOrder,
  scan,
  startWatcher,
  testConnection,
  validTronAddress,
  atomicToText,
  usdToBaseAtomic,
};
