// ═══════════════════════════════════════════════════════════════════════════
// Post-install Windows RDP readiness detector.
//
// A paid order is READY only after the public endpoint repeatedly proves:
//   1. TCP port is reachable.
//   2. The peer returns a valid X.224 Connection Confirm.
//   3. The RDP negotiation block is not an RDP_NEG_FAILURE response.
//   4. TLS is attempted externally; a compatibility fallback is allowed only
//      after Windows has independently proved local RDP TLS through callback.
//   5. The healthy state remains consecutive for both a minimum count and
//      a minimum wall-clock window. A single failed poll resets the gate.
//
// This deliberately rejects the old false-positive condition where any packet
// beginning with TPKT + X.224 CC was accepted, including negotiation failures
// and short-lived WinPE/OOBE listeners.
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const net = require('net');
const tls = require('tls');
const crypto = require('crypto');
const cfg = require('./rdpConfig');
const { createNullLogger } = require('./rdpDebugLogger');

const PROTOCOL_SSL = 0x00000001;
const PROTOCOL_HYBRID = 0x00000002;
const PROTOCOL_HYBRID_EX = 0x00000008;
const REQUESTED_PROTOCOLS = PROTOCOL_SSL | PROTOCOL_HYBRID | PROTOCOL_HYBRID_EX;

const NEG_FAILURE_CODES = Object.freeze({
  0x00000001: 'SSL_REQUIRED_BY_SERVER',
  0x00000002: 'SSL_NOT_ALLOWED_BY_SERVER',
  0x00000003: 'SSL_CERT_NOT_ON_SERVER',
  0x00000004: 'INCONSISTENT_FLAGS',
  0x00000005: 'HYBRID_REQUIRED_BY_SERVER',
  0x00000006: 'SSL_WITH_USER_AUTH_REQUIRED_BY_SERVER',
});

function tcpProbe(host, port, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch (_) {}
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    try { socket.connect(port, host); } catch (_) { finish(false); }
  });
}

function buildNegotiationRequest() {
  const pdu = Buffer.from([
    0x03, 0x00, 0x00, 0x13, // TPKT header: version 3, length 19
    0x0e, 0xe0, 0x00, 0x00, 0x00, 0x00, 0x00, // X.224 Connection Request
    0x01, 0x00, 0x08, 0x00, // RDP_NEG_REQ, flags=0, length=8
    0x00, 0x00, 0x00, 0x00, // requestedProtocols (LE)
  ]);
  pdu.writeUInt32LE(REQUESTED_PROTOCOLS, 15);
  return pdu;
}

function parseNegotiationResponse(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 11) {
    return { ok: false, reason: 'response-too-short' };
  }
  if (buf[0] !== 0x03 || buf[1] !== 0x00) {
    return { ok: false, reason: 'invalid-tpkt-header' };
  }
  const declaredLength = buf.readUInt16BE(2);
  if (declaredLength < 11 || buf.length < declaredLength) {
    return { ok: false, reason: 'incomplete-tpkt-response', declaredLength };
  }
  if (buf[5] !== 0xd0) {
    return { ok: false, reason: 'x224-connection-confirm-missing' };
  }

  // Legacy servers may return only the X.224 CC without an RDP negotiation
  // block. That is a valid Standard RDP Security response, not a failure.
  if (declaredLength < 19) {
    return { ok: true, selectedProtocol: 0, protocolName: 'RDP_STANDARD', legacy: true };
  }

  const negotiationType = buf[11];
  const negotiationLength = buf.readUInt16LE(13);
  if (negotiationLength !== 8) {
    return { ok: false, reason: 'invalid-negotiation-length', negotiationLength };
  }
  const value = buf.readUInt32LE(15);

  if (negotiationType === 0x03) {
    return {
      ok: false,
      reason: 'rdp-negotiation-failure',
      failureCode: value,
      failureName: NEG_FAILURE_CODES[value] || `UNKNOWN_${value}`,
    };
  }
  if (negotiationType !== 0x02) {
    return { ok: false, reason: 'unexpected-negotiation-type', negotiationType };
  }

  const allowed = new Set([0, PROTOCOL_SSL, PROTOCOL_HYBRID, PROTOCOL_HYBRID_EX]);
  if (!allowed.has(value)) {
    return { ok: false, reason: 'unsupported-selected-protocol', selectedProtocol: value };
  }

  const protocolName = value === 0 ? 'RDP_STANDARD'
    : value === PROTOCOL_SSL ? 'TLS'
      : value === PROTOCOL_HYBRID ? 'NLA_CREDSSP'
        : 'NLA_CREDSSP_EXTENDED';
  return { ok: true, selectedProtocol: value, protocolName, legacy: false };
}

