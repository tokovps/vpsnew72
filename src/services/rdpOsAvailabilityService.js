'use strict';

const http = require('http');
const https = require('https');
const crypto = require('crypto');

const providerService = require('./providerService');
const providers = require('../providers');
const windowsInstaller = require('../provision/rdp/windowsInstaller');
const { parseSpecText, deriveDoSizeSlug } = require('../utils/specMapping');

const REPORT_TTL_MS = Math.max(60_000, Number(process.env.RDP_OS_REPORT_TTL_MS) || 5 * 60_000);
const SOURCE_TTL_MS = Math.max(60_000, Number(process.env.RDP_OS_SOURCE_TTL_MS) || 10 * 60_000);
const OS_TIMEOUT_MS = Math.max(5_000, Number(process.env.RDP_OS_CHECK_TIMEOUT_MS) || 18_000);
const PROVIDER_TIMEOUT_MS = Math.max(5_000, Number(process.env.RDP_PROVIDER_CHECK_TIMEOUT_MS) || 12_000);
const CONCURRENCY = Math.max(1, Math.min(12, Number(process.env.RDP_OS_CHECK_CONCURRENCY) || 6));

const reportCache = new Map();
const sourceCache = new Map();
// key -> { task, subscribers, history }
// Multiple users selecting the same region/spec share one network check while
// still receiving the same live progress events on their own Telegram panel.
const reportInFlight = new Map();

function emitProgress(callback, event) {
  if (typeof callback !== 'function' || !event) return;
  try {
    const pending = callback({ ...event, at: Date.now() });
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch (_) {}
}

function withTimeout(promise, timeoutMs, message) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(message || `Pengecekan melebihi ${timeoutMs} ms`);
        error.code = 'RDP_PREFLIGHT_TIMEOUT';
        reject(error);
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    }),
  ]).finally(() => clearTimeout(timer));
}

function hash(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex').slice(0, 20);
}

function sourceConfigSignature(labels) {
  return (Array.isArray(labels) ? labels : []).map((label) => {
    const entry = windowsInstaller.resolveEntry(label);
    if (!entry) return `${label}:missing`;
    return [
      label,
      entry.isoEnv || '',
      process.env[entry.isoEnv] || '',
      entry.imageEnv || '',
      entry.imageEnv ? (process.env[entry.imageEnv] || '') : '',
      entry.archiveId || '',
    ].join('|');
  }).join('\n');
}

function reportCacheKey({ region, tier, slot, specText, versions }) {
  return hash(JSON.stringify({
    region: String(region || '').trim().toLowerCase(),
    tier: String(tier || '').trim().toLowerCase(),
    slot: Number(slot) || 0,
    specText: String(specText || ''),
    versions: Array.isArray(versions) ? versions : [],
    source: sourceConfigSignature(versions),
  }));
}

function isFresh(report, { region, tier, slot, versions } = {}) {
  if (!report || !Array.isArray(report.results)) return false;
  if (!report.expiresAt || Number(report.expiresAt) <= Date.now()) return false;
  if (region != null && String(report.region) !== String(region)) return false;
  if (tier != null && String(report.tier) !== String(tier)) return false;
  if (slot != null && Number(report.slot) !== Number(slot)) return false;
  if (versions && JSON.stringify(report.versions || []) !== JSON.stringify(versions)) return false;
  return true;
}

function requestHeaders(url, { method = 'HEAD', redirects = 0, timeoutMs = 8_000 } = {}) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) {
      const error = new Error('Terlalu banyak redirect pada sumber ISO');
      error.code = 'WIN_ISO_TOO_MANY_REDIRECTS';
      return reject(error);
    }
    let parsed;
    try { parsed = new URL(url); } catch (_) {
      const error = new Error('URL ISO tidak valid');
      error.code = 'WIN_ISO_URL_INVALID';
      return reject(error);
    }
    const mod = parsed.protocol === 'http:' ? http : https;
    const headers = {
      'User-Agent': 'vpsnew56-rdp-os-preflight/1.0',
      Accept: '*/*',
    };
    if (method === 'GET') headers.Range = 'bytes=0-1023';
    const req = mod.request(parsed, { method, headers }, (res) => {
      const status = Number(res.statusCode || 0);
      const location = res.headers.location;
      if (status >= 300 && status < 400 && location) {
        res.resume();
        return resolve(requestHeaders(new URL(location, parsed).toString(), {
          method, redirects: redirects + 1, timeoutMs,
        }));
      }
      const result = {
        status,
        contentType: String(res.headers['content-type'] || '').toLowerCase(),
        contentLength: Number(res.headers['content-length'] || 0),
        acceptRanges: String(res.headers['accept-ranges'] || ''),
        finalUrl: parsed.toString(),
      };
      // Never download the full multi-GB ISO during a menu precheck.
      res.destroy();
      resolve(result);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Timeout saat menghubungi sumber ISO')));
    req.on('error', reject);
    req.end();
  });
}

