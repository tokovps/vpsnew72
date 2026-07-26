const express = require('express');
const path = require('path');
const fs = require('fs');
const { config, validateConfig } = require('./config');
const { connectDB } = require('./config/database');
const { buildBot } = require('./Bot');
const { cancelStaleOrders } = require('./services/orderService');
const { getSettings } = require('./services/settingService');
const currencyService = require('./services/currencyService');
const paymentConfig = require('./services/paymentConfigService');
const i18n = require('./services/i18nService');
const providerHealth = require('./health/providerHealth');
const webhooks = require('./webhooks');

const bootStatus = {
  phase: 'starting',
  ready: false,
  fatal: false,
  startedAt: new Date().toISOString(),
  error: '',
};
let httpServer = null;

async function main() {
  let botRef = null;

  // Bind Render's PORT immediately. External services may need a few seconds
  // to connect, but the deploy must never look frozen while bootstrapping.
  const app = express();
  app.disable('x-powered-by');
  app.get('/', (_req, res) => res.status(200).send('🤖 Telegram VPS/RDP Store Bot is running.'));
  app.get('/health', (_req, res) => {
    const statusCode = bootStatus.fatal ? 503 : 200;
    res.status(statusCode).json({
      ok: !bootStatus.fatal,
      ready: bootStatus.ready,
      phase: bootStatus.phase,
      error: bootStatus.error || undefined,
      uptime: Math.floor(process.uptime()),
      ts: Date.now(),
    });
  });
  app.get('/ready', (_req, res) => {
    res.status(bootStatus.ready ? 200 : 503).json({
      ok: bootStatus.ready,
      phase: bootStatus.phase,
      error: bootStatus.error || undefined,
      ts: Date.now(),
    });
  });

  // Mount payment callbacks before opening the port. Render may wake a sleeping
  // service exactly when AutoGoPay verifies the URL; mounting early prevents a
  // temporary 404 during database/bot bootstrap. The handler resolves botRef at
  // processing time, after buildBot() has completed.
  app.use('/', webhooks.router(() => botRef));

  httpServer = app.listen(config.port, '0.0.0.0', () => {
    console.log(`✅ HTTP server listening on :${config.port} (boot phase: ${bootStatus.phase})`);
  });

  bootStatus.phase = 'validating_config';
  const missing = validateConfig();
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }

  bootStatus.phase = 'connecting_database';
  await connectDB();

  // Seed defaults (idempotent, safe to run on every boot)
  await Promise.all([
    currencyService.ensureSeed(),
    paymentConfig.ensureSeed(),
    i18n.ensureSeed(),
  ]);
  await i18n.ensureIndonesianDefault();

  // Auto-fill the canonical AutoGoPay callback on Render when the admin has not
  // saved one yet. Existing custom domains always win.
  try {
    const autogopay = require('./payments/autogopay');
    const autoCfg = await paymentConfig.get('autogopay');
    const publicOrigin = process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_URL || config.webhookUrl || '';
    if (!autoCfg.webhookUrl && publicOrigin) {
      const canonical = autogopay.normalizeWebhookUrl(publicOrigin);
      await paymentConfig.update('autogopay', { webhookUrl: canonical });
      console.log('✅ AutoGoPay webhook URL initialized:', canonical);
    }
  } catch (e) {
    console.warn('[boot] AutoGoPay webhook URL init skipped:', e && e.message);
  }

  // Startup check: every Windows Version shown on the user-facing RDP menu
  // must resolve to an installer image mapping. Diagnostic only — logs to
  // console and never blocks boot. See windowsInstaller.validateWindowsVersionMapping.
  try {
    const winInstaller = require('./provision/rdp/windowsInstaller');
    const bootSettings = await getSettings();
    winInstaller.validateWindowsVersionMapping(bootSettings.rdpWindowsVersions || []);
  } catch (e) {
    console.error('[boot] Windows version mapping check error:', e && e.message);
  }

  const bot = buildBot();
  botRef = bot;

  // Attach admin notify service so it can send to admin chats.
  require('./services/adminNotifyService').attachBot(bot);

  // Express download, webhook, and installer endpoints
  // Source ZIP download — updated whenever `downloads/rdp-source.zip` is refreshed.
  app.get('/api/download/rdp-zip', (_req, res) => {
    const zipPath = path.join(__dirname, '..', 'downloads', 'rdp-source.zip');
    if (!fs.existsSync(zipPath)) {
      return res.status(404).json({ ok: false, error: 'rdp-source.zip not found' });
    }
    res.download(zipPath, 'lastupdate-rdp-auto-final.zip');
  });

  // Confhome mirror — minimal live-patch proxy of bin456789/reinstall.
  // Per-order signed mirror used by the Windows credential proof flow.
  // Public origin is auto-detected on Render or may be set explicitly.
  const confhomeMirror = require('./provision/rdp/confhomeMirror');
  app.use(confhomeMirror.MOUNT_PATH, confhomeMirror.router());

  if (config.webhookUrl) {
    const secretPath = `/tg/${bot.secretPathComponent ? bot.secretPathComponent() : 'webhook'}`;
    app.use(express.json());
    app.use(bot.webhookCallback(secretPath));
    await bot.telegram.setWebhook(`${config.webhookUrl}${secretPath}`);
    console.log('✅ Webhook set:', `${config.webhookUrl}${secretPath}`);
  } else {
    await bot.telegram.deleteWebhook().catch(() => {});
    bot.launch();
    console.log('✅ Bot started in long-polling mode');
  }

  // Automatic payment watchers. AutoGoPay remains webhook-first; its watcher
  // only reconciles delayed/missed callbacks so QRIS payment never requires a
  // user to press Cek Status. USDT reads public blockchain data only.
  require('./services/autogopayPaymentWatcher').start(bot);
  require('./payments/cryptotrc20').startWatcher(bot);

  // Shared VPS/RDP provisioning scheduler. Paid orders stay durable in MongoDB
  // while all compatible provider tokens are busy, then resume automatically.
  const provisioningQueue = require('./queues/provisionQueue');
  const queueCapacity = require('./services/provisionQueueCapacityService');
  provisioningQueue.provisionQueue.attachBot(bot);
  await queueCapacity.backfillActiveReservations().catch((error) =>
    console.error('[provision-queue] capacity backfill error:', error && error.message));
  provisioningQueue.restoreQueuedOrders(bot).then((result) => {
    if (result.restored) console.log(`[provision-queue] restored ${result.restored} queued paid order(s)`);
  }).catch((error) => console.error('[provision-queue] restore error:', error && error.message));
  const queuedRestoreTimer = setInterval(() => {
    queueCapacity.cleanupStale().catch((error) =>
      console.error('[provision-queue] capacity cleanup error:', error && error.message));
    provisioningQueue.restoreQueuedOrders(bot).catch((error) =>
      console.error('[provision-queue] periodic restore error:', error && error.message));
  }, 60_000);
  if (typeof queuedRestoreTimer.unref === 'function') queuedRestoreTimer.unref();

  // Periodic jobs
  setInterval(async () => {
    try {
      const s = await getSettings();
      const n = parseInt(s.autoCancelMinutes, 10) || 0;
      if (n > 0) {
        const r = await cancelStaleOrders(n);
        if (r.cancelled > 0) console.log(`⏰ Auto-cancelled ${r.cancelled} stale orders (>${n}min)`);
      }
    } catch (e) { console.error('Auto-cancel cron error:', e.message); }
  }, 60 * 1000);

  // Referral qualification cron — checks pending referrals every hour.
  const rewardService = require('./services/rewardService');
  setInterval(async () => {
    try {
      const r = await rewardService.qualifyPendingReferrals();
      if (r.qualified > 0 || r.rejected > 0) {
        console.log(`🏆 Referral qualification: checked=${r.checked} qualified=${r.qualified} rejected=${r.rejected}`);
      }
    } catch (e) { console.error('Referral qualifier error:', e.message); }
  }, 60 * 60 * 1000);
  rewardService.qualifyPendingReferrals().catch(() => {});
  rewardService.getConfig().catch((e) => console.error('RewardConfig seed:', e.message));

  providerHealth.attachBot(bot);
  providerHealth.startPeriodic(5 * 60 * 1000);
  // Catalog channel auto-updater
  const catalog = require('./services/catalogService');
  catalog.attachBot(bot);
  catalog.startPeriodic(5 * 60 * 1000);
  // First render on boot (in case bot was restarted after changes)
  setTimeout(() => catalog.refreshChannel(bot).catch(() => {}), 5000);
  // Promo scheduler DIHAPUS (revisi 2026-01) — promo tidak lagi berbasis
  // tanggal/jam. Pengumuman promo dipublish langsung saat Admin
  // menekan Buat / Nonaktifkan / Hapus di Promo Center.
  currencyService.startAutoSync(30 * 60 * 1000);

  // VPS Auto Health Check — interval read from Setting.healthCheckIntervalMinutes
  const vpsHealth = require('./health/vpsHealth');
  vpsHealth.attachBot(bot);
  await vpsHealth.start();

  // ═══════════════════════════════════════════════════════════════════════
  // Boot recovery: paid VPS/RDP orders left active after a crash/restart
  // ─────────────────────────────────────────────────────────────────────────
  // Active order state, worker lease, heartbeat, and partial provider context
  // are persisted in MongoDB. A fresh process safely cleans any partial
  // resource and requeues the same paid order without creating a new invoice.
  // ═══════════════════════════════════════════════════════════════════════
  try {
    const providerService = require('./services/providerService');
    const ProviderApi = require('./models/ProviderApi');

    // (1) Stale ProviderApi locks — if lockedAt > 30 min ago, force-unlock so
    //     the pool doesn't drain to zero after a crash.
    try {
      const staleLockCutoff = new Date(Date.now() - 30 * 60 * 1000);
      const staleLocked = await ProviderApi.find({ status: 'LOCKED', lockedAt: { $lt: staleLockCutoff } });
      for (const api of staleLocked) {
        console.warn(`[boot-sweep] force-unlocking stale provider ${api.provider}/${api._id} lockedAt=${api.lockedAt}`);
        await providerService.unlockApi(api._id, { reason: 'boot-sweep: stale lock >30m' });
      }
      if (staleLocked.length) console.log(`[boot-sweep] unlocked ${staleLocked.length} stale provider lock(s)`);
    } catch (e) { console.error('[boot-sweep] provider unlock error:', e && e.message); }

    // (2) Interrupted paid orders are resumed instead of failed. Partial
    // provider resources are cleaned from persisted context first, then the
    // same order is requeued. MongoDB leases prevent duplicate workers.
    const recoveryService = require('./services/provisionRecoveryService');
    const runRecoverySweep = async (label) => {
      const recovery = await recoveryService.recoverInterruptedOrders(bot, { limit: 100 });
      if (recovery.scanned) {
        console.log(`[${label}-recovery] scanned=${recovery.scanned} requeued=${recovery.requeued} pending=${recovery.pending}`);
      }
      return recovery;
    };

    await runRecoverySweep('boot');

    // A process can restart while the previous worker lease is still valid for
    // a few minutes. Run again just after that lease window, then periodically.
    // Live workers continuously heartbeat, so these sweeps only claim genuinely
    // interrupted orders and never duplicate an active provisioning run.
    const delayedRecovery = setTimeout(() => {
      runRecoverySweep('delayed').catch((e) =>
        console.error('[delayed-recovery] error:', e && e.message));
    }, require('./services/provisionLeaseService').LEASE_MS + 10_000);
    if (typeof delayedRecovery.unref === 'function') delayedRecovery.unref();

    const recoveryTimer = setInterval(() => {
      runRecoverySweep('periodic').catch((e) =>
        console.error('[periodic-recovery] error:', e && e.message));
    }, 5 * 60 * 1000);
    if (typeof recoveryTimer.unref === 'function') recoveryTimer.unref();
  } catch (e) { console.error('[boot-sweep] error:', e && e.message); }

  bootStatus.phase = 'ready';
  bootStatus.ready = true;
  console.log('✅ Application bootstrap completed');

  // Keep the remote AutoGoPay dashboard synchronized with the deployed
  // canonical callback. Registration is idempotent and never blocks startup.
  setImmediate(async () => {
    try {
      const cfg = await paymentConfig.get('autogopay');
      if (!cfg.enabled || !cfg.apiKey || !cfg.webhookUrl) return;
      const autogopay = require('./payments/autogopay');
      const result = await autogopay.registerWebhookUrl({ callbackUrl: cfg.webhookUrl });
      if (result.ok) {
        console.log('✅ AutoGoPay callback registered:', result.callbackUrl);
      } else {
        console.warn('[boot] AutoGoPay callback registration failed:', result.error);
      }
    } catch (e) {
      console.warn('[boot] AutoGoPay callback registration error:', e && e.message);
    }
  });

  const shutdown = (signal) => {
    bootStatus.phase = 'stopping';
    bootStatus.ready = false;
    try { bot.stop(signal); } catch (_) {}
    if (httpServer) {
      httpServer.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 5000).unref();
    } else {
      process.exit(0);
    }
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  bootStatus.phase = 'fatal';
  bootStatus.ready = false;
  bootStatus.fatal = true;
  bootStatus.error = err && err.message ? err.message : String(err);
  console.error('❌ Fatal startup error:', err);
  // Keep the HTTP endpoint briefly available so Render logs/health show the
  // actual cause instead of an ambiguous port timeout, then fail the deploy.
  setTimeout(() => process.exit(1), 2000).unref();
});