function waitForTls(socket, host, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let secureSocket;
    const finish = (ok, reason = '') => {
      if (settled) return;
      settled = true;
      try { if (secureSocket) secureSocket.destroy(); } catch (_) {}
      resolve({ ok, reason });
    };
    try {
      // Windows Server 2012 R2 and several lightweight Windows images can
      // expose an RDP listener backed by older Schannel cipher policy. Modern
      // OpenSSL defaults (used by Node.js on Render) may otherwise reset the
      // probe even though mstsc/FreeRDP can connect. This compatibility profile
      // affects only the bot's probe; it does not weaken the Windows listener.
      const legacyConnect = crypto.constants && crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT || 0;
      secureSocket = tls.connect({
        socket,
        rejectUnauthorized: false,
        servername: net.isIP(host) ? undefined : host,
        minVersion: 'TLSv1',
        maxVersion: 'TLSv1.2',
        ciphers: 'DEFAULT:@SECLEVEL=0',
        secureOptions: legacyConnect,
      });
      secureSocket.setTimeout(timeoutMs);
      secureSocket.once('secureConnect', () => finish(true));
      secureSocket.once('timeout', () => finish(false, 'tls-timeout'));
      secureSocket.once('error', (err) => finish(false, `tls-error:${err && err.code || err && err.message || 'unknown'}`));
    } catch (err) {
      finish(false, `tls-setup-error:${err.message}`);
    }
  });
}

/**
 * Perform an RDP X.224 + negotiation probe. A boolean wrapper is exported for
 * compatibility, while the detailed form records why a peer was rejected.
 */
function rdpHandshakeDetailed(host, port = 3389, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    let received = Buffer.alloc(0);
    const finish = (result, { keepSocket = false } = {}) => {
      if (done) return;
      done = true;
      socket.removeAllListeners('data');
      socket.removeAllListeners('error');
      socket.removeAllListeners('timeout');
      if (!keepSocket) {
        try { socket.destroy(); } catch (_) {}
      }
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.once('error', (err) => finish({ ok: false, reason: `socket-error:${err && err.code || err && err.message || 'unknown'}` }));
    socket.once('timeout', () => finish({ ok: false, reason: 'socket-timeout' }));
    socket.once('connect', () => {
      try { socket.write(buildNegotiationRequest()); }
      catch (err) { finish({ ok: false, reason: `write-error:${err.message}` }); }
    });
    socket.on('data', async (chunk) => {
      received = Buffer.concat([received, chunk]);
      if (received.length < 4) return;
      const declaredLength = received.readUInt16BE(2);
      if (declaredLength > 65535 || declaredLength < 11 || received.length < declaredLength) return;

      const parsed = parseNegotiationResponse(received.subarray(0, declaredLength));
      if (!parsed.ok) return finish(parsed);
      if (parsed.selectedProtocol === 0) return finish({ ...parsed, negotiationReady: true, tlsReady: true });

      // Preserve the connected socket while it is upgraded to TLS. A server
      // that only emits X.224 but cannot complete TLS/NLA is not login-ready.
      socket.removeAllListeners('data');
      socket.removeAllListeners('error');
      socket.removeAllListeners('timeout');
      const tlsResult = await waitForTls(socket, host, timeoutMs);
      if (!tlsResult.ok) {
        return finish({
          ...parsed,
          ok: false,
          negotiationReady: true,
          tlsReady: false,
          reason: tlsResult.reason,
        }, { keepSocket: true });
      }
      return finish({
        ...parsed,
        ok: true,
        negotiationReady: true,
        tlsReady: true,
      }, { keepSocket: true });
    });

    try { socket.connect(port, host); }
    catch (err) { finish({ ok: false, reason: `connect-throw:${err.message}` }); }
  });
}

