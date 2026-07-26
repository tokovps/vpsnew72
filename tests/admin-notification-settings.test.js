'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function callbackData(markup) {
  const rows = markup && markup.reply_markup && markup.reply_markup.inline_keyboard || [];
  return rows.flat().map((button) => button.callback_data).filter(Boolean);
}

function registeredActions() {
  const src = fs.readFileSync(path.join(ROOT, 'src/Bot.js'), 'utf8');
  const exact = new Set();
  const regexes = [];

  for (const match of src.matchAll(/bot\.action\(\s*(['"])([^'"]+)\1/g)) exact.add(match[2]);
  for (const match of src.matchAll(/bot\.action\(\s*\/((?:\\\/|[^/])+)\/([gimsuy]*)/g)) {
    try { regexes.push(new RegExp(match[1], match[2].replace('g', ''))); } catch (_) {}
  }
  return { exact, regexes };
}

function isRegistered(callback, registry) {
  if (registry.exact.has(callback)) return true;
  return registry.regexes.some((regex) => {
    regex.lastIndex = 0;
    return regex.test(callback);
  });
}

function testSettingsModelAndMenus() {
  const Setting = require(path.join(ROOT, 'src/models/Setting'));
  assert.strictEqual(Setting.NUMBER_DEFAULTS.userNotifyTTL, 3, 'default user notification TTL must remain 3 seconds');

  const kb = require(path.join(ROOT, 'src/keyboards/admin'));
  const advanced = callbackData(kb.advancedMenu());
  assert.ok(advanced.includes('a:notify:menu'), 'Settings must expose Notification Settings');
  assert.ok(!advanced.includes('a:receipt'), 'obsolete receipt information button must be removed from active menu');

  const settingsMenu = callbackData(kb.notificationSettingsMenu({ userNotifyTTL: 3, adminNotifyTTL: 30 }));
  assert.deepStrictEqual(settingsMenu, ['a:usernotifttl:menu', 'a:adminnotifttl:menu', 'a:adv:menu']);

  const userOptions = callbackData(kb.ttlOptionsMenu({ current: 3, target: 'user' }));
  for (const expected of ['a:usernotifttl:set:0', 'a:usernotifttl:set:3', 'a:usernotifttl:set:60', 'a:usernotifttl:custom']) {
    assert.ok(userOptions.includes(expected), `missing user TTL callback: ${expected}`);
  }

  const adminOptions = callbackData(kb.ttlOptionsMenu({ current: 30, target: 'admin' }));
  for (const expected of ['a:adminnotifttl:set:0', 'a:adminnotifttl:set:30', 'a:adminnotifttl:set:300', 'a:adminnotifttl:custom']) {
    assert.ok(adminOptions.includes(expected), `missing admin TTL callback: ${expected}`);
  }
}

async function testDynamicUserTtl() {
  const settingService = require(path.join(ROOT, 'src/services/settingService'));
  const originalGetSettings = settingService.getSettings;
  settingService.getSettings = async () => ({ userNotifyTTL: 7 });
  delete require.cache[require.resolve(path.join(ROOT, 'src/services/userNotificationService'))];
  const svc = require(path.join(ROOT, 'src/services/userNotificationService'));
  try {
    assert.strictEqual(await svc.configuredUserDeleteAfterSeconds(), 7);
    settingService.getSettings = async () => ({ userNotifyTTL: 0 });
    // service holds a reference to the stub function present at require time, so
    // reload to verify the explicit no-delete setting too.
    delete require.cache[require.resolve(path.join(ROOT, 'src/services/userNotificationService'))];
    const svcZero = require(path.join(ROOT, 'src/services/userNotificationService'));
    assert.strictEqual(await svcZero.configuredUserDeleteAfterSeconds(), 0);
  } finally {
    settingService.getSettings = originalGetSettings;
    delete require.cache[require.resolve(path.join(ROOT, 'src/services/userNotificationService'))];
  }
}

function testAdminTtlZeroIsFunctional() {
  const src = fs.readFileSync(path.join(ROOT, 'src/services/adminNotifyService.js'), 'utf8');
  assert.ok(/Number\.isInteger\(n\) && n >= 0/.test(src), 'admin notification TTL must accept 0 as no-delete');
  assert.ok(!/n > 0\) return n/.test(src), 'legacy bug that converted 0 back to 30 seconds must be removed');
}

function testAllStaticAdminCallbacksAreRegistered() {
  const registry = registeredActions();
  const files = [
    'src/keyboards/admin.js', 'src/keyboards/maintenance.js', 'src/keyboards/reward.js',
    'src/handlers/adminHandler.js', 'src/handlers/maintenanceHandler.js',
    'src/handlers/adminRewardHandler.js', 'src/handlers/enterpriseHandler.js',
    'src/handlers/vpsManagementHandler.js', 'src/handlers/rdpOrdersHandler.js',
    'src/handlers/dbAdminHandler.js', 'src/handlers/promoAdminHandler.js',
  ];
  const callbacks = new Set();
  const literalCallback = /Markup\.button\.callback\(\s*(?:`[^`]*`|'[^']*'|"[^"]*")\s*,\s*(['"])([^'"]+)\1/g;
  for (const rel of files) {
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const match of source.matchAll(literalCallback)) callbacks.add(match[2]);
  }
  const missing = [...callbacks].filter((callback) => !isRegistered(callback, registry));
  assert.deepStrictEqual(missing, [], `static Admin Panel callbacks without handler: ${missing.join(', ')}`);
}

function testVisibleAdminButtonsAreRegistered() {
  const kb = require(path.join(ROOT, 'src/keyboards/admin'));
  const registry = registeredActions();
  const menus = [
    kb.adminMenu(), kb.productSectionMenu(), kb.serviceSectionMenu(), kb.customerSectionMenu(),
    kb.engagementSectionMenu(), kb.systemSectionMenu(), kb.adminBack(), kb.cancelKb(),
    kb.contentMenu(), kb.bannerMenu(), kb.captionMenu(),
    kb.homeManageMenu(), kb.promoCenterMenu(), kb.priceMenu(), kb.priceTierMenu('vps'),
    kb.priceSlotMenu('vps', 'low'), kb.specMenu(), kb.catalogMenu(), kb.listMenu(),
    kb.osvFamilyMenu(['Ubuntu']), kb.replaceMenu(), kb.adminApproved('abcdef'), kb.advancedMenu(),
    kb.notificationSettingsMenu({ userNotifyTTL: 3, adminNotifyTTL: 30 }),
    kb.ttlOptionsMenu({ current: 3, target: 'user' }), kb.ttlOptionsMenu({ current: 30, target: 'admin' }),
    kb.credMgrMenu({ passwordLength: 12, passwordExcludeAmbiguous: 'on' }),
    kb.gateMenu(true), kb.postStokMenu(), kb.dbManagerMenu(), kb.dbMigrateConfirmMenu(), kb.dbMigrateForceMenu(),
  ];
  const callbacks = [...new Set(menus.flatMap(callbackData))];
  const missing = callbacks.filter((callback) => !isRegistered(callback, registry));
  assert.deepStrictEqual(missing, [], `visible Admin Panel callbacks without handler: ${missing.join(', ')}`);
}

(async () => {
  testSettingsModelAndMenus();
  await testDynamicUserTtl();
  testAdminTtlZeroIsFunctional();
  testVisibleAdminButtonsAreRegistered();
  testAllStaticAdminCallbacksAreRegistered();
  console.log('✅ Admin notification settings, seconds input, menu cleanup, and callback audit PASS');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
