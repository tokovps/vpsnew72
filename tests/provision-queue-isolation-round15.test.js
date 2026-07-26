// Compatibility regression: VPS and RDP lanes now share one provider-aware
// scheduler because both consume the same ProviderApi tokens. The lane facades
// remain separate for callers, but their aggregate concurrency is global.
const assert = require('assert');
const path = require('path');

const queuePath = require.resolve(path.join(__dirname, '..', 'src', 'queues', 'provisionQueue.js'));
const saved = process.env.PROVISION_MAX_CONCURRENCY;
const nextTick = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  try {
    process.env.PROVISION_MAX_CONCURRENCY = '2';
    delete require.cache[queuePath];
    const { provisionQueue, vpsProvisionQueue, rdpProvisionQueue } = require(queuePath);

    const releases = [];
    const hold = () => new Promise((resolve) => releases.push(resolve));
    const jobs = [
      vpsProvisionQueue.push(hold),
      rdpProvisionQueue.push(hold),
      vpsProvisionQueue.push(hold),
      rdpProvisionQueue.push(hold),
    ];
    await nextTick();
    await nextTick();

    const stats = provisionQueue.stats();
    assert.strictEqual(stats.running, 2, 'global scheduler must enforce shared concurrency');
    assert.strictEqual(stats.pending, 2, 'extra VPS/RDP jobs must wait in the same scheduler');

    releases.splice(0).forEach((release) => release());
    await nextTick();
    await nextTick();
    releases.splice(0).forEach((release) => release());
    await Promise.all(jobs);
    for (let i = 0; i < 20 && provisionQueue.stats().running; i += 1) await sleep(10);
    assert.strictEqual(provisionQueue.stats().running, 0);
    assert.strictEqual(provisionQueue.stats().pending, 0);
    console.log('Shared VPS/RDP provider scheduler compatibility test PASSED');
  } finally {
    if (saved === undefined) delete process.env.PROVISION_MAX_CONCURRENCY;
    else process.env.PROVISION_MAX_CONCURRENCY = saved;
    delete require.cache[queuePath];
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
