const assert = require('assert');
const fs = require('fs');
const path = require('path');

const base = path.join(__dirname, '..');
const osCatalog = require('../src/provision/rdp/osCatalog');
const windowsInstaller = require('../src/provision/rdp/windowsInstaller');
const linuxInstaller = require('../src/provision/rdp/linuxInstaller');
const Setting = require('../src/models/Setting');
const Order = require('../src/models/Order');
const { createRdpProgress } = require('../src/provision/rdp/rdpProgress');
const settingService = require('../src/services/settingService');

function withCleanIsoEnv(fn) {
  const names = windowsInstaller.WINDOWS_MATRIX.flatMap((entry) => [entry.isoEnv, entry.imageEnv]).filter(Boolean);
  const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  try { fn(); } finally {
    for (const name of names) {
      if (before[name] == null) delete process.env[name];
      else process.env[name] = before[name];
    }
  }
}

async function withCleanIsoEnvAsync(fn) {
  const names = windowsInstaller.WINDOWS_MATRIX.flatMap((entry) => [entry.isoEnv, entry.imageEnv]).filter(Boolean);
  const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  try { return await fn(); } finally {
    for (const name of names) {
      if (before[name] == null) delete process.env[name];
      else process.env[name] = before[name];
    }
  }
}

function testCompleteWindowsMenu() {
  withCleanIsoEnv(() => {
    const configured = Setting.ARRAY_DEFAULTS.rdpWindowsVersions;
    const visible = osCatalog.selectableWindowsVersions(configured);
    assert.deepStrictEqual(visible, configured, 'all 12 built-in Windows choices must be visible without ISO ENV');
    for (const label of visible) assert.ok(windowsInstaller.resolveEntry(label), `visible Windows label lacks mapping: ${label}`);
    for (const entry of windowsInstaller.WINDOWS_MATRIX) {
      assert.ok(entry.archiveId, `${entry.displayName} must have a built-in archive resolver`);
    }
  });
  console.log('✅ A1: all 12 Windows choices are visible and each has a built-in ISO resolver');
}

async function testWindowsIsoOverride() {
  withCleanIsoEnv(() => {
    process.env.WIN_ISO_TINY10 = 'ftp://invalid/tiny10.iso';
    const visible = osCatalog.selectableWindowsVersions(Setting.ARRAY_DEFAULTS.rdpWindowsVersions);
    assert.ok(!visible.includes('Tiny10'), 'an invalid operator override must hide only the affected option');
    assert.strictEqual(visible.length, Setting.ARRAY_DEFAULTS.rdpWindowsVersions.length - 1);
  });

  await withCleanIsoEnvAsync(async () => {
    process.env.WIN_ISO_TINY10 = 'https://mirror.example.test/tiny10.iso';
    const target = await windowsInstaller.resolveWindowsTarget('Tiny10');
    assert.strictEqual(target.imageName, 'Windows 10 Enterprise LTSC 2021');
    assert.strictEqual(target.isoUrl, 'https://mirror.example.test/tiny10.iso');
    assert.strictEqual(target.source, 'env-override');
  });
  console.log('✅ A2: optional WIN_ISO_* overrides remain supported and invalid overrides fail closed');
}

