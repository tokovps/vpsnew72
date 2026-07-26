// ROUND-11 — Windows RDP readiness detection.
//
// Verifies the new "Stable N/N" gate in validateWindowsReady():
//   • READY only after N consecutive polls all pass (port22 closed +
//     port3389 open + RDP handshake OK).
//   • Any failing check RESETS the stable counter to 0.
//   • Timeout returns { ok: false, reason: 'timeout' } — orchestrator
//     must NOT treat this as success.
//
// We stub net.Socket so no real TCP happens.
const assert = require('assert');
const net = require('net');
const path = require('path');
const { EventEmitter } = require('events');

// ── stub net.Socket ─────────────────────────────────────────────────────
// A "script" is an array of poll outcomes:
//   { port22: bool, port3389: bool, handshake: bool }
// For each poll we consume THREE socket creations in order:
//   1st connect -> port 3389 probe
//   2nd connect -> port 22 probe
//   3rd connect -> RDP handshake (only when port3389 open)
let script = [];
let pollIdx = 0;
let stepInPoll = 0;
const origSocket = net.Socket;

class FakeSocket extends EventEmitter {
  setTimeout() {}
  destroy() {}
  write() {}
  connect() {
    const poll = script[pollIdx];
    if (!poll) {
      setImmediate(() => this.emit('error', new Error('no more script')));
      return;
    }
    const step = stepInPoll++;
    // Advance to next poll after 2 steps (probes only) if handshake skipped
    // — otherwise after 3 steps.
    const openPortForStep = step === 0 ? poll.port3389 : step === 1 ? poll.port22 : null;
    if (step === 2) {
      // handshake
      setImmediate(() => {
        if (poll.handshake) {
          // proper reply: TPKT 0x03 0x00 ... byte5 0xD0
          this.emit('data', Buffer.from([0x03, 0x00, 0x00, 0x0b, 0x06, 0xd0, 0x00, 0x00, 0x00, 0x00, 0x00]));
        } else {
          this.emit('error', new Error('handshake refused'));
        }
      });
    } else {
      setImmediate(() => {
        if (openPortForStep) this.emit('connect');
        else this.emit('error', new Error('closed'));
      });
    }
    // Detect end of this poll
    const expectedSteps = poll.port3389 ? 3 : 2;
    if (stepInPoll >= expectedSteps) {
      pollIdx++;
      stepInPoll = 0;
    }
  }
}
net.Socket = FakeSocket;

// Now require the validator AFTER stubbing net.
const { validateWindowsReady } = require(path.join(__dirname, '..', 'src', 'provision', 'rdp', 'rdpValidator.js'));

function resetScript(scr) { script = scr; pollIdx = 0; stepInPoll = 0; }

async function testNeedsStable3() {
  // 3 polls in a row all-OK → READY. But we need "port22 closed" so port22 must be FALSE.
  resetScript([
    { port22: false, port3389: true, handshake: true }, // 1/3
    { port22: false, port3389: true, handshake: true }, // 2/3
    { port22: false, port3389: true, handshake: true }, // 3/3 → READY
  ]);
  const seen = [];
  const r = await validateWindowsReady('1.2.3.4', {
    attempts: 10, intervalMs: 1, stableRequired: 3, minimumHealthyDurationMs: 0,
    onCheck: (s) => seen.push(s.stableCount),
  });
  assert.strictEqual(r.ok, true, 'must be READY');
  assert.deepStrictEqual(seen, [1, 2, 3], 'stableCount must climb 1→2→3');
  console.log('✅ Stable 3/3 gate accepts READY only after 3 consecutive OK polls');
}

async function testResetOnFailure() {
  // First two polls OK, third fails (port 3389 closed), then three OK.
  // Expected stableCount sequence: 1, 2, 0, 1, 2, 3 → READY on the 6th poll.
  resetScript([
    { port22: false, port3389: true,  handshake: true  }, // 1
    { port22: false, port3389: true,  handshake: true  }, // 2
    { port22: false, port3389: false, handshake: false }, // reset → 0
    { port22: false, port3389: true,  handshake: true  }, // 1
    { port22: false, port3389: true,  handshake: true  }, // 2
    { port22: false, port3389: true,  handshake: true  }, // 3 → READY
  ]);
  const seen = [];
  const r = await validateWindowsReady('1.2.3.4', {
    attempts: 10, intervalMs: 1, stableRequired: 3, minimumHealthyDurationMs: 0,
    onCheck: (s) => seen.push(s.stableCount),
  });
  assert.strictEqual(r.ok, true, 'must eventually be READY');
  assert.deepStrictEqual(seen, [1, 2, 0, 1, 2, 3],
    'a failing poll MUST reset stableCount to 0');
  console.log('✅ Any failed check resets stable counter (no false-ready)');
}

