// ================================================================
// AUTO CREATE RDP — PRODUCTION ORCHESTRATOR
// ----------------------------------------------------------------
// Flow (single Telegram message, edit-only UX):
//
//   Payment Success
//     └─ Queue
//        └─ Smart Provider Selection (reuses VPS provider pool)
//           └─ Lock Provider
//              └─ Create Linux VPS (existing adapter.createInstance)
//                 └─ Wait Port 22
//                    └─ Wait SSH READY (login test)
//                       └─ SSH → run reinstall (bin456789/reinstall)
//                          └─ SSH disconnect (NORMAL — box is rebooting)
//                             └─ Monitor: wait Windows boot
//                                └─ Validate RDP handshake + service up
//                                   └─ Send credentials  ✅
//                                   └─ Order = SUCCESS
//
// Any failure BEFORE credentials-send:
//   - Release provider lock
//   - Attempt cleanup (destroy droplet)
//   - Retry next provider (up to MAX_PROVIDER_ATTEMPTS)
//   - On exhaustion: order=failed, refund (if gateway supports)
//
// This module does NOT touch the VPS `provision/orchestrator.js` file —
// it is a parallel pipeline exclusive to `category === 'rdp'`.
// ================================================================
const Order = require('../../models/Order');
const VpsInstance = require('../../models/VpsInstance');
const providerService = require('../../services/providerService');
const providers = require('../../providers');
const audit = require('../../services/auditService');
const { rdpProvisionQueue } = require('../../queues/provisionQueue');
const { createRdpProgress } = require('./rdpProgress');
const { waitForSSH, runReinstall, tcpPing, probeRebootState, probeWindowsInstallerState } = require('./rdpSSH');
const { validateWindowsReady } = require('./rdpValidator');
const { createRdpDebugLogger } = require('./rdpDebugLogger');
const cfg = require('./rdpConfig');
const winInstaller = require('./windowsInstaller');
const windowsPolicy = require('./windowsInstallPolicy');
const { createStageTracker } = require('./rdpStageTracker');
const { createReadyProofSession, waitForReadyProof } = require('./rdpReadyProof');
const { requirePublicUrl } = require('./confhomeMirror/config');
const provisionLease = require('../../services/provisionLeaseService');

const log = (...args) => console.log('[rdp-orch]', ...args);

function safeWindowsUsername(value) {
  const name = String(value || '').trim();
  if (!name || /[\r\n`]/.test(name) || name.length > 120) return 'Administrator';
  return name;
}

function verifyInstalledWindowsTarget(target, evidence = {}) {
  const requested = `${target && target.imageName || ''} ${target && target.displayName || ''}`.toLowerCase();
  const identity = [
    evidence.productName,
    evidence.osCaption,
    evidence.editionId,
    evidence.installationType,
  ].map((value) => String(value || '').toLowerCase()).join(' ');
  const build = Number.parseInt(String(evidence.currentBuild || '').replace(/[^0-9]/g, ''), 10) || 0;
  const isServer = identity.includes('windows server') || identity.includes('serverstandard') || identity.includes('serverdatacenter');
  const fail = (reason) => ({ ok: false, reason, identity, build });

  if (requested.includes('server 2012')) {
    if (!isServer || !(identity.includes('2012') || build === 9600)) return fail('hasil instalasi bukan Windows Server 2012 R2');
  } else if (requested.includes('server 2019')) {
    if (!isServer || !(identity.includes('2019') || build === 17763)) return fail('hasil instalasi bukan Windows Server 2019');
  } else if (requested.includes('server 2022')) {
    if (!isServer || !(identity.includes('2022') || build === 20348)) return fail('hasil instalasi bukan Windows Server 2022');
  } else if (requested.includes('server 2025')) {
    if (!isServer || !(identity.includes('2025') || build >= 26000)) return fail('hasil instalasi bukan Windows Server 2025');
  } else if (requested.includes('windows 11')) {
    if (isServer || build < 22000) return fail('hasil instalasi bukan Windows 11');
  } else if (requested.includes('windows 10')) {
    if (isServer || build < 10240 || build >= 22000) return fail('hasil instalasi bukan Windows 10');
  } else {
    return fail('target Windows tidak dapat diverifikasi');
  }

  if (/windows (10|11) pro/.test(requested) && !/(professional|\bpro\b)/.test(identity)) {
    return fail('edisi hasil instalasi bukan Pro yang mendukung RDP host');
  }
  if (requested.includes('enterprise ltsc') && !/(enterprise|iot)/.test(identity)) {
    return fail('edisi hasil instalasi bukan Enterprise/IoT LTSC');
  }
  return { ok: true, identity, build };
}

async function pickApi(order, tried) {
  // ─────────────────────────────────────────────────────────────────────
  // STRICT PARITY WITH AUTO CREATE VPS:
  // Use the SAME provider pool, SAME preferred-first ordering, SAME
  // findReadyApis()/tryLockApi()/markUsed() lifecycle. No RDP-specific
  // stock table, no separate quota, no separate health check.
  // The optional env `RDP_PROVIDER_ALLOWLIST` remains available as an
  // operator escape-hatch (e.g. for gradual rollouts), but defaults to
  // empty (= all providers allowed) so RDP mirrors VPS behaviour exactly.
  // ─────────────────────────────────────────────────────────────────────
  const apis = await providerService.findReadyApis();
  const raw = String(process.env.RDP_PROVIDER_ALLOWLIST || '').trim().toLowerCase();
  const allow = raw ? raw.split(',').map(s => s.trim()).filter(Boolean) : [];
  const allowAll = allow.length === 0 || allow.includes('all') || allow.includes('*');
  const allowedPool = allowAll ? apis : apis.filter(a => allow.includes(String(a.provider).toLowerCase()));
  // Fail closed: only adapters that explicitly declare that they can create
  // an exact, verified RDP base image may enter the RDP pool. This prevents
  // providers from silently substituting an OS/image while preserving the
  // legacy empty allowlist behaviour expected by existing deployments.
  const pool = allowedPool.filter((a) => {
    try {
      return providers.get(a.provider).supportsRdpProvisioning === true;
    } catch (_) {
      return false;
    }
  });
  const preferred = new Set(order.preferredApiIds || []);
  if (preferred.size) {
    // preferredApiIds is the capacity-checked allowlist captured before the
    // invoice. Never fall through to an unvalidated provider token.
    return pool.find(x => !tried.includes(String(x._id)) && preferred.has(String(x._id))) || null;
  }
  return pool.find(x => !tried.includes(String(x._id))) || null;
}

function buildSuccessCard(order, data) {
  const created = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false });
  return `━━━━━━━━━━━━━━━━━━
🎉 *RDP BERHASIL DIBUAT*
━━━━━━━━━━━━━━━━━━

🧾 Invoice   : \`${order.invoice}\`
☁ Provider  : ${String(data.provider).toUpperCase()}
🌍 Region    : ${data.region}
🖥 Windows   : ${data.windowsImage}
🌐 IP        : \`${data.publicIp}\`
👤 Username  : \`${data.username}\`
🔑 Password  : \`${data.password}\`
📡 Port      : \`${cfg.RDP_PORT}\`
🕒 Created   : ${created}

━━━━━━━━━━━━━━━━━━
🔐 *INFORMASI LOGIN RDP*
\`\`\`
Host     : ${data.publicIp}:${cfg.RDP_PORT}
Username : .\\${data.username}
Password : ${data.password}
\`\`\`
━━━━━━━━━━━━━━━━━━

*Cara Login:*
1. Buka *Remote Desktop Connection* (Windows) / *Microsoft Remote Desktop* (Mac/iOS/Android).
2. Isi Host : \`${data.publicIp}:${cfg.RDP_PORT}\`
3. Gunakan format Username pada blok di atas agar Windows memakai akun lokal, bukan akun/domain yang tersimpan.
4. Masukkan password yang Anda buat sendiri di bot, sama persis huruf besar/kecil dan simbolnya.

_Simpan detail login ini di tempat aman._`;
}

function buildFailCard(order, reason) {
  const tail = String(order.__reinstallLog || '')
    .replace(/((?:password|passwd|pwd)\s*[:=]\s*)[^\s\r\n]+/gi, '$1[REDACTED]')
    .replace(/(RDP_PASSWORD=)[^\s\r\n]+/gi, '$1[REDACTED]')
    .trim()
    .slice(-900);
  const logBlock = tail
    ? `\n\n📜 *SSH Log (tail):*\n\`\`\`\n${tail.replace(/```/g, "'''")}\n\`\`\``
    : '';
  return `━━━━━━━━━━━━━━━━━━
❌ *AUTO CREATE RDP GAGAL*
━━━━━━━━━━━━━━━━━━

🧾 Invoice: \`${order.invoice}\`
📦 ${order.productName}

📝 Penyebab:
_${String(reason).slice(0, 400)}_${logBlock}

Provider telah dilepas & resource dibersihkan.
Silakan hubungi Admin untuk proses refund atau retry.
━━━━━━━━━━━━━━━━━━`;
}

