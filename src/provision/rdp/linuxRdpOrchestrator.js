const Order = require('../../models/Order');
const VpsInstance = require('../../models/VpsInstance');
const providerService = require('../../services/providerService');
const providers = require('../../providers');
const audit = require('../../services/auditService');
const { rdpProvisionQueue } = require('../../queues/provisionQueue');
const provisionLease = require('../../services/provisionLeaseService');
const { createRdpProgress } = require('./rdpProgress');
const { createRdpDebugLogger } = require('./rdpDebugLogger');
const { waitForSSH } = require('./rdpSSH');
const linuxInstaller = require('./linuxInstaller');
const cfg = require('./rdpConfig');

function buildLinuxSuccessCard(order, data) {
  const createdAt = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false });
  return `━━━━━━━━━━━━━━━━━━
🎉 *LINUX RDP BERHASIL DIBUAT*
━━━━━━━━━━━━━━━━━━

🧾 Invoice   : \`${order.invoice}\`
☁ Provider  : ${String(data.provider).toUpperCase()}
🌍 Region    : ${data.region}
🐧 OS        : ${data.osLabel}
🖥 Desktop   : XFCE + XRDP
🌐 IP        : \`${data.publicIp}\`
👤 Username  : \`${data.username}\`
🔑 Password  : \`${data.password}\`
📡 Port      : \`${data.rdpPort}\`
🕒 Created   : ${createdAt}

━━━━━━━━━━━━━━━━━━
🔐 *INFORMASI LOGIN RDP*
\`\`\`
Host     : ${data.publicIp}:${data.rdpPort}
Username : ${data.username}
Password : ${data.password}
\`\`\`
━━━━━━━━━━━━━━━━━━

Buka aplikasi Remote Desktop, masukkan Host dan kredensial di atas.
_Simpan detail login ini di tempat aman._`;
}

function buildFailCard(order, reason) {
  return `━━━━━━━━━━━━━━━━━━
❌ *AUTO CREATE LINUX RDP GAGAL*
━━━━━━━━━━━━━━━━━━

🧾 Invoice: \`${order.invoice}\`
📦 ${order.productName}

📝 Penyebab:
_${String(reason).slice(0, 500)}_

Resource percobaan telah dibersihkan.
━━━━━━━━━━━━━━━━━━`;
}

async function resolveSpec(order) {
  let sizeSlug = order.sizeSlug || '';
  let cpu = Number(order.cpu) || 0;
  let ramMb = Number(order.ramMb) || 0;
  let diskGb = Number(order.diskGb) || 0;
  if (!sizeSlug || !cpu || !ramMb || !diskGb) {
    const { parseSpecText, deriveDoSizeSlug } = require('../../utils/specMapping');
    const parsed = parseSpecText(order.description);
    cpu = cpu || Number(parsed.cpu) || 0;
    ramMb = ramMb || Number(parsed.ramMb) || 0;
    diskGb = diskGb || Number(parsed.diskGb) || 0;
    sizeSlug = sizeSlug || deriveDoSizeSlug({ cpu, ramMb, diskGb }) || '';
  }
  if (!sizeSlug || !cpu || !ramMb || !diskGb) {
    const err = new Error(`Spec RDP tidak lengkap: cpu=${cpu} ram=${ramMb}MB disk=${diskGb}GB slug=${sizeSlug || '-'}.`);
    err.code = 'ORDER_SPEC_INCOMPLETE';
    throw err;
  }
  return { sizeSlug, cpu, ramMb, diskGb };
}

async function pickDigitalOceanApi(order, tried) {
  const apis = await providerService.findReadyApis({ providers: ['digitalocean'] });
  const preferred = new Set((order.preferredApiIds || []).map(String));
  const preferredApi = apis.find((api) => !tried.includes(String(api._id)) && preferred.has(String(api._id)));
  return preferredApi || apis.find((api) => !tried.includes(String(api._id))) || null;
}

