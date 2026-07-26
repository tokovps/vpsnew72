'use strict';

const assert = require('assert');
const Module = require('module');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function fresh(rel) {
  const resolved = require.resolve(path.join(ROOT, rel));
  delete require.cache[resolved];
  return require(resolved);
}

function waitUntil(predicate, timeoutMs = 2_000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('waitUntil timeout'));
      setTimeout(poll, 5);
    };
    poll();
  });
}

(async () => {
  const originalLoad = Module._load;
  const started = [];
  const resolvers = [];
  const notifications = [];

  Module._load = function patched(request, parent, isMain) {
    if (request === './broadcastService' && /broadcastJobService/.test(parent.filename)) {
      return {
        sendBroadcast: async (payload) => {
          started.push(payload.message);
          return new Promise((resolve) => {
            resolvers.push(() => resolve({
              sent: 1,
              failed: 0,
              pinned: 1,
              pinFailed: 0,
              byLanguage: {
                id: { sent: 0 },
                en: { sent: 1 },
              },
            }));
          });
        },
      };
    }
    if (request === './adminNotifyService' && /broadcastJobService/.test(parent.filename)) {
      return { notifyRaw: (text) => notifications.push(text) };
    }
    return originalLoad(request, parent, isMain);
  };

  try {
    const svc = fresh('src/services/broadcastJobService.js');
    svc._resetForTests();
    const bot = { telegram: {} };

    const before = Date.now();
    const first = svc.enqueueBroadcastJob({ bot, payload: { message: 'first' } });
    const second = svc.enqueueBroadcastJob({ bot, payload: { message: 'second' } });
    const elapsed = Date.now() - before;

    assert.ok(elapsed < 100, `enqueue must return immediately, took ${elapsed}ms`);
    assert.strictEqual(first.status, 'queued');
    assert.strictEqual(second.status, 'queued');

    // Simulate an unrelated user callback arriving while the broadcast promise
    // is still unresolved. The event loop must remain free to process it.
    let interactiveProcessed = false;
    setTimeout(() => { interactiveProcessed = true; }, 0);

    await waitUntil(() => started.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(interactiveProcessed, true, 'interactive work must not wait for broadcast completion');
    assert.deepStrictEqual(started, ['first'], 'only one broadcast job may run at a time');

    resolvers.shift()();
    await waitUntil(() => started.length === 2);
    assert.deepStrictEqual(started, ['first', 'second']);

    resolvers.shift()();
    await waitUntil(() => svc.getBroadcastJob(second.id).status === 'completed');

    assert.strictEqual(svc.getBroadcastJob(first.id).status, 'completed');
    assert.strictEqual(svc.getBroadcastQueueState().running, false);
    assert.ok(notifications.length >= 2, 'completion notification must be produced per job');

    console.log('✅ Broadcast queue is detached from handlers, sequential, and leaves user interactions responsive');
  } finally {
    Module._load = originalLoad;
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
