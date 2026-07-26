const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  parseWarrantyDays,
  resolveWarranty,
} = require('../src/services/warrantyService');
const { normalizeUsername } = require('../src/handlers/userManagementHandler');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function test(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}: ${error.message}`);
    process.exitCode = 1;
  }
}

test('username search accepts @ prefix', () => {
  assert.strictEqual(normalizeUsername(' @RudalMalay '), 'RudalMalay');
  assert.strictEqual(normalizeUsername('tokovps'), 'tokovps');
});

test('warranty parser understands admin text', () => {
  assert.strictEqual(parseWarrantyDays('7 Hari'), 7);
  assert.strictEqual(parseWarrantyDays('Garansi 15 hari'), 15);
  assert.strictEqual(parseWarrantyDays(''), 0);
});

test('existing VPS warranty follows current tier setting in real time', () => {
  const order = {
    tier: 'low',
    warranty: '7 Hari',
    paidAt: new Date('2026-07-01T00:00:00.000Z'),
  };
  const before = resolveWarranty({ tierWarrantyLow: '7 Hari' }, order, {});
  const after = resolveWarranty({ tierWarrantyLow: '30 Hari' }, order, {});
  assert.strictEqual(before.days, 7);
  assert.strictEqual(after.days, 30);
  assert.strictEqual(
    after.endsAt.getTime() - before.endsAt.getTime(),
    23 * 24 * 60 * 60 * 1000,
  );
  assert.strictEqual(after.source, 'settings-live');
  const disabled = resolveWarranty({ tierWarrantyLow: '0 Hari' }, order, {});
  assert.strictEqual(disabled.days, 0);
  assert.strictEqual(disabled.endsAt, null);
});

test('blocked-user middleware is globally installed before user handlers', () => {
  const bot = read('src/Bot.js');
  assert(bot.includes('bot.use(blockedUserGate());'));
  assert(bot.indexOf('bot.use(blockedUserGate());') < bot.indexOf("bot.action('menu:vps'"));
  const auth = read('src/middlewares/auth.js');
  assert(auth.includes('user.botBlocked !== true'));
  assert(auth.includes('Silent deny'));
  assert(!auth.includes('Akun Anda diblokir'));
  assert(!auth.includes('ctx.reply('));
});

test('User Management exposes search block unblock and delete callbacks', () => {
  const bot = read('src/Bot.js');
  for (const route of [
    "a:users:search",
    'a:users:block:',
    'a:users:delete:',
    'a:users:deleteok:',
  ]) assert(bot.includes(route), `missing route ${route}`);
  const handler = read('src/handlers/userManagementHandler.js');
  assert(handler.includes("action: 'user_management_search'"));
  assert(handler.includes('botBlocked = next'));
  assert(handler.includes('User.deleteOne'));
  assert(handler.includes('UserProgress.deleteOne'));
});

test('admin accounts are protected from block and delete', () => {
  const handler = read('src/handlers/userManagementHandler.js');
  assert(handler.includes('Akun admin tidak dapat diblokir'));
  assert(handler.includes('Akun admin tidak dapat dihapus'));
  assert(handler.includes('return isAdmin(user.telegramId)'));
});

test('blocked users are excluded from all-user notifications', () => {
  const notifications = read('src/services/userNotificationService.js');
  assert(notifications.includes("botBlocked: { $ne: true }"));
});

test('VPS Management shows live purchase and warranty dates', () => {
  const source = read('src/handlers/vpsManagementHandler.js');
  assert(source.includes('Tanggal Beli'));
  assert(source.includes('Lama Garansi'));
  assert(source.includes('Garansi Akhir'));
  assert(source.includes('resolveWarranty(currentSettings, o, v)'));
  assert(source.includes("replace(/^@+/, '')"));
  assert(source.includes('username userId tier warranty paidAt createdAt'));
});

if (!process.exitCode) console.log('User/VPS Management admin controls: ALL PASS');