async function testWindowsCatalogMigration() {
  const original = Setting.findByIdAndUpdate;
  const defaults = Setting.ARRAY_DEFAULTS.rdpWindowsVersions;
  const statusKey = osCatalog.statusKey;
  const legacyStatuses = {};
  for (const label of defaults) legacyStatuses[statusKey('windows', label)] = osCatalog.STATUS_DISABLED;
  for (const label of defaults.slice(0, 3)) legacyStatuses[statusKey('windows', label)] = osCatalog.STATUS_STABLE;

  let savedPatch = null;
  Setting.findByIdAndUpdate = async (_id, update) => {
    savedPatch = update.$set;
    return { _id, ...update.$set };
  };
  try {
    await settingService.ensureRdpOsRolloutState({
      _id: 'legacy-settings',
      rdpWindowsVersions: defaults.slice(0, 3),
      rdpLinuxVersions: Setting.ARRAY_DEFAULTS.rdpLinuxVersions,
      rdpOsStatuses: legacyStatuses,
      rdpWindowsCatalogVersion: 0,
    });
    assert.ok(savedPatch, 'legacy catalog must be persisted');
    assert.deepStrictEqual(savedPatch.rdpWindowsVersions, defaults);
    assert.strictEqual(savedPatch.rdpWindowsCatalogVersion, 2);
    for (const label of defaults) {
      assert.strictEqual(savedPatch.rdpOsStatuses[statusKey('windows', label)], osCatalog.STATUS_STABLE);
    }

    savedPatch = null;
    const disabledLabel = 'Tiny11';
    const postMigrationStatuses = { ...legacyStatuses };
    for (const label of defaults) postMigrationStatuses[statusKey('windows', label)] = osCatalog.STATUS_STABLE;
    for (const label of Setting.ARRAY_DEFAULTS.rdpLinuxVersions) {
      postMigrationStatuses[statusKey('linux', label)] = osCatalog.STATUS_STABLE;
    }
    postMigrationStatuses[statusKey('windows', disabledLabel)] = osCatalog.STATUS_DISABLED;
    await settingService.ensureRdpOsRolloutState({
      _id: 'current-settings',
      rdpWindowsVersions: defaults,
      rdpLinuxVersions: Setting.ARRAY_DEFAULTS.rdpLinuxVersions,
      rdpOsStatuses: postMigrationStatuses,
      rdpWindowsCatalogVersion: 2,
    });
    assert.strictEqual(savedPatch, null, 'admin status must remain untouched after one-time migration');
  } finally {
    Setting.findByIdAndUpdate = original;
  }
  console.log('✅ A10: legacy 3-OS databases migrate once to all 12 Windows choices; later admin disables are preserved');
}

function testLinuxMenuAndTarget() {
  const legacy = ['Ubuntu 22.04 LTS', 'Ubuntu 24.04 LTS', 'Debian 12', 'Debian 13', 'Linux Mint', 'Pop OS', 'Kali Linux'];
  assert.deepStrictEqual(osCatalog.selectableLinuxVersions(legacy), ['Ubuntu 22.04 LTS', 'Ubuntu 24.04 LTS']);
  assert.strictEqual(linuxInstaller.resolveLinuxTarget('Ubuntu 22.04 LTS').osVersion, '22.04');
  assert.strictEqual(linuxInstaller.resolveLinuxTarget('Ubuntu 24.04 LTS').osVersion, '24.04');
  assert.throws(() => linuxInstaller.resolveLinuxTarget('Kali Linux'), (error) => error.code === 'LINUX_RDP_VERSION_UNSUPPORTED');
  console.log('✅ A3: Linux menu exposes only provider-native Ubuntu versions with real XRDP automation');
}

function testLinuxInstallProofScript() {
  const password = 'Aa1!Bb2@Cc3#Dd4!';
  const script = linuxInstaller.buildInstallScript({ username: 'rdpuser', password, rdpPort: 3389 });
  assert.ok(script.includes('apt-get install -y --no-install-recommends'));
  assert.ok(script.includes('xfce4'));
  assert.ok(script.includes('xrdp'));
  assert.ok(script.includes('xorgxrdp'));
  assert.ok(script.includes('pamtester login "$RDP_USER" authenticate'));
  assert.ok(script.includes('systemctl is-active --quiet xrdp'));
  assert.ok(script.includes('__LINUX_RDP_READY__'));
  assert.ok(script.includes('trap cleanup_secret EXIT'));
  assert.ok(script.includes('rm -f /tmp/rdp-pam-check.log \"$0\"'));
  assert.ok(!script.includes(password), 'raw password must not be embedded directly in shell source');
  console.log('✅ A4: Linux installer verifies exact password through PAM, XRDP service, listener and readiness marker');
}

