const assert = require('assert');
const fs = require('fs');
const path = require('path');
const userKb = require('../src/keyboards/user');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const callbacks = (menu) => menu.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);

const mainCallbacks = callbacks(userKb.mainMenu());
assert.deepStrictEqual(mainCallbacks, [
  'menu:vps', 'menu:rdp',
  'menu:orders', 'menu:claim',
  'menu:settings',
]);
for (const hidden of ['rw:menu', 'rf:menu', 'ach:menu', 'lb:menu', 'pf:show']) {
  assert(!mainCallbacks.includes(hidden), `${hidden} must not remain on main user menu`);
}

const settings = read('src/handlers/userSettingsHandler.js');
for (const nested of ['pf:show', 'rw:menu', 'rf:menu', 'ach:menu', 'lb:menu']) {
  assert(settings.includes(`'${nested}'`), `Settings must expose ${nested}`);
}

const rewardKb = read('src/keyboards/reward.js');
assert(!rewardKb.includes("Markup.button.callback('⬅️ Kembali', 'menu:home')"));
assert(rewardKb.includes("Markup.button.callback('⬅️ Kembali', 'menu:settings')"));

const rewardHandler = read('src/handlers/rewardHandler.js');
assert(!rewardHandler.includes("Markup.button.callback('⬅️ Kembali', 'menu:home')"));

const auth = read('src/middlewares/auth.js');
assert(auth.includes('if (ctx.callbackQuery)'));
assert(auth.includes('await ctx.answerCbQuery();'));
assert(!auth.includes('Akun Anda diblokir'));
assert(!auth.includes('ctx.reply('));

console.log('✅ Silent blocked-user gate and compact Settings submenu PASS');
