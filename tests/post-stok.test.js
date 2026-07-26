// Direct stock notifications were intentionally removed.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

assert.ok(!fs.existsSync(path.join(root, 'src/services/postStokService.js')),
  'postStokService must be deleted');
const bot = fs.readFileSync(path.join(root, 'src/Bot.js'), 'utf8');
const kb = fs.readFileSync(path.join(root, 'src/keyboards/admin.js'), 'utf8');
const catalog = fs.readFileSync(path.join(root, 'src/services/catalogService.js'), 'utf8');
assert.ok(!bot.includes('a:stok:'));
assert.ok(!bot.includes('a:stock:'));
assert.ok(!kb.includes('postStokMenu'));
assert.ok(!catalog.includes('publishStockAnnouncement'));
assert.ok(!catalog.includes('fullStockRefresh'));
console.log('✅ Direct stock notification feature is fully removed.');
