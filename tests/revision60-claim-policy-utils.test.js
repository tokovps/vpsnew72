const assert = require('assert');
const {
  parseReplaceLimit,
  parseReplacementCredentials,
} = require('../src/utils/warrantyClaimPolicy');

assert.strictEqual(parseReplaceLimit('1x Replace selama masa garansi'), 1);
assert.strictEqual(parseReplaceLimit('2 X REPLACE'), 2);
assert.strictEqual(parseReplaceLimit('Garansi 30 hari, 2x Replace'), 2);
assert.strictEqual(parseReplaceLimit('Replace maksimal 3 kali'), 3);
assert.strictEqual(parseReplaceLimit(3), 3);
assert.strictEqual(parseReplaceLimit('Unlimited Replace selama masa garansi'), -1);
assert.strictEqual(parseReplaceLimit('Tanpa batas replace'), -1);
assert.strictEqual(parseReplaceLimit('tidak ada'), 0);

assert.deepStrictEqual(
  parseReplacementCredentials('1.2.3.4\nAdministrator\nPass#123\n3389'),
  { ip: '1.2.3.4', username: 'Administrator', password: 'Pass#123', port: 3389 },
);
assert.deepStrictEqual(
  parseReplacementCredentials('IP: 10.0.0.1\nUser: root\nPass: secret\nPort: 22'),
  { ip: '10.0.0.1', username: 'root', password: 'secret', port: 22 },
);
assert.throws(() => parseReplacementCredentials('1.2.3.4\nroot\nsecret'), /tepat 4 baris/);
assert.throws(() => parseReplacementCredentials('1.2.3.4\nroot\nsecret\n70000'), /1–65535/);

console.log('✅ Revision 60 claim policy utility tests PASS');