async function runLinuxPipeline(bot, order, progress, debug, target, initialLockedApi = null) {
  const tried = [];
  let lastError = null;

  for (let attempt = 1; attempt <= cfg.MAX_PROVIDER_ATTEMPTS; attempt++) {
    if (attempt === 1) await progress.setState('PROVIDER_SELECTING');
    progress.setSubStatus(`Mencari DigitalOcean kompatibel (${attempt}/${cfg.MAX_PROVIDER_ATTEMPTS})`);
    let candidate = null;
    let locked = null;
    if (attempt === 1 && initialLockedApi) {
      candidate = initialLockedApi;
      locked = initialLockedApi;
      tried.push(String(candidate._id));
    } else {
      candidate = await pickDigitalOceanApi(order, tried);
      if (!candidate) throw lastError || new Error('Tidak ada DigitalOcean READY untuk RDP.');
      tried.push(String(candidate._id));
      locked = await providerService.tryLockApi(candidate._id, order._id);
      if (!locked) continue;
    }

    if (attempt === 1) await progress.setState('PROVIDER_LOCKED');

    const startedAt = Date.now();
    const adapter = providers.get(locked.provider);
    let created = null;
    try {
      const health = await providers.healthCheck(locked);
      if (!health.ok) throw new Error(`Health check ${locked.provider} gagal: ${health.error}`);

      const targetPassword = String(order.generatedPassword || '');
      if (!targetPassword) {
        const err = new Error('Password RDP otomatis tidak ditemukan pada order.');
        err.code = 'RDP_USER_PASSWORD_REQUIRED';
        throw err;
      }
      const pwdCheck = require('./rdpUserPassword').validateRdpUserPassword(targetPassword);
      if (!pwdCheck.ok) {
        const err = new Error(`Password Linux RDP otomatis tidak valid: ${pwdCheck.errors.join(', ')}`);
        err.code = 'RDP_USER_PASSWORD_INVALID';
        throw err;
      }

      const spec = await resolveSpec(order);
      await progress.setState('VPS_CREATING');
      created = await adapter.createInstance(locked, {
        orderId: String(order._id),
        category: 'rdp',
        tier: String(order.tier || '').toLowerCase(),
        region: order.region || '',
        sizeSlug: spec.sizeSlug,
        cpu: spec.cpu,
        ramMb: spec.ramMb,
        diskGb: spec.diskGb,
        osFamily: target.osFamily,
        osVersion: target.osVersion,
        strictImage: true,
        password: targetPassword,
        sshPublicKey: '',
      }, (message) => progress.setSubStatus(String(message)));

      await Order.findByIdAndUpdate(order._id, {
        $set: {
          rdpApiId: String(locked._id),
          rdpInstanceId: String(created.instanceId),
          rdpPublicIp: created.publicIp,
          verifiedSizeSlug: created.verified && created.verified.sizeSlug || '',
          verifiedMemoryMb: created.verified && created.verified.memoryMb || 0,
          verifiedVcpus: created.verified && created.verified.vcpus || 0,
          verifiedDiskGb: created.verified && created.verified.diskGb || 0,
        },
      });

      if (typeof adapter.waitUntilActive !== 'function') {
        const err = new Error('Adapter RDP wajib menyediakan waitUntilActive().');
        err.code = 'RDP_PROVIDER_ACTIVE_UNVERIFIABLE';
        throw err;
      }
      const active = await adapter.waitUntilActive(locked, created.instanceId, {
        timeoutMs: 3 * 60 * 1000,
        intervalMs: 10000,
        onTick: (state) => progress.setSubStatus(`Menunggu droplet ACTIVE (${state && state.status})`),
      });
      if (!active || active.status !== 'active') throw new Error(`Droplet tidak ACTIVE (status=${active && active.status}).`);
      await progress.setState('VPS_READY');

      await progress.setState('SSH_CONNECTING');
      await waitForSSH(created.publicIp, {
        username: created.username || 'root',
        password: targetPassword,
      }, {
        onProgress: ({ attempt: sshAttempt, phase }) => progress.setSubStatus(`SSH ${phase} (${sshAttempt})`),
        debug,
      });
      await progress.setState('SSH_READY');

      await progress.setState('REINSTALL_STARTING');
      progress.setSubStatus(`Memasang ${target.displayName}, XFCE dan XRDP...`);
      const installed = await linuxInstaller.installLinuxRdp(
        created.publicIp,
        { username: created.username || 'root', password: targetPassword },
        target,
        {
          username: 'rdpuser',
          password: targetPassword,
          rdpPort: cfg.RDP_PORT,
          debug,
          onLog: (chunk) => { order.__reinstallLog = String((order.__reinstallLog || '') + chunk).slice(-12000); },
        },
      );

      await progress.setState('RDP_CONFIGURING');
      progress.setSubStatus('PAM password, service XRDP dan listener sudah diverifikasi lokal');
      await progress.setState('RDP_VALIDATING');
      const validation = await linuxInstaller.validateLinuxRdpReady(created.publicIp, {
        rdpPort: cfg.RDP_PORT,
        debug,
        onCheck: (state) => progress.setSubStatus(
          `RDP handshake stabil ${state.stableCount}/${state.stableRequired} (try ${state.attempt}/${state.attempts})`,
        ),
      });
      if (!validation.ok) {
        const err = new Error('XRDP belum stabil: port/protocol handshake tidak lulus dalam batas waktu.');
        err.code = 'LINUX_RDP_READY_TIMEOUT';
        throw err;
      }

      await progress.setState('LOGIN_TESTING');
      progress.setSubStatus('Password user rdpuser terverifikasi melalui PAM dan handshake RDP stabil');

      const instance = await VpsInstance.create({
        orderId: String(order._id),
        userId: order.userId,
        provider: created.provider,
        apiId: String(locked._id),
        instanceId: created.instanceId,
        region: created.region,
        imageId: created.imageId,
        osLabel: target.displayName,
        size: created.size,
        publicIp: created.publicIp,
        username: installed.username,
        password: targetPassword,
        sshKeyName: '',
        status: 'running',
        lifecycle: 'rdp',
        raw: { ...(created.raw || {}), category: 'rdp', rdpType: 'linux', desktop: 'xfce', rdpPort: cfg.RDP_PORT },
      });

      const credentials = [
        `IP: ${created.publicIp}`,
        `User: ${installed.username}`,
        `Password: ${targetPassword}`,
        `Port: ${cfg.RDP_PORT}`,
        `OS: ${target.displayName}`,
      ].join('\n');

      await Order.findByIdAndUpdate(order._id, {
        $set: {
          status: 'success',
          provisionStatus: 'success',
          providerUsed: created.provider,
          apiUsedId: String(locked._id),
          vpsInstanceId: String(instance._id),
          publicIp: created.publicIp,
          credentials,
          rdpState: 'COMPLETED',
          rdpStateAt: new Date(),
        },
      });
      await providerService.markUsed(locked._id);
      await providerService.recordAttempt(locked._id, true, Date.now() - startedAt);
      await audit.log('rdp.linux.success', {
        refId: order._id,
        message: `${target.displayName} ${created.publicIp}:${cfg.RDP_PORT}`,
      });

      await progress.setState('COMPLETED');
      await progress.finalize(buildLinuxSuccessCard(order, {
        provider: created.provider,
        region: created.region,
        osLabel: target.displayName,
        publicIp: created.publicIp,
        username: installed.username,
        password: targetPassword,
        rdpPort: cfg.RDP_PORT,
      }));
      try {
        const { sendReceipt } = require('../../handlers/adminHandler');
        await sendReceipt(bot, await Order.findById(order._id), 'success');
      } catch (_) {}
      return { ok: true };
    } catch (error) {
      lastError = error;
      debug.error('LINUX_RDP', `attempt ${attempt} failed`, { code: error.code, error: error.message });
      try { if (created && adapter.cleanup) await adapter.cleanup(locked, created); } catch (_) {}
      // Keep the transition atomic from LOCKED → ERROR so another queued
      // order cannot reserve this failed token between two updates.
      await providerService.markError(locked._id, error);
      await providerService.recordAttempt(locked._id, false, Date.now() - startedAt);
      await Order.findByIdAndUpdate(order._id, {
        $inc: { provisionRetryCount: 1 },
        $set: { provisionError: String(error.message).slice(0, 500) },
      });
      if (new Set([
        'LINUX_RDP_VERSION_UNSUPPORTED',
        'LINUX_RDP_USERNAME_INVALID',
        'LINUX_RDP_PASSWORD_INVALID',
        'RDP_USER_PASSWORD_REQUIRED',
        'RDP_USER_PASSWORD_INVALID',
        'ORDER_SPEC_INCOMPLETE',
        'DO_SIZE_UNAVAILABLE',
        'DO_SIZE_REGION_UNAVAILABLE',
        'DO_SIZE_VERIFY_FAILED',
      ]).has(error.code)) throw error;
    }
  }
  throw lastError || new Error('Semua DigitalOcean RDP gagal.');
}