async function rdpHandshake(host, port = 3389, timeoutMs = 8000) {
  const result = await rdpHandshakeDetailed(host, port, timeoutMs);
  return result.ok === true;
}

/**
 * Interpret a probe result without conflating a valid RDP negotiation response
 * with Node/OpenSSL's ability to finish the optional TLS compatibility probe.
 *
 * A TLS fallback is accepted only when the caller explicitly enables it. The
 * orchestrator does that only after Windows itself has already proved, through
 * the signed callback, that loopback RDP TLS succeeds and the exact local
 * Administrator credential is valid. This prevents both false positives and
 * the false-negative ECONNRESET loop seen on Render against older Schannel.
 */
function evaluateHandshakeReadiness(handshake = {}, allowTlsFallback = false) {
  const selectedProtocol = Number.isInteger(handshake.selectedProtocol)
    ? handshake.selectedProtocol : null;
  const negotiationReady = handshake.negotiationReady === true || handshake.ok === true;
  const tlsReady = handshake.tlsReady === true || selectedProtocol === 0;
  const tlsFallbackUsed = Boolean(
    allowTlsFallback && negotiationReady && !tlsReady && selectedProtocol !== null,
  );
  return {
    negotiationReady,
    tlsReady,
    tlsFallbackUsed,
    transportReady: tlsReady || tlsFallbackUsed,
    selectedProtocol,
    protocolName: String(handshake.protocolName || ''),
  };
}

/**
 * READY is returned only after consecutive healthy probes have also remained
 * healthy for `minimumHealthyDurationMs`. Count and time are both required.
 */
