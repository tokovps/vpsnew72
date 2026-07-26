'use strict';

const crypto = require('crypto');
const Order = require('../../models/Order');
const { sessionBaseUrl, requirePublicUrl } = require('./confhomeMirror/config');

const READY_PROOF_VERSION = 5;
const DEFAULT_TTL_MS = Number(process.env.RDP_READY_TOKEN_TTL_MS || 2 * 60 * 60 * 1000);
const DEFAULT_WAIT_MS = Number(process.env.RDP_READY_PROOF_TIMEOUT_MS || 18 * 60 * 1000);
const DEFAULT_POLL_MS = Number(process.env.RDP_READY_PROOF_POLL_MS || 5000);

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || ''), 'utf8').digest('hex');
}

function tokenLooksValid(token) {
  return /^[a-f0-9]{64}$/i.test(String(token || ''));
}

function normalizeIp(value) {
  let ip = String(value || '').trim().toLowerCase();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const zone = ip.indexOf('%');
  if (zone >= 0) ip = ip.slice(0, zone);
  return ip;
}

function sourceIpMatches(sourceIp, expectedIp) {
  const source = normalizeIp(sourceIp);
  const expected = normalizeIp(expectedIp);
  if (!expected) return true;
  if (!source) return false;
  return source === expected;
}

function sanitizeEvidence(input = {}) {
  return {
    status: String(input.status || '').slice(0, 20),
    accountEnabled: input.accountEnabled === true,
    credentialVerified: input.credentialVerified === true,
    termServiceRunning: input.termServiceRunning === true,
    rdpListening: input.rdpListening === true,
    firewallReady: input.firewallReady === true,
    terminalPolicyReady: input.terminalPolicyReady === true,
    networkReady: input.networkReady === true,
    rdpHostCapable: input.rdpHostCapable === true,
    rdpTlsLocalReady: input.rdpTlsLocalReady === true,
    rdpPort: Number(input.rdpPort) || 0,
    adminUsername: String(input.adminUsername || '').slice(0, 120),
    computerName: String(input.computerName || '').slice(0, 120),
    windowsVersion: String(input.windowsVersion || '').slice(0, 240),
    osCaption: String(input.osCaption || '').slice(0, 240),
    editionId: String(input.editionId || '').slice(0, 120),
    productName: String(input.productName || '').slice(0, 240),
    installationType: String(input.installationType || '').slice(0, 120),
    displayVersion: String(input.displayVersion || '').slice(0, 120),
    currentBuild: String(input.currentBuild || '').slice(0, 40),
    listenerAddress: String(input.listenerAddress || '').slice(0, 120),
    checkedAt: String(input.checkedAt || '').slice(0, 80),
    error: String(input.error || '').slice(0, 500),
    sourceIp: normalizeIp(input.sourceIp),
    expectedIp: normalizeIp(input.expectedIp),
    sourceIpMatches: input.sourceIpMatches === true,
    receivedAt: new Date().toISOString(),
    proofVersion: READY_PROOF_VERSION,
  };
}

function evidenceIsReady(evidence, expectedPort, expectedIp = '') {
  if (!evidence || evidence.status !== 'ok') return false;
  if (!evidence.accountEnabled || !evidence.credentialVerified || !evidence.termServiceRunning || !evidence.rdpListening) return false;
  if (!evidence.firewallReady || !evidence.terminalPolicyReady || !evidence.networkReady || !evidence.rdpHostCapable) return false;
  if (!evidence.rdpTlsLocalReady) return false;
  if (expectedPort && Number(evidence.rdpPort) !== Number(expectedPort)) return false;
  if (expectedIp && !sourceIpMatches(evidence.sourceIp, expectedIp)) return false;
  if (expectedIp && evidence.sourceIpMatches !== true) return false;
  if (!String(evidence.editionId || evidence.productName || evidence.osCaption || '').trim()) return false;
  return true;
}

async function createReadyProofSession(orderId, { ttlMs = DEFAULT_TTL_MS } = {}) {
  requirePublicUrl();
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + Math.max(15 * 60 * 1000, Number(ttlMs) || DEFAULT_TTL_MS));
  await Order.findByIdAndUpdate(orderId, {
    $set: {
      rdpReadyTokenHash: tokenHash,
      rdpReadyTokenExpiresAt: expiresAt,
      rdpReadyAt: null,
      rdpReadyEvidence: null,
      rdpReadyProofVersion: READY_PROOF_VERSION,
    },
  });
  const baseUrl = sessionBaseUrl(token);
  return {
    token,
    tokenHash,
    expiresAt,
    baseUrl,
    scriptUrl: `${baseUrl}/reinstall.sh`,
    callbackUrl: `${baseUrl}/ready`,
  };
}

async function findOrderByToken(token) {
  if (!tokenLooksValid(token)) return null;
  const tokenHash = hashToken(token);
  const order = await Order.findOne({ rdpReadyTokenHash: tokenHash });
  if (!order) return null;
  if (order.rdpReadyTokenExpiresAt && new Date(order.rdpReadyTokenExpiresAt).getTime() < Date.now()) return null;
  return order;
}

