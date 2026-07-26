'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const orderHandler = fs.readFileSync(path.join(root, 'src/handlers/orderHandler.js'), 'utf8');
const userHandler = fs.readFileSync(path.join(root, 'src/handlers/userHandler.js'), 'utf8');
const bot = fs.readFileSync(path.join(root, 'src/Bot.js'), 'utf8');
const windows = fs.readFileSync(path.join(root, 'src/provision/rdp/rdpOrchestrator.js'), 'utf8');
const linux = fs.readFileSync(path.join(root, 'src/provision/rdp/linuxRdpOrchestrator.js'), 'utf8');
const { generateAdminPassword } = require(path.join(root, 'src/utils/passwordGen.js'));
const { validateWindowsPassword } = require(path.join(root, 'src/provision/rdp/rdpConfig.js'));

assert.ok(orderHandler.includes("sel.step = 'confirm'"), 'RDP version does not go directly to confirmation');
assert.ok(orderHandler.includes('generateAdminPassword(requestedLength, excludeAmbiguous)'), 'RDP password is not generated from Admin Panel settings');
assert.ok(orderHandler.includes('generatedPassword = autoRdpPassword'), 'automatic RDP password is not persisted');
assert.ok(orderHandler.includes('genPass = autoRdpPassword'), 'reward RDP password is not persisted');
assert.ok(orderHandler.includes('parseInt(s.passwordLength'), 'Admin Panel passwordLength is not used');
assert.ok(orderHandler.includes('s.passwordExcludeAmbiguous'), 'Admin Panel ambiguous toggle is not used');
assert.ok(!orderHandler.includes('RDP_PASSWORD_LENGTH'), 'Environment variable still overrides Admin Panel password setting');
assert.ok(!orderHandler.includes('rdpPasswordInput'), 'manual password input flow still exists');
assert.ok(!orderHandler.includes('rdpPasswordDraft'), 'manual password confirmation state still exists');
assert.ok(!bot.includes('rdp:password:change'), 'manual password callback still registered');
assert.ok(!bot.includes('handleRdpPasswordText'), 'manual password text intercept still registered');
assert.ok(!userHandler.includes('BUAT PASSWORD RDP ANDA'), 'manual password screen still exported');
assert.ok(userHandler.includes('Password otomatis aman'), 'confirmation does not explain automatic password');
assert.ok(windows.includes("String(order.generatedPassword || '')"), 'Windows does not reuse persisted password');
assert.ok(linux.includes("String(order.generatedPassword || '')"), 'Linux does not reuse persisted password');

const samples = new Set();
for (let i = 0; i < 500; i++) {
  const password = generateAdminPassword(16, true);
  assert.strictEqual(password.length, 16, 'generated password length mismatch');
  assert.ok(validateWindowsPassword(password, 'administrator').ok, `invalid generated password: ${password}`);
  assert.ok(!/[\s'"`\$%^&*]/.test(password), `copy/shell-hostile character generated: ${password}`);
  samples.add(password);
}
assert.ok(samples.size > 490, 'password generator shows excessive collisions');

// Admin values below the RDP safety floor are raised to 12; supported values
// 12/16/24 are otherwise honored exactly.
assert.strictEqual(generateAdminPassword(8, true).length, 12);
assert.strictEqual(generateAdminPassword(12, true).length, 12);
assert.strictEqual(generateAdminPassword(24, false).length, 24);

console.log('✅ Automatic RDP password: safe generation, single persistence, no manual wizard, no regeneration PASS');
