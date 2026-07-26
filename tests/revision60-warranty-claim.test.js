const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const userKeyboard = read('src/keyboards/user.js');
const adminKeyboard = read('src/keyboards/admin.js');
const bot = read('src/Bot.js');
const orderModel = read('src/models/Order.js');
const claimModel = read('src/models/WarrantyClaim.js');
const claimService = read('src/services/warrantyClaimService.js');
const claimHandler = read('src/handlers/warrantyClaimHandler.js');
const settingModel = read('src/models/Setting.js');
const settingService = read('src/services/settingService.js');

assert.ok(userKeyboard.includes("'🛡 CLAIM / REPLACE', 'menu:claim'"),
  'CS Admin button must be replaced by Claim / Replace');
const mainMenuBlock = userKeyboard.slice(userKeyboard.indexOf('const mainMenu'), userKeyboard.indexOf('const backHome'));
assert.ok(!mainMenuBlock.includes('menu:contact'), 'CS Admin must not remain in the visible main menu');

assert.ok(adminKeyboard.includes("'🛡 Claim', 'a:claim:list:1'"),
  'compact admin panel must expose the claim queue directly');
assert.ok(bot.includes("bot.action('menu:claim'"), 'user claim route must exist');
assert.ok(bot.includes('claim:submit:'), 'claim submit route must exist');
assert.ok(bot.includes('a:claim:proc:'), 'admin process route must exist');
assert.ok(bot.includes('a:claim:send:'), 'admin send-credentials route must exist');
assert.ok(bot.includes('warrantyClaimHandler.handleAdminText'), 'admin text input must be routed to claim handler');

for (const field of ['replaceLimit', 'replaceUsed', 'warrantyClaimIds', 'lastWarrantyClaimId', 'lastReplacedAt']) {
  assert.ok(orderModel.includes(field), `Order must persist ${field} per invoice`);
}
assert.ok(claimModel.includes('activeOrderKey'), 'claim model must lock one active claim per invoice');
assert.ok(claimModel.includes('unique: true, sparse: true'), 'active invoice lock must be unique and sparse');
assert.ok(claimModel.includes("['pending', 'processing', 'completed', 'rejected']"), 'claim lifecycle must be explicit');

assert.ok(claimService.includes("ACTIVE_CLAIM_STATUSES = ['pending', 'processing']"));
assert.ok(claimService.includes('activeOrderKey: String(order._id)'), 'active lock must use the order/invoice, not user account');
assert.ok(!claimService.includes('activeUserKey'), 'different invoices owned by one user must keep independent claims');
assert.ok(claimService.includes('$inc: { replaceUsed: 1 }'), 'replace quota must be consumed after successful admin delivery');
assert.ok(claimHandler.indexOf('deliverPreparedClaim(ctx, prepared)') < claimHandler.indexOf('finalizeDeliveredClaim(claimId, ctx.from)'),
  'Telegram delivery must happen before quota is finalized');
assert.ok(claimService.includes('warrantyClaimIds: { $ne: claimKey }'), 'quota consumption must be idempotent per claim');
assert.ok(claimService.includes('resolveWarranty'), 'claim must validate warranty dates');
assert.ok(claimService.includes('submittedAt > warrantyEndsAt'),
  'admin delay must not invalidate a claim submitted while warranty was active');
assert.ok(claimService.includes('replaceUsed >= entry.replaceLimit'), 'claim must reject exhausted invoice quota');
assert.ok(claimService.includes("{ status: 'completed', deliveryStatus: 'failed' }"),
  'failed credential delivery must remain visible in the admin queue for resend');

assert.ok(claimHandler.includes('Ketik pesan bebas yang akan dikirim ke user'), 'admin replacement delivery must accept free-form text');
assert.ok(claimHandler.includes("action: 'claim_message'"), 'admin free-text input must use a dedicated session');
assert.ok(claimModel.includes('replacementMessage'), 'claim model must persist the free-form admin message');
assert.ok(claimHandler.includes('Kirim ke User'), 'admin must explicitly confirm delivery');
assert.ok(claimHandler.includes('deliverPreparedClaim'), 'user must receive the exact prepared replacement message');
assert.ok(claimHandler.includes('USER_PAGE_SIZE = 6'), 'user list must stay compact and paginated');
assert.ok(claimHandler.includes('ADMIN_PAGE_SIZE = 6'), 'admin queue must stay compact and paginated');

for (const warranty of ['tierWarrantyLow', 'tierWarrantyBasic', 'tierWarrantyMedium']) {
  assert.ok(settingModel.includes(`${warranty}: '30 Hari'`), `${warranty} default must be 30 days`);
}
for (const field of ['vpsLowReplace', 'vpsBasicReplace', 'rdpLowReplace', 'rdpBasicReplace']) {
  assert.ok(settingModel.includes(`${field}: '1x Replace selama masa garansi'`), `${field} must default to 1x`);
}
for (const field of ['vpsMediumReplace', 'rdpMediumReplace']) {
  assert.ok(settingModel.includes(`${field}: '2x Replace selama masa garansi'`), `${field} must default to 2x`);
}
for (const field of ['rdpLowCaption', 'rdpBasicCaption', 'rdpMediumCaption']) {
  const line = settingModel.split('\n').find((value) => value.includes(`${field}:`)) || '';
  assert.ok(line.includes('Garansi 30 hari.'), `${field} must show the 30-day policy`);
}
assert.ok(settingService.includes('ensureWarrantyClaimPolicy'), 'existing databases must receive the claim policy migration');
assert.ok(settingService.includes('warrantyClaimPolicyVersion'), 'policy migration must be one-time and durable');

console.log('✅ Revision 60 warranty/replace claim workflow static audit PASS');
