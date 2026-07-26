const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const vps = read('src/handlers/vpsManagementHandler.js');
const rdp = read('src/handlers/rdpManagementHandler.js');
const bot = read('src/Bot.js');
const claimService = read('src/services/warrantyClaimService.js');
const policy = read('src/utils/warrantyClaimPolicy.js');

for (const handler of [vps, rdp]) {
  assert(handler.includes('async function renderSuspendedHome'));
  assert(handler.includes('async function renderSuspendedList'));
  assert(handler.includes('async function renderSuspendedDetail'));
  assert(handler.includes('hasActiveWarrantyEntitlement'));
  assert(handler.includes('replaceRemainingLabel'));
  assert(handler.includes("Markup.button.callback('🛡 Buka Menu Claim Admin', 'a:claim:list:1')"));
  assert(handler.includes('Proses garansi sekarang dilakukan dari menu Claim Admin.'));
  assert(!handler.includes("Markup.button.callback(`🆕 Belum Diproses"));
  assert(!handler.includes("Markup.button.callback(`🛠 Sedang Diproses"));
  assert(!handler.includes("Markup.button.callback(`✅ Selesai"));
  assert(!handler.includes("Markup.button.callback(`⌛ Garansi Habis"));
  assert(!handler.includes('Mulai Proses Garansi'));
  assert(!handler.includes('Tandai Garansi Selesai'));
}

assert(vps.includes("const DO_SUSPENDED_FILTER = { lifecycle: 'vps', status: 'suspended' }"));
assert(rdp.includes("const DO_SUSPENDED_FILTER = { lifecycle: 'rdp', status: 'suspended' }"));
assert(bot.includes("bot.action('v:susp:home'"));
assert(bot.includes("bot.action('r:susp:home'"));
// Legacy callbacks remain safe for buttons already present in old Telegram messages.
assert(bot.includes('v:sw:(processing|completed|reset)'));
assert(bot.includes('r:sw:(processing|completed|reset)'));

assert(policy.includes('UNLIMITED_REPLACE = -1'));
assert(policy.includes('isUnlimitedReplace'));
assert(claimService.includes('replaceUnlimited'));
assert(claimService.includes('if (!unlimited) consumeFilter.$expr'));
assert(claimService.includes('$inc: { replaceUsed: 1 }'));

console.log('✅ Active suspended warranty menus connected to Claim Admin: PASS');