function testRoutingAndPaidOrderGates() {
  const rdpOrch = fs.readFileSync(path.join(base, 'src/provision/rdp/rdpOrchestrator.js'), 'utf8');
  const linuxOrch = fs.readFileSync(path.join(base, 'src/provision/rdp/linuxRdpOrchestrator.js'), 'utf8');
  const orderHandler = fs.readFileSync(path.join(base, 'src/handlers/orderHandler.js'), 'utf8');
  const digitalOcean = fs.readFileSync(path.join(base, 'src/providers/digitalocean.js'), 'utf8');

  assert.ok(rdpOrch.includes("process.env.RDP_PROVIDER_ALLOWLIST || ''"));
  assert.ok(rdpOrch.includes('supportsRdpProvisioning === true'));
  assert.ok(digitalOcean.includes('supportsRdpProvisioning: true'));
  assert.ok(rdpOrch.includes("require('./linuxRdpOrchestrator').provisionLinuxRdpOrder"));
  assert.ok(linuxOrch.includes("findReadyApis({ providers: ['digitalocean'] })"));
  assert.ok(linuxOrch.includes('validateLinuxRdpReady'));
  assert.ok(orderHandler.indexOf('deriveDoSizeSlug(parsedSpec)') < orderHandler.indexOf('orderService.createOrder'));
  assert.ok(orderHandler.indexOf('preflightSelectedRdpOs') < orderHandler.indexOf('orderService.createOrder'));
  assert.ok(orderHandler.includes("providers: sel.category === 'rdp' ? ['digitalocean'] : undefined"));
  assert.ok(digitalOcean.includes('strict: !!spec.strictImage'));
  assert.ok(digitalOcean.includes('strictRegion'));
  assert.ok(orderHandler.includes('checkRdpCapacity'));
  assert.ok(rdpOrch.includes('strictRegion: true'));
  assert.ok(rdpOrch.includes('capacity-checked allowlist'));
  assert.ok(digitalOcean.includes("err.code = 'DO_IMAGE_UNAVAILABLE'"));
  assert.ok(rdpOrch.includes('progress.beginAttempt(attempt, cfg.MAX_PROVIDER_ATTEMPTS)'));
  assert.strictEqual(require('../src/provision/rdp/rdpConfig').MAX_PROVIDER_ATTEMPTS, 2);
  assert.ok(rdpOrch.includes("if (gw === 'autogopay')"));
  assert.ok(!rdpOrch.includes("gw === 'autogopay' ? require('../../payments/autogopay')"));
  console.log('✅ A5: routing, exact-image/spec enforcement, bounded retries and settled-payment refund handling are wired');
}


async function testDigitalOceanExactImageSelection() {
  const digitalOcean = require('../src/providers/digitalocean');
  const client = {
    get: async () => ({ data: { images: [
      { slug: 'ubuntu-22-04-x64', distribution: 'Ubuntu', name: '22.04 LTS' },
      { slug: 'ubuntu-24-04-x64', distribution: 'Ubuntu', name: '24.04 LTS' },
    ] } }),
  };
  assert.strictEqual(
    await digitalOcean.__pickImage(client, 'Ubuntu', '24.04', { strict: true }),
    'ubuntu-24-04-x64',
  );
  await assert.rejects(
    digitalOcean.__pickImage(client, 'Ubuntu', '20.04', { strict: true }),
    (error) => error.code === 'DO_IMAGE_UNAVAILABLE',
  );
  console.log('✅ A7: DigitalOcean strict-image selection accepts the exact Ubuntu release and rejects substitution');
}


