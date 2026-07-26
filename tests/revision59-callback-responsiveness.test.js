const assert = require('assert');
const { antiSpamCallback, _resetForTests } = require('../src/middlewares/antiSpam');
const { instantCallbackAck, shouldAckImmediately } = require('../src/middlewares/instantCallbackAck');

(async () => {
  _resetForTests();
  const middleware = antiSpamCallback();
  let running = 0;
  let release;
  const blocker = new Promise((resolve) => { release = resolve; });
  const mk = () => ({
    from: { id: 99 },
    callbackQuery: { data: 'menu:home' },
    answerCbQuery: async () => {},
  });

  const first = middleware(mk(), async () => { running += 1; await blocker; });
  await new Promise((resolve) => setImmediate(resolve));
  await middleware(mk(), async () => { running += 1; });
  assert.strictEqual(running, 1, 'duplicate callback must be blocked only while first is running');
  release();
  await first;
  await middleware(mk(), async () => { running += 1; });
  assert.strictEqual(running, 2, 'same callback must work immediately after completion (no fixed cooldown)');

  assert.strictEqual(shouldAckImmediately('menu:home'), true);
  assert.strictEqual(shouldAckImmediately('a:section:service'), true);
  assert.strictEqual(shouldAckImmediately('v:list:1'), true);
  assert.strictEqual(shouldAckImmediately('rdpcheck:refresh'), false, 'real live precheck owns its progress');
  assert.strictEqual(shouldAckImmediately('confirm:order'), false, 'order mutation owns its response');
  assert.strictEqual(shouldAckImmediately('v:a:delete:abc'), false, 'destructive admin action owns its alert');

  let ackStarted = false;
  let handlerStarted = false;
  let releaseAck;
  const ackWait = new Promise((resolve) => { releaseAck = resolve; });
  const ackCtx = {
    from: { id: 7 },
    callbackQuery: { data: 'a:section:service' },
    answerCbQuery: async () => { ackStarted = true; await ackWait; },
    reply: async () => {},
  };
  const ackRun = instantCallbackAck()(ackCtx, async () => { handlerStarted = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(ackStarted, true, 'callback acknowledgement must start immediately');
  assert.strictEqual(handlerStarted, true, 'handler must start without waiting for acknowledgement network round-trip');
  releaseAck();
  await ackRun;

  console.log('revision59-callback-responsiveness.test.js: PASS');
})().catch((error) => { console.error(error); process.exit(1); });