async function validateWindowsReady(host, {
  onCheck = () => {},
  attempts = cfg.RDP_VALIDATE_ATTEMPTS,
  intervalMs = cfg.RDP_VALIDATE_INTERVAL_MS,
  stableRequired = cfg.RDP_READY_STABLE_REQUIRED,
  minimumHealthyDurationMs = cfg.RDP_READY_MIN_HEALTHY_MS,
  rdpPort = cfg.RDP_PORT,
  handshakeFn = rdpHandshakeDetailed,
  allowTlsFallback = false,
  debug = createNullLogger('validate'),
} = {}) {
  const state = {
    linuxDown: false,
    portOpen: false,
    rdpService: false,
    negotiationReady: false,
    tlsReady: false,
    tlsFallbackUsed: false,
    transportReady: false,
    booted: false,
    stableCount: 0,
    stableRequired,
    healthySince: null,
    healthyDurationMs: 0,
    minimumHealthyDurationMs,
    selectedProtocol: null,
    protocolName: '',
    lastFailReason: '',
  };

  debug.info('RDP_VALIDATE', 'Readiness detection started', {
    host, rdpPort, attempts, intervalMs, stableRequired, minimumHealthyDurationMs,
  });
  debug.info('RDP_READY', 'Waiting Windows Boot', { host, rdpPort, attempts, stableRequired });

  for (let i = 1; i <= attempts; i++) {
    const p3389 = await tcpProbe(host, rdpPort, 4000);
    const p22 = await tcpProbe(host, 22, 3000);

    state.booted = state.booted || p3389;
    state.linuxDown = !p22;
    state.portOpen = p3389;
    state.rdpService = false;
    state.negotiationReady = false;
    state.tlsReady = false;
    state.tlsFallbackUsed = false;
    state.transportReady = false;

    debug.debug('PING', `probe attempt=${i}`, { host, port22: p22, port3389: p3389 });
    debug.debug('PORT_22', `open=${p22}`, { host, attempt: i });
    debug.debug('PORT_3389', `open=${p3389}`, { host, attempt: i });
    debug.info('RDP_READY', p3389 ? '3389 Open' : '3389 Closed', { host, attempt: i });

    let handshake = { ok: false, reason: 'port3389-closed' };
    if (p3389) {
      try {
        handshake = await handshakeFn(host, rdpPort, 9000);
        if (typeof handshake === 'boolean') handshake = { ok: handshake, reason: handshake ? '' : 'handshake-false' };
      } catch (err) {
        handshake = { ok: false, reason: `handshake-exception:${err.message}` };
      }
      const evaluated = evaluateHandshakeReadiness(handshake, allowTlsFallback);
      state.rdpService = evaluated.negotiationReady;
      state.negotiationReady = evaluated.negotiationReady;
      state.tlsReady = evaluated.tlsReady;
      state.tlsFallbackUsed = evaluated.tlsFallbackUsed;
      state.transportReady = evaluated.transportReady;
      state.selectedProtocol = evaluated.selectedProtocol;
      state.protocolName = evaluated.protocolName;
      debug.info('RDP_VALIDATE', `handshake attempt=${i} negotiation=${state.negotiationReady} tls=${state.tlsReady}`, {
        host,
        protocolName: state.protocolName,
        selectedProtocol: state.selectedProtocol,
        tlsReady: state.tlsReady,
        tlsFallbackUsed: state.tlsFallbackUsed,
        transportReady: state.transportReady,
        reason: handshake.reason || '',
        failureName: handshake.failureName || '',
      });
    }

    const allOk = state.portOpen && state.negotiationReady && state.transportReady;
    if (allOk) {
      if (!state.healthySince) state.healthySince = Date.now();
      state.stableCount++;
      state.healthyDurationMs = Math.max(0, Date.now() - state.healthySince);
      state.lastFailReason = '';
      debug.info('RDP_READY', `3389 Stable (${state.stableCount}/${stableRequired})`, {
        host, attempt: i, healthyDurationMs: state.healthyDurationMs,
      });
    } else {
      if (state.stableCount > 0) {
        debug.warn('RDP_VALIDATE', `Stability RESET (was ${state.stableCount}/${stableRequired})`, {
          attempt: i, host, port22: p22, port3389: p3389, handshake,
        });
      }
      state.stableCount = 0;
      state.healthySince = null;
      state.healthyDurationMs = 0;
      state.lastFailReason = !state.portOpen
        ? 'port3389-closed (Windows boot / firewall / TermService belum siap)'
        : !state.negotiationReady
          ? `rdp-negotiation-failed (${handshake.reason || handshake.failureName || 'unknown'})`
          : `rdp-tls-probe-failed (${handshake.reason || 'unknown'})`;
      debug.info('RDP_READY', 'Retry', { host, attempt: i, reason: state.lastFailReason });
    }

    onCheck({ attempt: i, attempts, ...state });

    const countReady = state.stableCount >= stableRequired;
    const durationReady = state.healthyDurationMs >= Math.max(0, Number(minimumHealthyDurationMs) || 0);
    if (countReady && durationReady) {
      debug.info('RDP_READY', 'Windows READY', {
        host, attempt: i, stableCount: state.stableCount, stableRequired,
        healthyDurationMs: state.healthyDurationMs,
      });
      return { ok: true, state };
    }
    if (i < attempts) await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  debug.error('RDP_VALIDATE', 'TIMEOUT — Windows did not reach the strict public RDP gate', {
    host, state, attempts,
  });
  return { ok: false, reason: 'timeout', state };
}

module.exports = {
  PROTOCOL_SSL,
  PROTOCOL_HYBRID,
  PROTOCOL_HYBRID_EX,
  REQUESTED_PROTOCOLS,
  tcpProbe,
  buildNegotiationRequest,
  parseNegotiationResponse,
  evaluateHandshakeReadiness,
  rdpHandshakeDetailed,
  rdpHandshake,
  validateWindowsReady,
};
