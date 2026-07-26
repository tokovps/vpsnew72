// AutoGoPay adapter — compliant with the official documentation at
// https://autogopay.site/docs
//
//   Base URL : https://v1-gateway.autogopay.site
//   Auth     : Authorization: Bearer <API_KEY>
//   Endpoints used here:
//     POST /transactions       -> list latest transactions / API-key test
//     POST /qris/generate      -> create QRIS invoice
//     POST /qris/status        -> query transaction status
//     POST /qris/cancel        -> cancel a pending QRIS transaction
//     POST /user/callback-url  -> register callback + redirect URL
//   Webhook signature: HMAC-SHA256(rawBody, API_KEY) === header X-Signature
//
const axios = require('axios');
const crypto = require('crypto');

const paymentConfig = require('../services/paymentConfigService');

const BASE_URL = 'https://v1-gateway.autogopay.site';
const CANONICAL_WEBHOOK_PATH = '/webhook';
const PAYMENT_SUCCESS_PATH = '/payment/success';


function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function firstValue(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  return '';
}

/**
 * Normalize both webhook payloads and /qris/status responses into one stable
 * transaction shape. AutoGoPay responses seen in the wild may wrap the
 * transaction under `transaction`, `data.transaction`, or `data`. Keeping this
 * normalization in the adapter prevents payment handling from depending on one
 * fragile JSON layout.
 */
function parseTransaction(payload = {}) {
  const root = asObject(payload);
  const data = asObject(root.data);
  const tx = Object.keys(asObject(root.transaction)).length
    ? asObject(root.transaction)
    : (Object.keys(asObject(data.transaction)).length ? asObject(data.transaction) : data);

  const id = firstValue(
    tx.id, tx.transaction_id, tx.transactionId,
    data.transaction_id, data.transactionId,
    root.transaction_id, root.transactionId, root.id,
  );
  const status = firstValue(
    tx.status, tx.transaction_status, tx.transactionStatus,
    data.status, data.transaction_status, data.transactionStatus,
    root.status, root.transaction_status, root.transactionStatus,
  );
  const amount = firstValue(tx.amount, data.amount, root.amount);
  const externalId = firstValue(
    tx.external_id, tx.externalId, tx.order_id, tx.orderId,
    data.external_id, data.externalId, data.order_id, data.orderId,
    root.external_id, root.externalId, root.order_id, root.orderId,
  );

  return {
    id: id ? String(id) : '',
    status: status ? String(status).toLowerCase() : '',
    amount,
    externalId: externalId ? String(externalId) : '',
    raw: tx,
  };
}

function isPaidStatus(status) {
  return ['settlement', 'paid', 'success', 'completed'].includes(String(status || '').toLowerCase());
}

function authHeaders(apiKey, json = true) {
  const h = { Authorization: `Bearer ${apiKey}` };
  if (json) h['Content-Type'] = 'application/json';
  return h;
}

function normalizeHttpsUrl(input, pathname) {
  const value = String(input || '').trim();
  if (!value) return '';

  let parsed;
  try {
    parsed = new URL(value);
  } catch (_) {
    throw new Error('URL tidak valid. Gunakan format https://domain.com');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('URL wajib menggunakan HTTPS.');
  }

  parsed.username = '';
  parsed.password = '';
  parsed.pathname = pathname;
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString().replace(/\/$/, '');
}

function normalizeWebhookUrl(input) {
  return normalizeHttpsUrl(input, CANONICAL_WEBHOOK_PATH);
}

function paymentSuccessUrlFromWebhook(input) {
  return normalizeHttpsUrl(input, PAYMENT_SUCCESS_PATH);
}

