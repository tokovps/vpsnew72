'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const source = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const broadcast = source('src/services/broadcastService.js');
const promo = source('src/services/promoService.js');
const catalog = source('src/services/catalogService.js');
const bot = source('src/Bot.js');
const keyboard = source('src/keyboards/admin.js');

assert.ok(/notifyAllUsers\([\s\S]*?PENGUMUMAN[\s\S]*?deleteAfterSeconds:\s*0/.test(broadcast));
assert.ok(/_sendAnnouncement[\s\S]*?notifyAllUsers\([\s\S]*?deleteAfterSeconds:\s*0/.test(promo));
assert.ok(!fs.existsSync(path.join(ROOT, 'src/services/postStokService.js')));
assert.ok(!catalog.includes('publishStockAnnouncement'));
assert.ok(!catalog.includes('fullStockRefresh'));
assert.ok(!bot.includes('a:stok:'));
assert.ok(!bot.includes('a:stock:'));
assert.ok(!keyboard.includes('Notif Stok User'));
assert.ok(/Broadcast manual dan promo tidak dihapus otomatis/.test(bot));

console.log('✅ Broadcast/promo persistence remains; direct stock notifications are fully removed.');