async function recordReadyProof(token, rawEvidence = {}, sourceIp = '') {
  const order = await findOrderByToken(token);
  if (!order) {
    const err = new Error('ready proof token invalid atau expired');
    err.code = 'READY_PROOF_TOKEN_INVALID';
    throw err;
  }

  const expectedIp = String(order.rdpPublicIp || order.publicIp || '').trim();
  const ipMatches = sourceIpMatches(sourceIp, expectedIp);
  const evidence = sanitizeEvidence({
    ...rawEvidence,
    sourceIp,
    expectedIp,
    sourceIpMatches: ipMatches,
    error: ipMatches
      ? rawEvidence.error
      : `Callback source IP ${normalizeIp(sourceIp) || '(empty)'} tidak sama dengan VPS ${normalizeIp(expectedIp) || '(unknown)'}`,
  });
  const expectedPort = Number(process.env.RDP_PORT || 3389);
  const ready = evidenceIsReady(evidence, expectedPort, expectedIp);
  const patch = {
    rdpReadyEvidence: evidence,
    rdpReadyProofVersion: READY_PROOF_VERSION,
  };
  if (ready) patch.rdpReadyAt = new Date();
  await Order.findByIdAndUpdate(order._id, { $set: patch });
  return { orderId: String(order._id), ready, evidence };
}

async function waitForReadyProof(orderId, tokenHash, {
  timeoutMs = DEFAULT_WAIT_MS,
  pollMs = DEFAULT_POLL_MS,
  expectedPort = Number(process.env.RDP_PORT || 3389),
  onProgress = () => {},
  debug = null,
} = {}) {
  const deadline = Date.now() + Math.max(1000, Number(timeoutMs) || DEFAULT_WAIT_MS);
  let attempt = 0;
  while (Date.now() < deadline) {
    attempt++;
    const order = await Order.findById(orderId);
    if (!order) {
      const err = new Error('Order hilang saat menunggu Windows ready proof');
      err.code = 'ORDER_NOT_FOUND';
      throw err;
    }
    if (String(order.rdpReadyTokenHash || '') !== String(tokenHash || '')) {
      const err = new Error('Ready proof session diganti oleh attempt lain; menghentikan attempt lama.');
      err.code = 'READY_PROOF_SESSION_REPLACED';
      throw err;
    }
    if (order.rdpReadyTokenExpiresAt && new Date(order.rdpReadyTokenExpiresAt).getTime() < Date.now()) {
      const err = new Error('Ready proof session sudah expired sebelum Windows mengirim bukti.');
      err.code = 'RDP_READY_PROOF_EXPIRED';
      throw err;
    }
    const evidence = order.rdpReadyEvidence || null;
    const expectedIp = String(order.rdpPublicIp || order.publicIp || '').trim();
    if (order.rdpReadyAt && evidenceIsReady(evidence, expectedPort, expectedIp)) {
      if (debug) debug.info('READY_PROOF', 'Strict Windows local credential/edition/firewall proof received', { evidence });
      return { ok: true, at: order.rdpReadyAt, evidence };
    }
    const status = evidence && evidence.status ? evidence.status : 'waiting';
    if (status === 'failed') {
      const detail = String(evidence.error || 'Windows finalizer melaporkan kegagalan tanpa detail.').slice(0, 500);
      const err = new Error(`Windows finalizer gagal: ${detail}`);
      err.code = 'RDP_READY_PROOF_FAILED';
      err.evidence = evidence;
      throw err;
    }
    onProgress({ attempt, status, evidence, remainingMs: Math.max(0, deadline - Date.now()) });
    if (debug && attempt % 3 === 1) {
      debug.info('READY_PROOF', 'Waiting for strict Windows local proof', { attempt, status, evidence });
    }
    await new Promise((resolve) => setTimeout(resolve, Math.max(500, Number(pollMs) || DEFAULT_POLL_MS)));
  }
  const lastOrder = await Order.findById(orderId).catch(() => null);
  const lastEvidence = lastOrder && lastOrder.rdpReadyEvidence || null;
  const lastDetail = lastEvidence && (lastEvidence.error || lastEvidence.status)
    ? ` Status terakhir: ${String(lastEvidence.error || lastEvidence.status).slice(0, 300)}.`
    : '';
  const err = new Error(`Windows tidak mengirim bukti akun/password/edisi/firewall/RDP siap dalam batas waktu.${lastDetail}`);
  err.code = 'RDP_READY_PROOF_TIMEOUT';
  err.evidence = lastEvidence;
  throw err;
}

module.exports = {
  READY_PROOF_VERSION,
  hashToken,
  tokenLooksValid,
  normalizeIp,
  sourceIpMatches,
  sanitizeEvidence,
  evidenceIsReady,
  createReadyProofSession,
  findOrderByToken,
  recordReadyProof,
  waitForReadyProof,
};