async function testDigitalOceanExactRegionSelection() {
  const digitalOcean = require('../src/providers/digitalocean');
  assert.strictEqual(digitalOcean.normalizeRegion('Singapore'), 'sgp1');
  assert.strictEqual(digitalOcean.normalizeRegion('New York'), 'nyc3');
  assert.strictEqual(digitalOcean.normalizeRegion('Atlanta'), 'atl1');

  const client = {
    get: async (url) => {
      if (url === '/regions') return { data: { regions: [
        { slug: 'sgp1', available: true },
        { slug: 'nyc3', available: true },
      ] } };
      if (url === '/sizes') return { data: { sizes: [
        { slug: 's-4vcpu-8gb', available: true, regions: ['nyc3'] },
      ] } };
      throw new Error('unexpected url ' + url);
    },
  };
  await assert.rejects(
    digitalOcean.__pickRegionSize(client, {
      category: 'rdp', region: 'Singapore', sizeSlug: 's-4vcpu-8gb', strictRegion: true,
    }),
    (error) => error.code === 'DO_SIZE_REGION_UNAVAILABLE',
  );
  assert.deepStrictEqual(
    await digitalOcean.__pickRegionSize(client, {
      category: 'rdp', region: 'New York', sizeSlug: 's-4vcpu-8gb', strictRegion: true,
    }),
    { region: 'nyc3', size: 's-4vcpu-8gb' },
  );
  console.log('✅ A9: user-facing region names map to exact DO slugs and RDP never hops region silently');
}

async function testProviderRetryProgressReset() {
  const originalUpdate = Order.findByIdAndUpdate;
  const bodies = [];
  Order.findByIdAndUpdate = async () => ({ ok: true });
  const bot = {
    telegram: {
      sendMessage: async (_chat, body) => { bodies.push(body); return { chat: { id: 1 }, message_id: 9 }; },
      editMessageCaption: async (_chat, _msg, _inline, body) => { bodies.push(body); return true; },
      editMessageText: async (_chat, _msg, _inline, body) => { bodies.push(body); return true; },
    },
  };
  const order = { _id: '507f1f77bcf86cd799439011', userId: '1', invoice: 'INV-TEST', productName: 'RDP TEST' };
  const progress = createRdpProgress(bot, order);
  try {
    await progress.beginAttempt(1, 2);
    await progress.setState('WINDOWS_INSTALLING');
    await progress.beginAttempt(2, 2);
    const last = bodies[bodies.length - 1] || '';
    assert.strictEqual(progress.currentState(), 'PROVIDER_SELECTING');
    assert.ok(last.includes('*5%*'), 'retry card must reset from stale Windows progress to provider selection');
    assert.ok(last.includes('*2/2*'), 'retry card must show the real attempt number');
    assert.ok(last.includes('± 25 menit lagi'), 'retry must start a fresh attempt-level ETA');
  } finally {
    progress.dispose();
    Order.findByIdAndUpdate = originalUpdate;
  }
  console.log('✅ A8: provider retry resets stale 60% progress and starts a fresh 25-minute attempt ETA');
}

function testDependencyAndLintFix() {
  const pkg = require('../package.json');
  const invoice = fs.readFileSync(path.join(base, 'src/utils/invoice.js'), 'utf8');
  assert.ok(!Object.prototype.hasOwnProperty.call(pkg.dependencies, 'uuid'));
  assert.ok(invoice.includes("require('crypto')"));
  assert.ok(fs.existsSync(path.join(base, '.eslintrc.json')));
  console.log('✅ A6: vulnerable direct uuid dependency removed and default ESLint config restored');
}

async function main() {
  testCompleteWindowsMenu();
  await testWindowsIsoOverride();
  await testWindowsCatalogMigration();
  testLinuxMenuAndTarget();
  testLinuxInstallProofScript();
  testRoutingAndPaidOrderGates();
  testDependencyAndLintFix();
  await testDigitalOceanExactImageSelection();
  await testDigitalOceanExactRegionSelection();
  await testProviderRetryProgressReset();
  console.log('\nFINAL ALL-OS RDP TESTS: 10/10 PASSED');
}

main().catch((error) => {
  console.error('❌ FINAL ALL-OS TEST FAILED:', error && error.stack || error);
  process.exit(1);
});