async function provisionLinuxRdpOrder(bot, order) {
  return rdpProvisionQueue.push(async (reservedApi) => {
    const claim = await provisionLease.acquire(order._id, 'rdp-linux');
    if (!claim.ok) return;
    order.__provisionRunId = claim.runId;
    try {
      const fresh = await Order.findById(order._id);
      if (!fresh) return;
      if (fresh.status === 'success' || fresh.provisionStatus === 'success' || fresh.vpsInstanceId) return;
      Object.assign(order, fresh.toObject(), { __provisionRunId: claim.runId });

      const progress = createRdpProgress(bot, order);
      const debug = createRdpDebugLogger(order);
      await progress.setState('PROVIDER_SELECTING');
      try {
        const target = linuxInstaller.resolveLinuxTarget(order.osVersion);
        await runLinuxPipeline(bot, order, progress, debug, target, reservedApi);
        debug.finalize('SUCCESS');
      } catch (error) {
        await Order.findByIdAndUpdate(order._id, {
          $set: {
            status: 'failed',
            provisionStatus: 'failed',
            provisionError: String(error.message).slice(0, 500),
            rdpState: 'FAILED',
            rdpStateAt: new Date(),
          },
        });
        await audit.log('rdp.linux.failed', { refId: order._id, message: error.message });
        await progress.finalize(buildFailCard(order, error.message));
        debug.finalize('FAILED', error.message);
      } finally {
        progress.dispose();
      }
    } finally {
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
  });
}

module.exports = { provisionLinuxRdpOrder, runLinuxPipeline, buildLinuxSuccessCard };
