const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const keyboard = read('src/keyboards/user.js');
const userHandler = read('src/handlers/userHandler.js');
const orderHandler = read('src/handlers/orderHandler.js');
const bot = read('src/Bot.js');
const rdpOrchestrator = read('src/provision/rdp/rdpOrchestrator.js');

assert.ok(!keyboard.includes('rdpos:linux'), 'Linux RDP button must be removed');
assert.ok(!keyboard.includes('rdpOsTypeKeyboard'), 'RDP OS-type user menu must be removed');
assert.ok(!userHandler.includes('renderRdpOsType'), 'user OS-type screen must be removed');
assert.ok(!userHandler.includes('rdpLinuxVersions'), 'user handler must not load Linux RDP catalog');
assert.ok(!orderHandler.includes('handleRdpOsTypeSelect'), 'user order flow must not accept Linux OS type');
assert.ok(!orderHandler.includes('rdpLinuxVersions'), 'order flow must use Windows versions only');
assert.ok(!bot.includes("rdpos:(windows|linux)"), 'Linux callback route must be removed');
assert.match(orderHandler, /sel\.osType = 'windows'/);
assert.match(orderHandler, /return userHandler\.renderRdpVersion\(ctx, sel\)/);
assert.match(userHandler, /PILIH WINDOWS VERSION/);

// Historical paid orders remain recoverable; removing the menu must not make
// old records crash during recovery/provisioning.
assert.ok(rdpOrchestrator.includes('linuxRdpOrchestrator'), 'historical Linux order compatibility must remain');

console.log('user-rdp-linux-removed.test.js: PASS');
