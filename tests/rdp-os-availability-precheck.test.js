'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..');
const servicePath = path.join(ROOT, 'src/services/rdpOsAvailabilityService.js');

const mockWindowsInstaller = {
  resolveEntry(label) {
    return { isoEnv: `TEST_${String(label).replace(/\W+/g, '_')}`, imageEnv: '', archiveId: 'mock' };
  },
  async resolveWindowsTarget(label) {
    return { displayName: label, imageName: `${label} Pro`, isoUrl: `https://example.invalid/${encodeURIComponent(label)}.iso` };
  },
  summarizeTarget(target) {
    return { windowsVersion: target.displayName, imageName: target.imageName, isoUrl: target.isoUrl };
  },
};

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (parent && parent.filename === servicePath) {
    if (request === './providerService') return { liveHealthCheckPool: async () => [] };
    if (request === '../providers') return { get: () => ({ checkRdpCapacity: async () => ({}) }) };
    if (request === '../provision/rdp/windowsInstaller') return mockWindowsInstaller;
    if (request === '../utils/specMapping') {
      return {
        parseSpecText: () => ({ cpu: 2, ramMb: 4096, diskGb: 60 }),
        deriveDoSizeSlug: () => 's-2vcpu-4gb',
      };
    }
  }
  return originalLoad.call(this, request, parent, isMain);
};

delete require.cache[servicePath];
const service = require(servicePath);
Module._load = originalLoad;