async function runOnce(bot, order, progress, debug, stages, initialLockedApi = null) {
  const tried = [];
  let lastError = null;

  for (let attempt = 1; attempt <= cfg.MAX_PROVIDER_ATTEMPTS; attempt++) {
    // Every fallback is a genuinely new provisioning attempt. Reset the
    // attempt-level progress/ETA on the SAME Telegram message so users never
    // see a stale "Windows 60%" card while the bot is creating another VPS.
    await progress.beginAttempt(attempt, cfg.MAX_PROVIDER_ATTEMPTS);
    let cand = null;
    let locked = null;
    if (attempt === 1 && initialLockedApi) {
      cand = initialLockedApi;
      locked = initialLockedApi;
      tried.push(String(cand._id));
    } else {
      cand = await pickApi(order, tried);
      if (!cand) {
        debug.error('PROVIDER_PICK', 'No READY provider available after reserved provider failed', { attempt, tried });
        throw new Error(lastError ? lastError.message : 'Tidak ada provider READY tersedia');
      }
      tried.push(String(cand._id));
      locked = await providerService.tryLockApi(cand._id, order._id);
      if (!locked) { debug.warn('PROVIDER_PICK', 'lock lost, retry', { apiId: String(cand._id) }); log('lock lost, retry'); continue; }
    }
    debug.info('PROVIDER_PICK', `Provider chosen: ${cand.provider}`, {
      attempt, apiId: String(cand._id), provider: cand.provider, region: cand.region || order.region || '',
      reservedByQueue: attempt === 1 && Boolean(initialLockedApi),
    });

    await progress.setState('PROVIDER_LOCKED');
    debug.info('PROVIDER_PICK', 'Provider locked', { apiId: String(locked._id), provider: locked.provider });

    const attemptStart = Date.now();
    let created = null;
    let readySession = null;
    const adapter = providers.get(locked.provider);

    try {
      // ---- Health check (no state change, just sub-status) ----
      progress.setSubStatus(`Cek health ${locked.provider}`);
      const health = await providers.healthCheck(locked);
      if (!health.ok) throw new Error('Health check gagal: ' + health.error);

      // The bot generates and persists one RDP password after preflight succeeds.
      // Provisioning is fail-closed: never rotate or silently replace it here. This exact persisted value must be used by Ubuntu
      // bootstrap, Windows Setup, local LogonUser proof, and final delivery.
      const adminPassword = String(order.generatedPassword || '');
      if (!adminPassword) {
        const e = new Error('Password RDP otomatis tidak ditemukan pada order. Buat order baru setelah deployment aktif.');
        e.code = 'RDP_USER_PASSWORD_REQUIRED';
        throw e;
      }
      const finalCheck = cfg.validateWindowsPassword(adminPassword, 'administrator');
      if (!finalCheck.ok) {
        const e = new Error('Password RDP otomatis tidak valid: ' + finalCheck.errors.join(','));
        e.code = 'RDP_USER_PASSWORD_INVALID';
        throw e;
      }

      // Rotate a signed per-order mirror/callback session for every provider
      // attempt. Only its SHA-256 hash is persisted; the raw token stays in
      // memory and is never written to debug logs.
      readySession = await createReadyProofSession(order._id);
      debug.info('READY_PROOF', 'Per-order Windows proof session created', {
        expiresAt: readySession.expiresAt,
        proofVersion: 5,
      });

      // ---- Create Linux VPS ----
      await progress.setState('VPS_CREATING');
      // ═══ STRUCTURED SPEC (root-cause fix) ═══════════════════════════════
      // Build the DO create payload from Order's persisted numeric fields.
      // If the order was created BEFORE the structured-spec migration (all
      // zeros) we derive the slug now via specMapping and REFUSE to proceed
      // if the admin's free-form spec text is still ambiguous.
      let effSizeSlug = order.sizeSlug || '';
      let effCpu = order.cpu || 0;
      let effRamMb = order.ramMb || 0;
      let effDiskGb = order.diskGb || 0;
      if (!effSizeSlug || !effCpu || !effRamMb || !effDiskGb) {
        const { parseSpecText, deriveDoSizeSlug } = require('../../utils/specMapping');
        const parsed = parseSpecText(order.description);
        effCpu    = effCpu    || Number(parsed.cpu)    || 0;
        effRamMb  = effRamMb  || Number(parsed.ramMb)  || 0;
        effDiskGb = effDiskGb || Number(parsed.diskGb) || 0;
        effSizeSlug = effSizeSlug || deriveDoSizeSlug({ cpu: effCpu, ramMb: effRamMb, diskGb: effDiskGb }) || '';
        // Persist so subsequent retries / Detail VPS have the numeric snapshot.
        if (effSizeSlug || effCpu || effRamMb || effDiskGb) {
          await Order.findByIdAndUpdate(order._id, {
            $set: { cpu: effCpu, ramMb: effRamMb, diskGb: effDiskGb, sizeSlug: effSizeSlug },
          });
        }
      }
      if (!effSizeSlug || !effCpu || !effRamMb || !effDiskGb) {
        const err = new Error(
          `Order spec tidak lengkap: cpu=${effCpu} ram=${effRamMb}MB disk=${effDiskGb}GB slug="${effSizeSlug}". ` +
          `Admin harus menuliskan spec dengan format eksplisit (contoh: "4 vCPU\\n8GB RAM\\n160GB SSD") ` +
          `atau menset field cpu/ramMb/diskGb secara manual.`
        );
        err.code = 'ORDER_SPEC_INCOMPLETE';
        throw err;
      }
      debug.info('SPEC_SELECTED', 'User spec resolved', {
        selectedPackage: `${order.category}/${order.tier}`, selectedSlot: order.slot,
        selectedCpu: effCpu, selectedRamMb: effRamMb, selectedDiskGb: effDiskGb,
        selectedSizeSlug: effSizeSlug, selectedRegion: order.region || '(auto)',
        selectedWindows: order.osVersion || '(default)',
      });

      const spec = {
        orderId: String(order._id),
        osFamily: 'Ubuntu',
        osVersion: '22.04',
        strictImage: true,
        strictRegion: true,
        // === RDP-specific hints for the provider adapter ===
        category: 'rdp',
        tier: String(order.tier || '').toLowerCase(),
        region: order.region || '',
        // STRICT: adapter must honour this or throw. No silent downsizing.
        sizeSlug: effSizeSlug,
        cpu:    effCpu,
        ramMb:  effRamMb,
        diskGb: effDiskGb,
        password: adminPassword,
        sshPublicKey: '',
      };
      created = await adapter.createInstance(locked, spec, async (m) => {
        progress.setSubStatus(String(m));
        debug.debug('VPS_CREATE', `adapter: ${String(m).slice(0, 200)}`);
      });
      await progress.setState('VPS_READY');
      progress.setSubStatus(`IP: ${created.publicIp}`);
      // Persist provisioning context — allows boot-sweep after crash to
      // release the provider lock and cleanup the orphan droplet.
      const verified = created.verified || {};
      await Order.findByIdAndUpdate(order._id, {
        $set: {
          rdpApiId: String(locked._id),
          rdpInstanceId: String(created.instanceId),
          rdpPublicIp: created.publicIp,
          verifiedSizeSlug: verified.sizeSlug || '',
          verifiedMemoryMb: verified.memoryMb || 0,
          verifiedVcpus:    verified.vcpus || 0,
          verifiedDiskGb:   verified.diskGb || 0,
          provisionHeartbeatAt: new Date(),
        },
      });
      debug.info('VPS_CREATE', 'VPS created & size-verified', {
        provider: locked.provider, instanceId: created.instanceId, region: created.region,
        publicIp: created.publicIp,
        verifiedSizeSlug: verified.sizeSlug, verifiedMemoryMb: verified.memoryMb,
        verifiedVcpus: verified.vcpus, verifiedDiskGb: verified.diskGb,
      });
      debug.info('VPS_READY', `VPS ready at ${created.publicIp}`, { provider: locked.provider });

      // ---- Explicit provider-side ACTIVE verification ----
      let activeEvidence = null;
      if (adapter && typeof adapter.waitUntilActive === 'function') {
        const final = await adapter.waitUntilActive(locked, created.instanceId, {
          timeoutMs: 3 * 60 * 1000,
          intervalMs: 10 * 1000,
          onTick: (st) => {
            debug.info('DROPLET_ACTIVE', `provider status=${st && st.status}`, {
              instanceId: created.instanceId, exists: st && st.exists, publicIp: st && st.publicIp,
            });
            progress.setSubStatus(`Menunggu Droplet ACTIVE (status=${st && st.status})`);
          },
        });
        if (final.status === 'destroyed' || final.exists === false) {
          throw new Error(`Droplet ${created.instanceId} tidak ditemukan di provider (status=${final.status})`);
        }
        if (final.status !== 'active') {
          throw new Error(`Droplet tidak pernah ACTIVE dalam 3 menit (status terakhir=${final.status})`);
        }
        activeEvidence = { provider: locked.provider, status: final.status, instanceId: created.instanceId };
      } else if (adapter && typeof adapter.getInstance === 'function') {
        const final = await adapter.getInstance(locked, created.instanceId);
        if (!final || final.exists === false || final.status !== 'active') {
          throw new Error(`Provider ACTIVE tidak dapat dikonfirmasi (status=${final && final.status})`);
        }
        activeEvidence = { provider: locked.provider, status: final.status, instanceId: created.instanceId };
      } else {
        const e = new Error(`Adapter ${locked.provider} tidak menyediakan verifikasi status ACTIVE.`);
        e.code = 'RDP_PROVIDER_ACTIVE_UNVERIFIABLE';
        throw e;
      }
      stages.pass(3, activeEvidence);
      debug.info('DROPLET_ACTIVE', 'Droplet ACTIVE confirmed via provider API', activeEvidence);

      // ---- Wait port 22 + SSH auth ----
      await progress.setState('SSH_CONNECTING');
      await waitForSSH(created.publicIp, {
        username: created.username || 'root',
        password: adminPassword,
      }, {
        onProgress: ({ attempt: a, phase }) =>
          progress.setSubStatus(`SSH ${phase} (try ${a})`),
        debug,
      });
      await progress.setState('SSH_READY');
      debug.info('SSH_LOGIN', 'SSH login verified', { host: created.publicIp });

      // ---- Run reinstall script ----
      progress.setSubStatus('Menyiapkan script reinstall...');
      // Resolve final target { imageName, isoUrl, displayName } — auto from
      // archive.org unless operator overrode via ENV. If unresolved this
      // throws → falls into the catch → provider cleanup and next-attempt
      // logic. But we ALREADY validated at pipeline start (see
      // provisionRdpOrder preflight) so this path should rarely throw.
      const winTarget = await winInstaller.resolveWindowsTarget(order.osVersion);
      debug.info('WIN_TARGET', 'Windows target resolved', winInstaller.summarizeTarget(winTarget));

      // ═══ SSH PRECHECK — internet / DNS / script / ISO URL / disk ═══════
      // Runs on the fresh Ubuntu 22.04. If ANY of these fail, we STOP
      // BEFORE the reinstall command executes. This is the guarantee the
      // user requested: no reinstall unless every parameter is verified.
      progress.setSubStatus('Preflight: cek internet, DNS, script, ISO URL...');
      const precheck = await winInstaller.precheckOnVps(
        created.publicIp,
        { username: created.username || 'root', password: adminPassword },
        winTarget,
        { debug, scriptUrl: readySession.scriptUrl },
      );
      debug.info('PRECHECK', 'Preflight PASSED — all resources verified', {
        results: precheck.results.map(r => ({ name: r.name, detail: r.detail })),
        localIsoPath: precheck.localIsoPath || null,
      });

      const cmd = cfg.buildReinstallCommand({
        sub: 'windows',
        imageName: winTarget.imageName,
        password: adminPassword,
        rdpPort: cfg.RDP_PORT,
        username: 'administrator',
        isoUrl: winTarget.isoUrl,
        scriptUrl: readySession.scriptUrl,
      });
      debug.info('REINSTALL_CMD', `Prepared reinstall command`, {
        windowsVersion: winTarget.displayName,
        imageName: winTarget.imageName,
        isoUrl: winTarget.isoUrl,
        isoEnv: winTarget.isoEnv,
        osVersionRequested: order.osVersion || '(default)',
        installerSession: 'configured (token redacted)',
        cmdLength: cmd.length,
      });

      await progress.setState('REINSTALL_STARTING');
      progress.setSubStatus(`Target: ${winTarget.imageName}`);
      const reinstallStart = Date.now();
      let reinstallLog = '';
      stages.enter(1, `bash reinstall.sh windows --image-name "${winTarget.imageName}"`);
      const rr = await runReinstall(created.publicIp, {
        username: created.username || 'root',
        password: adminPassword,
      }, cmd, {
        onLog: (chunk) => {
          reinstallLog += chunk;
          if (reinstallLog.length > 8000) reinstallLog = reinstallLog.slice(-6000);
          const s = String(chunk).trim().split('\n').pop() || '';
          if (s) progress.setSubStatus(s.slice(0, 120));
        },
        debug,
      });
      order.__reinstallLog = reinstallLog;
      debug.info('REINSTALL_EXIT', 'Reinstall dispatch result', {
        exitCode: rr.exitCode,
        disconnected: !!rr.disconnected,
        durationMs: Date.now() - reinstallStart,
        logTail: (reinstallLog || '').slice(-500),
      });
      if (rr.disconnected) {
        debug.info('SSH_DISCONNECT', 'SSH dropped during reinstall — reboot imminent', {
          host: created.publicIp,
        });
      }
      log('reinstall dispatched', {
        disconnected: !!rr.disconnected,
        exitCode: rr.exitCode,
        ms: Date.now() - reinstallStart,
        logTail: (reinstallLog || '').slice(-500),
      });

      // ═══ HARD GATE: script exit code ═══════════════════════════════════
      // If the script returned a non-zero exit code AND did NOT disconnect
      // (which is the "success by reboot" signal), it means the reinstall
      // script itself errored (wrong image name, unsupported OS, network
      // fetch failed, disk too small, etc.). Do NOT proceed to wait for a
      // reboot that will never happen — surface the log and fail fast so the
      // user sees the real reason instead of a 45-minute silent timeout.
      if (!rr.disconnected && rr.exitCode !== null && rr.exitCode !== 0) {
        const stdoutTail = (rr.stdout || '').slice(-1500);
        const stderrTail = (rr.stderr || '').slice(-800);
        stages.fail(1, `reinstall.sh exit=${rr.exitCode} (no reboot signal)`, {
          exitCode: rr.exitCode, stdoutTail, stderrTail,
        });
        debug.error('REINSTALL_EXIT', `Reinstall script FAILED exit=${rr.exitCode}`, {
          exitCode: rr.exitCode,
          windowsVersion: winTarget.displayName,
          imageName: winTarget.imageName,
          isoUrl: winTarget.isoUrl,
          stdoutTail, stderrTail,
        });
        // Derive a SPECIFIC user-visible reason from the log tail.
        const combined = (stdoutTail + '\n' + stderrTail).toLowerCase();
        let specific;
        if (/iso link is empty|iso url is not set/.test(combined)) {
          specific = 'ISO Link kosong (script upstream tidak dapat menemukan ISO). Direct ISO URL harus di-set via ENV — cek konfigurasi.';
        } else if (/not support find this iso/.test(combined)) {
          specific = `--image-name "${winTarget.imageName}" tidak dikenal upstream reinstall.sh. Butuh update mapping WINDOWS_MATRIX di windowsInstaller.js.`;
        } else if (/no space left|disk full/.test(combined)) {
          specific = 'Disk VPS penuh saat staging ISO — pilih paket dengan disk lebih besar.';
        } else if (/could not resolve host|name resolution|temporary failure/.test(combined)) {
          specific = 'DNS gagal saat script berjalan — network VPS tidak stabil.';
        } else if (rr.exitCode === 2 && /syntax error|unexpected token|illegal option|unexpected eof/.test(combined)) {
          specific = 'Launcher shell gagal diparse sebelum reinstall.sh berjalan. Gunakan launcher Bash base64-safe; jangan gabungkan background command dengan separator `& ;`.';
        } else if (/curl:.*22|http\/[\d.]+ 4\d\d|http\/[\d.]+ 5\d\d/.test(combined)) {
          specific = `HTTP error saat unduh ISO / komponen. URL ISO mungkin expired atau butuh cookie. isoUrl=${winTarget.isoUrl}`;
        } else if (rr.exitCode === 40) {
          specific = 'Gagal unduh reinstall.sh dari mirror upstream — cek REINSTALL_SCRIPT_URL / DNS github.';
        } else {
          specific = `Script upstream error tidak dikenal (exit=${rr.exitCode}).`;
        }
        throw new Error(
          `Script reinstall GAGAL (exit=${rr.exitCode}) — ${specific}\n` +
          `[image-name] ${winTarget.imageName}\n` +
          `[iso-url]    ${winTarget.isoUrl}\n` +
          `[stdout tail]\n${stdoutTail}\n` +
          (stderrTail ? `[stderr tail]\n${stderrTail}` : '')
        );
      }

      // ═══ ROUND-6 MONITOR LOOP: multi-signal reboot detection ══════════
      // Stage 1 confirmed: reinstall.sh dispatched successfully (either exit 0
      // OR intentional SSH disconnect meaning the box is rebooting right now).
      stages.pass(1, {
        exitCode: rr.exitCode, disconnected: !!rr.disconnected,
        elapsedMs: Date.now() - reinstallStart,
      });
      stages.enter(2, 'menunggu port 22 tertutup / SSH host-key berubah / API reboot event');
      //
      // Bug being fixed: the historical loop treated port22-open ⇒ "linux is
      // still running / reboot didn't happen". But bin456789/reinstall.sh
      // for Windows works in TWO stages:
      //   Stage 1 (Ubuntu → Alpine staging):
      //     Ubuntu reboots, kernel/initrd is swapped to Alpine, Alpine boots,
      //     opens SSH on :22 (different host key, hostname, OS release).
      //     Stage 1 takes 30-60s (reboot itself), but Alpine then downloads
      //     the Windows ISO (5-15 min on a 4-6 GB ISO / 100 Mbps link).
      //   Stage 2 (Alpine → Windows Setup):
      //     Alpine writes the DD payload to disk, reboots again into WinPE /
      //     Windows Setup unattend. Port 22 CLOSES here (Windows doesn't run
      //     sshd), port 3389 comes up later after Setup completes.
      //
      // The old loop timed out during Stage 1 (Alpine staging with SSH open)
      // with "Reinstall tidak trigger reboot" — false alarm.
      //
      // New detection signals (any is enough to prove reboot happened):
      //   A. port 22 CLOSED (we still watch this — Stage 2 or transient window)
      //   B. SSH probe returns uptime < REBOOT_WINDOW_SEC — box was just booted
      //   C. SSH probe returns osFamily != 'ubuntu' — we're now on Alpine
      //   D. SSH probe fails auth (host key/creds changed — Alpine has its own)
      //   E. DO API /actions shows a completed 'reboot'/'power_cycle' AFTER
      //      reinstall_start_ts.
      //
      // Behaviour matrix after each poll:
      //   port22 down                           → linuxWentDown=true, state=INSTALLING
      //   port22 up + uptime<300s               → linuxWentDown=true (Alpine staging)
      //   port22 up + osFamily != ubuntu        → linuxWentDown=true (Alpine confirmed)
      //   port22 up + uptime>5min + osFamily==ubuntu + reinstall dispatched >5min ago
      //                                         → HARD FAIL "reboot did not fire"
      //   port22 down + port3389 up             → windowsUp=true → break
      //   status=off for >2 poll                → POWER_ON via API (retry once)
      //   status=off + power_on retry failed    → HARD FAIL
      //   status=destroyed/gone                 → HARD FAIL immediately
      // ═══════════════════════════════════════════════════════════════════
      await progress.setState('LINUX_REBOOTING');
      const modernServerPolicy = windowsPolicy.describeModernServerPolicy(
        `${order.osVersion || ''} ${winTarget.displayName || ''} ${winTarget.imageName || ''}`,
      );
      // Windows Server 2019/2022/2025 now uses the exact same monitor loop,
      // reboot detection, progress states, proof callback, and RDP validation
      // as Windows 10/11.  Its only targeted policy difference is a strict
      // 25-minute install monitor ceiling with NO Server-only grace extension.
      // Every other Windows edition keeps the previous timeout behaviour.
      const monitorTimeoutMs = modernServerPolicy
        ? modernServerPolicy.monitorTimeoutMs
        : cfg.REINSTALL_MAX_TIMEOUT_MS;
      let bootDeadline = reinstallStart + monitorTimeoutMs;
      debug.info('WINDOWS_INSTALL_POLICY', modernServerPolicy
        ? `Server ${modernServerPolicy.year} memakai pipeline Windows client dengan batas ${modernServerPolicy.targetMinutes} menit`
        : 'Memakai kebijakan instalasi Windows yang sudah ada', {
        osVersion: order.osVersion,
        imageName: winTarget.imageName,
        profile: modernServerPolicy ? modernServerPolicy.profile : 'existing-default',
        monitorTimeoutMs,
        allowActiveGrace: modernServerPolicy ? modernServerPolicy.allowActiveGrace : null,
      });
      if (modernServerPolicy) {
        progress.setSubStatus(`Proses standar Windows 10/11 • maksimal ${modernServerPolicy.targetMinutes} menit`);
      }
      // ROUND-7 HARDENING: default 5→10 min supaya reboot yang lambat (DO
      // droplet 4GB dgn Ubuntu cloud-init masih idle) tidak salah dianggap
      // gagal. Force-reboot escalation (reboot → power_cycle → power_off+on)
      // memberi 3× kesempatan REAL sebelum hard-fail.
      const rebootHardLimit  = Number(process.env.RDP_REBOOT_HARD_LIMIT_MS || 4 * 60 * 1000);
      const REBOOT_HARD_LIMIT_MS = rebootHardLimit;
      const REBOOT_WINDOW_SEC    = 300;  // "uptime < this" ⇒ recent boot
      let   rebootHardDeadline   = Date.now() + REBOOT_HARD_LIMIT_MS;
      let linuxWentDown       = false;
      let windowsUp           = false;
      let pollTick            = 0;
      let lastInstanceStatusAt = 0;
      let offCount            = 0;
      let powerOnTried        = false;
      let sshProbeErrorCount  = 0;
      let apiRebootDetected   = false;
      let installerActive = false;
      let lastInstallerTelemetry = null;
      let lastKnownInstanceStatus = '';
      // Escalation ladder: 0=none, 1=reboot, 2=power_cycle, 3=power_off+power_on
      let forceRebootStage    = 0;
      // Never power-cycle after staging has begun. Alpine may keep SSH open
      // while downloading/writing the Windows image; interrupting that phase
      // can corrupt the target disk.

      while (Date.now() < bootDeadline) {
        pollTick++;
        const p22   = await tcpPing(created.publicIp, 22, 4000);
        const p3389 = await tcpPing(created.publicIp, cfg.RDP_PORT, 4000);
        const p80 = linuxWentDown ? await tcpPing(created.publicIp, 80, 3000) : false;
        const pingLike = p22 || p3389 || p80;
        debug.debug('PING', `tick=${pollTick} port22=${p22} port80=${p80} port3389=${p3389} reachable=${pingLike}`, {
          host: created.publicIp,
        });

        // ── (E) Provider API — status + recent actions ────────────────────
        let instStatus = null;
        if (Date.now() - lastInstanceStatusAt > 10000 && adapter && typeof adapter.getInstance === 'function') {
          lastInstanceStatusAt = Date.now();
          try {
            instStatus = await adapter.getInstance(locked, created.instanceId);
            debug.info('INSTANCE_STATUS', `provider=${locked.provider} status=${instStatus && instStatus.status}`, {
              instanceId: created.instanceId, status: instStatus && instStatus.status, exists: instStatus && instStatus.exists,
            });
            if (instStatus) {
              lastKnownInstanceStatus = String(instStatus.status || '').toLowerCase();
            }
            if (instStatus && (instStatus.status === 'destroyed' || instStatus.status === 'gone' || instStatus.exists === false)) {
              throw new Error(`Provider melaporkan VPS TIDAK ADA (status=${instStatus.status}). Kemungkinan di-destroy sistem provider atau salah instanceId.`);
            }
            // Check recent actions API for reboot/power_cycle completions AFTER reinstallStart
            if (!apiRebootDetected && typeof adapter.getRecentActions === 'function') {
              const acts = await adapter.getRecentActions(locked, created.instanceId, { limit: 8 }).catch(() => []);
              for (const a of acts) {
                const t = new Date(a.completed_at || a.started_at || 0).getTime();
                if (t > reinstallStart && /reboot|power_cycle|power_on/i.test(a.type || '') && (a.status === 'completed' || a.status === 'in-progress')) {
                  apiRebootDetected = true;
                  debug.info('REBOOT_DETECTED', `DO API confirms ${a.type} @ ${a.completed_at}`, { action: a.type, status: a.status });
                  break;
                }
              }
            }
            // Auto power-on if OFF for 2+ consecutive polls (user requirement)
            if (instStatus && (instStatus.status === 'off' || instStatus.status === 'offline' || instStatus.status === 'archive')) {
              offCount++;
              debug.info('INSTANCE_STATUS', `off count=${offCount} — will auto power-on at 2`, {});
              if (offCount >= 2 && !powerOnTried && typeof adapter.powerOn === 'function') {
                powerOnTried = true;
                debug.info('POWER_ON', 'VPS status=off — issuing power_on via DO API', { instanceId: created.instanceId });
                progress.setSubStatus('VPS OFF — power on via API...');
                const po = await adapter.powerOn(locked, created.instanceId).catch(e => ({ ok: false, error: e.message }));
                debug.info('POWER_ON', 'power_on result', po);
                if (!po.ok && !po.note) {
                  throw new Error(`VPS OFF dan power_on gagal: ${po.error || 'unknown'}. Provider mungkin lock akun.`);
                }
                offCount = 0; // reset — give it time to come back
              } else if (offCount >= 6) {
                throw new Error(`VPS status=${instStatus.status} selama >60 detik meski sudah power_on. VPS mati permanen.`);
              }
            } else {
              offCount = 0;
            }
          } catch (isErr) {
            if (/TIDAK ADA|VPS OFF dan power_on gagal|permanen/i.test(isErr.message)) throw isErr;
            debug.warn('INSTANCE_STATUS', 'getInstance/actions non-fatal error', { error: String(isErr && isErr.message) });
          }
        }

        // ── (A) Port 22 CLOSED — classic reboot signal ────────────────────
        if (!p22 && !linuxWentDown) {
          linuxWentDown = true;
          debug.info('REBOOT_DETECTED', 'Port 22 CLOSED — original Ubuntu shut down', {
            host: created.publicIp, sinceReinstallMs: Date.now() - reinstallStart, method: 'port22-closed',
          });
          stages.pass(2, `port 22 CLOSED after ${Math.round((Date.now() - reinstallStart) / 1000)}s`);
          await progress.setState('WINDOWS_INSTALLING');
        }

        // ── (B/C/D) SSH probe — differentiate Ubuntu vs Alpine staging ───
        // Only probe if we haven't yet confirmed reboot AND port 22 is up
        // (no point probing a closed port). Probe once every 2 ticks (~20s)
        // to keep the loop responsive.
        if (!linuxWentDown && p22 && (pollTick % 2 === 1)) {
          const probe = await probeRebootState(created.publicIp, {
            username: created.username || 'root', password: adminPassword,
          }, { debug }).catch(err => ({ reachable: false, sshError: err.message, uptimeSec: null, osFamily: 'unknown' }));
          debug.info('SSH_PROBE', `tick=${pollTick} probe result`, probe);
          if (probe.reachable && probe.uptimeSec != null) {
            const sinceReinstallSec = Math.floor((Date.now() - reinstallStart) / 1000);
            // Signal (B): uptime much smaller than time-since-reinstall → box rebooted
            if (probe.uptimeSec < REBOOT_WINDOW_SEC && probe.uptimeSec < sinceReinstallSec - 30) {
              linuxWentDown = true;
              debug.info('REBOOT_DETECTED', `Uptime probe confirms reboot: uptime=${probe.uptimeSec}s (reinstall was ${sinceReinstallSec}s ago)`, {
                method: 'uptime-check', uptimeSec: probe.uptimeSec, osFamily: probe.osFamily,
              });
              stages.pass(2, `uptime probe uptime=${probe.uptimeSec}s (osFamily=${probe.osFamily})`);
              await progress.setState('WINDOWS_INSTALLING');
              progress.setSubStatus(`Staging OS aktif: ${probe.osFamily} (uptime ${probe.uptimeSec}s) — Windows ISO sedang di-download`);
            }
            // Signal (C): OS changed from ubuntu
            else if (probe.osFamily && probe.osFamily !== 'ubuntu' && probe.osFamily !== 'unknown') {
              linuxWentDown = true;
              debug.info('REBOOT_DETECTED', `OS family changed to ${probe.osFamily} — Alpine/staging active`, {
                method: 'os-family-change', osFamily: probe.osFamily,
              });
              stages.pass(2, `SSH os-family switched to ${probe.osFamily}`);
              await progress.setState('WINDOWS_INSTALLING');
              progress.setSubStatus(`Staging OS: ${probe.osFamily} — Windows install sedang berjalan`);
            }
          } else if (probe.sshError) {
            // Signal (D): SSH auth failed / host key change → Alpine has different host key & creds
            if (/host key|auth|handshake|no matching|banner/i.test(probe.sshError)) {
              sshProbeErrorCount++;
              debug.info('SSH_PROBE', `ssh probe error #${sshProbeErrorCount}: ${probe.sshError}`, {});
              if (sshProbeErrorCount >= 2) {
                linuxWentDown = true;
                debug.info('REBOOT_DETECTED', 'SSH host key / auth changed on :22 → staging OS active', {
                  method: 'ssh-host-key-change', sshError: probe.sshError,
                });
                stages.pass(2, `SSH host-key changed (${probe.sshError.slice(0, 60)})`);
                await progress.setState('WINDOWS_INSTALLING');
                progress.setSubStatus('Staging SSH host-key berubah — reboot terkonfirmasi');
              }
            }
          }
        }

        // Signal (E): API confirmed reboot event
        if (!linuxWentDown && apiRebootDetected) {
          linuxWentDown = true;
          debug.info('REBOOT_DETECTED', 'Provider API confirmed reboot event', { method: 'do-api-actions' });
          stages.pass(2, 'provider API records reboot/power_cycle action');
          await progress.setState('WINDOWS_INSTALLING');
        }

        // Post-reboot Alpine telemetry. This is read-only and therefore safe
        // while the ISO is downloading or install.wim is being applied.
        if (linuxWentDown && p22 && (pollTick % 3 === 0)) {
          const telemetry = await probeWindowsInstallerState(created.publicIp, {
            username: created.username || 'root', password: adminPassword,
          }, { debug }).catch((err) => ({ reachable: false, sshError: err.message }));
          lastInstallerTelemetry = telemetry;
          installerActive = Boolean(p80 || (telemetry && (telemetry.active || telemetry.osFamily === 'alpine')));
          if (telemetry && telemetry.logTail) {
            order.__reinstallLog = `${reinstallLog}
[post-reboot installer]
${telemetry.logTail}`.slice(-7000);
          }
          if (telemetry && telemetry.invalidImageName) {
            const available = Array.isArray(telemetry.availableImages) && telemetry.availableImages.length
              ? ` Media menyediakan: ${telemetry.availableImages.join(' | ')}`
              : '';
            const selected = telemetry.requestedImage || winTarget.imageName;
            const e = new Error(
              `Installer menolak image Windows Server "${selected}". ` +
              `Exact WIM Desktop Experience tidak ditemukan.${available}`
            );
            e.code = 'RDP_WINDOWS_IMAGE_NAME_INVALID';
            stages.fail(3, e.message, { telemetry });
            throw e;
          }
        } else if (linuxWentDown && p80) {
          installerActive = true;
        }

        // No Server-only timeout extension is allowed here. Server 2019/2022/2025
        // follows the same finite monitor path as the stable Windows client flow.

        // ── WINDOWS UP: port 22 closed + port 3389 open ───────────────────
        // Port 22 is lifecycle telemetry only. Once 3389 accepts TCP, the
        // dedicated validator performs the sole READY decision with a stable
        // RDP protocol handshake gate before credentials can be sent.
        if (p3389) {
          windowsUp = true;
          debug.info('PORT_3389', '3389 accepts TCP — entering stable RDP readiness validation', {
            host: created.publicIp, sinceReinstallMs: Date.now() - reinstallStart,
            port22Open: p22, method: 'port3389-open',
          });
          // Stage 3 was already proven directly through the provider API.
          // Stage 4 is only the first external Windows network signal; it is
          // NOT sufficient to prove the Administrator credential.
          stages.pass(4, `port 3389 first accepted TCP at ${Math.round((Date.now() - reinstallStart) / 1000)}s after reinstall dispatch`);
          await progress.setState('WINDOWS_BOOTING');
          break;
        }

        // ── HARD FAIL: reboot did not fire within RDP_REBOOT_HARD_LIMIT_MS ─
        // ROUND-7 escalation ladder (3 tiers, each with 2 min grace):
        //   Stage 1: adapter.rebootDroplet()   — soft ACPI reboot
        //   Stage 2: adapter.powerCycle()      — hard power cycle
        //   Stage 3: powerOff() + powerOn()    — brute-force off then on
        // Only after Stage 3 fails do we hard-fail. The installer now schedules a reboot immediately after successful staging.
        // Default fallback starts after 4 minutes, then allows escalation grace.
        if (!linuxWentDown && Date.now() > rebootHardDeadline && forceRebootStage < 3) {
          forceRebootStage++;
          const elapsedMs = Date.now() - reinstallStart;
          let stageName = '', stageResult = null;
          try {
            if (forceRebootStage === 1 && typeof adapter.rebootDroplet === 'function') {
              stageName = 'reboot';
              debug.warn('FORCE_REBOOT', `Stage 1/3 — soft reboot via DO API`, { elapsedMs });
              progress.setSubStatus('Reboot tidak terjadi — Stage 1/3: soft reboot...');
              stageResult = await adapter.rebootDroplet(locked, created.instanceId).catch(e => ({ ok: false, error: e.message }));
            } else if (forceRebootStage === 2 && typeof adapter.powerCycle === 'function') {
              stageName = 'power_cycle';
              debug.warn('FORCE_REBOOT', `Stage 2/3 — hard power_cycle via DO API`, { elapsedMs });
              progress.setSubStatus('Stage 2/3: hard power_cycle...');
              stageResult = await adapter.powerCycle(locked, created.instanceId).catch(e => ({ ok: false, error: e.message }));
            } else if (forceRebootStage === 3 && typeof adapter.powerOff === 'function' && typeof adapter.powerOn === 'function') {
              stageName = 'power_off+power_on';
              debug.warn('FORCE_REBOOT', `Stage 3/3 — power_off then power_on via DO API`, { elapsedMs });
              progress.setSubStatus('Stage 3/3: power_off + power_on...');
              const off = await adapter.powerOff(locked, created.instanceId).catch(e => ({ ok: false, error: e.message }));
              debug.info('FORCE_REBOOT', 'power_off result', off);
              await new Promise(r => setTimeout(r, 15000));  // wait for shutdown to register
              const on = await adapter.powerOn(locked, created.instanceId).catch(e => ({ ok: false, error: e.message }));
              debug.info('FORCE_REBOOT', 'power_on result', on);
              stageResult = { ok: (off.ok || off.note) && (on.ok || on.note), off, on };
            }
          } catch (fe) {
            stageResult = { ok: false, error: fe.message };
          }
          debug.info('FORCE_REBOOT', `Stage ${forceRebootStage} (${stageName}) result`, stageResult);
          if (stageResult && (stageResult.ok || stageResult.note)) {
            // Give this stage 2 min to produce reboot signal before escalating.
            rebootHardDeadline = Date.now() + 2 * 60 * 1000;
            progress.setSubStatus(`Force ${stageName} berhasil — menunggu reboot 2 menit...`);
          } else {
            // This stage's API call itself failed. Immediately try next stage on next tick.
            rebootHardDeadline = Date.now() + 5000;
          }
        } else if (!linuxWentDown && Date.now() > rebootHardDeadline && forceRebootStage >= 3) {
          const reinstallSec = Math.floor((Date.now() - reinstallStart) / 1000);
          const reason =
            `Reboot TIDAK terjadi dalam ${Math.round(REBOOT_HARD_LIMIT_MS / 60000)} menit ` +
            `(port 22 tetap terbuka, uptime menunjukkan Ubuntu asli, DO API tidak melaporkan reboot event). ` +
            `Escalation 3-tahap (reboot → power_cycle → power_off+power_on) semua tidak menghasilkan reboot. ` +
            `Kemungkinan: reinstall.sh gagal setup bootloader, atau kernel panic saat reboot. ` +
            `Elapsed: ${reinstallSec}s.`;
          debug.error('TIMEOUT', reason, {
            reinstallExitCode: rr.exitCode, disconnected: rr.disconnected,
            apiRebootDetected, forceRebootStage, logTail: reinstallLog.slice(-500),
          });
          stages.fail(2, `no reboot signal in ${reinstallSec}s after 3-stage force-reboot escalation`);
          throw new Error(reason);
        }

        // Alpine staging is observed only; it is never interrupted by a timer.


        // ── Sub-status UI ─────────────────────────────────────────────────
        const elapsedMin = Math.floor((Date.now() - reinstallStart) / 60000);
        const ssh   = p22   ? '✅' : '❌';
        const rdp   = p3389 ? '✅' : '⏳';
        const provTag = instStatus ? `[${instStatus.status}]` : '';
        if (!linuxWentDown) {
          progress.setSubStatus(`SSH:${ssh} 3389:${rdp} ${provTag} • Menunggu reboot • ${elapsedMin}m`);
        } else if (!p3389) {
          const installerTag = p80 || installerActive ? 'Installer aktif' : 'Windows Setup/boot';
          progress.setSubStatus(`SSH:${ssh} WEB:${p80 ? '✅' : '❌'} 3389:${rdp} ${provTag} • ${installerTag} (${elapsedMin}m)`);
        }
        await new Promise(r => setTimeout(r, cfg.PORT_POLL_INTERVAL_MS));
      }
      if (!windowsUp) {
        const monitoredMinutes = Math.round((Date.now() - reinstallStart) / 60000);
        const telemetryDetail = lastInstallerTelemetry && lastInstallerTelemetry.osFamily
          ? ` Telemetry terakhir: OS=${lastInstallerTelemetry.osFamily}, active=${Boolean(lastInstallerTelemetry.active)}, error=${lastInstallerTelemetry.errorCode || 'none'}.`
          : '';
        const deadlineLabel = modernServerPolicy
          ? `batas maksimal ${modernServerPolicy.targetMinutes} menit (alur standar Windows 10/11)`
          : 'normal window telah habis';
        const reason = `Windows belum membuka RDP 3389 setelah ${monitoredMinutes} menit `
          + (linuxWentDown
            ? `(reboot terkonfirmasi; ${deadlineLabel}).${telemetryDetail}`
            : `(reboot tidak terjadi; ${deadlineLabel}).`);
        debug.error('TIMEOUT', reason, {
          linuxWentDown, windowsUp, apiRebootDetected, forceRebootStage,
          installerActive, lastKnownInstanceStatus,
          lastInstallerTelemetry,
          reinstallExitCode: rr.exitCode, disconnected: rr.disconnected,
          totalMs: Date.now() - reinstallStart,
        });
        if (!linuxWentDown) {
          stages.fail(2, 'monitor loop expired without any reboot signal');
        } else {
          stages.fail(4, 'reboot happened but port 3389 never opened externally within the monitor window — SetupComplete or Machine Startup Script likely did not run');
        }
        throw new Error(reason);
      }

      // ---- Windows-local credential proof + external RDP validation ----
      await progress.setState('RDP_CONFIGURING');
      progress.setSubStatus('Menunggu Windows memverifikasi akun administrator lokal...');
      stages.enter(5, 'Windows finalizer: LogonUser + TermService + local listener + signed callback');
      let localProof;
      try {
        localProof = await waitForReadyProof(order._id, readySession.tokenHash, {
          expectedPort: cfg.RDP_PORT,
          debug,
          onProgress: ({ status, remainingMs, evidence }) => {
            const left = Math.max(0, Math.ceil(remainingMs / 60000));
            const detail = evidence && evidence.error ? ` • ${String(evidence.error).slice(0, 60)}` : '';
            progress.setSubStatus(`Verifikasi Windows lokal: ${status || 'waiting'} • sisa ${left}m${detail}`);
          },
        });
      } catch (e) {
        stages.fail(5, e.message, { code: e.code || null });
        throw e;
      }
      const proofEvidence = localProof.evidence || {};
      const installedTarget = verifyInstalledWindowsTarget(winTarget, proofEvidence);
      if (!installedTarget.ok) {
        stages.fail(5, installedTarget.reason, {
          expected: winTarget.imageName,
          identity: installedTarget.identity,
          build: installedTarget.build,
        });
        const e = new Error(`Windows yang terpasang tidak sesuai pilihan: ${installedTarget.reason}`);
        e.code = 'RDP_INSTALLED_OS_MISMATCH';
        throw e;
      }
      stages.pass(5, {
        accountEnabled: proofEvidence.accountEnabled,
        credentialVerified: proofEvidence.credentialVerified,
        termServiceRunning: proofEvidence.termServiceRunning,
        rdpListening: proofEvidence.rdpListening,
        firewallReady: proofEvidence.firewallReady,
        terminalPolicyReady: proofEvidence.terminalPolicyReady,
        networkReady: proofEvidence.networkReady,
        rdpHostCapable: proofEvidence.rdpHostCapable,
        rdpTlsLocalReady: proofEvidence.rdpTlsLocalReady,
        sourceIpMatches: proofEvidence.sourceIpMatches,
        rdpPort: proofEvidence.rdpPort,
        adminUsername: proofEvidence.adminUsername,
        computerName: proofEvidence.computerName,
        windowsVersion: proofEvidence.windowsVersion,
        osCaption: proofEvidence.osCaption,
        productName: proofEvidence.productName,
        editionId: proofEvidence.editionId,
        currentBuild: proofEvidence.currentBuild,
        checkedAt: proofEvidence.checkedAt,
      });

      const verifiedWindowsUsername = safeWindowsUsername(proofEvidence.adminUsername);
      await progress.setState('RDP_VALIDATING');
      progress.setSubStatus('Memvalidasi negosiasi RDP/TLS dari internet...');
      stages.enter(6, 'X.224 + RDP negotiation + TLS/NLA public probe');
      let stage6Done = false;
      let stage7Entered = false;
      const renderValidationStatus = (prefix, state) => {
        const sshOk = state.linuxDown ? '✅' : 'ℹ️';
        const rdpOk = state.portOpen ? '✅' : '⏳';
        const hsOk = state.rdpService ? '✅' : '⏳';
        const tlsOk = state.tlsReady ? '✅' : state.tlsFallbackUsed ? '↪️' : '⏳';
        const stable = `Stable ${state.stableCount}/${state.stableRequired}`;
        const soak = `${Math.floor((state.healthyDurationMs || 0) / 1000)}s/${Math.floor((state.minimumHealthyDurationMs || 0) / 1000)}s`;
        const fallback = state.tlsFallbackUsed
          ? ' • TLS lokal Windows ✅; probe Render memakai fallback negosiasi' : '';
        const tail = state.stableCount === 0 && state.lastFailReason
          ? ` • retry (${String(state.lastFailReason).slice(0, 70)})` : fallback;
        progress.setSubStatus(`${prefix} • SSH:${sshOk} RDP:${rdpOk} Negosiasi:${hsOk} TLS:${tlsOk} • ${stable} • soak ${soak}${tail}`);
      };

      const v = await validateWindowsReady(created.publicIp, {
        onCheck: (state) => {
          if (!stage6Done && state.rdpService && state.transportReady) {
            stage6Done = true;
            const mode = state.tlsFallbackUsed ? 'windows-local-tls+public-negotiation' : 'public-tls';
            stages.pass(6, `RDP negotiation OK on attempt=${state.attempt} protocol=${state.protocolName || 'legacy'} mode=${mode}`);
            stages.enter(7, `stability + soak + delayed recheck required`);
            stage7Entered = true;
          }
          renderValidationStatus('Validasi awal', state);
        },
        allowTlsFallback: proofEvidence.rdpTlsLocalReady === true,
        debug,
      });
      if (!v.ok) {
        if (!v.state.rdpService || !v.state.transportReady) {
          stages.fail(6, v.state.portOpen
            ? `port reachable but RDP negotiation/transport validation failed: ${v.state.lastFailReason}`
            : 'external RDP port not reachable although Windows local proof passed');
        } else {
          if (!stage7Entered) stages.enter(7, 'validator reported flapping before stable window');
          stages.fail(7, `initial gate incomplete: stable ${v.state.stableCount}/${v.state.stableRequired}, healthy ${v.state.healthyDurationMs}ms`);
        }
        const e = new Error(`Bukti Windows lokal valid, tetapi koneksi RDP publik belum stabil: ${v.state.lastFailReason || v.reason || 'strict handshake timeout'}`);
        e.code = 'RDP_HANDSHAKE_TIMEOUT';
        throw e;
      }

      const graceSeconds = Math.ceil(cfg.RDP_POST_READY_GRACE_MS / 1000);
      progress.setSubStatus(`RDP lulus validasi awal. Menunggu ${graceSeconds} detik untuk mendeteksi reboot/policy akhir...`);
      await new Promise((resolve) => setTimeout(resolve, cfg.RDP_POST_READY_GRACE_MS));

      const recheck = await validateWindowsReady(created.publicIp, {
        attempts: cfg.RDP_RECHECK_ATTEMPTS,
        intervalMs: cfg.RDP_RECHECK_INTERVAL_MS,
        stableRequired: cfg.RDP_RECHECK_STABLE_REQUIRED,
        minimumHealthyDurationMs: cfg.RDP_RECHECK_MIN_HEALTHY_MS,
        onCheck: (state) => renderValidationStatus('Validasi ulang', state),
        allowTlsFallback: proofEvidence.rdpTlsLocalReady === true,
        debug,
      });
      if (!recheck.ok) {
        if (!stage7Entered) stages.enter(7, 'delayed public recheck');
        stages.fail(7, `delayed recheck failed: ${recheck.state.lastFailReason || recheck.reason}`);
        const e = new Error(`RDP sempat aktif tetapi gagal pada pemeriksaan ulang setelah masa tunggu: ${recheck.state.lastFailReason || recheck.reason}`);
        e.code = 'RDP_POST_READY_RECHECK_FAILED';
        throw e;
      }

      stages.pass(7,
        `initial stable ${v.state.stableCount}/${v.state.stableRequired} for ${v.state.healthyDurationMs}ms; ` +
        `delayed recheck stable ${recheck.state.stableCount}/${recheck.state.stableRequired} for ${recheck.state.healthyDurationMs}ms`);
      debug.info('RDP_VALIDATE', 'Strict initial validation + delayed public recheck passed', {
        initial: v.state,
        recheck: recheck.state,
      });

      stages.enter(8, 'aggregate verification of stages 1–7');
      const gate = stages.ensureAllPassed();
      if (!gate.ok) {
        const failInfo = gate.failing.map(f => `Stage ${f.n} (${f.label}) status=${f.status}`).join('; ');
        stages.fail(8, `pre-READY gate rejected: ${failInfo}`);
        const e = new Error(`READY gate ditolak: ${failInfo}`);
        e.code = 'RDP_STAGE_GATE_FAILED';
        throw e;
      }
      stages.pass(8, 'provider + reboot + Windows credential + RDP handshake all proven');

      await progress.setState('LOGIN_TESTING');
      progress.setSubStatus(`Password ${verifiedWindowsUsername} terverifikasi dan RDP stabil`);

      // ---- Persist success ----
      const inst = await VpsInstance.create({
        orderId: String(order._id),
        userId: order.userId,
        provider: created.provider,
        apiId: String(locked._id),
        instanceId: created.instanceId,
        region: created.region,
        imageId: created.imageId,
        osLabel: winTarget.imageName,
        size: created.size,
        publicIp: created.publicIp,
        username: verifiedWindowsUsername,
        password: adminPassword,
        sshKeyName: '',
        status: 'running',
        // LIFECYCLE MARKER: droplet ini sudah/sedang di-reinstall menjadi
        // Windows. TIDAK PERNAH boleh diperlakukan sebagai VPS Linux di masa
        // depan — walaupun VpsInstance ini di-delete, marker tetap tercatat
        // sebagai jejak audit bahwa provider slot ini sempat digunakan RDP.
        lifecycle: 'rdp',
        raw: { ...(created.raw || {}), category: 'rdp', reinstalledTo: winTarget.imageName },
      });

      const summary = [
        `IP: ${created.publicIp}`,
        `User: .\\${verifiedWindowsUsername}`,
        `Password: ${adminPassword}`,
        `Port: ${cfg.RDP_PORT}`,
        `Windows: ${winTarget.imageName}`,
      ].join('\n');

      await Order.findByIdAndUpdate(order._id, {
        $set: {
          status: 'success',
          provisionStatus: 'success',
          providerUsed: created.provider,
          apiUsedId: String(locked._id),
          vpsInstanceId: String(inst._id),
          publicIp: created.publicIp,
          credentials: summary,
          rdpReadyTokenHash: '',
          rdpReadyTokenExpiresAt: null,
        },
      });

      await providerService.markUsed(locked._id);
      await providerService.recordAttempt(locked._id, true, Date.now() - attemptStart);
      await audit.log('rdp.success', {
        refId: order._id,
        message: `${created.provider}@${created.region} → ${created.publicIp}`,
      });

      // Admin notify (non-blocking)
      try {
        require('../../services/adminNotifyService').notifyActivity(
          { telegramId: order.userId, username: order.username, firstName: order.userName || '' },
          'RDP Berhasil Auto-Created',
          {
            '☁️ Provider:': String(created.provider).toUpperCase(),
            '🌍 Region:': created.region || '-',
            '🌐 IP:': `\`${created.publicIp}\``,
            '🖥 Windows:': winTarget.imageName,
            '🧾 Invoice:': `\`${order.invoice}\``,
          },
        );
      } catch (_) {}

      await progress.setState('COMPLETED');
      await progress.finalize(buildSuccessCard(order, {
        provider: created.provider,
        region: created.region,
        windowsImage: winTarget.imageName,
        publicIp: created.publicIp,
        username: verifiedWindowsUsername,
        password: adminPassword,
      }));

      // Receipt to channel (best-effort)
      try {
        const { sendReceipt } = require('../../handlers/adminHandler');
        const fresh = await Order.findById(order._id);
        await sendReceipt(bot, fresh, 'success');
      } catch (_) {}

      return { ok: true };
    } catch (err) {
      lastError = err;
      log('attempt failed', err.message);
      debug.error('ERROR', `attempt #${attempt} failed on provider ${locked.provider}`, {
        error: err.message, code: err.code || null,
      });
      await audit.log('rdp.attempt_fail', {
        refId: order._id,
        message: err.message.slice(0, 200),
        meta: { provider: locked.provider, attempt },
      });
      // Cleanup droplet if we got that far
      try {
        if (created && adapter.cleanup) await adapter.cleanup(locked, created).catch(() => {});
      } catch (_) {}
      // Keep the transition atomic from LOCKED → ERROR. Do not expose a brief
      // READY window to the shared VPS/RDP queue after a failed attempt.
      await providerService.markError(locked._id, err);
      await providerService.recordAttempt(locked._id, false, Date.now() - attemptStart);
      await Order.findByIdAndUpdate(order._id, {
        $inc: { provisionRetryCount: 1 },
        $set: {
          provisionError: err.message.slice(0, 500),
          rdpReadyTokenHash: '',
          rdpReadyTokenExpiresAt: null,
        },
      });
      // TERMINAL errors — retrying on a different provider will NOT fix
      // these because they are either configuration bugs (missing ENV) or
      // things intrinsic to the requested product (unsupported Windows
      // version, invalid image mapping). Fail-fast to avoid destroying
      // multiple droplets in a row for the same reason.
      const TERMINAL_CODES = new Set([
        'WIN_VERSION_UNSUPPORTED',
        'WIN_ISO_URL_MISSING',
        'WIN_ISO_URL_INVALID',
        'WIN_IMAGE_NAME_MISSING',
        'WIN_IMAGE_NAME_INVALID',
        'RDP_WINDOWS_IMAGE_NAME_INVALID',
        'PRECHECK_ISO_URL_REACHABLE',
        'PRECHECK_ISO_SIGNATURE',
        'RDP_PUBLIC_URL_MISSING',
        'RDP_PUBLIC_URL_INSECURE',
        'RDP_INSTALLER_SESSION_URL_INVALID',
        'RDP_READY_PROOF_TIMEOUT',
        'RDP_READY_PROOF_FAILED',
        'RDP_STAGE_GATE_FAILED',
        'RDP_INSTALLED_OS_MISMATCH',
        'RDP_POST_READY_RECHECK_FAILED',
        // ROUND-10 FIX (BUG #1): requested language not present in the
        // archive.org collection — same on every provider, retrying a
        // different VPS provider cannot fix this.
        'WIN_ISO_LANGUAGE_NOT_FOUND',
        'PWD_POLICY',
        // Spec / size errors — no point retrying on another provider, same
        // order data will fail identically. Surface to user immediately.
        'ORDER_SPEC_INCOMPLETE',
        'DO_REGION_UNAVAILABLE',
        'DO_SIZE_UNAVAILABLE',
        'DO_SIZE_REGION_UNAVAILABLE',
        'DO_SIZE_VERIFY_FAILED',
      ]);
      if (TERMINAL_CODES.has(err.code)) {
        debug.error('ERROR', 'Terminal error — tidak retry provider lain', { code: err.code });
        throw err;
      }
      progress.setSubStatus(`Provider gagal (${err.message.slice(0, 80)}), fallback ke provider lain...`);
      // continue to next attempt
    }
  }
  throw new Error(lastError ? lastError.message : 'Semua provider gagal');
}

