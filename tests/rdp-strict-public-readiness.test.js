'use strict';

const assert = require('assert');
const {
  REQUESTED_PROTOCOLS,
  buildNegotiationRequest,
  parseNegotiationResponse,
  evaluateHandshakeReadiness,
} = require('../src/provision/rdp/rdpValidator');
const { sourceIpMatches, sanitizeEvidence, evidenceIsReady } = require('../src/provision/rdp/rdpReadyProof');
const { buildPowerShell, buildWindowsFinalizeBat } = require('../src/provision/rdp/windowsFinalizeScript');

function response(type, value) {
  const buf = Buffer.from([
    0x03, 0x00, 0x00, 0x13,
    0x0e, 0xd0, 0x00, 0x00, 0x00, 0x00, 0x00,
    type, 0x00, 0x08, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
  buf.writeUInt32LE(value, 15);
  return buf;
}

const request = buildNegotiationRequest();
assert.strictEqual(request.length, 19);
assert.strictEqual(request.readUInt32LE(15), REQUESTED_PROTOCOLS);
assert.strictEqual(REQUESTED_PROTOCOLS, 0x0b, 'probe must request TLS + NLA + extended NLA');
console.log('✅ Strict probe requests modern TLS/NLA protocols');

const tlsOk = parseNegotiationResponse(response(0x02, 0x01));
assert.strictEqual(tlsOk.ok, true);
assert.strictEqual(tlsOk.protocolName, 'TLS');

const nlaOk = parseNegotiationResponse(response(0x02, 0x02));
assert.strictEqual(nlaOk.ok, true);
assert.strictEqual(nlaOk.protocolName, 'NLA_CREDSSP');
console.log('✅ Valid RDP_NEG_RSP responses are parsed by selected protocol');

const failure = parseNegotiationResponse(response(0x03, 0x05));
assert.strictEqual(failure.ok, false);
assert.strictEqual(failure.reason, 'rdp-negotiation-failure');
assert.strictEqual(failure.failureName, 'HYBRID_REQUIRED_BY_SERVER');
console.log('✅ X.224 CC containing RDP_NEG_FAILURE is rejected (old false-positive fixed)');

const malformed = Buffer.from([0x03, 0x00, 0x00, 0x0b, 0x06, 0xe0, 0, 0, 0, 0, 0]);
assert.strictEqual(parseNegotiationResponse(malformed).ok, false);
console.log('✅ Malformed/non-CC peer response is rejected');

const resetByRenderTls = evaluateHandshakeReadiness({
  ok: false,
  negotiationReady: true,
  tlsReady: false,
  selectedProtocol: 0x02,
  protocolName: 'NLA_CREDSSP',
  reason: 'tls-error:ECONNRESET',
}, true);
assert.strictEqual(resetByRenderTls.negotiationReady, true);
assert.strictEqual(resetByRenderTls.tlsFallbackUsed, true);
assert.strictEqual(resetByRenderTls.transportReady, true);
const noLocalTlsProof = evaluateHandshakeReadiness({
  ok: false,
  negotiationReady: true,
  tlsReady: false,
  selectedProtocol: 0x02,
}, false);
assert.strictEqual(noLocalTlsProof.transportReady, false);
console.log('✅ ECONNRESET fallback is allowed only after Windows-local TLS proof');

assert.strictEqual(sourceIpMatches('::ffff:165.22.99.231', '165.22.99.231'), true);
assert.strictEqual(sourceIpMatches('165.22.99.230', '165.22.99.231'), false);
const strictEvidence = sanitizeEvidence({
  status: 'ok',
  accountEnabled: true,
  credentialVerified: true,
  termServiceRunning: true,
  rdpListening: true,
  firewallReady: true,
  terminalPolicyReady: true,
  networkReady: true,
  rdpHostCapable: true,
  rdpTlsLocalReady: true,
  rdpPort: 3389,
  editionId: 'ServerStandard',
  productName: 'Windows Server 2022 Standard',
  sourceIp: '165.22.99.231',
  expectedIp: '165.22.99.231',
  sourceIpMatches: true,
});
assert.strictEqual(evidenceIsReady(strictEvidence, 3389, '165.22.99.231'), true);
assert.strictEqual(evidenceIsReady({ ...strictEvidence, sourceIpMatches: false }, 3389, '165.22.99.231'), false);
console.log('✅ Local callback is bound to the provisioned VPS public IP');

const ps1 = buildPowerShell({
  password: 'Aa1!Bb2@Cc3#Dd4$',
  rdpPort: 3389,
  callbackUrl: 'https://example.test/reinstall-mirror/session/' + 'a'.repeat(64) + '/ready',
  maxMinutes: 12,
});
for (const marker of [
  'Test-RdpHostCapable',
  'RDP Bot Managed TCP',
  'RDP Bot Managed UDP',
  'terminalPolicyReady = $true',
  'networkReady = $true',
  'persistent RDP guard remains installed',
  'RdpTlsVerifier',
  'Test-RdpTlsLocal',
  'Repair-RdpCertificate',
  'SSLCertificateSHA1Hash',
  'rdpTlsLocalReady = $true',
]) assert.ok(ps1.includes(marker), `missing persistent repair marker: ${marker}`);
assert.ok(!ps1.includes('schtasks.exe /Delete'), 'finalizer must not uninstall its repair task after first proof');
assert.ok(!ps1.includes('Get-ItemPropertyValue'), 'Server 2012 R2 / PowerShell 4 must not receive PowerShell 5-only registry commands');
assert.ok(ps1.includes('function Get-RegDword'), 'legacy-compatible registry reader must be embedded');

const bat = buildWindowsFinalizeBat();
assert.ok(bat.includes('RdpBotRdpGuard'));
assert.ok(bat.includes('/SC ONSTART'));
assert.ok(bat.includes('/SC MINUTE /MO 2'));
console.log('✅ Windows keeps an ONSTART + repeating self-repair guard after delivery');

console.log('\nSTRICT PUBLIC RDP READINESS TESTS PASSED');