async function main() {
  service.clearCache();
  const versions = ['Windows Server 2022', 'Tiny11', 'Windows 11 Original'];
  const report = await service.checkRdpOsAvailability({
    region: 'Singapore', tier: 'low', slot: 1,
    specText: '4GB RAM\n2 CPU\n60GB SSD', versions,
  }, {
    livePool: async () => [{ _id: 'api-ready' }, { _id: 'api-fail' }],
    adapter: {
      checkRdpCapacity: async (api) => {
        if (String(api._id) === 'api-fail') throw Object.assign(new Error('size unavailable'), { code: 'DO_SIZE_UNAVAILABLE' });
        return { region: 'sgp1', size: 's-2vcpu-4gb', image: 'ubuntu-22-04-x64' };
      },
    },
    resolver: async (label) => {
      if (label === 'Tiny11') throw Object.assign(new Error('mapping test failed'), { code: 'WIN_VERSION_UNSUPPORTED' });
      return mockWindowsInstaller.resolveWindowsTarget(label);
    },
    probe: async (target) => {
      if (target.displayName === 'Windows 11 Original') {
        throw Object.assign(new Error('HTTP 404'), { code: 'WIN_ISO_SOURCE_UNREACHABLE' });
      }
      return { status: 206, contentType: 'application/octet-stream', contentLength: 1024 };
    },
  });

  assert.strictEqual(report.providerReady, true);
  assert.deepStrictEqual(report.compatibleApis, ['api-ready']);
  assert.strictEqual(report.results.length, 3);
  assert.strictEqual(report.results[0].ok, true);
  assert.strictEqual(report.results[1].ok, false);
  assert.strictEqual(report.results[1].errorCode, 'WIN_VERSION_UNSUPPORTED');
  assert.strictEqual(report.results[2].ok, false);
  assert.strictEqual(report.results[2].errorCode, 'WIN_ISO_SOURCE_UNREACHABLE');
  assert.strictEqual(report.readyCount, 1);
  assert.strictEqual(service.isFresh(report, { region: 'Singapore', tier: 'low', slot: 1, versions }), true);
  assert.strictEqual(service.isFresh(report, { region: 'New York', tier: 'low', slot: 1, versions }), false);

  // Simultaneous users selecting the same package/region share one in-flight
  // provider/OS check instead of multiplying API traffic.
  service.clearCache();
  let poolCalls = 0;
  let resolverCalls = 0;
  const sharedInput = {
    region: 'Amsterdam', tier: 'basic', slot: 2,
    specText: '8GB RAM\n4 CPU\n80GB SSD', versions: ['Windows Server 2022'],
  };
  const sharedDeps = {
    livePool: async () => { poolCalls += 1; await new Promise((r) => setTimeout(r, 20)); return [{ _id: 'api-shared' }]; },
    adapter: { checkRdpCapacity: async () => ({ region: 'ams3', size: 's-4vcpu-8gb', image: 'ubuntu-22-04-x64' }) },
    resolver: async (label) => { resolverCalls += 1; return mockWindowsInstaller.resolveWindowsTarget(label); },
    probe: async () => ({ status: 206, contentType: 'application/octet-stream', contentLength: 1024 }),
  };
  const [sharedA, sharedB] = await Promise.all([
    service.checkRdpOsAvailability(sharedInput, sharedDeps),
    service.checkRdpOsAvailability(sharedInput, sharedDeps),
  ]);
  assert.strictEqual(poolCalls, 1, 'same region/spec must share one provider check');
  assert.strictEqual(resolverCalls, 1, 'same region/spec must share one OS-source check');
  assert.strictEqual(sharedA.results[0].ok, true);
  assert.strictEqual(sharedB.results[0].ok, true);
  await service.checkRdpOsAvailability(sharedInput, sharedDeps);
  assert.strictEqual(poolCalls, 1, 'fresh report cache must avoid repeated provider checks');
  await service.checkRdpOsAvailability({ ...sharedInput, forceRefresh: true }, sharedDeps);
  assert.strictEqual(poolCalls, 2, 'force refresh must re-check the provider');
  assert.strictEqual(resolverCalls, 2, 'force refresh must re-check the OS source');

  service.clearCache();
  const noProvider = await service.checkRdpOsAvailability({
    region: 'Singapore', tier: 'low', slot: 1,
    specText: '4GB RAM\n2 CPU\n60GB SSD', versions,
  }, {
    livePool: async () => [],
  });
  assert.strictEqual(noProvider.providerReady, false);
  assert.ok(noProvider.results.every((item) => item.ok === false));
  assert.ok(noProvider.results.every((item) => /PROVIDER/.test(item.errorCode)));

  const orderHandler = fs.readFileSync(path.join(ROOT, 'src/handlers/orderHandler.js'), 'utf8');
  const userHandler = fs.readFileSync(path.join(ROOT, 'src/handlers/userHandler.js'), 'utf8');
  const keyboard = fs.readFileSync(path.join(ROOT, 'src/keyboards/user.js'), 'utf8');
  const bot = fs.readFileSync(path.join(ROOT, 'src/Bot.js'), 'utf8');

  assert.ok(orderHandler.includes('prepareRdpVersionAvailability'));
  assert.ok(orderHandler.includes('checkRdpOsAvailability'));
  assert.ok(orderHandler.includes('Hasil pre-check sudah kedaluwarsa'));
  assert.ok(userHandler.includes('PILIH WINDOWS VERSION YANG SIAP'));
  assert.ok(userHandler.includes('Token DigitalOcean aktif'));
  assert.ok(keyboard.includes('if (!item || !item.ok) continue'));
  assert.ok(keyboard.includes("'rdpcheck:refresh'"));
  assert.ok(bot.includes("bot.action('rdpcheck:refresh'"));
  assert.ok(orderHandler.indexOf('prepareRdpVersionAvailability(ctx, sel') < orderHandler.indexOf('handleRdpVersionSelect'));

  const localization = require(path.join(ROOT, 'src/services/outputLocalizationService.js'));
  const english = localization.translateText(
    'PENGECEKAN WINDOWS RDP\nPILIH WINDOWS VERSION YANG SIAP\nSumber ISO dapat diakses\nCEK ULANG SEMUA OS',
    'en',
  );
  assert.ok(english.includes('CHECKING WINDOWS RDP'));
  assert.ok(english.includes('CHOOSE A READY WINDOWS VERSION'));
  assert.ok(english.includes('ISO source is reachable'));
  assert.ok(english.includes('RECHECK ALL OS'));

  console.log('✅ RDP all-OS availability precheck: provider capacity, ISO readiness, cache, UI gating PASS');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
