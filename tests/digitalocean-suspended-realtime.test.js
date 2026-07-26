const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const classifierPath = path.join(root, 'src/services/providerFailureClassifier.js');
const incidentPath = path.join(root, 'src/services/providerIncidentService.js');
const providerApiPath = path.join(root, 'src/models/ProviderApi.js');
const vpsInstancePath = path.join(root, 'src/models/VpsInstance.js');
const auditPath = path.join(root, 'src/services/auditService.js');
const notifyPath = path.join(root, 'src/services/adminNotifyService.js');
const catalogPath = path.join(root, 'src/services/catalogService.js');

function mockModule(modulePath, exportsValue) {
  const resolved = require.resolve(modulePath);
  const previous = require.cache[resolved];
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: exportsValue,
  };
  return () => {
    if (previous) require.cache[resolved] = previous;
    else delete require.cache[resolved];
  };
}

async function run() {
  const { classifyProviderFailure, normalizeProviderError } = require(classifierPath);

  const suspendedError = {
    message: 'Request failed with status code 403',
    response: {
      status: 403,
      data: { id: 'forbidden', message: 'Your account is locked or suspended' },
    },
  };
  const normalized = normalizeProviderError(suspendedError);
  assert.strictEqual(normalized.status, 403);
  assert(normalized.message.includes('Your account is locked or suspended'));
  const classified = classifyProviderFailure(suspendedError);
  assert.strictEqual(classified.kind, 'suspended');
  assert.strictEqual(classified.permanent, true);

  const timeout = classifyProviderFailure({ message: 'timeout of 30000ms exceeded', code: 'ECONNABORTED' });
  assert.strictEqual(timeout.permanent, false);
  assert.strictEqual(timeout.kind, 'transient');

  const apiDoc = {
    _id: 'api-do-1',
    provider: 'digitalocean',
    label: 'DO Suspend Test',
    status: 'READY',
    lastError: '',
    suspendedUntil: new Date(),
    lockedAt: new Date(),
    async save() { this.saved = true; return this; },
  };
  const updates = [];
  const notifications = [];
  const audits = [];

  const restores = [
    mockModule(providerApiPath, { findById: async () => apiDoc }),
    mockModule(vpsInstancePath, {
      updateMany: async (filter, update) => {
        updates.push({ filter, update });
        return { modifiedCount: 2 };
      },
    }),
    mockModule(auditPath, { log: async (...args) => audits.push(args) }),
    mockModule(notifyPath, { notifyRaw: async (text) => notifications.push(text) }),
    mockModule(catalogPath, { scheduleUpdate() {} }),
  ];
  delete require.cache[require.resolve(incidentPath)];
  const incident = require(incidentPath);
  const result = await incident.suspendProviderAccess(apiDoc, suspendedError, { source: 'unit-test' });

  assert.strictEqual(result.handled, true);
  assert.strictEqual(result.affected, 2);
  assert.strictEqual(apiDoc.status, 'SUSPENDED');
  assert.strictEqual(apiDoc.suspendedUntil, null);
  assert.strictEqual(apiDoc.lockedAt, null);
  assert.strictEqual(apiDoc.saved, true);
  assert.strictEqual(updates.length, 1);
  assert.strictEqual(updates[0].update.$set.status, 'suspended');
  assert.strictEqual(updates[0].update.$set.managementHiddenReason, 'provider_suspended');
  assert.strictEqual(notifications.length, 1);
  assert(notifications[0].includes('DIGITALOCEAN ACCOUNT/TOKEN SUSPENDED'));
  assert(notifications[0].includes('VPS dikeluarkan dari daftar aktif: *2*'));
  assert(audits.length >= 1);

  for (const restore of restores.reverse()) restore();
  delete require.cache[require.resolve(incidentPath)];

  // Verify a 200 /account response with account.status=locked is still
  // treated as suspension (DigitalOcean can expose account state in-body).
  const axios = require('axios');
  const oldCreate = axios.create;
  const doPath = path.join(root, 'src/providers/digitalocean.js');
  axios.create = () => ({
    get: async (url) => {
      if (url === '/account') return { data: { account: { email: 'x@example.com', status: 'locked' } } };
      throw new Error(`unexpected url: ${url}`);
    },
  });
  delete require.cache[require.resolve(doPath)];
  const lockedAdapter = require(doPath);
  await assert.rejects(
    () => lockedAdapter.validate({ doToken: 'test' }),
    (error) => error && error.code === 'DO_ACCOUNT_SUSPENDED' && error.statusCode === 403,
  );

  // Verify DigitalOcean adapter preserves HTTP/body details instead of turning
  // the incident into an ambiguous "cache DB" fallback.
  axios.create = () => ({
    get: async () => { throw suspendedError; },
  });
  delete require.cache[require.resolve(doPath)];
  const digitalocean = require(doPath);
  const inst = await digitalocean.getInstance({ doToken: 'test' }, '584792571');
  axios.create = oldCreate;
  delete require.cache[require.resolve(doPath)];

  assert.strictEqual(inst.exists, false);
  assert.strictEqual(inst.statusCode, 403);
  assert.strictEqual(inst.providerAccessFailure, true);
  assert(inst.error.includes('Your account is locked or suspended'));

  const handler = fs.readFileSync(path.join(root, 'src/handlers/vpsManagementHandler.js'), 'utf8');
  const health = fs.readFileSync(path.join(root, 'src/health/vpsHealth.js'), 'utf8');
  const cleanup = fs.readFileSync(path.join(root, 'src/services/vpsCleanupService.js'), 'utf8');
  assert(handler.includes("'suspended'"));
  assert(handler.includes('Provider API sementara tidak dapat diverifikasi'));
  assert(!handler.includes('Cache DB (Provider API tidak dapat dihubungi)'));
  assert(health.includes("status: 'unknown'"));
  assert(health.includes('suspendProviderAccess'));
  assert(cleanup.includes("status: 'suspended'"));
  assert(!cleanup.includes("status: 'deleted'"));

  console.log('✅ DigitalOcean suspended/realtime VPS Management regression: PASS');
}

run().catch((error) => {
  console.error('❌ DigitalOcean suspended/realtime VPS Management regression: FAIL');
  console.error(error);
  process.exit(1);
});
