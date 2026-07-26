const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

async function testDeliveryService() {
  const User = require(path.join(ROOT, 'src/models/User'));
  const Admin = require(path.join(ROOT, 'src/models/Admin'));
  const { config } = require(path.join(ROOT, 'src/config'));
  const originalUserFind = User.find;
  const originalAdminFind = Admin.find;
  const originalAdminId = config.adminId;
  const settingService = require(path.join(ROOT, 'src/services/settingService'));
  const originalGetSettings = settingService.getSettings;

  config.adminId = '900';
  settingService.getSettings = async () => ({ userNotifyTTL: 3 });
  User.find = () => ({
    lean: async () => [
      { telegramId: '101', role: 'user' },
      { telegramId: '102', role: 'user' },
      { telegramId: '103', role: 'user' },
      { telegramId: '900', role: 'user' }, // primary admin from env
      { telegramId: '901', role: 'user' }, // additional admin from Admin collection
      { telegramId: '902', role: 'admin' }, // defensive role-based exclusion
    ],
  });
  Admin.find = () => ({
    lean: async () => [{ telegramId: '901' }],
  });

  delete require.cache[require.resolve(path.join(ROOT, 'src/services/userNotificationService'))];
  const svc = require(path.join(ROOT, 'src/services/userNotificationService'));
  const delivered = [];
  const bot = {
    telegram: {
      deleteMessage: async () => {},
      sendMessage: async (id, text) => {
        if (String(id) === '102') throw new Error('bot was blocked');
        delivered.push({ id: String(id), text });
        return { message_id: Number(id) };
      },
    },
  };

  try {
    const r = await svc.notifyAllUsers({ bot, text: 'hello' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.sent, 2);
    assert.strictEqual(r.failed, 1);
    assert.deepStrictEqual(delivered.map((x) => x.id), ['101', '103']);
    assert.ok(!delivered.some((x) => ['900', '901', '902'].includes(x.id)), 'admin must never receive all-user notifications');

    const deliveredBeforeFailure = delivered.length;
    Admin.find = () => ({ lean: async () => { throw new Error('admin registry unavailable'); } });
    await assert.rejects(
      () => svc.notifyAllUsers({ bot, text: 'must-not-send' }),
      /admin registry unavailable/,
      'all-user delivery must fail closed when admin exclusions cannot be loaded',
    );
    assert.strictEqual(delivered.length, deliveredBeforeFailure, 'no user may be messaged before admin exclusions are known');

    const one = await svc.notifyUser({ bot, telegramId: '101', text: 'private' });
    assert.strictEqual(one.ok, true);
  } finally {
    User.find = originalUserFind;
    Admin.find = originalAdminFind;
    config.adminId = originalAdminId;
    settingService.getSettings = originalGetSettings;
  }
  console.log('✅ direct delivery excludes primary/additional/role admins and isolates blocked-user failures');
}

async function testAllowedPublishersUseDirectService() {
  const notify = require(path.join(ROOT, 'src/services/userNotificationService'));
  const originalAll = notify.notifyAllUsers;
  const calls = [];
  notify.notifyAllUsers = async ({ text, extra }) => {
    calls.push({ text, extra });
    return { ok: true, sent: 7, failed: 1, total: 8 };
  };

  const bot = { telegram: { getMe: async () => ({ username: 'my_bot' }) } };
  const promo = require(path.join(ROOT, 'src/services/promoService'));
  const promoResult = await promo.announceStart(bot, {
    voucherCode: '', discountType: 'percent', discountValue: 10,
    targets: ['vps:low'], description: 'test',
  });
  assert.strictEqual(promoResult.ok, true);
  assert.ok(calls.length >= 1, 'promo must still use direct-user delivery');

  notify.notifyAllUsers = originalAll;
  console.log('✅ allowed promo delivery remains direct-to-user');
}

function testStockNotificationsRemoved() {
  assert.ok(!fs.existsSync(path.join(ROOT, 'src/services/postStokService.js')));
  const botSrc = fs.readFileSync(path.join(ROOT, 'src/Bot.js'), 'utf8');
  const catalogSrc = fs.readFileSync(path.join(ROOT, 'src/services/catalogService.js'), 'utf8');
  const keyboardSrc = fs.readFileSync(path.join(ROOT, 'src/keyboards/admin.js'), 'utf8');
  assert.ok(!botSrc.includes('a:stok:'));
  assert.ok(!botSrc.includes('a:stock:'));
  assert.ok(!catalogSrc.includes('publishStockAnnouncement'));
  assert.ok(!catalogSrc.includes('fullStockRefresh'));
  assert.ok(!keyboardSrc.includes('Notif Stok User'));

  const settingSrc = fs.readFileSync(path.join(ROOT, 'src/models/Setting.js'), 'utf8');
  assert.ok(/requiredChannels/.test(settingSrc), 'join-gate channels must remain untouched');
  console.log('✅ stock notifications removed without touching join-gate channels');
}

function testOsConfigurationUntouched() {
  const crypto = require('crypto');
  const content = fs.readFileSync(path.join(ROOT, 'src/provision/rdp/windowsInstaller.js'));
  const sha = crypto.createHash('sha256').update(content).digest('hex');
  assert.strictEqual(sha, 'd4a706e6738cb4b45f5609336441f1b36b46b65de99cfb6c7bd34f2620b6aee2',
    'Windows installer must remain byte-identical to vpsnew33-main.zip baseline');
  console.log('✅ Windows OS/installer subsystem remains byte-identical');
}

(async () => {
  await testDeliveryService();
  await testAllowedPublishersUseDirectService();
  testStockNotificationsRemoved();
  testOsConfigurationUntouched();
  console.log('\nDIRECT USER NOTIFICATIONS — all assertions PASS.');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
