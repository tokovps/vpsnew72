'use strict';

const express = require('express');
const axios = require('axios');
const { applyRdpCompatPatch, BAT_FILENAME, PS1_FILENAME, PATCH_MARKER, IMAGE_PATCH_MARKER } = require('./transShPatch');
const { rewriteConfhome } = require('./reinstallShPatch');
const { buildPowerShell, buildWindowsFinalizeBat } = require('../windowsFinalizeScript');
const { findOrderByToken, recordReadyProof } = require('../rdpReadyProof');
const { MOUNT_PATH, PUBLIC_URL, UPSTREAM_CONFHOME, VERIFIED_UPSTREAM_COMMIT, sessionBaseUrl } = require('./config');

const CACHE_TTL_MS = Number(process.env.CONFHOME_MIRROR_CACHE_TTL_MS || 3 * 60 * 1000);
const cache = new Map();
let lastStatus = { transSh: null, reinstallSh: null, callback: null };

async function fetchUpstream(upstreamPath) {
  const cleanPath = String(upstreamPath || '').replace(/^\/+/, '');
  const cached = cache.get(cleanPath);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.body;
  const url = `${UPSTREAM_CONFHOME}/${cleanPath}`;
  const res = await axios.get(url, {
    responseType: 'text', timeout: 30000, maxRedirects: 5,
    transformResponse: [(d) => d],
    headers: { 'Cache-Control': 'no-cache' },
  });
  const body = typeof res.data === 'string' ? res.data : String(res.data || '');
  cache.set(cleanPath, { body, ts: Date.now() });
  return body;
}

function sourceIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || req.ip || (req.socket && req.socket.remoteAddress) || '';
}

async function requireSession(req, res, next) {
  try {
    const order = await findOrderByToken(req.params.token);
    if (!order) return res.status(404).type('text/plain').send('session not found or expired\n');
    req.rdpOrder = order;
    return next();
  } catch (e) {
    return res.status(500).type('text/plain').send(`session lookup failed: ${e.message}\n`);
  }
}

function router() {
  const r = express.Router();

  // Diagnostics must be declared before wildcard proxy routes.
  r.get('/_status', (_req, res) => {
    res.json({
      ok: true,
      upstreamConfhome: UPSTREAM_CONFHOME,
      verifiedUpstreamCommit: VERIFIED_UPSTREAM_COMMIT,
      mountPath: MOUNT_PATH,
      publicUrlConfigured: Boolean(PUBLIC_URL),
      callbackHttps: /^https:\/\//i.test(PUBLIC_URL),
      cacheTtlMs: CACHE_TTL_MS,
      finalizerAssets: [PS1_FILENAME, BAT_FILENAME],
      transShPatchMarker: PATCH_MARKER,
      transShImagePatchMarker: IMAGE_PATCH_MARKER,
      lastTransShPatch: lastStatus.transSh,
      lastReinstallShPatch: lastStatus.reinstallSh,
      lastCallback: lastStatus.callback,
    });
  });

  // Legacy tokenless route is intentionally blocked. A tokenless reinstall
  // cannot receive a per-order password verifier and can create false-ready.
  r.get('/reinstall.sh', (_req, res) => {
    res.status(409).type('text/plain').send('# Per-order session URL required by RDP orchestrator.\n');
  });

  r.get('/session/:token/reinstall.sh', requireSession, async (req, res) => {
    try {
      const upstream = await fetchUpstream('reinstall.sh');
      const baseUrl = sessionBaseUrl(req.params.token);
      const { patched, applied, reason } = rewriteConfhome(upstream, baseUrl);
      lastStatus.reinstallSh = { applied, reason, at: new Date().toISOString() };
      if (!applied) return res.status(502).type('text/plain').send(`# mirror patch failed: ${reason}\n`);
      res.set('Cache-Control', 'no-store');
      return res.type('text/x-sh; charset=utf-8').send(patched);
    } catch (e) {
      lastStatus.reinstallSh = { applied: false, reason: e.message, at: new Date().toISOString() };
      return res.status(502).type('text/plain').send(`# failed to fetch reinstall.sh: ${e.message}\n`);
    }
  });

  r.get('/session/:token/trans.sh', requireSession, async (_req, res) => {
    try {
      const upstream = await fetchUpstream('trans.sh');
      const { patched, applied, reason } = applyRdpCompatPatch(upstream);
      lastStatus.transSh = { applied, reason, at: new Date().toISOString() };
      if (!applied) return res.status(502).type('text/plain').send(`# trans.sh patch failed: ${reason}\n`);
      res.set('Cache-Control', 'no-store');
      return res.type('text/x-sh; charset=utf-8').send(patched);
    } catch (e) {
      lastStatus.transSh = { applied: false, reason: e.message, at: new Date().toISOString() };
      return res.status(502).type('text/plain').send(`# failed to fetch trans.sh: ${e.message}\n`);
    }
  });

  r.get(`/session/:token/${PS1_FILENAME}`, requireSession, (req, res) => {
    const order = req.rdpOrder;
    if (!order.generatedPassword) {
      return res.status(409).type('text/plain').send("throw 'generated password missing'\r\n");
    }
    const ps1 = buildPowerShell({
      password: order.generatedPassword,
      rdpPort: Number(process.env.RDP_PORT || 3389),
      callbackUrl: `${sessionBaseUrl(req.params.token)}/ready`,
      maxMinutes: Number(process.env.RDP_WINDOWS_FINALIZER_MAX_MIN || 15),
    });
    res.set('Cache-Control', 'no-store');
    return res.type('text/plain; charset=utf-8').send(ps1);
  });

  r.get(`/session/:token/${BAT_FILENAME}`, requireSession, (req, res) => {
    if (!req.rdpOrder.generatedPassword) {
      return res.status(409).type('text/plain').send('@echo off\r\nexit /b 91\r\n');
    }
    const bat = buildWindowsFinalizeBat();
    res.set('Cache-Control', 'no-store');
    return res.type('text/plain; charset=utf-8').send(bat);
  });

  r.post('/session/:token/ready', express.json({ limit: '16kb', strict: true }), async (req, res) => {
    try {
      const result = await recordReadyProof(req.params.token, req.body || {}, sourceIp(req));
      lastStatus.callback = {
        ready: result.ready,
        status: result.evidence.status,
        at: new Date().toISOString(),
      };
      return res.status(result.ready ? 200 : 202).json({ ok: true, ready: result.ready });
    } catch (e) {
      const status = e.code === 'READY_PROOF_TOKEN_INVALID' ? 404 : 400;
      lastStatus.callback = { ready: false, status: e.code || 'error', at: new Date().toISOString() };
      return res.status(status).json({ ok: false, error: e.code || 'READY_PROOF_REJECTED' });
    }
  });

  // All other upstream assets remain byte-for-byte pass-through, but only
  // inside a valid per-order session so trans.sh cannot escape the proof flow.
  r.get('/session/:token/*', requireSession, async (req, res) => {
    const upstreamPath = req.params[0];
    try {
      const body = await fetchUpstream(upstreamPath);
      res.set('Cache-Control', 'no-store');
      return res.type('text/plain; charset=utf-8').send(body);
    } catch (e) {
      return res.status(502).type('text/plain').send(`# failed to fetch ${upstreamPath}: ${e.message}\n`);
    }
  });

  return r;
}

module.exports = { router, MOUNT_PATH, UPSTREAM_CONFHOME, PUBLIC_URL, fetchUpstream };