// Map network / HTTP errors into human-readable, distinct messages.
// NEVER collapse everything into "Invalid API Key".
function describeError(e) {
  const netCode = e && e.code;
  if (netCode === 'ENOTFOUND') return { label: 'Host API AutoGoPay tidak ditemukan (ENOTFOUND)', kind: 'network' };
  if (netCode === 'ECONNREFUSED') return { label: 'Server AutoGoPay tidak dapat dihubungi (ECONNREFUSED)', kind: 'network' };
  if (netCode === 'ETIMEDOUT' || netCode === 'ECONNABORTED' || /timeout/i.test(e && e.message || '')) {
    return { label: 'Koneksi timeout (ETIMEDOUT)', kind: 'timeout' };
  }
  if (netCode === 'EAI_AGAIN') return { label: 'DNS gagal me-resolve host AutoGoPay (EAI_AGAIN)', kind: 'network' };
  if (netCode === 'ECONNRESET') return { label: 'Koneksi diputus oleh server (ECONNRESET)', kind: 'network' };
  if (netCode === 'CERT_HAS_EXPIRED' || /certificate/i.test(e && e.message || '')) {
    return { label: 'Masalah SSL/TLS ke server AutoGoPay', kind: 'network' };
  }

  const status = e && e.response && e.response.status;
  if (status === 400) return { label: 'Request tidak valid (400 Bad Request)', kind: 'client', status };
  if (status === 401) return { label: 'API Key tidak valid (401 Unauthorized)', kind: 'auth', status };
  if (status === 403) return { label: 'API Key ditolak (403 Forbidden)', kind: 'auth', status };
  if (status === 404) return { label: 'Endpoint tidak ditemukan (404 Not Found)', kind: 'client', status };
  if (status === 405) return { label: 'Metode tidak diizinkan (405)', kind: 'client', status };
  if (status === 422) return { label: 'Data tidak valid (422 Unprocessable Entity)', kind: 'client', status };
  if (status === 429) return { label: 'Terlalu banyak request (429 Rate Limited)', kind: 'client', status };
  if (typeof status === 'number' && status >= 500 && status < 600) {
    return { label: `Server AutoGoPay sedang bermasalah (${status})`, kind: 'server', status };
  }

  const msg = (e && (e.message || String(e))) || 'unknown error';
  return { label: `Error tidak dikenal: ${msg.slice(0, 160)}`, kind: 'unknown' };
}

// ---------------------------------------------------------------------------
// Create QRIS invoice — POST /qris/generate { amount }
// ---------------------------------------------------------------------------
async function createInvoice({ orderId, amountIdr /*, description */ }) {
  const cfg = await paymentConfig.get('autogopay');
  if (!cfg.enabled) return { ok: false, error: 'AutoGoPay disabled' };
  if (!cfg.apiKey) return { ok: false, error: 'AutoGoPay apiKey missing' };

  const amount = Number(amountIdr);
  if (!Number.isFinite(amount) || amount < 1 || amount > 10_000_000) {
    return { ok: false, error: `Amount tidak valid (harus 1 - 10.000.000). Got: ${amountIdr}` };
  }

  try {
    const r = await axios.post(`${BASE_URL}/qris/generate`, { amount },
      { headers: authHeaders(cfg.apiKey), timeout: 30000 });
    const body = r.data || {};
    if (body.success === false) {
      return { ok: false, error: body.message || 'AutoGoPay returned success=false' };
    }
    const data = body.data || {};
    if (data.transaction_id && !data.id) data.id = data.transaction_id;
    data.external_id = String(orderId);
    return { ok: true, data };
  } catch (e) {
    const d = describeError(e);
    return { ok: false, error: d.label, status: d.status, kind: d.kind, response: e.response && e.response.data };
  }
}

// ---------------------------------------------------------------------------
// Query transaction status — POST /qris/status { transaction_id }
// ---------------------------------------------------------------------------
async function getStatus(transactionId) {
  const cfg = await paymentConfig.get('autogopay');
  if (!cfg.apiKey) return { ok: false, error: 'apiKey missing' };
  try {
    const r = await axios.post(`${BASE_URL}/qris/status`, { transaction_id: transactionId },
      { headers: authHeaders(cfg.apiKey), timeout: 15000 });
    const raw = (r.data && r.data.data) || r.data || {};
    return { ok: true, data: raw, transaction: parseTransaction(r.data || raw) };
  } catch (e) {
    const d = describeError(e);
    return { ok: false, error: d.label, status: d.status, kind: d.kind };
  }
}

