const { Telegraf } = require('telegraf');
const { config } = require('./config');
const { attachUser, isAdmin, blockedUserGate, adminOnly } = require('./middlewares/auth');
const { antiSpamCallback } = require('./middlewares/antiSpam');
const { getSettings } = require('./services/settingService');

const { startCommand } = require('./commands/start');
const { adminCommand } = require('./commands/admin');
const { addAdminCommand, removeAdminCommand, listAdminsCommand } = require('./commands/adminManage');

const userHandler = require('./handlers/userHandler');
const orderHandler = require('./handlers/orderHandler');
const adminHandler = require('./handlers/adminHandler');
const adminPhotoHandler = require('./handlers/adminPhotoHandler');
const warrantyClaimHandler = require('./handlers/warrantyClaimHandler');
const { clearSession } = require('./handlers/sessionStore');
const { setPanel } = require('./handlers/adminPanelStore');

function buildBot() {
  const bot = new Telegraf(config.botToken);

  bot.catch((err, ctx) => { console.error('Bot error for', ctx.updateType, err); });

  bot.use(attachUser);
  // Resolve the saved user language and localize every context-bound Telegram
  // response before any menu, animation, or handler runs.
  bot.use(require('./services/i18nService').contextMiddleware());
  // Global access gate: blocked users cannot invoke commands, callbacks, or
  // text flows. Admin accounts always bypass this gate.
  bot.use(blockedUserGate());
  bot.use(antiSpamCallback());
  // No generic animation is run before callback handlers. Real long-running
  // operations (RDP OS pre-check, provisioning, backup, health checks, etc.)
  // keep their dedicated progress UI without delaying ordinary navigation.

  // Track active admin panel message_id on each admin callback so subsequent
  // text/photo inputs can edit that exact message (single-panel UX).
  bot.use(async (ctx, next) => {
    if (ctx.callbackQuery && ctx.callbackQuery.message && ctx.state.isAdmin) {
      const m = ctx.callbackQuery.message;
      setPanel(ctx.from.id, m.chat.id, m.message_id);
    }
    return next();
  });

  // ─── MAINTENANCE MODE GATE ─────────────────────────────────────────────
  // Runs BEFORE join-gate & any user handler. When maintenance is ON, blocks
  // every non-admin, non-tester user. First-time /start users spawn a
  // "Permintaan Tester" card to admins instead of getting immediate access.
  // Admin panel & admin actions ALWAYS pass. Tester approval callbacks also
  // pass (admin-only, adminGuard enforces auth on the handler side).
  const maintenanceSvc = require('./services/maintenanceService');
  const maintenanceH = require('./handlers/maintenanceHandler');
  bot.use(async (ctx, next) => {
    if (!ctx.from) return next();
    if (ctx.state.isAdmin) return next();
    let mstate;
    try { mstate = await maintenanceSvc.getState(); }
    catch (_) { return next(); }
    if (!mstate || !mstate.enabled) return next();
    // Tester bypass.
    const isTester = (mstate.testers || []).some(t => String(t.telegramId) === String(ctx.from.id));
    if (isTester) return next();

    // ── User is BLOCKED. Decide response type ──
    // 1) First-time /start → fire tester request card to admins, notify user.
    const isStart = ctx.message && typeof ctx.message.text === 'string'
      && /^\/start(\s|$|@)/i.test(ctx.message.text);
    if (isStart) {
      const isFirstTime = Boolean(ctx.state && ctx.state.isNewUser);
      try { require('./services/adminNotifyService').notifyStart(ctx.from, isFirstTime); } catch (_) {}
      const alreadyRejected = (mstate.rejected || []).some(r => String(r) === String(ctx.from.id));
      const alreadyPending  = (mstate.requests || []).some(r => String(r.telegramId) === String(ctx.from.id));
      // attachUser records whether this update created the account before the
      // upsert fills firstSeenAt, so maintenance mode can still distinguish a
      // genuine first visit from a returning member.
      if (isFirstTime && !alreadyRejected && !alreadyPending) {
        try { await maintenanceH.fireTesterRequest(bot, ctx.from); } catch (_) {}
        try {
          await ctx.reply(
`🛠 *BOT SEDANG MAINTENANCE*

Halo, Bot saat ini sedang dalam tahap Maintenance.
Permintaan Anda untuk menjadi *Tester* telah dikirim ke Admin.

Mohon tunggu keputusan Admin.
Terima kasih.`,
            { parse_mode: 'Markdown' });
        } catch (_) {}
        return;
      }
      if (alreadyRejected) {
        try {
          await ctx.reply(
`Maaf.

Saat ini Bot masih dalam tahap Maintenance.
Admin belum mengizinkan Anda menjadi Tester.
Silakan tunggu hingga Maintenance selesai.`,
            { parse_mode: 'Markdown' });
        } catch (_) {}
        return;
      }
      // Fallthrough: pending or existing user → show generic maintenance msg.
    }
    // 2) All other interactions (menu callbacks, text, photos, etc.) — show
    //    maintenance card. For callbacks, also answer the query so the button
    //    doesn't spin forever.
    try {
      const msg = maintenanceSvc.buildUserMessage(mstate);
      if (ctx.callbackQuery) {
        await ctx.answerCbQuery('🛠 Bot sedang Maintenance', { show_alert: true }).catch(() => {});
      } else {
        await ctx.reply(msg, { parse_mode: 'Markdown' });
      }
    } catch (_) {}
    return;
  });

  // Join-gate middleware: block non-admin users until they joined required channels
  bot.use(async (ctx, next) => {
    if (!ctx.from || ctx.state.isAdmin) return next();
    // Allow gate recheck callback through
    const data = ctx.callbackQuery && ctx.callbackQuery.data;
    if (data && data.startsWith('joingate:')) return next();
    try {
      const s = await getSettings();
      const enabled = (s.joinGateEnabled || 'off') === 'on';
      const channels = Array.isArray(s.requiredChannels) ? s.requiredChannels : [];
      if (!enabled || !channels.length) return next();
      const blocked = await isUserBlocked(bot, channels, ctx.from.id);
      if (blocked) {
        await userHandler.renderJoinGate(ctx);
        if (ctx.callbackQuery) { try { await ctx.answerCbQuery('Mohon join channel terlebih dahulu', { show_alert: true }); } catch (_) {} }
        return;
      }
    } catch (e) { console.error('Gate check error:', e.message); }
    return next();
  });

  // Read-only navigation buttons acknowledge immediately and render in
  // parallel. This is registered after access/maintenance/join gates so their
  // alerts remain authoritative.
  bot.use(require('./middlewares/instantCallbackAck').instantCallbackAck());

  bot.start(startCommand);
  bot.command('admin', adminOnly(), adminCommand);
  bot.command('addadmin', addAdminCommand);
  bot.command('removeadmin', removeAdminCommand);
  bot.command('listadmins', listAdminsCommand);

  bot.action('noop', async (ctx) => { await ctx.answerCbQuery().catch(()=>{}); });

  // ===== USER =====
  bot.action('menu:home', async (ctx) => { clearSession(ctx.from.id); await userHandler.renderHome(ctx); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action('menu:vps', async (ctx) => { await orderHandler.handlePurchaseTermsStart(ctx, 'vps'); });
  bot.action('menu:rdp', async (ctx) => { await orderHandler.handlePurchaseTermsStart(ctx, 'rdp'); });
  bot.action(/^terms:agree:(vps|rdp)$/, async (ctx) => {
    await orderHandler.handlePurchaseTermsDecision(ctx, true, ctx.match[1]);
  });
  bot.action('terms:decline', async (ctx) => {
    await orderHandler.handlePurchaseTermsDecision(ctx, false);
  });
  bot.action('menu:orders', async (ctx) => { await userHandler.renderOrders(ctx); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action('menu:claim', async (ctx) => { clearSession(ctx.from.id); await warrantyClaimHandler.renderUserHome(ctx, 1); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action(/^claim:user:(\d+)$/, async (ctx) => { await warrantyClaimHandler.renderUserHome(ctx, Number(ctx.match[1])); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action(/^claim:pick:([a-f0-9]+):(\d+)$/, async (ctx) => { await warrantyClaimHandler.renderUserConfirm(ctx, ctx.match[1], Number(ctx.match[2])); });
  bot.action(/^claim:submit:([a-f0-9]+):(\d+)$/, async (ctx) => { await warrantyClaimHandler.submitUserClaim(ctx, ctx.match[1], Number(ctx.match[2])); });
  bot.action(/^claim:status:([a-f0-9]+):(\d+)$/, async (ctx) => { await warrantyClaimHandler.renderUserStatus(ctx, ctx.match[1], Number(ctx.match[2])); await ctx.answerCbQuery().catch(()=>{}); });
  // Backwards compatibility for old inline messages. The main menu no longer
  // exposes CS Admin; new claims are handled entirely inside the bot.
  bot.action('menu:contact', async (ctx) => { await userHandler.renderContact(ctx); await ctx.answerCbQuery().catch(()=>{}); });

  bot.action(/^tier:(vps|rdp):(low|basic|medium)$/, async (ctx) => {
    await userHandler.renderTierProducts(ctx, ctx.match[1], ctx.match[2]);
    await ctx.answerCbQuery().catch(()=>{});
  });

  bot.action(/^spec:(vps|rdp):(low|basic|medium):([123])$/, async (ctx) => {
    await orderHandler.handleSpecSelect(ctx, ctx.match[1], ctx.match[2], ctx.match[3]);
  });
  bot.action(/^reg:(\d+)$/, async (ctx) => { await orderHandler.handleRegionSelect(ctx, parseInt(ctx.match[1], 10)); });
  bot.action(/^osf:(\d+)$/, async (ctx) => { await orderHandler.handleOsFamilySelect(ctx, parseInt(ctx.match[1], 10)); });
  bot.action(/^osv:(\d+)$/, async (ctx) => { await orderHandler.handleVpsOsVersionSelect(ctx, parseInt(ctx.match[1], 10)); });
  bot.action(/^rdpv:(\d+)$/, async (ctx) => { await orderHandler.handleRdpVersionSelect(ctx, parseInt(ctx.match[1], 10)); });
  bot.action('rdpcheck:refresh', async (ctx) => { await orderHandler.handleRdpAvailabilityRefresh(ctx); });
  bot.action(/^back:(region|osf|osv|rdpv|auth)$/, async (ctx) => { await orderHandler.handleBack(ctx, ctx.match[1]); });
  bot.action(/^am:(password|ssh)$/, async (ctx) => { await orderHandler.handleAuthMethodSelect(ctx, ctx.match[1]); });
  bot.action('confirm:order', async (ctx) => { await orderHandler.handleConfirmOrder(ctx); });

  bot.action(/^order:([a-f0-9]+)$/, async (ctx) => { await userHandler.renderOrderDetail(ctx, ctx.match[1]); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action(/^payment:open:([a-f0-9]+)$/, async (ctx) => { await userHandler.renderPayment(ctx, ctx.match[1]); await ctx.answerCbQuery().catch(()=>{}); });
  // Backward compatibility only for status buttons sent by older deployments.
  bot.action(/^pay:([a-f0-9]+)$/, async (ctx) => { await userHandler.handleCheckStatus(ctx, ctx.match[1], bot); });
  bot.action(/^queue:check:([a-f0-9]+)$/, async (ctx) => {
    await require('./services/provisionQueueUxService').refreshFromCallback(ctx, ctx.match[1]);
  });
  bot.action(/^crypto:(address|amount):([a-f0-9]+)$/, async (ctx) => { await userHandler.handleCryptoCopy(ctx, ctx.match[1], ctx.match[2]); });
  bot.action(/^cancel:([a-f0-9]+)$/, async (ctx) => { await orderHandler.handleCancel(ctx, ctx.match[1]); });
  bot.action(/^pm:(autogopay|cryptotrc20):([a-f0-9]+)$/, async (ctx) => { await orderHandler.handlePickMethod(ctx, ctx.match[1], ctx.match[2]); });
  bot.action(/^chgmethod:([a-f0-9]+)$/, async (ctx) => { await orderHandler.handleChangeMethod(ctx, ctx.match[1]); });
  bot.action('joingate:check', async (ctx) => {
    try {
      const s = await getSettings();
      const channels = Array.isArray(s.requiredChannels) ? s.requiredChannels : [];
      const blocked = await isUserBlocked(bot, channels, ctx.from.id);
      if (blocked) {
        await ctx.answerCbQuery('❌ Anda belum join semua channel', { show_alert: true }).catch(()=>{});
        return userHandler.renderJoinGate(ctx);
      }
      await ctx.answerCbQuery('✅ Verifikasi berhasil').catch(()=>{});
      return userHandler.renderHome(ctx);
    } catch (e) { await ctx.answerCbQuery('Error: ' + e.message, { show_alert: true }).catch(()=>{}); }
  });

  // ===== ADMIN =====
  const adminGuard = adminOnly();

  bot.action('a:home', adminGuard, async (ctx) => { clearSession(ctx.from.id); await adminHandler.renderAdminHome(ctx); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action('a:close', adminGuard, async (ctx) => { clearSession(ctx.from.id); try { await ctx.deleteMessage(); } catch(_) {} await ctx.answerCbQuery('Ditutup').catch(()=>{}); });
  bot.action('a:dashboard', adminGuard, async (ctx) => { await adminHandler.renderDashboard(ctx); await ctx.answerCbQuery().catch(()=>{}); });

  // Central per-invoice warranty/replace queue.
  bot.action(/^a:claim:list:(\d+)$/, adminGuard, async (ctx) => {
    clearSession(ctx.from.id);
    await warrantyClaimHandler.renderAdminQueue(ctx, Number(ctx.match[1]));
  });
  bot.action(/^a:claim:d:([a-f0-9]+):(\d+)$/, adminGuard, async (ctx) => {
    clearSession(ctx.from.id);
    await warrantyClaimHandler.renderAdminDetail(ctx, ctx.match[1], Number(ctx.match[2]));
  });
  bot.action(/^a:claim:proc:([a-f0-9]+):(\d+)$/, adminGuard, async (ctx) => {
    await warrantyClaimHandler.processAdminClaim(ctx, ctx.match[1], Number(ctx.match[2]));
  });
  bot.action(/^a:claim:input:([a-f0-9]+):(\d+)$/, adminGuard, async (ctx) => {
    await warrantyClaimHandler.startCredentialInput(ctx, ctx.match[1], Number(ctx.match[2]));
  });
  bot.action(/^a:claim:send:([a-f0-9]+):(\d+)$/, adminGuard, async (ctx) => {
    await warrantyClaimHandler.sendCredentialToUser(ctx, ctx.match[1], Number(ctx.match[2]));
  });
  bot.action(/^a:claim:resend:([a-f0-9]+):(\d+)$/, adminGuard, async (ctx) => {
    await warrantyClaimHandler.resendClaim(ctx, ctx.match[1], Number(ctx.match[2]));
  });
  bot.action(/^a:claim:reject:([a-f0-9]+):(\d+)$/, adminGuard, async (ctx) => {
    await warrantyClaimHandler.startRejectInput(ctx, ctx.match[1], Number(ctx.match[2]));
  });


  // Compact Admin Control Center sections. These routes only reorganize the
  // existing panel; the destination callbacks and business logic are unchanged.
  const renderAdminSection = async (ctx, title, description, keyboardFactory) => {
    const { safeEditText } = require('./utils/safeEdit');
    await safeEditText(ctx, `${title}\n\n${description}`, {
      parse_mode: 'Markdown',
      ...keyboardFactory(),
    });
    await ctx.answerCbQuery().catch(()=>{});
  };
  bot.action('a:section:product', adminGuard, async (ctx) => {
    const { productSectionMenu } = require('./keyboards/admin');
    await renderAdminSection(ctx, '📦 *PRODUK & KONTEN*', 'Kelola harga, spesifikasi, daftar OS, banner, caption, dan tampilan home.', productSectionMenu);
  });
  bot.action('a:section:service', adminGuard, async (ctx) => {
    const { serviceSectionMenu } = require('./keyboards/admin');
    await renderAdminSection(ctx, '🖥 *LAYANAN & PROVIDER*', 'Pantau VPS/RDP, provider, token, dan kapasitas realtime dari pool yang sama.', serviceSectionMenu);
  });
  bot.action('a:section:customer', adminGuard, async (ctx) => {
    const { customerSectionMenu } = require('./keyboards/admin');
    await renderAdminSection(ctx, '👥 *USER & TRANSAKSI*', 'Kelola user, pembayaran, dan program reward.', customerSectionMenu);
  });
  bot.action('a:section:engagement', adminGuard, async (ctx) => {
    const { engagementSectionMenu } = require('./keyboards/admin');
    await renderAdminSection(ctx, '📣 *PROMOSI & NOTIFIKASI*', 'Kelola promo, broadcast, serta waktu auto-delete notifikasi.', engagementSectionMenu);
  });
  bot.action('a:section:system', adminGuard, async (ctx) => {
    const { systemSectionMenu } = require('./keyboards/admin');
    await renderAdminSection(ctx, '⚙️ *SISTEM & TOOLS*', 'Maintenance, settings, enterprise tools, dan pengelolaan database.', systemSectionMenu);
  });

  bot.action('a:banner:menu', adminGuard, async (ctx) => { await adminHandler.showBannerMenu(ctx); });
  bot.action(/^a:banner:(home|payment|orders|vpsLow|vpsBasic|vpsMedium|rdpLow|rdpBasic|rdpMedium)$/, adminGuard, async (ctx) => {
    await adminHandler.startEditBanner(ctx, ctx.match[1]);
  });

  bot.action('a:caption:menu', adminGuard, async (ctx) => { await adminHandler.showCaptionMenu(ctx); });
  bot.action(/^a:caption:(home|payment|orders|vpsLow|vpsBasic|vpsMedium|rdpLow|rdpBasic|rdpMedium|contactAdmin|joinChannel|successPayment|rejectPayment|processingOrder)$/, adminGuard, async (ctx) => {
    await adminHandler.startEditCaption(ctx, ctx.match[1]);
  });

  bot.action('a:price:menu', adminGuard, async (ctx) => { await adminHandler.showPriceMenu(ctx); });
  bot.action(/^a:price:c:(vps|rdp)$/, adminGuard, async (ctx) => { await adminHandler.showPriceTierMenu(ctx, ctx.match[1]); });
  bot.action(/^a:price:t:(vps|rdp):(low|basic|medium)$/, adminGuard, async (ctx) => { await adminHandler.showPriceSlotMenu(ctx, ctx.match[1], ctx.match[2]); });
  bot.action(/^a:price:e:(vps|rdp):(low|basic|medium):([123])$/, adminGuard, async (ctx) => {
    await adminHandler.startEditPrice(ctx, ctx.match[1], ctx.match[2], ctx.match[3]);
  });
  bot.action('a:spec:menu', adminGuard, async (ctx) => { await adminHandler.showSpecMenu(ctx); });
  bot.action(/^a:spec:e:(vps|rdp):([123])$/, adminGuard, async (ctx) => {
    await adminHandler.startEditSpec(ctx, ctx.match[1], ctx.match[2]);
  });

  bot.action('a:broadcast', adminGuard, async (ctx) => { await adminHandler.startBroadcast(ctx); });
  bot.action('a:broadcast:toggle', adminGuard, async (ctx) => { await adminHandler.toggleBroadcastTranslation(ctx); });
  bot.action('a:broadcast:retry', adminGuard, async (ctx) => { await adminHandler.retryBroadcastTranslation(ctx); });
  bot.action('a:broadcast:edit-en', adminGuard, async (ctx) => { await adminHandler.startEditBroadcastEnglish(ctx); });
  bot.action('a:broadcast:send', adminGuard, async (ctx) => { await adminHandler.sendBroadcastDraft(ctx, bot); });
  bot.action('a:broadcast:cancel', adminGuard, async (ctx) => { await adminHandler.cancelBroadcast(ctx); });

  // List / Region / OS / Version editor
  bot.action('a:list:menu', adminGuard, async (ctx) => { await adminHandler.showListMenu(ctx); });
  bot.action(/^a:list:(vpsRegions|rdpRegions|vpsOsFamilies|rdpWindowsVersions|rdpLinuxVersions)$/, adminGuard, async (ctx) => {
    await adminHandler.startEditList(ctx, ctx.match[1]);
  });
  bot.action('a:rdpstatus:menu', adminGuard, async (ctx) => { await adminHandler.showRdpOsStatusMenu(ctx); });
  bot.action(/^a:rdpstatus:(w|l):(\d+)$/, adminGuard, async (ctx) => {
    await adminHandler.toggleRdpOsStatus(ctx, ctx.match[1], parseInt(ctx.match[2], 10));
  });
  bot.action('a:osv:menu', adminGuard, async (ctx) => { await adminHandler.showOsvFamilyMenu(ctx); });
  bot.action(/^a:osv:fam:(\d+)$/, adminGuard, async (ctx) => { await adminHandler.startEditOsVersions(ctx, parseInt(ctx.match[1], 10)); });
  bot.action(/^a:txt:(tierWarrantyLow|tierWarrantyBasic|tierWarrantyMedium)$/, adminGuard, async (ctx) => {
    await adminHandler.startEditText(ctx, ctx.match[1]);
  });
  // Replace Text — PER PAKET (VPS/RDP × LOW/BASIC/MEDIUM). Menggunakan tombol
  // "🔁 Replace Text" yang sudah ada; callback lama a:txt:tierReplace diarahkan
  // ke menu baru agar link/pesan lama tetap kompatibel.
  bot.action('a:rep:menu', adminGuard, async (ctx) => { await adminHandler.showReplaceMenu(ctx); });
  bot.action('a:txt:tierReplace', adminGuard, async (ctx) => { await adminHandler.showReplaceMenu(ctx); });
  bot.action(/^a:rep:e:(vps|rdp):(low|basic|medium)$/, adminGuard, async (ctx) => {
    await adminHandler.startEditReplace(ctx, ctx.match[1], ctx.match[2]);
  });

  // Manual approve/reject removed — payments are fully automated via webhooks.
  bot.action(/^a:success:([a-f0-9]+)$/, adminGuard, async (ctx) => { await adminHandler.handleMarkSuccess(ctx, ctx.match[1], bot); });
  bot.action(/^a:cred:([a-f0-9]+)$/, adminGuard, async (ctx) => { await adminHandler.startSendCredentials(ctx, ctx.match[1]); });

  // Advanced settings
  bot.action('a:adv:menu', adminGuard, async (ctx) => { await adminHandler.showAdvancedMenu(ctx); });
  bot.action('a:autocancel', adminGuard, async (ctx) => { await adminHandler.startEditAutoCancel(ctx); });

  // Notification auto-delete settings (seconds)
  const renderNotificationSettings = async (ctx) => {
    const settings = await require('./services/settingService').getSettings();
    const { notificationSettingsMenu } = require('./keyboards/admin');
    const { safeEditText } = require('./utils/safeEdit');
    const userTtl = Number.isInteger(Number(settings.userNotifyTTL)) ? Number(settings.userNotifyTTL) : 3;
    const adminTtl = Number.isInteger(Number(settings.adminNotifyTTL)) ? Number(settings.adminNotifyTTL) : 30;
    const show = (n) => n === 0 ? '∞ (tidak dihapus)' : `${n} detik`;
    await safeEditText(ctx,
      `🔔 *PENGATURAN NOTIFIKASI*\n\n👥 Auto-delete notifikasi user: *${show(userTtl)}*\n👑 Auto-delete notifikasi admin: *${show(adminTtl)}*\n\n_Semua nilai menggunakan hitungan detik. Broadcast manual dan promo tidak dihapus otomatis. Kredensial serta progress privat juga tetap tersimpan._`,
      { parse_mode: 'Markdown', ...notificationSettingsMenu({ userNotifyTTL: userTtl, adminNotifyTTL: adminTtl }) });
    await ctx.answerCbQuery().catch(()=>{});
  };

  const renderTtlMenu = async (ctx, target) => {
    const settings = await require('./services/settingService').getSettings();
    const { ttlOptionsMenu } = require('./keyboards/admin');
    const { safeEditText } = require('./utils/safeEdit');
    const field = target === 'admin' ? 'adminNotifyTTL' : 'userNotifyTTL';
    const fallback = target === 'admin' ? 30 : 3;
    const raw = Number(settings[field]);
    const current = Number.isInteger(raw) && raw >= 0 ? raw : fallback;
    const title = target === 'admin' ? 'AUTO-DELETE NOTIFIKASI ADMIN' : 'AUTO-DELETE NOTIFIKASI USER';
    const description = target === 'admin'
      ? 'Notifikasi aktivitas yang dikirim ke chat admin.'
      : 'Berlaku untuk resi publik, katalog, dan maintenance. Broadcast manual dan promo selalu tersimpan.';
    await safeEditText(ctx,
      `🔔 *${title}*\n\nSaat ini: *${current === 0 ? '∞ (tidak dihapus)' : current + ' detik'}*\n\n${description}\n\nPilih preset atau masukkan jumlah detik sendiri.`,
      { parse_mode: 'Markdown', ...ttlOptionsMenu({ current, target }) });
    await ctx.answerCbQuery().catch(()=>{});
  };

  const setTtl = async (ctx, target, seconds) => {
    const field = target === 'admin' ? 'adminNotifyTTL' : 'userNotifyTTL';
    await require('./services/settingService').updateSetting({ [field]: seconds });
    await ctx.answerCbQuery(`✅ ${seconds === 0 ? 'Tidak dihapus' : seconds + ' detik'}`).catch(()=>{});
    return renderTtlMenu(ctx, target);
  };

  const startCustomTtl = async (ctx, target) => {
    const { openInputSession } = require('./handlers/sessionStore');
    const { cancelKb } = require('./keyboards/admin');
    const { safeEditText } = require('./utils/safeEdit');
    openInputSession(ctx, {
      action: target === 'admin' ? 'admin_admin_notify_ttl' : 'admin_user_notify_ttl',
      returnTo: target === 'admin' ? 'a:adminnotifttl:menu' : 'a:usernotifttl:menu',
    });
    await safeEditText(ctx,
      `✏️ *MASUKKAN WAKTU AUTO-DELETE*\n\nKirim angka bulat dalam hitungan *detik* (0–86400).\n\nContoh: \`3\` = 3 detik\n\`0\` = tidak dihapus`,
      { parse_mode: 'Markdown', ...cancelKb('a:notify:menu') });
    await ctx.answerCbQuery().catch(()=>{});
  };

  bot.action('a:notify:menu', adminGuard, renderNotificationSettings);
  bot.action('a:usernotifttl:menu', adminGuard, async (ctx) => renderTtlMenu(ctx, 'user'));
  bot.action(/^a:usernotifttl:set:(\d+)$/, adminGuard, async (ctx) => {
    const seconds = parseInt(ctx.match[1], 10);
    if (seconds < 0 || seconds > 86_400) return ctx.answerCbQuery('❌ Nilai tidak valid', { show_alert: true });
    return setTtl(ctx, 'user', seconds);
  });
  bot.action('a:usernotifttl:custom', adminGuard, async (ctx) => startCustomTtl(ctx, 'user'));

  bot.action('a:adminnotifttl:menu', adminGuard, async (ctx) => renderTtlMenu(ctx, 'admin'));
  bot.action(/^a:adminnotifttl:set:(\d+)$/, adminGuard, async (ctx) => {
    const seconds = parseInt(ctx.match[1], 10);
    if (seconds < 0 || seconds > 86_400) return ctx.answerCbQuery('❌ Nilai tidak valid', { show_alert: true });
    return setTtl(ctx, 'admin', seconds);
  });
  bot.action('a:adminnotifttl:custom', adminGuard, async (ctx) => startCustomTtl(ctx, 'admin'));

  // Legacy callbacks remain valid for already-open admin messages.
  bot.action('a:notifttl:menu', adminGuard, async (ctx) => renderTtlMenu(ctx, 'admin'));
  bot.action(/^a:notifttl:set:(\d+)$/, adminGuard, async (ctx) => {
    const seconds = parseInt(ctx.match[1], 10);
    if (seconds < 0 || seconds > 86_400) return ctx.answerCbQuery('❌ Nilai tidak valid', { show_alert: true });
    return setTtl(ctx, 'admin', seconds);
  });
  bot.action('a:receipt', adminGuard, async (ctx) => { await adminHandler.startEditReceiptChannel(ctx); });
  bot.action('a:receipt:clear', adminGuard, async (ctx) => {
    await require('./services/settingService').updateSetting({ receiptChannel: '' });
    const { clearSession } = require('./handlers/sessionStore');
    clearSession(ctx.from.id);
    await ctx.answerCbQuery('✅ Data channel lama dibersihkan; resi tetap dikirim ke user');
    await adminHandler.showAdvancedMenu(ctx);
  });
  bot.action('a:catalog:menu', adminGuard, async (ctx) => { await adminHandler.showCatalogMenu(ctx); });
  bot.action('a:catalog:set', adminGuard, async (ctx) => { await adminHandler.startEditCatalogChannel(ctx); });
  bot.action('a:catalog:refresh', adminGuard, async (ctx) => { await adminHandler.refreshCatalogNow(ctx); });
  bot.action('a:catalog:reset', adminGuard, async (ctx) => { await adminHandler.resetCatalogMessageId(ctx); });
  // Stock remains live availability data for purchase menus.

  // ═══ DATABASE MANAGER (Super Admin) ═══════════════════════════════════
  // NOTE: adminGuard already gates by adminIds. All DB ops are executed on
  // the ACTIVE mongoose connection or an isolated secondary connection —
  // migration never touches the active connection until explicit "Ya".
  const dbAdmin = require('./handlers/dbAdminHandler');
  bot.action('a:db:menu',         adminGuard, async (ctx) => dbAdmin.showMenu(ctx));
  bot.action('a:db:status',       adminGuard, async (ctx) => dbAdmin.showStatus(ctx));
  bot.action('a:db:test:ask',     adminGuard, async (ctx) => dbAdmin.askUri(ctx, 'test'));
  bot.action('a:db:migrate:ask',  adminGuard, async (ctx) => dbAdmin.askUri(ctx, 'migrate'));
  bot.action('a:db:migrate:force',adminGuard, async (ctx) => dbAdmin.forceMigrate(ctx));
  bot.action('a:db:switch:yes',   adminGuard, async (ctx) => dbAdmin.confirmSwitch(ctx));
  bot.action('a:db:backup',       adminGuard, async (ctx) => dbAdmin.doBackup(ctx));
  bot.action('a:db:restore:list', adminGuard, async (ctx) => dbAdmin.showRestoreList(ctx));
  bot.action(/^a:db:restore:go:(.+)$/, adminGuard, async (ctx) => dbAdmin.doRestore(ctx, ctx.match[1]));

  // Content grouping
  bot.action('a:content:menu', adminGuard, async (ctx) => {
    const { contentMenu } = require('./keyboards/admin');
    const { safeEditText } = require('./utils/safeEdit');
    await safeEditText(ctx, '🎨 *CONTENT MANAGEMENT*\n\nPilih Banner atau Caption:', { parse_mode: 'Markdown', ...contentMenu() });
    await ctx.answerCbQuery().catch(()=>{});
  });

  // ===== 🏠 Kelola Home (edit realtime — no restart) =====
  // Simplified 2026-01: caption home hanya STATUS + STOCK + prompt. Field
  // homeTitle/Subtitle/Footer sudah tidak dirender → tombolnya dibuang, dan
  // regex callback dipersempit ke {homeMenuPrompt, homeActivationOverride}.
  bot.action('a:home:mgr', adminGuard, async (ctx) => {
    const { homeManageMenu } = require('./keyboards/admin');
    const { safeEditText } = require('./utils/safeEdit');
    const s = await require('./services/settingService').getSettings();
    const preview = [
      `*Menu Prompt:* ${s.homeMenuPrompt || '_(kosong)_'}`,
      `*Override Aktivasi:* ${s.homeActivationOverride || '_(otomatis dari catalog)_'}`,
    ].join('\n');
    await safeEditText(ctx,
      `🏠 *KELOLA HOME*\n\nCaption home ringkas: hanya STATUS LAYANAN + STOCK + prompt menu. Banner tetap fokus.\n\n${preview}`,
      { parse_mode: 'Markdown', ...homeManageMenu() });
    await ctx.answerCbQuery().catch(()=>{});
  });
  bot.action(/^a:home:e:(homeMenuPrompt|homeActivationOverride)$/, adminGuard, async (ctx) => {
    const field = ctx.match[1];
    const LABELS = {
      homeMenuPrompt: 'Teks Menu Prompt', homeActivationOverride: 'Override Estimasi Aktivasi',
    };
    const { safeEditText } = require('./utils/safeEdit');
    const { cancelKb } = require('./keyboards/admin');
    const { openInputSession } = require('./handlers/sessionStore');
    const s = await require('./services/settingService').getSettings();
    openInputSession(ctx, { action: 'admin_edit_caption', field, label: LABELS[field], returnTo: 'a:home:mgr' });
    const cur = String(s[field] || '').slice(0, 400);
    await safeEditText(ctx,
      `✏️ *EDIT ${LABELS[field].toUpperCase()}*\n\nSaat ini:\n\`\`\`\n${cur || '(kosong)'}\n\`\`\`\n\nKirim *teks baru* (Markdown didukung). Kirim tanda \`-\` untuk mengosongkan.`,
      { parse_mode: 'Markdown', ...cancelKb('a:home:mgr') });
    await ctx.answerCbQuery().catch(()=>{});
  });

  // ═══════════════════════════════════════════════════════════════════
  // 🎉 Promo Center — SIMPLIFIED (revisi 2026-01)
  // ─────────────────────────────────────────────────────────────────────
  // Callback routes:
  //   a:promo:home                → landing menu
  //   a:promo:list:active         → Status Promo (aktif)
  //   a:promo:list:inactive       → Non-Aktif list
  //   a:promo:list:all            → semua promo
  //   a:promo:add                 → wizard buat promo
  //   a:promo:add:voucher         → wizard buat voucher
  //   a:promo:edit:list           → pilih promo untuk edit
  //   a:promo:del:list            → pilih promo untuk hapus
  //   a:promo:d:<id>              → detail promo
  //   a:promo:edit:<id>           → menu edit field per promo
  //   a:promo:ef:<id>:<field>     → mulai edit satu field
  //   a:promo:tog:<id>            → toggle enabled
  //   a:promo:del:<id>            → konfirmasi hapus
  //   a:promo:delok:<id>          → hapus permanen
  // ═══════════════════════════════════════════════════════════════════
  const promoHandler = require('./handlers/promoAdminHandler');
  bot.action('a:promo:home',        adminGuard, (ctx) => promoHandler.showHome(ctx));
  bot.action('a:promo:list:active', adminGuard, (ctx) => promoHandler.showList(ctx, 'active'));
  bot.action('a:promo:list:inactive', adminGuard, (ctx) => promoHandler.showList(ctx, 'inactive'));
  bot.action('a:promo:list:all',    adminGuard, (ctx) => promoHandler.showList(ctx, 'all'));
  bot.action('a:promo:add',         adminGuard, (ctx) => promoHandler.startAdd(ctx, false));
  bot.action('a:promo:add:voucher', adminGuard, (ctx) => promoHandler.startAdd(ctx, true));
  bot.action('a:promo:edit:list',   adminGuard, (ctx) => promoHandler.showEditList(ctx));
  bot.action('a:promo:del:list',    adminGuard, (ctx) => promoHandler.showDeleteList(ctx));
  bot.action(/^a:promo:d:([a-f0-9]{24})$/i,           adminGuard, (ctx) => promoHandler.showDetail(ctx, ctx.match[1]));
  bot.action(/^a:promo:edit:([a-f0-9]{24})$/i,        adminGuard, (ctx) => promoHandler.startEdit(ctx, ctx.match[1]));
  bot.action(/^a:promo:ef:([a-f0-9]{24}):(name|description|type|value|targets)$/i,
                                                       adminGuard, (ctx) => promoHandler.startEditField(ctx, ctx.match[1], ctx.match[2]));
  bot.action(/^a:promo:tog:([a-f0-9]{24})$/i,          adminGuard, (ctx) => promoHandler.toggle(ctx, ctx.match[1]));
  bot.action(/^a:promo:del:([a-f0-9]{24})$/i,          adminGuard, (ctx) => promoHandler.confirmDel(ctx, ctx.match[1]));
  bot.action(/^a:promo:delok:([a-f0-9]{24})$/i,        adminGuard, (ctx) => promoHandler.doDelete(ctx, ctx.match[1]));

  // User Management: search, block/unblock, and safe profile deletion.
  const userMgmt = require('./handlers/userManagementHandler');
  bot.action('a:users:menu', adminGuard, async (ctx) => userMgmt.renderMenu(ctx, 1));
  bot.action(/^a:users:list:(\d+)$/, adminGuard, async (ctx) => userMgmt.renderMenu(ctx, parseInt(ctx.match[1], 10)));
  bot.action(/^a:users:d:([a-f0-9]{24})$/i, adminGuard, async (ctx) => userMgmt.renderDetail(ctx, ctx.match[1]));
  bot.action(/^a:users:block:([a-f0-9]{24})$/i, adminGuard, async (ctx) => userMgmt.toggleBlock(ctx, ctx.match[1]));
  bot.action(/^a:users:delete:([a-f0-9]{24})$/i, adminGuard, async (ctx) => userMgmt.confirmDelete(ctx, ctx.match[1]));
  bot.action(/^a:users:deleteok:([a-f0-9]{24})$/i, adminGuard, async (ctx) => userMgmt.deleteUser(ctx, ctx.match[1]));
  bot.action('a:users:search', adminGuard, userMgmt.startSearch);

  // Credential Manager settings
  bot.action('a:credmgr:menu', adminGuard, async (ctx) => {
    const s = await require('./services/settingService').getSettings();
    const { credMgrMenu } = require('./keyboards/admin');
    const { safeEditText } = require('./utils/safeEdit');
    await safeEditText(ctx,
`🔐 *CREDENTIAL MANAGER*

Password Length : *${s.passwordLength || 12}* karakter
Exclude Ambig.  : ${(s.passwordExcludeAmbiguous || 'on') === 'on' ? '✅ Ya' : '❌ Tidak'}

_Password otomatis di-generate saat user memilih Password Mode dan digunakan konsisten selama provisioning._`,
      { parse_mode: 'Markdown', ...credMgrMenu(s) });
    await ctx.answerCbQuery().catch(()=>{});
  });
  bot.action(/^a:credmgr:len:(\d+)$/, adminGuard, async (ctx) => {
    const n = parseInt(ctx.match[1], 10);
    if (![8,10,12,16,24].includes(n)) { await ctx.answerCbQuery('Nilai tidak valid', { show_alert: true }); return; }
    await require('./services/settingService').updateSetting({ passwordLength: n });
    await ctx.answerCbQuery(`✅ Panjang → ${n} karakter`);
    // Re-render
    ctx.callbackQuery.data = 'a:credmgr:menu';
    // manual re-trigger
    const s = await require('./services/settingService').getSettings();
    const { credMgrMenu } = require('./keyboards/admin');
    const { safeEditText } = require('./utils/safeEdit');
    await safeEditText(ctx,
      `🔐 *CREDENTIAL MANAGER*\n\nPassword Length : *${s.passwordLength}* karakter\nExclude Ambig.  : ${(s.passwordExcludeAmbiguous || 'on') === 'on' ? '✅ Ya' : '❌ Tidak'}`,
      { parse_mode: 'Markdown', ...credMgrMenu(s) });
  });
  bot.action('a:credmgr:amb', adminGuard, async (ctx) => {
    const s = await require('./services/settingService').getSettings();
    const next = (s.passwordExcludeAmbiguous || 'on') === 'on' ? 'off' : 'on';
    await require('./services/settingService').updateSetting({ passwordExcludeAmbiguous: next });
    await ctx.answerCbQuery(`✅ Ambiguous → ${next}`);
    const s2 = await require('./services/settingService').getSettings();
    const { credMgrMenu } = require('./keyboards/admin');
    const { safeEditText } = require('./utils/safeEdit');
    await safeEditText(ctx,
      `🔐 *CREDENTIAL MANAGER*\n\nPassword Length : *${s2.passwordLength}* karakter\nExclude Ambig.  : ${(s2.passwordExcludeAmbiguous || 'on') === 'on' ? '✅ Ya' : '❌ Tidak'}`,
      { parse_mode: 'Markdown', ...credMgrMenu(s2) });
  });

  // ===== VPS MANAGEMENT =====
  const vps = require('./handlers/vpsManagementHandler');
  bot.action('v:home', adminGuard, vps.renderHome);
  bot.action(/^v:list:(\d+)$/, adminGuard, async (ctx) => vps.renderList(ctx, parseInt(ctx.match[1], 10)));
  bot.action('v:susp:home', adminGuard, vps.renderSuspendedHome);
  bot.action(/^v:sl:(active|pending|processing|completed|expired|all):(\d+)$/, adminGuard, async (ctx) => vps.renderSuspendedList(ctx, ctx.match[1], parseInt(ctx.match[2], 10)));
  bot.action(/^v:sd:([a-f0-9]+):(active|pending|processing|completed|expired|all):(\d+)$/, adminGuard, async (ctx) => vps.renderSuspendedDetail(ctx, ctx.match[1], ctx.match[2], parseInt(ctx.match[3], 10)));
  bot.action(/^v:sw:(processing|completed|reset):([a-f0-9]+):(active|pending|processing|completed|expired|all):(\d+)$/, adminGuard, async (ctx) => vps.updateSuspendedWarrantyStatus(ctx, ctx.match[1], ctx.match[2], ctx.match[3], parseInt(ctx.match[4], 10)));
  bot.action(/^v:d:([a-f0-9]+)$/, adminGuard, async (ctx) => vps.renderDetail(ctx, ctx.match[1]));
  bot.action(/^v:a:(refresh|reboot|stop|start|delete):([a-f0-9]+)$/, adminGuard, async (ctx) => vps.doAction(ctx, ctx.match[1], ctx.match[2]));
  bot.action('v:search', adminGuard, vps.startSearch);
  bot.action('v:hc:settings', adminGuard, vps.renderHcSettings);
  bot.action(/^v:hc:set:(\d+)$/, adminGuard, async (ctx) => vps.setHcInterval(ctx, ctx.match[1]));
  bot.action('v:hc:tog', adminGuard, vps.toggleHc);
  bot.action('v:hc:run', adminGuard, vps.runHcNow);
  bot.action('v:hc:custom', adminGuard, vps.startCustomHc);

  // ===== DEDICATED RDP MANAGEMENT =====
  // Active/suspended RDP resources are scoped to lifecycle=rdp. Provisioning
  // telemetry is read from the real RDP worker and never from an admin timer.
  const rdp = require('./handlers/rdpManagementHandler');
  const rdpProvision = require('./handlers/rdpProvisioningAdminHandler');
  bot.action('r:home', adminGuard, rdp.renderHome);
  bot.action(/^r:prov:(\d+)$/, adminGuard, async (ctx) => rdpProvision.renderProvisioningList(ctx, parseInt(ctx.match[1], 10)));
  bot.action(/^r:pd:([a-f0-9]+)$/, adminGuard, async (ctx) => rdpProvision.renderProvisioningDetail(ctx, ctx.match[1]));
  bot.action(/^r:queue:(\d+)$/, adminGuard, async (ctx) => rdpProvision.renderQueueList(ctx, parseInt(ctx.match[1], 10)));
  bot.action(/^r:qd:([a-f0-9]+)$/, adminGuard, async (ctx) => rdpProvision.renderQueueDetail(ctx, ctx.match[1]));
  bot.action(/^r:list:(\d+)$/, adminGuard, async (ctx) => rdp.renderList(ctx, parseInt(ctx.match[1], 10)));
  bot.action('r:susp:home', adminGuard, rdp.renderSuspendedHome);
  bot.action(/^r:sl:(active|pending|processing|completed|expired|all):(\d+)$/, adminGuard, async (ctx) => rdp.renderSuspendedList(ctx, ctx.match[1], parseInt(ctx.match[2], 10)));
  bot.action(/^r:sd:([a-f0-9]+):(active|pending|processing|completed|expired|all):(\d+)$/, adminGuard, async (ctx) => rdp.renderSuspendedDetail(ctx, ctx.match[1], ctx.match[2], parseInt(ctx.match[3], 10)));
  bot.action(/^r:sw:(processing|completed|reset):([a-f0-9]+):(active|pending|processing|completed|expired|all):(\d+)$/, adminGuard, async (ctx) => rdp.updateSuspendedWarrantyStatus(ctx, ctx.match[1], ctx.match[2], ctx.match[3], parseInt(ctx.match[4], 10)));
  bot.action(/^r:d:([a-f0-9]+)$/, adminGuard, async (ctx) => rdp.renderDetail(ctx, ctx.match[1]));
  bot.action(/^r:a:(refresh|reboot|stop|start|delete):([a-f0-9]+)$/, adminGuard, async (ctx) => rdp.doAction(ctx, ctx.match[1], ctx.match[2]));
  bot.action('r:search', adminGuard, rdp.startSearch);
  bot.action('r:hc:settings', adminGuard, rdp.renderHcSettings);
  bot.action(/^r:hc:set:(\d+)$/, adminGuard, async (ctx) => rdp.setHcInterval(ctx, ctx.match[1]));
  bot.action('r:hc:tog', adminGuard, rdp.toggleHc);
  bot.action('r:hc:run', adminGuard, rdp.runHcNow);
  bot.action('r:hc:custom', adminGuard, rdp.startCustomHc);

  // Multi-payment
  bot.action('a:pm:menu', adminGuard, async (ctx) => { await adminHandler.showPaymentMethodsMenu(ctx); });
  bot.action(/^a:pm:(qris|dana|ovo|gopay)$/, adminGuard, async (ctx) => { await adminHandler.showPaymentMethodEdit(ctx, ctx.match[1]); });
  bot.action(/^a:pm:(qris|dana|ovo|gopay):tog$/, adminGuard, async (ctx) => { await adminHandler.togglePaymentMethod(ctx, ctx.match[1]); });
  bot.action(/^a:pm:(qris|dana|ovo|gopay):img$/, adminGuard, async (ctx) => { await adminHandler.startEditPmImage(ctx, ctx.match[1]); });
  bot.action(/^a:pm:(qris|dana|ovo|gopay):cap$/, adminGuard, async (ctx) => { await adminHandler.startEditPmCaption(ctx, ctx.match[1]); });

  // Join gate
  bot.action('a:gate:menu', adminGuard, async (ctx) => { await adminHandler.showGateMenu(ctx); });
  bot.action('a:gate:tog', adminGuard, async (ctx) => { await adminHandler.toggleGate(ctx); });
  bot.action('a:gate:list', adminGuard, async (ctx) => { await adminHandler.startEditGateList(ctx); });

  // ===== ENTERPRISE (Auto VPS Provisioning, Payment Center, Currency, i18n, Audit, Backup) =====
  const ent = require('./handlers/enterpriseHandler');
  bot.action('e:home', adminGuard, ent.renderEnterpriseHome);
  bot.action('e:autoprov:tog', adminGuard, ent.toggleAutoProvisioning);

  bot.action('e:prov:menu', adminGuard, ent.showProviderMenu);
  bot.action(/^e:prov:add:(aws|digitalocean|linode|azure)$/, adminGuard, async (ctx) => ent.startAddProvider(ctx, ctx.match[1]));
  bot.action('e:prov:list', adminGuard, ent.listProviderApis);
  bot.action(/^e:prov:api:([a-f0-9]+)$/, adminGuard, async (ctx) => ent.showApiDetail(ctx, ctx.match[1]));
  bot.action(/^e:prov:tog:([a-f0-9]+)$/, adminGuard, async (ctx) => ent.toggleApi(ctx, ctx.match[1]));
  bot.action(/^e:prov:hc:([a-f0-9]+)$/, adminGuard, async (ctx) => ent.healthCheckOne(ctx, ctx.match[1]));
  bot.action(/^e:prov:del:([a-f0-9]+)$/, adminGuard, async (ctx) => ent.deleteApi(ctx, ctx.match[1]));
  bot.action('e:prov:healthall', adminGuard, ent.healthAll);
  bot.action('e:prov:reseterr', adminGuard, ent.resetErrors);

  bot.action('e:pay:menu', adminGuard, ent.showPayMenu);
  bot.action(/^e:pay:cfg:(autogopay|cryptotrc20)$/, adminGuard, async (ctx) => ent.showPayConfig(ctx, ctx.match[1]));
  bot.action(/^e:pay:tog:(autogopay|cryptotrc20)$/, adminGuard, async (ctx) => ent.togglePayment(ctx, ctx.match[1]));
  bot.action(/^e:pay:field:(autogopay|cryptotrc20):([a-zA-Z]+)$/, adminGuard, async (ctx) => ent.startEditPayField(ctx, ctx.match[1], ctx.match[2]));
  bot.action(/^e:pay:test:(autogopay|cryptotrc20)$/, adminGuard, async (ctx) => ent.testPayment(ctx, ctx.match[1]));
  bot.action('e:pay:monitor', adminGuard, ent.showWebhookMonitor);

  bot.action('e:cur:menu', adminGuard, ent.showCurrencyMenu);
  bot.action(/^e:cur:edit:([A-Z]{3})$/, adminGuard, async (ctx) => ent.editCurrency(ctx, ctx.match[1]));
  bot.action(/^e:cur:rate:([A-Z]{3})$/, adminGuard, async (ctx) => ent.startEditRate(ctx, ctx.match[1]));
  bot.action(/^e:cur:tog:([A-Z]{3})$/, adminGuard, async (ctx) => ent.toggleCurrency(ctx, ctx.match[1]));
  bot.action(/^e:cur:del:([A-Z]{3})$/, adminGuard, async (ctx) => ent.removeCurrency(ctx, ctx.match[1]));
  bot.action('e:cur:add', adminGuard, ent.startAddCurrency);
  bot.action('e:cur:mode', adminGuard, ent.toggleExchangeMode);
  bot.action('e:cur:sync', adminGuard, ent.syncCurrencies);

  bot.action('e:lang:menu', adminGuard, ent.showLangMenu);
  bot.action('e:lang:default', adminGuard, ent.toggleDefaultLang);
  bot.action('e:lang:list', adminGuard, async (ctx) => ent.listTranslations(ctx, 0));
  bot.action(/^e:lang:list:(\d+)$/, adminGuard, async (ctx) => ent.listTranslations(ctx, parseInt(ctx.match[1], 10)));
  bot.action(/^e:lang:edit:(.+)$/, adminGuard, async (ctx) => ent.startEditTranslation(ctx, ctx.match[1]));

  bot.action('e:dash:providers', adminGuard, ent.showProviderDashboard);

  bot.action('e:queue:menu', adminGuard, ent.showQueueDashboard);
  bot.action('e:queue:live', adminGuard, ent.showLiveProvisions);
  bot.action(/^e:queue:order:([a-f0-9]+)$/, adminGuard, async (ctx) => ent.showProvisionLog(ctx, ctx.match[1]));
  bot.action('e:queue:failed', adminGuard, ent.showQueueFailed);
  bot.action('e:queue:success', adminGuard, ent.showQueueSuccess);

  bot.action('e:audit:menu', adminGuard, async (ctx) => ent.showAuditMenu(ctx, 0));
  bot.action(/^e:audit:(\d+)$/, adminGuard, async (ctx) => ent.showAuditMenu(ctx, parseInt(ctx.match[1], 10)));

  bot.action('e:bak:menu', adminGuard, ent.showBackupMenu);
  bot.action('e:bak:export', adminGuard, ent.doExport);
  bot.action('e:bak:import', adminGuard, ent.startImport);

  // ===== USER SETTINGS (currency & language) =====
  const userSettings = require('./handlers/userSettingsHandler');
  bot.action('menu:settings', userSettings.showSettings);
  bot.action('u:cur:menu', userSettings.showCurrencyPicker);
  bot.action(/^u:cur:set:([A-Z]{3})$/, async (ctx) => userSettings.setCurrency(ctx, ctx.match[1]));
  bot.action('u:lang:menu', userSettings.showLanguagePicker);
  bot.action('u:lang:auto', userSettings.setAutoLanguage);
  bot.action(/^u:lang:set:([a-z]{2})$/, async (ctx) => userSettings.setLanguage(ctx, ctx.match[1]));

  // ===== REWARD ECOSYSTEM (USER) =====
  const rewardH = require('./handlers/rewardHandler');
  bot.action('rw:menu', async (ctx) => { await rewardH.renderRewardMenu(ctx); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action(/^rw:claim:([LR]\d+)$/, async (ctx) => { await rewardH.startClaim(ctx, ctx.match[1]); });
  bot.action('rf:menu', async (ctx) => { await rewardH.renderReferral(ctx); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action('rf:detail', async (ctx) => { await rewardH.renderReferralDetail(ctx); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action('ach:menu', async (ctx) => { await rewardH.renderAchievement(ctx, 'all'); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action('ach:vps', async (ctx) => { await rewardH.renderAchievement(ctx, 'vps'); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action('ach:ref', async (ctx) => { await rewardH.renderAchievement(ctx, 'referral'); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action('lb:menu', async (ctx) => { await rewardH.renderLeaderboard(ctx, 'buyer'); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action('lb:buyer', async (ctx) => { await rewardH.renderLeaderboard(ctx, 'buyer'); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action('lb:ref', async (ctx) => { await rewardH.renderLeaderboard(ctx, 'ref'); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action('lb:badge', async (ctx) => { await rewardH.renderLeaderboard(ctx, 'badge'); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action('lb:reward', async (ctx) => { await rewardH.renderLeaderboard(ctx, 'reward'); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action('pf:show', async (ctx) => { await rewardH.renderProfile(ctx); await ctx.answerCbQuery().catch(()=>{}); });
  bot.action('pf:share', async (ctx) => { await rewardH.shareProfile(ctx); });

  // ===== REWARD ECOSYSTEM (ADMIN) =====
  const arwH = require('./handlers/adminRewardHandler');
  bot.action('a:rw:home', adminGuard, arwH.renderHome);
  bot.action('a:rw:dash', adminGuard, arwH.renderDashboard);
  bot.action('a:rw:loyalty', adminGuard, arwH.renderLoyalty);
  bot.action('a:rw:referral', adminGuard, arwH.renderReferral);
  bot.action('a:rw:loyalty:tog', adminGuard, async (ctx) => arwH.toggleFlag(ctx, 'loyaltyEnabled', 'a:rw:loyalty'));
  bot.action('a:rw:referral:tog', adminGuard, async (ctx) => arwH.toggleFlag(ctx, 'referralEnabled', 'a:rw:referral'));
  bot.action(/^a:rw:(loyalty|referral):e:(\d+)$/, adminGuard, async (ctx) => arwH.renderTierEdit(ctx, ctx.match[1], parseInt(ctx.match[2], 10)));
  bot.action(/^a:rw:(loyalty|referral):f:(\d+):(\w+)$/, adminGuard, async (ctx) => arwH.handleTierField(ctx, ctx.match[1], parseInt(ctx.match[2], 10), ctx.match[3]));
  bot.action('a:rw:badges', adminGuard, arwH.renderBadges);
  bot.action(/^a:rw:badges:e:(\d+)$/, adminGuard, async (ctx) => arwH.renderBadgeEdit(ctx, parseInt(ctx.match[1], 10)));
  bot.action(/^a:rw:badges:f:(\d+):(\w+)$/, adminGuard, async (ctx) => arwH.handleBadgeField(ctx, parseInt(ctx.match[1], 10), ctx.match[2]));
  bot.action(/^a:rw:badges:del:(\d+)$/, adminGuard, async (ctx) => arwH.deleteBadge(ctx, parseInt(ctx.match[1], 10)));
  bot.action('a:rw:badges:add', adminGuard, arwH.startAddBadge);
  bot.action('a:rw:frames', adminGuard, arwH.renderFrames);
  bot.action(/^a:rw:frames:e:(\d+)$/, adminGuard, async (ctx) => arwH.renderFrameEdit(ctx, parseInt(ctx.match[1], 10)));
  bot.action(/^a:rw:frames:f:(\d+):(\w+)$/, adminGuard, async (ctx) => arwH.handleFrameField(ctx, parseInt(ctx.match[1], 10), ctx.match[2]));
  bot.action('a:rw:settings', adminGuard, arwH.renderSettings);
  bot.action(/^a:rw:settings:f:(\w+)$/, adminGuard, async (ctx) => arwH.handleSettingField(ctx, ctx.match[1]));
  bot.action(/^a:rw:users:(\d+)$/, adminGuard, async (ctx) => arwH.renderUsers(ctx, parseInt(ctx.match[1], 10)));
  bot.action(/^a:rw:user:(\d+)$/, adminGuard, async (ctx) => arwH.renderUserDetail(ctx, ctx.match[1]));
  bot.action(/^a:rw:user:bl:(\d+)$/, adminGuard, async (ctx) => arwH.toggleBlacklist(ctx, ctx.match[1]));
  bot.action(/^a:rw:user:reset:(\d+)$/, adminGuard, async (ctx) => arwH.resetProgress(ctx, ctx.match[1]));
  bot.action(/^a:rw:history:(\d+)$/, adminGuard, async (ctx) => arwH.renderHistory(ctx, parseInt(ctx.match[1], 10)));
  bot.action('a:rw:lb', adminGuard, arwH.renderAdminLeaderboard);

  // ═══ MAINTENANCE MODE (Admin) ═════════════════════════════════════════
  bot.action('a:maint:menu',     adminGuard, async (ctx) => maintenanceH.renderPanel(ctx));
  bot.action('a:maint:enable',   adminGuard, async (ctx) => maintenanceH.doEnable(ctx, bot));
  bot.action('a:maint:disable',  adminGuard, async (ctx) => maintenanceH.doDisable(ctx, bot));
  bot.action('a:maint:eta:menu', adminGuard, async (ctx) => maintenanceH.renderEstimateMenu(ctx));
  bot.action(/^a:maint:eta:set:(\d+)$/, adminGuard, async (ctx) => maintenanceH.setEstimate(ctx, ctx.match[1]));
  bot.action('a:maint:eta:custom', adminGuard, async (ctx) => maintenanceH.startCustomEstimate(ctx));
  bot.action('a:maint:msg',      adminGuard, async (ctx) => maintenanceH.startEditMessage(ctx));
  bot.action('a:maint:testers',  adminGuard, async (ctx) => maintenanceH.renderTesterList(ctx));
  bot.action('a:maint:tester:add', adminGuard, async (ctx) => maintenanceH.startAddTester(ctx));
  bot.action(/^a:maint:tester:rm:(\d+)$/, adminGuard, async (ctx) => maintenanceH.removeTesterAction(ctx, ctx.match[1]));
  bot.action(/^a:maint:req:ok:(\d+)$/, adminGuard, async (ctx) => maintenanceH.approveRequest(ctx, bot, ctx.match[1]));
  bot.action(/^a:maint:req:no:(\d+)$/, adminGuard, async (ctx) => maintenanceH.rejectRequest(ctx, bot, ctx.match[1]));

  // ===== MESSAGE HANDLERS =====
  bot.on('photo', async (ctx) => {
    // Manual proof upload has been removed — all payments are auto-verified via webhook.
    if (await isAdmin(ctx.from.id)) await adminPhotoHandler.handleAdminPhoto(ctx);
  });

  bot.on('video', async (ctx) => {
    if (await isAdmin(ctx.from.id)) await adminPhotoHandler.handleAdminPhoto(ctx);
  });

  bot.on('text', async (ctx) => {
    if (ctx.message.text.startsWith('/')) return;
    // Intercept SSH key input during buy flow (any user, session-guarded)
    const sshHandled = await orderHandler.handleSshInputText(ctx, ctx.message.text);
    if (sshHandled) return;
    if (await isAdmin(ctx.from.id)) {
      // Maintenance mode admin sessions (edit message/estimate/add tester)
      if (await maintenanceH.handleMaintenanceText(ctx)) return;
      // Warranty/replace claim input sessions (credentials / rejection reason).
      if (await warrantyClaimHandler.handleAdminText(ctx, ctx.message.text)) return;
      // Reward admin sessions
      const arwH = require('./handlers/adminRewardHandler');
      if (await arwH.handleAdminRewardText(ctx)) return;
      // RDP Orders admin sessions (multi-step send / cancel reason)
      const rdpH = require('./handlers/rdpOrdersHandler');
      if (await rdpH.handleSendText(ctx, ctx.message.text)) return;
      if (await rdpH.handleCancelText(ctx, ctx.message.text)) return;
      // User/VPS management admin input sessions.
      const userMgmt2 = require('./handlers/userManagementHandler');
      if (await userMgmt2.handleSearchText(ctx, ctx.message.text)) return;
      const vps2 = require('./handlers/vpsManagementHandler');
      if (await vps2.handleSearchText(ctx, ctx.message.text)) return;
      if (await vps2.handleCustomHcText(ctx, ctx.message.text)) return;
      const rdpMgmt2 = require('./handlers/rdpManagementHandler');
      if (await rdpMgmt2.handleSearchText(ctx, ctx.message.text)) return;
      if (await rdpMgmt2.handleCustomHcText(ctx, ctx.message.text)) return;
      // Enterprise text handler takes priority for e_* sessions
      const ent2 = require('./handlers/enterpriseHandler');
      const handled = await ent2.handleEnterpriseText(ctx);
      if (handled) return;
      await adminHandler.handleAdminText(ctx, bot);
    }
  });

  bot.on('document', async (ctx) => {
    if (await isAdmin(ctx.from.id)) {
      const ent2 = require('./handlers/enterpriseHandler');
      await ent2.handleEnterpriseDocument(ctx);
    }
  });

  return bot;
}

// Check if user is NOT a member of all required channels.
// channels: array of strings ('@username' or '-100...' or 'https://t.me/username' or invite link)
async function isUserBlocked(bot, channels, userId) {
  for (const ch of channels) {
    const target = resolveChannelTarget(ch);
    if (!target) {
      // Unresolvable (e.g. invite link) — safer to block so admin notices misconfig
      return true;
    }
    try {
      const m = await bot.telegram.getChatMember(target, userId);
      const status = m && m.status;
      if (!status || ['left', 'kicked', 'banned'].includes(status)) return true;
    } catch (e) {
      // If bot can't query (not admin in private channel, wrong id), treat as blocked
      return true;
    }
  }
  return false;
}

function resolveChannelTarget(ch) {
  if (!ch) return null;
  let t = String(ch).trim();
  if (!t) return null;
  // Numeric chat id (e.g. -100...)
  if (/^-?\d+$/.test(t)) return Number(t);
  // @username
  if (t.startsWith('@')) return t;
  // URL forms: https://t.me/username, http://t.me/username, t.me/username
  const urlMatch = t.match(/^(?:https?:\/\/)?t\.me\/([^/?#\s]+)/i);
  if (urlMatch) {
    const name = urlMatch[1];
    // Invite link (joinchat or +hash) — no public username, can't resolve via getChatMember
    if (name.toLowerCase() === 'joinchat' || name.startsWith('+')) return null;
    return '@' + name;
  }
  // Bare username without @
  if (/^[A-Za-z][A-Za-z0-9_]{3,}$/.test(t)) return '@' + t;
  return null;
}

module.exports = { buildBot, isUserBlocked };
