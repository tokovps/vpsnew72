const assert = require('assert');
const fs = require('fs');
const path = require('path');
const kb = require('../src/keyboards/admin');

function callbacks(menu) {
  return menu.reply_markup.inline_keyboard.flat().map((button) => button.callback_data);
}

const main = kb.adminMenu().reply_markup.inline_keyboard;
assert.ok(main.length <= 6, `main admin menu must stay compact; got ${main.length} rows`);
assert.deepStrictEqual(callbacks(kb.adminMenu()), [
  'a:dashboard', 'a:claim:list:1',
  'a:section:product', 'a:section:service',
  'a:section:customer', 'a:section:engagement',
  'a:section:system',
  'a:close',
]);

const destinations = new Set([
  ...callbacks(kb.productSectionMenu()),
  ...callbacks(kb.serviceSectionMenu()),
  ...callbacks(kb.customerSectionMenu()),
  ...callbacks(kb.engagementSectionMenu()),
  ...callbacks(kb.systemSectionMenu()),
]);
[
  'a:price:menu', 'a:content:menu', 'a:home:mgr',
  'v:home', 'r:home', 'e:prov:menu',
  'a:users:menu', 'e:pay:menu', 'a:rw:home',
  'a:promo:home', 'a:broadcast', 'a:notify:menu',
  'a:maint:menu', 'a:adv:menu', 'e:home', 'a:db:menu',
].forEach((callback) => assert.ok(destinations.has(callback), `missing destination ${callback}`));

const botSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'Bot.js'), 'utf8');
[
  'a:section:product', 'a:section:service', 'a:section:customer',
  'a:section:engagement', 'a:section:system',
].forEach((callback) => assert.ok(botSource.includes(`'${callback}'`), `Bot.js missing ${callback}`));

const keyboardSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'keyboards', 'admin.js'), 'utf8');
assert.ok(!keyboardSource.includes("Markup.button.callback('🚀 Enterprise Panel', 'e:home'),\n   Markup.button.callback('🗄 Database Manager', 'a:db:menu')"),
  'old crowded Enterprise/Database main row should be removed');

console.log('✅ Compact categorized Admin Control Center layout PASS');

assert.ok(!destinations.has('a:stok:menu'), 'stock notification destination must be removed');