// ---------------------------------------------------------------------------
// Verify webhook signature exactly against the original raw request body.
// Official contract: HMAC-SHA256(rawBody, API_KEY) === X-Signature.
// ---------------------------------------------------------------------------
function verifyWebhook(rawBody, headers = {}, cfgOverride = null) {
  const cfg = cfgOverride || headers.__cfg;
  if (!cfg) return { ok: false, reason: 'no config' };
  if (!cfg.apiKey) return { ok: false, reason: 'apiKey missing on server' };

  const sig = headers['x-signature'] || headers['X-Signature'] || '';
  if (!sig) return { ok: false, reason: 'missing X-Signature header' };

  const provided = String(Array.isArray(sig) ? sig[0] : sig)
    .replace(/^sha256=/i, '')
    .trim()
    .toLowerCase();

  const payload = Buffer.isBuffer(rawBody)
    ? rawBody
    : Buffer.from(String(rawBody == null ? '' : rawBody), 'utf8');
  const expected = crypto.createHmac('sha256', String(cfg.apiKey)).update(payload).digest('hex');

  if (!safeEqual(expected, provided)) return { ok: false, reason: 'invalid signature' };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Register the callback URL through AutoGoPay's official API.
// The dashboard verifies this URL immediately, so it must already be deployed.
// ---------------------------------------------------------------------------
async function registerWebhookUrl({ callbackUrl, redirectUrl } = {}) {
  const cfg = await paymentConfig.get('autogopay');
  if (!cfg.apiKey) return { ok: false, error: 'API Key kosong' };

  let callback;
  let redirect;
  try {
    callback = normalizeWebhookUrl(callbackUrl || cfg.webhookUrl);
    redirect = redirectUrl
      ? normalizeHttpsUrl(redirectUrl, new URL(redirectUrl).pathname || PAYMENT_SUCCESS_PATH)
      : paymentSuccessUrlFromWebhook(callback);
  } catch (e) {
    return { ok: false, error: e.message };
  }
  if (!callback) return { ok: false, error: 'Webhook URL kosong' };

  try {
    const r = await axios.post(`${BASE_URL}/user/callback-url`, {
      callback_url: callback,
      redirect_url: redirect,
    }, {
      headers: authHeaders(cfg.apiKey),
      timeout: 30000,
      validateStatus: () => true,
    });

    const body = r.data || {};
    if (r.status >= 200 && r.status < 300 && body.success !== false) {
      await paymentConfig.update('autogopay', {
        webhookUrl: callback,
        lastTestAt: new Date(),
        lastTestOk: true,
        lastError: '',
      });
      return { ok: true, callbackUrl: callback, redirectUrl: redirect, data: body.data || body };
    }

    const message = body.message || body.error || `HTTP ${r.status}`;
    const error = `Registrasi webhook gagal: ${message}`;
    await paymentConfig.update('autogopay', {
      lastTestAt: new Date(), lastTestOk: false, lastError: error,
    }).catch(() => {});
    return { ok: false, error, status: r.status, response: body };
  } catch (e) {
    const d = describeError(e);
    await paymentConfig.update('autogopay', {
      lastTestAt: new Date(), lastTestOk: false, lastError: d.label,
    }).catch(() => {});
    return { ok: false, error: d.label, status: d.status, kind: d.kind };
  }
}

async function testWebhookEndpoint(webhookUrl, apiKey = '') {
  let canonical;
  try {
    canonical = normalizeWebhookUrl(webhookUrl);
  } catch (e) {
    return { ok: false, label: e.message };
  }
  if (!canonical) return { ok: false, label: 'Webhook URL kosong' };

  try {
    const probe = {
      event: 'webhook.verification',
      timestamp: new Date().toISOString(),
      probe: true,
    };
    const raw = JSON.stringify(probe);
    const headers = {
      'Content-Type': 'application/json',
      'User-Agent': 'VPS-RDP-Bot-Webhook-Test/1.0',
      'X-Callback-Event': 'webhook.verification',
    };
    if (apiKey) {
      headers['X-Signature'] = crypto.createHmac('sha256', String(apiKey)).update(raw).digest('hex');
    }

    const r = apiKey
      ? await axios.post(canonical, raw, { timeout: 20000, validateStatus: () => true, headers })
      : await axios.get(canonical, { timeout: 20000, validateStatus: () => true, headers });
    if (r.status >= 200 && r.status < 300) {
      return { ok: true, label: `Webhook aktif dan signature diterima — ${canonical}` };
    }
    return { ok: false, label: `Webhook merespons HTTP ${r.status} — ${canonical}` };
  } catch (e) {
    const d = describeError(e);
    return { ok: false, label: `Webhook tidak dapat diakses: ${d.label}` };
  }
}

// ---------------------------------------------------------------------------
// Test API key plus the public webhook endpoint. This avoids the misleading
// "Connected" state when API access is fine but the callback URL still 404.
// ---------------------------------------------------------------------------
async function testConnection() {
  const cfg = await paymentConfig.get('autogopay');
  const checks = [];

  if (!cfg.apiKey) {
    checks.push({ ok: false, label: 'API Key kosong' });
    await paymentConfig.update('autogopay', {
      lastTestAt: new Date(), lastTestOk: false, lastError: 'API Key kosong',
    });
    return { ok: false, error: 'API Key kosong', checks };
  }

  let apiOk = false;
  let apiLabel = '';
  let apiErr = '';
  try {
    const r = await axios.post(`${BASE_URL}/transactions`, {},
      { headers: authHeaders(cfg.apiKey), timeout: 10000, validateStatus: () => true });
    if (r.status >= 200 && r.status < 300 && r.data && r.data.success !== false) {
      apiOk = true;
      apiLabel = 'API Key valid — koneksi ke AutoGoPay OK';
    } else if (r.status === 401) {
      apiLabel = 'API Key tidak valid (401 Unauthorized)';
      apiErr = apiLabel;
    } else if (r.status === 403) {
      apiLabel = 'API Key ditolak (403 Forbidden)';
      apiErr = apiLabel;
    } else if (r.status === 404) {
      apiLabel = 'Endpoint /transactions tidak ditemukan (404)';
      apiErr = apiLabel;
    } else if (r.status >= 500) {
      apiLabel = `Server AutoGoPay bermasalah (${r.status})`;
      apiErr = apiLabel;
    } else {
      const msg = (r.data && (r.data.message || r.data.error)) || `HTTP ${r.status}`;
      apiLabel = `Gagal validasi (${msg})`;
      apiErr = apiLabel;
    }
  } catch (e) {
    const d = describeError(e);
    apiLabel = d.label;
    apiErr = d.label;
  }
  checks.push({ ok: apiOk, label: apiLabel });

  const qrisValid = !!cfg.qrisString && cfg.qrisString.length >= 50;
  checks.push({ ok: qrisValid, label: qrisValid ? 'QRIS String terisi' : 'QRIS String kosong / terlalu pendek (opsional)' });

  const webhookCheck = await testWebhookEndpoint(cfg.webhookUrl, cfg.apiKey);
  checks.push(webhookCheck);

  const overallOk = apiOk && webhookCheck.ok;
  const error = !apiOk ? apiErr : (!webhookCheck.ok ? webhookCheck.label : '');
  await paymentConfig.update('autogopay', {
    lastTestAt: new Date(),
    lastTestOk: overallOk,
    lastError: overallOk ? '' : error,
  });

  return overallOk
    ? { ok: true, checks }
    : { ok: false, error: error || 'Connection failed', checks };
}

function safeEqual(a, b) {
  try {
    const ba = Buffer.from(String(a));
    const bb = Buffer.from(String(b));
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
  } catch (_) {
    return false;
  }
}

// ---------------------------------------------------------------------------
// AutoGoPay does not expose a public refund endpoint. Pending transactions can
// only be cancelled through POST /qris/cancel.
// ---------------------------------------------------------------------------
async function refundInvoice({ orderId, gatewayRef /*, amountIdr */ }) {
  const cfg = await paymentConfig.get('autogopay');
  if (!cfg.apiKey) return { ok: false, error: 'apiKey missing' };
  const transactionId = gatewayRef || orderId;
  try {
    const r = await axios.post(`${BASE_URL}/qris/cancel`, { transaction_id: String(transactionId) },
      { headers: authHeaders(cfg.apiKey), timeout: 15000, validateStatus: () => true });
    if (r.status >= 200 && r.status < 300 && r.data && r.data.success !== false) {
      return { ok: true, data: r.data.data || r.data };
    }
    return {
      ok: false,
      error: (r.data && (r.data.message || r.data.error)) || `HTTP ${r.status}`,
      status: r.status,
    };
  } catch (e) {
    const d = describeError(e);
    return { ok: false, error: d.label, status: d.status, kind: d.kind };
  }
}

module.exports = {
  BASE_URL,
  CANONICAL_WEBHOOK_PATH,
  PAYMENT_SUCCESS_PATH,
  createInvoice,
  getStatus,
  verifyWebhook,
  registerWebhookUrl,
  testWebhookEndpoint,
  testConnection,
  refundInvoice,
  normalizeWebhookUrl,
  paymentSuccessUrlFromWebhook,
  parseTransaction,
  isPaidStatus,
};