async function provisionWindowsRdpOrder(bot, order) {
  return rdpProvisionQueue.push(async (reservedApi) => {
    const claim = await provisionLease.acquire(order._id, 'rdp');
    if (!claim.ok) {
      console.warn('[rdp-orch] duplicate/recovery lease suppressed for', String(order._id));
      return;
    }
    order.__provisionRunId = claim.runId;
    const fresh = await Order.findById(order._id);
    if (!fresh) {
      await provisionLease.release(order._id, claim.runId).catch(() => {});
      return;
    }
    // Duplicate-provision guard. The RDP queue is sequential, so a duplicate
    // payment/webhook job may start only after the first job has completed.
    // Guard both cases: already delivered orders and an active non-terminal
    // run. The active window is longer than the 45-minute install ceiling.
    if (fresh.status === 'success' || fresh.status === 'rdp_completed'
        || fresh.provisionStatus === 'success' || fresh.vpsInstanceId) {
      console.warn('[rdp-orch] duplicate provision suppressed: order already delivered', String(fresh._id));
      await provisionLease.release(order._id, claim.runId).catch(() => {});
      return;
    }
    Object.assign(order, fresh.toObject(), { __provisionRunId: claim.runId });

    const progress = createRdpProgress(bot, order);
    const debug = createRdpDebugLogger(order);
    const stages = createStageTracker(order, debug);
    debug.info('INFO', 'Auto Create RDP pipeline started', {
      invoice: order.invoice, productName: order.productName, osVersion: order.osVersion || '(default)',
      userId: order.userId, region: order.region || '',
    });
    // Preface the debug log with the 8-stage audit chart so any log reader
    // immediately sees which stages exist and how each is proven.
    debug.info('STAGE_AUDIT_CHART', 'RDP execution-flow stages (ROUND-14)',
      { stages: stages.STAGES.map(s => ({
        n: s.n, label: s.label, runner: s.runner,
        evidenceKind: s.evidenceKind, evidenceHow: s.evidenceHow,
      })) });
    await progress.setState('PROVIDER_SELECTING');

    // ═════════════════════════════════════════════════════════════════
    // PREFLIGHT — fail-fast SEBELUM droplet dibuat.
    //
    // ROUND-4 fix: gate on `windowsInstaller.resolveWindowsTarget(osVersion)`.
    // This single call validates BOTH:
    //   1. Windows version di kenali (ada di WINDOWS_MATRIX).
    //   2. Direct ISO URL untuk versi tsb sudah di-set di ENV
    //      (WIN_ISO_SERVER_2022 / WIN_ISO_WIN_11 / dst.).
    // Kalau salah satu gagal → order gagal SEKARANG dengan pesan spesifik,
    // TIDAK ada droplet yang dibuat, TIDAK ada biaya provider terbuang.
    // ═════════════════════════════════════════════════════════════════
    let preflightTarget;
    try {
      requirePublicUrl();
      preflightTarget = await winInstaller.resolveWindowsTarget(order.osVersion);
      debug.info('PREFLIGHT', 'Windows target validated at pipeline start',
        winInstaller.summarizeTarget(preflightTarget));
    } catch (e) {
      const reason = e.message;
      debug.error('PREFLIGHT', 'Windows target tidak valid — STOP', {
        code: e.code, osVersion: order.osVersion, reason,
      });
      try {
        await Order.findByIdAndUpdate(order._id, {
          $set: {
            status: 'failed',
            provisionStatus: 'failed',
            provisionError: reason.slice(0, 500),
            rdpState: 'FAILED',
            rdpStateAt: new Date(),
          },
        });
        await audit.log('rdp.preflight_failed', { refId: order._id, message: reason });
        await progress.finalize(buildFailCard(order, reason));
        debug.finalize('FAILED', reason);
      } catch (_) {}
      progress.dispose();
      await provisionLease.release(order._id, claim.runId).catch(() => {});
      return;
    }

    try {
      await runOnce(bot, order, progress, debug, stages, reservedApi);
      // Always emit the audit summary on success too — proof for admin.
      stages.dumpSummary('SUCCESS');
      debug.finalize('SUCCESS');
    } catch (e) {
      // Any readiness failure is a real failure: credentials are never sent,
      // the attempt is cleaned up, and the normal retry/refund path applies.
      // Dump the stage audit so admin sees the exact failed gate.
      // see the exact stage the pipeline stopped at.
      stages.dumpSummary('FAILED');
      log('final fail', e.message);
      debug.error('ERROR', 'Pipeline exhausted all providers', { error: e.message });
      await Order.findByIdAndUpdate(order._id, {
        $set: {
          status: 'failed',
          provisionStatus: 'failed',
          provisionError: e.message.slice(0, 500),
          rdpState: 'FAILED',
          rdpStateAt: new Date(),
        },
      });
      await audit.log('rdp.exhausted', { refId: order._id, message: e.message });

      // Refund (auto gateway only)
      let refundNote = '';
      try {
        const cur = await Order.findById(order._id);
        if (cur && cur.paymentGateway && cur.paidAt) {
          const gw = cur.paymentGateway;
          // AutoGoPay only supports cancelling a still-pending QRIS
          // transaction. Once paidAt exists, exposing its expected 422
          // "already completed" response as a bot failure is misleading.
          // Route settled AutoGoPay/crypto payments directly to manual refund follow-up.
          if (gw === 'autogopay' || gw === 'cryptotrc20') {
            refundNote = '\n\n💸 Pembayaran sudah settled; refund ditandai untuk diproses manual oleh Admin.';
            await Order.findByIdAndUpdate(cur._id, {
              $set: {
                status: 'processing',
                rejectReason: `manual refund required: ${gw} settled payment`,
              },
            });
          } else {
            const mod = null;
            if (mod && mod.refundInvoice) {
              const r = await mod.refundInvoice({
                orderId: String(cur._id),
                gatewayRef: cur.paymentGatewayRef,
                amountIdr: cur.total,
              });
              refundNote = r.ok
                ? '\n\n💸 Refund otomatis diproses.'
                : '\n\n💸 Refund otomatis belum berhasil; order ditandai untuk tindak lanjut Admin.';
              await Order.findByIdAndUpdate(cur._id, {
                $set: {
                  status: r.ok ? 'cancelled' : 'processing',
                  rejectReason: r.ok ? 'auto-refunded (rdp provisioning failed)' : 'manual refund follow-up required',
                },
              });
              if (!r.ok) {
                debug.warn('REFUND', 'Gateway refund requires admin follow-up', {
                  gateway: gw,
                  error: String(r.error || '').slice(0, 200),
                });
              }
            } else {
              refundNote = '\n\n_Pembayaran manual — silakan hubungi admin untuk refund._';
            }
          }
        }
      } catch (rerr) {
        refundNote = '\n\n⚠️ Refund error: ' + rerr.message.slice(0, 100);
      }

      await progress.finalize(buildFailCard(order, e.message + refundNote));
      debug.finalize('FAILED', e.message);

      // Admin notify
      try {
        require('../../services/adminNotifyService').notifyActivity(
          { telegramId: order.userId, username: order.username, firstName: order.userName || '' },
          'Auto Create RDP GAGAL',
          { '🧾 Invoice:': `\`${order.invoice}\``, '⚠️ Error:': e.message.slice(0, 120) },
        );
      } catch (_) {}
    } finally {
      progress.dispose();
      await provisionLease.release(order._id, claim.runId).catch(() => {});
    }
  }, {
    orderId: String(order._id),
    category: 'rdp',
    allowedProviders: ['digitalocean'],
    preferredApiIds: order.preferredApiIds || [],
    strictPreferred: Array.isArray(order.preferredApiIds) && order.preferredApiIds.length > 0,
    bot,
    invoice: order.invoice,
    osVersion: order.osVersion || '',
  });
}

async function provisionRdpOrder(bot, order) {
  const osType = String(order && order.osType || '').toLowerCase();
  const osFamily = String(order && order.osFamily || '').toLowerCase();
  if (osType === 'linux' || (!osType && osFamily === 'linux')) {
    return require('./linuxRdpOrchestrator').provisionLinuxRdpOrder(bot, order);
  }
  return provisionWindowsRdpOrder(bot, order);
}

module.exports = { provisionRdpOrder, provisionWindowsRdpOrder, verifyInstalledWindowsTarget };
