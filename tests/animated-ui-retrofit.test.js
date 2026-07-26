// Regression: ordinary callbacks must not be delayed by a generic animation,
// while stock availability guards in the purchase flow remain intact.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const bot = fs.readFileSync(path.join(ROOT, 'src/Bot.js'), 'utf8');
const catalog = fs.readFileSync(path.join(ROOT, 'src/services/catalogService.js'), 'utf8');
const userHandler = fs.readFileSync(path.join(ROOT, 'src/handlers/userHandler.js'), 'utf8');

assert.ok(!bot.includes("require('./ui/animatedEngine').globalMiddleware()"));
assert.ok(bot.includes("require('./middlewares/instantCallbackAck').instantCallbackAck()"));
assert.ok(/menu:vps[\s\S]{0,1200}getBuyMenuStock/.test(bot));
assert.ok(/menu:rdp[\s\S]{0,900}getBuyMenuStock/.test(bot));
assert.ok(/renderStockEmpty\(ctx, 'vps'\)/.test(bot));
assert.ok(/renderStockEmpty\(ctx, 'rdp'\)/.test(bot));
assert.ok(/async function renderStockEmpty/.test(userHandler));
assert.ok(!catalog.includes('publishStockAnnouncement'));
assert.ok(!catalog.includes('fullStockRefresh'));
assert.ok(!bot.includes('a:stock:'));

console.log('✅ Instant navigation + purchase stock guard preserved; stock DMs removed.');
