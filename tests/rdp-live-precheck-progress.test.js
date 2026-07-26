'use strict';

const assert = require('assert');
const path = require('path');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..');
const servicePath = path.join(ROOT, 'src/services/rdpOsAvailabilityService.js');
const userHandlerPath = path.join(ROOT, 'src/handlers/userHandler.js');

const mockWindowsInstaller = {
  resolveEntry(label) {
    return { isoEnv: `LIVE_${String(label).replace(/\W+/g, '_')}`, imageEnv: '', archiveId: 'mock' };
  },
  async resolveWindowsTarget(label) {
    return { displayName: label, imageName: `${label} Image`, isoUrl: `https://example.invalid/${encodeURIComponent(label)}.iso` };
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
        parseSpecText: () => ({ cpu: 4, ramMb: 8192, diskGb: 100 }),
        deriveDoSizeSlug: () => 's-4vcpu-8gb',
      };
    }
  }
  if (parent && parent.filename === userHandlerPath) {
    if (request === '../utils/safeEdit') return { safeEditMedia: async () => null, answerCb: async () => null };
    if (request === '../keyboards/user') return {};
    if (request === '../services/settingService') return {};
    if (request === '../services/orderService') return {};
    if (request === '../config') return { config: {} };
    if (request === '../utils/format') return { statusLabel: () => '' };
    if (request === '../utils/priceFormat') return { formatMarketPrice: async () => '' };
    if (request === '../services/i18nService') {
      return {
        languageForContext: () => 'id',
        translateOutput: (text) => text,
        localizeExtra: (extra) => extra,
      };
    }
  }
  return originalLoad.call(this, request, parent, isMain);
};

delete require.cache[servicePath];
delete require.cache[userHandlerPath];
const service = require(servicePath);
const userHandler = require(userHandlerPath);
Module._load = originalLoad;

async function main() {
  service.clearCache();
  const versions = Array.from({ length: 12 }, (_, index) => `Windows Server ${2025 - index} Datacenter`);
  const eventsA = [];
  const eventsB = [];
  let resolverCalls = 0;

  const input = {
    region: 'New York',
    tier: 'medium',
    slot: 2,
    specText: '8GB RAM\n4 CPU\n100GB SSD',
    versions,
  };
  const deps = {
    livePool: async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return [{ _id: 'do-live-1' }];
    },
    adapter: {
      checkRdpCapacity: async () => ({ region: 'nyc3', size: 's-4vcpu-8gb', image: 'ubuntu-22-04-x64' }),
    },
    resolver: async (label) => {
      resolverCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 5 + (resolverCalls % 4) * 3));
      return mockWindowsInstaller.resolveWindowsTarget(label);
    },
    probe: async (target) => {
      if (/2017/.test(target.displayName)) {
        throw Object.assign(new Error('ISO unavailable'), { code: 'WIN_ISO_SOURCE_UNREACHABLE' });
      }
      return { status: 206, contentType: 'application/octet-stream', contentLength: 1024 };
    },
  };

  const first = service.checkRdpOsAvailability({ ...input, onProgress: (event) => eventsA.push(event) }, deps);
  await new Promise((resolve) => setTimeout(resolve, 18));
  const second = service.checkRdpOsAvailability({ ...input, onProgress: (event) => eventsB.push(event) }, deps);
  const [reportA, reportB] = await Promise.all([first, second]);

  assert.strictEqual(reportA.results.length, 12);
  assert.strictEqual(reportB.results.length, 12);
  assert.strictEqual(resolverCalls, 12, 'shared live check must not duplicate OS probes');
  for (const events of [eventsA, eventsB]) {
    assert.ok(events.some((event) => event.type === 'provider_start'));
    assert.ok(events.some((event) => event.type === 'provider_ready'));
    assert.ok(events.some((event) => event.type === 'capacity_ready'));
    assert.ok(events.some((event) => event.type === 'os_batch_start'));
    assert.strictEqual(events.filter((event) => event.type === 'os_result').length, 12);
    assert.ok(events.some((event) => event.type === 'complete'));
  }

  const progress = {
    frame: 3,
    providerStatus: 'ok',
    providerDetail: '1 token aktif',
    capacityStatus: 'ok',
    capacityDetail: 'nyc3 / s-4vcpu-8gb',
    os: reportA.results.map((result) => ({
      index: result.index,
      label: result.label,
      status: result.ok ? 'ok' : 'failed',
      reason: result.reason,
    })),
  };
  const caption = userHandler._buildRdpPrecheckCaption(
    { region: 'New York', tier: 'medium', slot: 2 },
    versions,
    progress,
  );
  assert.ok(caption.includes('PENGECEKAN WINDOWS RDP LIVE'));
  assert.ok(caption.includes('Progres OS (12/12)'));
  assert.ok(caption.includes('▰▰▰▰▰▰▰▰▰▰'));
  assert.ok(caption.includes('— gagal'));
  assert.ok(Buffer.byteLength(caption, 'utf8') <= 1024, `Telegram photo caption too large: ${Buffer.byteLength(caption, 'utf8')} bytes`);

  const localization = require(path.join(ROOT, 'src/services/outputLocalizationService.js'));
  const english = localization.translateText(
    'PENGECEKAN WINDOWS RDP LIVE\nStatus pemeriksaan langsung\nProgres OS\nPengecekan paralel • tanpa membuat invoice.',
    'en',
  );
  assert.ok(english.includes('LIVE WINDOWS RDP CHECK'));
  assert.ok(english.includes('Live check status'));
  assert.ok(english.includes('OS progress'));
  assert.ok(english.includes('Parallel checks'));
  const fullEnglishCaption = localization.translateText(caption, 'en');
  assert.ok(Buffer.byteLength(fullEnglishCaption, 'utf8') <= 1024, `English Telegram caption too large: ${Buffer.byteLength(fullEnglishCaption, 'utf8')} bytes`);

  const orderHandlerSource = require('fs').readFileSync(path.join(ROOT, 'src/handlers/orderHandler.js'), 'utf8');
  const userHandlerSource = require('fs').readFileSync(path.join(ROOT, 'src/handlers/userHandler.js'), 'utf8');
  assert.ok(orderHandlerSource.includes('createRdpLiveProgressController'));
  assert.ok(orderHandlerSource.includes('onProgress: live.onProgress'));
  assert.ok(orderHandlerSource.includes('RDP_LIVE_EDIT_MS'));
  assert.ok(userHandlerSource.includes('editMessageCaption'));
  assert.ok(userHandlerSource.includes('PENGECEKAN WINDOWS RDP LIVE'));

  console.log('✅ RDP live precheck: real event progress, shared subscribers, caption limit, i18n PASS');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