async function probeWindowsTargetSource(target) {
  const url = String(target && target.isoUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    const error = new Error('URL sumber ISO tidak valid');
    error.code = 'WIN_ISO_URL_INVALID';
    throw error;
  }

  let response;
  try {
    response = await requestHeaders(url, { method: 'HEAD' });
  } catch (_) {
    response = null;
  }
  if (!response || [403, 405].includes(response.status) || response.status === 0) {
    response = await requestHeaders(url, { method: 'GET' });
  }
  if (![200, 206].includes(response.status)) {
    const error = new Error(`Sumber ISO merespons HTTP ${response.status || 'unknown'}`);
    error.code = 'WIN_ISO_SOURCE_UNREACHABLE';
    throw error;
  }
  if (/text\/html|application\/json|application\/xml|text\/xml/.test(response.contentType)) {
    const error = new Error(`Sumber ISO mengirim ${response.contentType}, bukan file image`);
    error.code = 'WIN_ISO_SOURCE_INVALID_CONTENT';
    throw error;
  }
  return response;
}

function friendlyReason(error) {
  const code = String(error && error.code || '');
  const message = String(error && error.message || error || 'Pengecekan gagal').replace(/\s+/g, ' ').trim();
  if (code === 'RDP_PREFLIGHT_TIMEOUT') return 'Waktu pengecekan sumber OS habis';
  if (code === 'WIN_VERSION_UNSUPPORTED') return 'Mapping installer belum tersedia';
  if (code === 'WIN_IMAGE_NAME_MISSING') return 'Nama image Windows belum dikonfigurasi';
  if (code === 'WIN_ISO_URL_INVALID') return 'URL ISO belum valid';
  if (code.startsWith('WIN_ISO_')) return `Sumber ISO belum siap: ${message}`.slice(0, 150);
  return message.slice(0, 150);
}

async function checkOneWindowsVersion(label, deps = {}) {
  const resolver = deps.resolver || windowsInstaller.resolveWindowsTarget;
  const probe = deps.probe || probeWindowsTargetSource;
  const entry = windowsInstaller.resolveEntry(label);
  const envSig = entry
    ? `${entry.isoEnv || ''}:${process.env[entry.isoEnv] || ''}:${entry.imageEnv || ''}:${entry.imageEnv ? (process.env[entry.imageEnv] || '') : ''}`
    : 'missing';
  const key = hash(`${label}|${envSig}`);
  const cached = sourceCache.get(key);
  if (!deps.forceRefresh && cached && cached.expiresAt > Date.now()) return { ...cached.value, cached: true };

  try {
    const target = await withTimeout(resolver(label), OS_TIMEOUT_MS, `Timeout memeriksa ${label}`);
    const source = await withTimeout(probe(target), OS_TIMEOUT_MS, `Timeout menghubungi ISO ${label}`);
    const value = {
      ok: true,
      label,
      reason: 'Installer, mapping image, dan sumber ISO dapat diakses',
      target: windowsInstaller.summarizeTarget(target),
      source: {
        status: source.status,
        contentType: source.contentType || '',
        contentLength: source.contentLength || 0,
      },
    };
    sourceCache.set(key, { value, expiresAt: Date.now() + SOURCE_TTL_MS });
    return value;
  } catch (error) {
    const value = { ok: false, label, reason: friendlyReason(error), errorCode: String(error && error.code || '') };
    // Cache failures briefly to prevent hundreds of users hammering a dead source.
    sourceCache.set(key, { value, expiresAt: Date.now() + Math.min(SOURCE_TTL_MS, 2 * 60_000) });
    return value;
  }
}

