'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function sourceChecks() {
  const bot = read('src/Bot.js');
  const keyboard = read('src/keyboards/admin.js');
  const vps = read('src/handlers/vpsManagementHandler.js');
  const rdp = read('src/handlers/rdpManagementHandler.js');
  const live = read('src/handlers/rdpProvisioningAdminHandler.js');
  const incident = read('src/services/providerIncidentService.js');
  const health = read('src/health/vpsHealth.js');

  assert(keyboard.includes("'☁ VPS Management', 'v:home'"));
  assert(keyboard.includes("'🖥 RDP Management', 'r:home'"));

  assert(vps.includes("const VISIBLE_FILTER = { lifecycle: 'vps'"));
  assert(vps.includes("const DO_SUSPENDED_FILTER = { lifecycle: 'vps'"));
  assert(vps.includes("Order.countDocuments({ category: 'vps'"));
  assert(vps.includes("findOne({ _id: vpsId, lifecycle: 'vps' })"));

  assert(rdp.includes("const VISIBLE_FILTER = { lifecycle: 'rdp'"));
  assert(rdp.includes("const DO_SUSPENDED_FILTER = { lifecycle: 'rdp', status: 'suspended' }"));
  assert(rdp.includes('RDP MANAGEMENT — TERPISAH DARI VPS'));
  assert(rdp.includes('RDP SUSPENDED & GARANSI'));
  assert(rdp.includes('🔌 RDP Port       : 3389'));
  assert(rdp.includes("action: 'rdp_search'"));
  assert(rdp.includes("action: 'rdp_hc_custom'"));

  assert(live.includes('PROVISIONING RDP REALTIME'));
  assert(live.includes('rdpProgressPct'));
  assert(live.includes('rdpFlowStageLabel'));
  assert(live.includes('provisionHeartbeatAt'));
  assert(live.includes('rdpFinishBy'));
  assert(live.includes('Panel admin tidak membuat progress sendiri'));
  assert(live.includes('REFRESH REALTIME'));

  assert(bot.includes("require('./handlers/rdpManagementHandler')"));
  assert(bot.includes("require('./handlers/rdpProvisioningAdminHandler')"));
  assert(bot.includes('/^r:prov:(\\d+)$/'));
  assert(bot.includes('/^r:pd:([a-f0-9]+)$/'));
  assert(bot.includes("bot.action('r:susp:home'"));
  assert(bot.includes('/^r:sw:(processing|completed|reset):'));
  assert(bot.includes('rdpMgmt2.handleSearchText'));

  assert(incident.includes("lifecycle: 'vps'"));
  assert(incident.includes("lifecycle: 'rdp'"));
  assert(incident.includes('RDP dikeluarkan dari daftar aktif'));
  assert(health.includes("v.lifecycle === 'rdp' ? 'RDP' : 'VPS'"));
  assert(health.includes("v.lifecycle === 'rdp' ? 'RDP Management' : 'VPS Management'"));
}

function snapshotChecks() {
  const modulePath = path.join(root, 'src/handlers/rdpProvisioningAdminHandler.js');
  const originalLoad = Module._load;
  Module._load = function patched(request, parent, isMain) {
    if (parent && parent.filename === modulePath) {
      if (request === 'telegraf') return { Markup: { button: { callback() {} }, inlineKeyboard: (rows) => rows } };
      if (request === '../models/Order') return {};
      if (request === '../utils/safeEdit') return { answerCb() {}, safeEditText() {} };
      if (request === '../services/warrantyService') return { formatJakartaDate: () => '-' };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  delete require.cache[require.resolve(modulePath)];
  try {
    const monitor = require(modulePath);
    const now = Date.now();
    const active = monitor.snapshot({
      osVersion: 'Windows 11 Original',
      rdpState: 'WINDOWS_INSTALLING',
      rdpProgressPct: 68.25,
      rdpFlowStage: 5,
      rdpFlowStageLabel: 'Windows image sedang ditulis ke disk',
      rdpFlowStageStatus: 'running',
      rdpAttemptStartedAt: new Date(now - 11 * 60000),
      rdpFinishBy: new Date(now + 7.2 * 60000),
      provisionHeartbeatAt: new Date(now - 4000),
    }, now);
    assert.strictEqual(active.pct, 68.25);
    assert.strictEqual(active.stageNo, 5);
    assert.strictEqual(active.stageLabel, 'Windows image sedang ditulis ke disk');
    assert(active.eta.includes('8 menit'));
    assert.strictEqual(active.heartbeatStatus, '🟢 HIDUP');
    assert(active.elapsed.includes('11 menit'));

    const stale = monitor.snapshot({
      osVersion: 'Windows Server 2012 R2',
      rdpState: 'WINDOWS_BOOTING',
      rdpProgressPct: 91,
      rdpAttemptStartedAt: new Date(now - 40 * 60000),
      rdpFinishBy: new Date(now - 3.1 * 60000),
      provisionHeartbeatAt: new Date(now - 8 * 60000),
    }, now);
    assert(stale.eta.includes('melewati target 3 menit'));
    assert.strictEqual(stale.heartbeatStatus, '🔴 STALE');
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve(modulePath)];
  }
}

sourceChecks();
snapshotChecks();
console.log('✅ Revision 70 separated VPS/RDP admin panels and realtime RDP monitor tests passed');