async function testTimeoutReturnsNotOk() {
  // Port 3389 never opens — must return { ok: false, reason: 'timeout' }.
  const scr = [];
  for (let i = 0; i < 5; i++) scr.push({ port22: true, port3389: false, handshake: false });
  resetScript(scr);
  const r = await validateWindowsReady('1.2.3.4', {
    attempts: 5, intervalMs: 1, stableRequired: 3, minimumHealthyDurationMs: 0,
  });
  assert.strictEqual(r.ok, false, 'must NOT be OK when 3389 never opens');
  assert.strictEqual(r.reason, 'timeout', 'reason must be "timeout"');
  assert.strictEqual(r.state.stableCount, 0, 'stableCount must be 0 at timeout');
  console.log('✅ Timeout returns ok:false with reason=timeout (bot MUST NOT send success)');
}

async function testHandshakeRequired() {
  // Port22 closed & port3389 open BUT handshake keeps failing → never READY.
  const scr = [];
  for (let i = 0; i < 5; i++) scr.push({ port22: false, port3389: true, handshake: false });
  resetScript(scr);
  const r = await validateWindowsReady('1.2.3.4', {
    attempts: 5, intervalMs: 1, stableRequired: 3, minimumHealthyDurationMs: 0,
  });
  assert.strictEqual(r.ok, false, 'must NOT be OK if handshake never succeeds');
  assert.match(r.state.lastFailReason, /rdp-negotiation-failed/,
    'lastFailReason must call out handshake failure');
  console.log('✅ RDP handshake is required (port open alone is NOT sufficient)');
}

async function testSshPortIsDiagnosticOnly() {
  // A Windows image can intentionally run OpenSSH. Its port 22 state must not
  // block READY when TCP 3389 and the RDP protocol are both stable.
  resetScript([
    { port22: true, port3389: true, handshake: true },
    { port22: true, port3389: true, handshake: true },
    { port22: true, port3389: true, handshake: true },
  ]);
  const r = await validateWindowsReady('1.2.3.4', {
    attempts: 5, intervalMs: 1, stableRequired: 3, minimumHealthyDurationMs: 0,
  });
  assert.strictEqual(r.ok, true, 'stable RDP must be READY even if port 22 remains open');
  assert.strictEqual(r.state.linuxDown, false, 'port 22 remains diagnostic context only');
  console.log('Port 22 is diagnostic only; it cannot block a stable RDP READY result');
}

async function testRound13ReadinessLogs() {
  resetScript([
    { port22: true, port3389: false, handshake: false }, // closed -> retry
    { port22: true, port3389: true,  handshake: true  }, // stable 1/3
    { port22: true, port3389: true,  handshake: true  }, // stable 2/3
    { port22: true, port3389: true,  handshake: true  }, // stable 3/3 -> READY
  ]);
  const messages = [];
  const debug = {
    info: (_tag, message) => messages.push(message),
    debug: () => {}, warn: () => {}, error: () => {},
  };
  const r = await validateWindowsReady('1.2.3.4', {
    attempts: 6, intervalMs: 1, stableRequired: 3, minimumHealthyDurationMs: 0, debug,
  });
  assert.strictEqual(r.ok, true);
  for (const expected of [
    'Waiting Windows Boot', '3389 Closed', 'Retry', '3389 Open',
    '3389 Stable (1/3)', '3389 Stable (2/3)', '3389 Stable (3/3)', 'Windows READY',
  ]) {
    assert.ok(messages.includes(expected), `missing readiness log: ${expected}`);
  }
  console.log('ROUND-13 emits the required Windows boot / 3389 stability logs');
}

(async () => {
  try {
    await testNeedsStable3();
    await testResetOnFailure();
    await testTimeoutReturnsNotOk();
    await testHandshakeRequired();
    await testSshPortIsDiagnosticOnly();
    await testRound13ReadinessLogs();
    net.Socket = origSocket;
    console.log('\n🎉 ROUND-11 readiness detection tests PASSED');
    process.exit(0);
  } catch (e) {
    net.Socket = origSocket;
    console.error('❌ TEST FAILED:', e && e.stack || e);
    process.exit(1);
  }
})();
