const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const bot = read('src/Bot.js');
const start = read('src/commands/start.js');
const auth = read('src/middlewares/auth.js');
const userService = read('src/services/userService.js');
const notify = read('src/services/adminNotifyService.js');
const keyboard = read('src/keyboards/admin.js');
const catalog = read('src/services/catalogService.js');
const enterprise = read('src/handlers/enterpriseHandler.js');
const settingModel = read('src/models/Setting.js');
const vps = read('src/handlers/vpsManagementHandler.js');

assert.ok(!bot.includes("animatedEngine').globalMiddleware()"), 'generic pre-handler animation must be removed');
assert.ok(!bot.includes('a:stok:'), 'stock notification callbacks must be removed');
assert.ok(!bot.includes('a:stock:'), 'legacy stock broadcast callback must be removed');
assert.ok(!keyboard.includes('Notif Stok User'), 'stock notification button must be removed');
assert.ok(!keyboard.includes('postStokMenu'), 'stock notification keyboard must be removed');
assert.ok(!fs.existsSync(path.join(root, 'src/services/postStokService.js')), 'direct stock notification service must be deleted');
assert.ok(!catalog.includes('publishStockAnnouncement'), 'catalog must not publish stock announcements');
assert.ok(!catalog.includes('fullStockRefresh'), 'legacy stock broadcast refresh must be removed');
assert.ok(!enterprise.includes('STOCK BARU TELAH TERSEDIA'), 'adding a provider must not broadcast stock to users');
assert.ok(!enterprise.includes('system:new-provider-stock'), 'system stock broadcast job must be removed');
assert.ok(!settingModel.includes('stokChannelId'), 'obsolete stock notification channel setting must be removed');
assert.ok(!settingModel.includes('stokLastMsgId'), 'obsolete stock notification message tracking must be removed');

assert.ok(auth.includes('ctx.state.isNewUser'), 'attachUser must expose a reliable new-user marker');
assert.ok(userService.includes('user.$locals.wasCreated = !existing'), 'new-user marker must come from pre-upsert existence');
assert.ok(start.includes('if (!adminAccount)'), 'admin /start must skip user activity notification');
assert.ok(start.includes('notifyStart(ctx.from, isNewUser)'), 'user /start must pass reliable new/old state');
assert.ok(start.indexOf('notifyStart(ctx.from, isNewUser)') < start.indexOf('DEEP LINK:'), 'all /start payloads must be classified before any early return');
assert.ok(bot.includes("notifyStart(ctx.from, isFirstTime)"), 'maintenance-intercepted /start must also be classified');
assert.ok(notify.includes('ANGGOTA BARU BERGABUNG'), 'new member notification must be distinct');
assert.ok(notify.includes('ANGGOTA LAMA MEMBUKA BOT'), 'returning member notification must be distinct');

assert.ok(vps.includes('Replace Garansi'), 'VPS Management must show warranty replacement');
assert.ok(vps.includes('warrantyReplaceOf'), 'replace must resolve by package');
assert.ok(vps.includes('settingService.replaceOf(settings, category, tier)'), 'live package-tier settings must be used');
assert.ok(vps.includes('order && order.replace'), 'order snapshot must remain a fallback');

console.log('revision59-requested-changes.test.js: PASS');
