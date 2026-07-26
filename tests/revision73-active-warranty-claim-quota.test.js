'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function sourceChecks() {
  const vps = read('src/handlers/vpsManagementHandler.js');
  const rdp = read('src/handlers/rdpManagementHandler.js');
  const claim = read('src/services/warrantyClaimService.js');
  const claimHandler = read('src/handlers/warrantyClaimHandler.js');
  const claimModel = read('src/models/WarrantyClaim.js');

  assert.ok(claimModel.includes('replacementMessage'), 'free-form replacement message must be persisted');
  assert.ok(claimHandler.includes('Ketik pesan bebas yang akan dikirim ke user'), 'admin must be allowed to send free-form warranty text');
  assert.ok(claim.includes('prepareClaimDelivery'), 'claim message must be prepared before delivery');
  assert.ok(claim.includes('finalizeDeliveredClaim'), 'quota must be finalized after successful delivery');
  const policy = read('src/utils/warrantyClaimPolicy.js');

  for (const handler of [vps, rdp]) {
    assert(handler.includes('const active = entries.filter(hasActiveWarrantyEntitlement).length'));
    assert(handler.includes('replaceEntitlement.remaining > 0'));
    assert(handler.includes('replaceRemainingLabel(entry.replaceEntitlement)'));
    assert(handler.includes("'🛡 Buka Menu Claim Admin', 'a:claim:list:1'"));
    assert(handler.includes('mode = \'active\';'));
    assert(!handler.includes('Mulai Proses Garansi'));
    assert(!handler.includes('Tandai Garansi Selesai'));
  }

  assert(policy.includes('const UNLIMITED_REPLACE = -1'));
  assert(policy.includes('if (isUnlimitedReplace(text)) return UNLIMITED_REPLACE'));
  assert(claim.includes('const hasQuota = replaceUnlimited || replaceLimit > replaceUsed'));
  assert(claim.includes('remaining: replaceUnlimited ? null'));
  assert(claim.includes('if (!unlimited) consumeFilter.$expr'));
  assert(claimHandler.includes('Unlimited (${eligibility.replaceUsed}x sudah diproses)'));
}

function entitlementChecks() {
  const modulePath = path.join(root, 'src/services/warrantyClaimService.js');
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (parent && parent.filename === modulePath) {
      if (request === '../models/Order') return {};
      if (request === '../models/WarrantyClaim') return {};
      if (request === './settingService') return { replaceOf: () => '' };
      if (request === './warrantyService') return {
        resolveWarranty: (_settings, _order, _vps, now) => ({
          active: true,
          endsAt: new Date(new Date(now).getTime() + 86400000),
        }),
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  delete require.cache[modulePath];
  try {
    const service = require(modulePath);
    const freeText = service.normalizeReplacementPayload('Halo kak, data garansi sudah selesai.\nSilakan cek kembali.');
    assert.strictEqual(freeText.message, 'Halo kak, data garansi sudah selesai.\nSilakan cek kembali.');
    assert.strictEqual(freeText.credentials, null);
    const structured = service.normalizeReplacementPayload({
      message: '1.2.3.4\nAdministrator\nPassword123\n3389',
      credentials: { ip: '1.2.3.4', username: 'Administrator', password: 'Password123', port: 3389 },
    });
    assert.strictEqual(structured.credentials.port, 3389);

    const base = { status: 'success', category: 'vps', tier: 'medium', replace: '' };

    const onceDone = service.evaluateOrder({ ...base, replaceLimit: 1, replaceUsed: 1 }, {}, null);
    assert.strictEqual(onceDone.eligible, false);
    assert.strictEqual(onceDone.remaining, 0);

    const twiceOnceUsed = service.evaluateOrder({ ...base, replaceLimit: 2, replaceUsed: 1 }, {}, null);
    assert.strictEqual(twiceOnceUsed.eligible, true);
    assert.strictEqual(twiceOnceUsed.remaining, 1);

    const unlimited = service.evaluateOrder({ ...base, replaceLimit: -1, replaceUsed: 99 }, {}, null);
    assert.strictEqual(unlimited.eligible, true);
    assert.strictEqual(unlimited.replaceUnlimited, true);
    assert.strictEqual(unlimited.remaining, null);
  } finally {
    Module._load = originalLoad;
    delete require.cache[modulePath];
  }
}

sourceChecks();
entitlementChecks();
console.log('✅ Revision 73 active suspended warranty / Claim Admin quota tests passed');
