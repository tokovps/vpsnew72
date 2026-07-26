const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { shouldAckImmediately } = require('../src/middlewares/instantCallbackAck');

const botSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'Bot.js'), 'utf8');
assert.ok(!botSource.includes("require('./ui/animatedEngine').globalMiddleware()"),
  'generic animation must not delay callback handlers');
assert.ok(botSource.includes("require('./middlewares/instantCallbackAck').instantCallbackAck()"),
  'instant read-only callback acknowledgement must be wired');

[
  'menu:home', 'menu:orders', 'menu:contact', 'menu:claim', 'menu:settings',
  'tier:vps:low', 'back:region', 'order:65fa1234',
  'claim:user:1', 'claim:pick:65fa1234:1', 'claim:status:65fa1234:1',
  'a:claim:list:1', 'a:claim:d:65fa1234:1',
  'a:home', 'a:dashboard', 'a:section:product',
  'v:home', 'v:list:1', 'v:d:65fa1234',
  'r:home', 'e:home', 'rf:menu', 'ach:menu', 'lb:menu', 'pf:show',
].forEach((callback) => assert.strictEqual(shouldAckImmediately(callback), true, `${callback} must acknowledge instantly`));

[
  'menu:vps', 'menu:rdp', 'confirm:order', 'rdpcheck:refresh',
  'pm:autogopay:65fa1234', 'pay:65fa1234', 'rw:claim:L5',
  'claim:submit:65fa1234:1', 'a:claim:proc:65fa1234:1', 'a:claim:send:65fa1234:1',
  'v:a:reboot:65fa1234', 'r:proc:65fa1234', 'e:prov:healthall',
].forEach((callback) => assert.strictEqual(shouldAckImmediately(callback), false, `${callback} owns a real process response`));

console.log('✅ Navigation callbacks are immediate; real checks/mutations retain dedicated progress.');