async function mapConcurrent(items, limit, worker) {
  const output = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      output[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return output;
}

function buildCapacitySpec({ region, tier, specText }) {
  const parsed = parseSpecText(specText);
  const sizeSlug = deriveDoSizeSlug(parsed);
  if (!parsed.cpu || !parsed.ramMb || !parsed.diskGb || !sizeSlug) {
    const error = new Error('Spec RDP belum memiliki kombinasi CPU, RAM, dan SSD yang dapat dipetakan ke size DigitalOcean');
    error.code = 'RDP_SPEC_MAPPING_INVALID';
    throw error;
  }
  return {
    category: 'rdp',
    tier,
    region,
    sizeSlug,
    cpu: parsed.cpu,
    ramMb: parsed.ramMb,
    diskGb: parsed.diskGb,
    osFamily: 'Ubuntu',
    osVersion: '22.04',
    strictRegion: true,
    strictImage: true,
  };
}

async function checkProviderCapacity(capacitySpec, deps = {}) {
  const livePool = deps.livePool || providerService.purchasePreflightPool;
  const adapter = deps.adapter || providers.get('digitalocean');
  const onProgress = deps.onProgress;
  emitProgress(onProgress, { type: 'provider_start' });
  const pool = await withTimeout(
    livePool({ providers: ['digitalocean'], timeoutMs: Math.min(PROVIDER_TIMEOUT_MS, 8_000) }),
    PROVIDER_TIMEOUT_MS,
    'Timeout memeriksa token DigitalOcean',
  );
  if (!Array.isArray(pool) || !pool.length) {
    emitProgress(onProgress, { type: 'provider_failed', reason: 'Tidak ada token DigitalOcean aktif yang lolos health check' });
    const error = new Error('Tidak ada token DigitalOcean aktif yang lolos health check');
    error.code = 'RDP_PROVIDER_UNAVAILABLE';
    throw error;
  }

  const readyCount = pool.filter((api) => String(api.status) === 'READY').length;
  const busyCount = pool.filter((api) => String(api.status) === 'LOCKED').length;
  emitProgress(onProgress, {
    type: 'provider_ready',
    tokenCount: pool.length,
    readyCount,
    busyCount,
    allBusy: readyCount === 0 && busyCount > 0,
  });
  emitProgress(onProgress, {
    type: 'capacity_start',
    tokenCount: pool.length,
    readyCount,
    busyCount,
    region: capacitySpec.region,
    size: capacitySpec.sizeSlug,
  });
  const checks = await Promise.all(pool.map(async (api) => {
    try {
      const detail = await withTimeout(
        adapter.checkRdpCapacity(api, capacitySpec),
        PROVIDER_TIMEOUT_MS,
        'Timeout memeriksa kapasitas region/provider',
      );
      return { ok: true, apiId: String(api._id), status: String(api.status || ''), detail };
    } catch (error) {
      return { ok: false, apiId: String(api._id), reason: friendlyReason(error) };
    }
  }));
  const capable = checks.filter((item) => item.ok);
  if (!capable.length) {
    const firstFailure = checks.find((item) => item.reason);
    const reason = firstFailure ? firstFailure.reason : 'Region atau size RDP sedang tidak tersedia';
    emitProgress(onProgress, { type: 'capacity_failed', reason });
    const error = new Error(reason);
    error.code = 'RDP_REGION_CAPACITY_UNAVAILABLE';
    throw error;
  }
  emitProgress(onProgress, {
    type: 'capacity_ready',
    compatibleCount: capable.length,
    readyCount: capable.filter((item) => item.status === 'READY').length,
    busyCount: capable.filter((item) => item.status === 'LOCKED').length,
    allBusy: capable.every((item) => item.status === 'LOCKED'),
    region: capable[0] && capable[0].detail && capable[0].detail.region,
    size: capable[0] && capable[0].detail && capable[0].detail.size,
  });
  return capable;
}

async function runRdpOsAvailabilityCheck(input, deps = {}) {
  const versions = Array.isArray(input.versions) ? input.versions.filter(Boolean) : [];
  const now = Date.now();
  const key = reportCacheKey({ ...input, versions });
  if (!input.forceRefresh) {
    const cached = reportCache.get(key);
    if (cached && cached.expiresAt > now) {
      const value = { ...cached.value, cached: true };
      emitProgress(input.onProgress, { type: 'cache_hit', report: value });
      return value;
    }
  }

  const base = {
    region: String(input.region || ''),
    tier: String(input.tier || ''),
    slot: Number(input.slot) || 0,
    versions: [...versions],
    checkedAt: now,
    expiresAt: now + REPORT_TTL_MS,
    providerReady: false,
    compatibleApis: [],
    results: [],
    cached: false,
  };

  let capacitySpec;
  let capable;
  try {
    capacitySpec = buildCapacitySpec(input);
    capable = await checkProviderCapacity(capacitySpec, { ...deps, onProgress: input.onProgress });
    base.providerReady = true;
    base.providerBusy = capable.every((item) => item.status === 'LOCKED');
    base.readyProviderCount = capable.filter((item) => item.status === 'READY').length;
    base.busyProviderCount = capable.filter((item) => item.status === 'LOCKED').length;
    base.compatibleApis = capable.map((item) => item.apiId);
    base.capacity = {
      region: capable[0].detail.region,
      size: capable[0].detail.size,
      image: capable[0].detail.image,
    };
  } catch (error) {
    base.commonError = friendlyReason(error);
    emitProgress(input.onProgress, {
      type: 'precheck_failed',
      reason: base.commonError,
      errorCode: String(error && error.code || ''),
    });
    base.results = versions.map((label, index) => ({
      index: index + 1,
      label,
      ok: false,
      reason: base.commonError,
      errorCode: String(error && error.code || ''),
    }));
    reportCache.set(key, { value: base, expiresAt: base.expiresAt });
    emitProgress(input.onProgress, { type: 'complete', report: base });
    return base;
  }

  emitProgress(input.onProgress, { type: 'os_batch_start', total: versions.length });
  const osChecks = await mapConcurrent(versions, CONCURRENCY, async (label, index) => {
    emitProgress(input.onProgress, { type: 'os_start', index: index + 1, label });
    const result = await checkOneWindowsVersion(label, { ...deps, forceRefresh: !!input.forceRefresh });
    emitProgress(input.onProgress, { type: 'os_result', index: index + 1, label, result });
    return result;
  });
  base.results = osChecks.map((result, index) => ({ index: index + 1, ...result }));
  base.readyCount = base.results.filter((item) => item.ok).length;
  base.blockedCount = base.results.length - base.readyCount;
  reportCache.set(key, { value: base, expiresAt: base.expiresAt });
  emitProgress(input.onProgress, { type: 'complete', report: base });
  return base;
}

async function checkRdpOsAvailability(input, deps = {}) {
  const normalized = input || {};
  const versions = Array.isArray(normalized.versions) ? normalized.versions.filter(Boolean) : [];
  const key = reportCacheKey({ ...normalized, versions });
  const subscriber = typeof normalized.onProgress === 'function' ? normalized.onProgress : null;
  const pending = reportInFlight.get(key);
  if (pending) {
    if (subscriber) {
      pending.subscribers.add(subscriber);
      // Replay actual events already completed so a second user joining an
      // in-flight shared check immediately sees the correct live state.
      for (const event of pending.history) emitProgress(subscriber, event);
    }
    return pending.task;
  }

  const entry = { task: null, subscribers: new Set(), history: [] };
  if (subscriber) entry.subscribers.add(subscriber);
  const fanout = (event) => {
    const snapshot = { ...event };
    entry.history.push(snapshot);
    if (entry.history.length > 80) entry.history.shift();
    for (const notify of entry.subscribers) emitProgress(notify, snapshot);
  };
  const task = runRdpOsAvailabilityCheck({ ...normalized, versions, onProgress: fanout }, deps);
  entry.task = task;
  reportInFlight.set(key, entry);
  try {
    return await task;
  } finally {
    if (reportInFlight.get(key) === entry) reportInFlight.delete(key);
  }
}

function clearCache() {
  reportCache.clear();
  sourceCache.clear();
  reportInFlight.clear();
}

module.exports = {
  checkRdpOsAvailability,
  checkOneWindowsVersion,
  probeWindowsTargetSource,
  checkProviderCapacity,
  buildCapacitySpec,
  isFresh,
  clearCache,
  _mapConcurrent: mapConcurrent,
  _friendlyReason: friendlyReason,
};
