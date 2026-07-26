const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const projectRoot = path.join(__dirname, '..');

function responseMock() {
  return {
    statusCode: 200,
    body: null,
    headersSent: false,
    contentType: '',
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; this.headersSent = true; return this; },
    sendStatus(code) { this.statusCode = code; this.headersSent = true; return this; },
    type(value) { this.contentType = value; return this; },
    send(body) { this.body = body; this.headersSent = true; return this; },
  };
}

async function main() {
  const originalLoad = Module._load;
  const callbackMarks = [];
  let autogopayModule = null;

  const paymentConfigStub = {
    get: async () => ({ provider: 'autogopay', apiKey: 'agp_test_secret', enabled: true }),
    update: async (_provider, patch) => ({ provider: 'autogopay', ...patch }),
    markCallback: async (_provider, ok, error = '') => {
      callbackMarks.push({ ok, error });
      return {};
    },
    listAll: async () => [],
  };
  const orderStub = {
    findById: async () => null,
    findOne: async () => null,
  };
  const auditStub = { log: async () => ({}) };
  const processorStub = {
    processPaidOrder: async () => ({ ok: true, status: 'processed' }),
  };

  function makeExpressStub() {
    return {
      json: () => (_req, _res, next) => { if (next) next(); },
      Router: () => {
        const routeMap = { get: new Map(), head: new Map(), post: new Map(), use: [] };
        return {
          _routeMap: routeMap,
          use(handler) { routeMap.use.push(handler); return this; },
          get(route, handler) { routeMap.get.set(route, handler); return this; },
          head(route, handler) { routeMap.head.set(route, handler); return this; },
          post(route, handler) { routeMap.post.set(route, handler); return this; },
        };
      },
    };
  }

  const axiosCalls = [];
  const axiosStub = {
    get: async (...args) => {
      axiosCalls.push({ method: 'get', args });
      return { status: 200, data: { success: true } };
    },
    post: async (...args) => {
      axiosCalls.push({ method: 'post', args });
      return { status: 200, data: { success: true, data: {} } };
    },
  };
  const expressStub = makeExpressStub();

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'axios') return axiosStub;
    if (request === 'express') return expressStub;
    if (request === '../services/paymentConfigService') return paymentConfigStub;
    if (request === '../models/Order') return orderStub;
    if (request === '../services/auditService') return auditStub;
    if (request === '../services/paymentProcessor') return processorStub;
    if (request === '../payments/autogopay' && autogopayModule) return autogopayModule;
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    const autogopayPath = path.join(projectRoot, 'src', 'payments', 'autogopay.js');
    delete require.cache[require.resolve(autogopayPath)];
    autogopayModule = require(autogopayPath);

    assert.strictEqual(
      autogopayModule.normalizeWebhookUrl('https://creatvps.onrender.com/old/path?x=1'),
      'https://creatvps.onrender.com/webhook',
    );
    assert.strictEqual(
      autogopayModule.paymentSuccessUrlFromWebhook('https://creatvps.onrender.com/webhook'),
      'https://creatvps.onrender.com/payment/success',
    );
    assert.throws(
      () => autogopayModule.normalizeWebhookUrl('http://creatvps.onrender.com'),
      /HTTPS/,
    );

    const payload = JSON.stringify({
      event: 'transaction.received',
      transaction: { id: 'VERIFY-DUMMY', amount: 1000, status: 'settlement' },
    });
    const signature = crypto.createHmac('sha256', 'agp_test_secret').update(payload).digest('hex');
    assert.deepStrictEqual(
      autogopayModule.verifyWebhook(Buffer.from(payload), { 'x-signature': signature }, { apiKey: 'agp_test_secret' }),
      { ok: true },
    );
    assert.strictEqual(
      autogopayModule.verifyWebhook(Buffer.from(payload), { 'x-signature': 'invalid' }, { apiKey: 'agp_test_secret' }).ok,
      false,
    );
    assert.deepStrictEqual(
      autogopayModule.parseTransaction({ data: { transaction: {
        transaction_id: 'TX-NESTED', transaction_status: 'PAID', amount: '8500', external_id: 'ORDER-1',
      } } }),
      {
        id: 'TX-NESTED', status: 'paid', amount: '8500', externalId: 'ORDER-1',
        raw: { transaction_id: 'TX-NESTED', transaction_status: 'PAID', amount: '8500', external_id: 'ORDER-1' },
      },
    );

    const registration = await autogopayModule.registerWebhookUrl({
      callbackUrl: 'https://creatvps.onrender.com/old-callback',
    });
    assert.strictEqual(registration.ok, true);
    const registrationCall = axiosCalls.find((call) => call.method === 'post'
      && call.args[0] === 'https://v1-gateway.autogopay.site/user/callback-url');
    assert(registrationCall, 'official /user/callback-url endpoint must be used');
    assert.strictEqual(registrationCall.args[1].callback_url, 'https://creatvps.onrender.com/webhook');
    assert.strictEqual(registrationCall.args[1].redirect_url, 'https://creatvps.onrender.com/payment/success');

    const webhookSelfTest = await autogopayModule.testWebhookEndpoint(
      'https://creatvps.onrender.com/webhook',
      'agp_test_secret',
    );
    assert.strictEqual(webhookSelfTest.ok, true);
    const selfTestCall = axiosCalls.find((call) => call.method === 'post'
      && call.args[0] === 'https://creatvps.onrender.com/webhook');
    assert(selfTestCall, 'webhook test must perform a signed POST request');
    assert(selfTestCall.args[2].headers['X-Signature']);

    const webhookPath = path.join(projectRoot, 'src', 'webhooks', 'index.js');
    delete require.cache[require.resolve(webhookPath)];
    const webhooks = require(webhookPath);
    assert(webhooks.AUTOGOPAY_PATHS.includes('/webhook'));
    assert(webhooks.AUTOGOPAY_PATHS.includes('/webhook/autogopay'));

    const router = webhooks.router(() => null);
    const postHandler = router._routeMap.post.get('/webhook');
    const legacyHandler = router._routeMap.post.get('/webhook/autogopay');
    const getHandler = router._routeMap.get.get('/webhook');
    const successPageHandler = router._routeMap.get.get('/payment/success');
    assert.strictEqual(typeof postHandler, 'function');
    assert.strictEqual(typeof legacyHandler, 'function');
    assert.strictEqual(typeof getHandler, 'function');

    const readyRes = responseMock();
    getHandler({}, readyRes);
    assert.strictEqual(readyRes.statusCode, 200);
    assert.strictEqual(readyRes.body.success, true);

    const validReq = {
      rawBody: Buffer.from(payload),
      headers: { 'x-signature': signature },
      body: JSON.parse(payload),
    };
    const validRes = responseMock();
    await postHandler(validReq, validRes);
    assert.strictEqual(validRes.statusCode, 200, 'signed verification payload must return HTTP 200');
    assert.strictEqual(validRes.body.success, true);

    const legacyRes = responseMock();
    await legacyHandler(validReq, legacyRes);
    assert.strictEqual(legacyRes.statusCode, 200, 'legacy webhook alias must remain operational');

    const invalidRes = responseMock();
    await postHandler({ ...validReq, headers: { 'x-signature': 'invalid' } }, invalidRes);
    assert.strictEqual(invalidRes.statusCode, 401, 'invalid signatures must be rejected');

    const pageRes = responseMock();
    successPageHandler({}, pageRes);
    assert.strictEqual(pageRes.statusCode, 200);
    assert.match(String(pageRes.body), /Pembayaran diterima/);

    await new Promise((resolve) => setTimeout(resolve, 25));
    assert(callbackMarks.some((entry) => entry.ok === true));
    assert(callbackMarks.some((entry) => entry.ok === false && /signature/.test(entry.error)));

    const appSource = fs.readFileSync(path.join(projectRoot, 'src', 'app.js'), 'utf8');
    const mountIndex = appSource.indexOf("app.use('/', webhooks.router(() => botRef))");
    const listenIndex = appSource.indexOf('app.listen(');
    assert(mountIndex >= 0 && listenIndex >= 0 && mountIndex < listenIndex,
      'webhook router must be mounted before app.listen to prevent cold-start 404');

    const enterpriseSource = fs.readFileSync(path.join(projectRoot, 'src', 'handlers', 'enterpriseHandler.js'), 'utf8');
    assert(enterpriseSource.includes('autogopay.normalizeWebhookUrl'));
    assert(enterpriseSource.includes('autogopay.registerWebhookUrl'));
    assert(enterpriseSource.includes('Test API + Webhook'));

    const webhookSource = fs.readFileSync(webhookPath, 'utf8');
    assert(!/order not found[\s\S]{0,200}res\.status\(404\)/i.test(webhookSource),
      'valid signed verification callbacks must not return 404 for an unknown order');
    assert(webhookSource.includes("res.status(200).json({ success: true })"));

    console.log('✅ Revision 62 AutoGoPay webhook tests passed');
  } finally {
    Module._load = originalLoad;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
