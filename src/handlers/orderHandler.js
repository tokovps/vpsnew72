const orderService = require('../services/orderService');
const { setSession, getSession, clearSession, openInputSession } = require('./sessionStore');
const userHandler = require('./userHandler');
const { answerCb } = require('../utils/safeEdit');
const {
  getSettings, specOf,
  regionsOf, vpsOsFamilies, vpsOsVersionsOf,
  rdpWindowsVersions, warrantyOf, replaceOf,
} = require('../services/settingService');
const { tryLock, clearLock } = require('../utils/locks');
const {
  normalizePurchaseCategory,
  hasAcceptedPurchaseTerms,
  acceptedPurchaseTermsSession,
} = require('../utils/purchaseTerms');


function precheckToken() {
  return `${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
}


const RDP_LIVE_EDIT_MS = Math.max(700, Number(process.env.RDP_LIVE_EDIT_MS) || 900);
const RDP_LIVE_SPINNER_MS = Math.max(800, Number(process.env.RDP_LIVE_SPINNER_MS) || 1100);

function resolveEditedMessageTarget(ctx, result) {
  const msg = result && result.message_id ? result : (ctx.callbackQuery && ctx.callbackQuery.message);
  const chatId = msg && msg.chat && msg.chat.id;
  const messageId = msg && msg.message_id;
  return chatId && messageId ? { chatId, messageId } : null;
}

function createRdpLiveProgressController(ctx, sel, versions, token, target) {
  const state = {
    frame: 0,
    providerStatus: 'checking',
    providerDetail: '',
    providerBusy: false,
    capacityStatus: 'pending',
    capacityDetail: '',
    os: versions.map((label, index) => ({ index: index + 1, label, status: 'pending', reason: '' })),
  };
  let stopped = false;
  let dirty = false;
  let timer = null;
  let lastEditAt = 0;
  let chain = Promise.resolve();

  const sessionIsCurrent = () => {
    const current = getSession(ctx.from.id);
    return !!current && current.rdpPrecheckToken === token && current.region === sel.region;
  };

  const snapshot = () => ({
    ...state,
    os: state.os.map((item) => ({ ...item })),
  });

  const performEdit = () => {
    if (stopped || !target || !sessionIsCurrent()) return;
    dirty = false;
    const data = snapshot();
    chain = chain
      .then(() => userHandler.updateRdpPrecheckProgress(ctx, sel, versions, data, target))
      .catch(() => null);
    lastEditAt = Date.now();
  };

  const schedule = ({ immediate = false } = {}) => {
    if (stopped || !target || !sessionIsCurrent()) return;
    dirty = true;
    if (timer) return;
    const wait = immediate ? 0 : Math.max(0, RDP_LIVE_EDIT_MS - (Date.now() - lastEditAt));
    timer = setTimeout(() => {
      timer = null;
      if (dirty) performEdit();
    }, wait);
    if (typeof timer.unref === 'function') timer.unref();
  };

  const setAllFromReport = (report) => {
    if (!report) return;
    state.providerStatus = report.providerReady ? 'ok' : 'failed';
    state.providerBusy = Boolean(report.providerBusy);
    state.providerDetail = report.providerReady
      ? (report.providerBusy
        ? `${(report.compatibleApis || []).length} token kompatibel sedang dipakai — order tetap bisa antre`
        : `${(report.compatibleApis || []).length} token kompatibel siap`)
      : String(report.commonError || 'provider tidak siap');
    state.capacityStatus = report.providerReady ? 'ok' : 'failed';
    state.capacityDetail = report.capacity
      ? `${report.capacity.region || sel.region} / ${report.capacity.size || 'size sesuai paket'}`
      : String(report.commonError || 'region/size tidak tersedia');
    if (Array.isArray(report.results)) {
      for (const result of report.results) {
        const item = state.os.find((entry) => Number(entry.index) === Number(result.index));
        if (!item) continue;
        item.status = result.ok ? 'ok' : 'failed';
        item.reason = String(result.reason || '');
      }
    }
  };

  const onProgress = (event) => {
    if (stopped || !event || !sessionIsCurrent()) return;
    switch (event.type) {
      case 'provider_start':
        state.providerStatus = 'checking';
        state.providerDetail = 'menghubungi DigitalOcean';
        break;
      case 'provider_ready':
        state.providerStatus = 'ok';
        state.providerBusy = Boolean(event.allBusy);
        state.providerDetail = event.allBusy
          ? `${Number(event.busyCount) || Number(event.tokenCount) || 0} token sedang provisioning — antrean tersedia`
          : `${Number(event.readyCount) || Number(event.tokenCount) || 0} token siap`;
        break;
      case 'provider_failed':
        state.providerStatus = 'failed';
        state.providerDetail = String(event.reason || 'token tidak tersedia');
        break;
      case 'capacity_start':
        state.capacityStatus = 'checking';
        state.capacityDetail = `${event.region || sel.region} / ${event.size || 'size paket'}`;
        break;
      case 'capacity_ready':
        state.capacityStatus = 'ok';
        state.providerBusy = Boolean(event.allBusy);
        state.capacityDetail = `${event.region || sel.region} / ${event.size || 'size sesuai paket'}`;
        break;
      case 'capacity_failed':
        state.capacityStatus = 'failed';
        state.capacityDetail = String(event.reason || 'region/size tidak tersedia');
        break;
      case 'os_batch_start':
        for (const item of state.os) if (item.status === 'pending') item.status = 'checking';
        break;
      case 'os_start': {
        const item = state.os.find((entry) => Number(entry.index) === Number(event.index));
        if (item) item.status = 'checking';
        break;
      }
      case 'os_result': {
        const item = state.os.find((entry) => Number(entry.index) === Number(event.index));
        if (item) {
          item.status = event.result && event.result.ok ? 'ok' : 'failed';
          item.reason = String(event.result && event.result.reason || '');
        }
        break;
      }
      case 'precheck_failed':
        if (state.providerStatus !== 'failed' && state.capacityStatus !== 'failed') {
          state.capacityStatus = 'failed';
          state.capacityDetail = String(event.reason || 'pre-check gagal');
        }
        break;
      case 'cache_hit':
      case 'complete':
        setAllFromReport(event.report);
        break;
      default:
        break;
    }
    schedule({ immediate: event.type === 'provider_failed' || event.type === 'capacity_failed' });
  };

  const spinner = setInterval(() => {
    if (stopped || !sessionIsCurrent()) return;
    state.frame = (state.frame + 1) % 4;
    schedule();
  }, RDP_LIVE_SPINNER_MS);
  if (typeof spinner.unref === 'function') spinner.unref();

  return {
    onProgress,
    async finish(report) {
      if (report) setAllFromReport(report);
      if (timer) { clearTimeout(timer); timer = null; }
      clearInterval(spinner);
      if (!stopped && target && sessionIsCurrent()) {
        dirty = false;
        const data = snapshot();
        chain = chain
          .then(() => userHandler.updateRdpPrecheckProgress(ctx, sel, versions, data, target))
          .catch(() => null);
      }
      await chain;
      stopped = true;
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      clearInterval(spinner);
    },
  };
}

async function prepareRdpVersionAvailability(ctx, sel, { forceRefresh = false, answer = true } = {}) {
  if (!sel || sel.action !== 'buy_flow' || sel.category !== 'rdp') {
    if (answer) await answerCb(ctx, 'Sesi RDP tidak valid. Mulai ulang.', true);
    return userHandler.renderHome(ctx);
  }

  const s = await getSettings();
  const versions = rdpWindowsVersions(s);
  if (!versions.length) {
    if (answer) await answerCb(ctx, 'Versi Windows RDP belum diatur admin', true);
    return;
  }

  const token = precheckToken();
  sel.step = 'rdpPrecheck';
  sel.rdpPrecheckToken = token;
  sel.rdpOsAvailability = null;
  setSession(ctx.from.id, sel);

  if (answer) await answerCb(ctx, forceRefresh ? '🔄 Memeriksa ulang semua OS...' : '🔎 Memeriksa semua Windows RDP...');
  const rendered = await userHandler.renderRdpPrecheck(ctx, sel, versions);
  const target = resolveEditedMessageTarget(ctx, rendered);
  const live = createRdpLiveProgressController(ctx, sel, versions, token, target);

  const { spec } = specOf(s, 'rdp', sel.tier, sel.slot);
  let report;
  try {
    report = await require('../services/rdpOsAvailabilityService').checkRdpOsAvailability({
      region: sel.region,
      tier: sel.tier,
      slot: sel.slot,
      specText: spec,
      versions,
      forceRefresh,
      onProgress: live.onProgress,
    });
  } catch (error) {
    const reason = String(error && error.message || error || 'Pengecekan OS gagal').replace(/\s+/g, ' ').slice(0, 120);
    report = {
      region: sel.region,
      tier: sel.tier,
      slot: Number(sel.slot) || 0,
      versions,
      checkedAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      providerReady: false,
      commonError: reason,
      compatibleApis: [],
      results: versions.map((label, index) => ({ index: index + 1, label, ok: false, reason })),
    };
  }

  await live.finish(report);

  // The user may have pressed Back / changed region while the asynchronous
  // network checks were running. Never overwrite a newer wizard session.
  const current = getSession(ctx.from.id);
  if (!current || current.rdpPrecheckToken !== token || current.region !== sel.region) return;

  current.rdpOsAvailability = report;
  current.rdpPrecheckToken = '';
  current.step = 'osVersion';
  setSession(ctx.from.id, current);
  return userHandler.renderRdpVersion(ctx, current);
}


async function handlePurchaseTermsStart(ctx, category) {
  const normalized = normalizePurchaseCategory(category);
  const current = getSession(ctx.from.id);

  // The `menu:vps` / `menu:rdp` callback is also used by the Back button on
  // the package list. Do not show the agreement again when the same checkout
  // flow already has a fresh approval. Normalize the session back to the tier
  // entry state so another package can be selected safely.
  if (hasAcceptedPurchaseTerms(current, normalized)) {
    setSession(ctx.from.id, acceptedPurchaseTermsSession(normalized, current.termsAcceptedAt));
    await answerCb(ctx);
    return userHandler.renderTiers(ctx, normalized);
  }

  setSession(ctx.from.id, { action: 'purchase_terms', category: normalized, step: 'terms' });
  await answerCb(ctx);
  return userHandler.renderPurchaseTerms(ctx, normalized);
}

async function handlePurchaseTermsDecision(ctx, accepted, category = '') {
  const sel = getSession(ctx.from.id);
  const normalized = String(category || (sel && sel.category) || '').toLowerCase();
  if (!sel || sel.action !== 'purchase_terms' || sel.category !== normalized || !['vps', 'rdp'].includes(normalized)) {
    await answerCb(ctx, 'Sesi syarat dan ketentuan sudah berakhir. Silakan mulai ulang.', true);
    clearSession(ctx.from.id);
    return userHandler.renderHome(ctx);
  }
  if (!accepted) {
    clearSession(ctx.from.id);
    await answerCb(ctx, 'Pembelian dibatalkan');
    return userHandler.renderHome(ctx);
  }

  const [active, stock, capacity] = await Promise.all([
    orderService.userActiveOrders(ctx.from.id),
    require('../services/catalogService').getBuyMenuStock(),
    require('../services/provisionQueueCapacityService').stats(),
  ]);
  if (active.length) {
    clearSession(ctx.from.id);
    await answerCb(ctx, '⚠️ Anda masih memiliki transaksi aktif', true);
    return userHandler.renderActiveOrderBlocker(ctx);
  }
  if (!stock.stock || stock.stock <= 0) {
    clearSession(ctx.from.id);
    await answerCb(ctx, `❌ Stock ${normalized.toUpperCase()} kosong`);
    return userHandler.renderStockEmpty(ctx, normalized);
  }
  if (capacity.available <= 0) {
    clearSession(ctx.from.id);
    await answerCb(ctx, '⛔ Antrean maksimal 10 pengguna sudah penuh', true);
    return userHandler.renderQueueFull(ctx);
  }

  // Keep a short-lived acceptance marker through tier/spec selection. This
  // prevents old/stale inline spec buttons from bypassing the agreement page.
  setSession(ctx.from.id, acceptedPurchaseTermsSession(normalized));
  try { require('../services/adminNotifyService').notifyCatalogOpen(ctx.from, normalized); } catch (_) {}
  await answerCb(ctx, '✅ Syarat dan ketentuan disetujui');
  return userHandler.renderTiers(ctx, normalized);
}

// ============ NEW BUY FLOW ============
// Step 1: User picked spec → start flow (store in session, render region)
async function handleSpecSelect(ctx, category, tier, slot) {
  const termsSession = getSession(ctx.from.id);
  const termsAccepted = hasAcceptedPurchaseTerms(termsSession, category);
  if (!termsAccepted) {
    setSession(ctx.from.id, { action: 'purchase_terms', category, step: 'terms' });
    await answerCb(ctx, 'Silakan setujui syarat dan ketentuan terlebih dahulu', true);
    return userHandler.renderPurchaseTerms(ctx, category);
  }

  // ═══ STATUS PRODUK: BASE PRICE (Setting → Edit Harga) ADALAH SATU-SATUNYA
  //     PENENTU. Bila Base Price = 0 → produk NONAKTIF: tampilkan halaman
  //     "Paket tidak tersedia", JANGAN buat Order/Invoice/Checkout. Cek ini
  //     dilakukan PALING AWAL agar user tetap dapat melihat halaman info
  //     meskipun ia masih punya transaksi aktif. Realtime karena getSettings()
  //     selalu membaca fresh dari MongoDB.
  const s = await getSettings();
  const { price } = specOf(s, category, tier, slot);
  if (!price || price <= 0) {
    await answerCb(ctx);
    return userHandler.renderSpecUnavailable(ctx, category, tier);
  }
  const active = await orderService.userActiveOrders(ctx.from.id);
  if (active && active.length > 0) {
    await answerCb(ctx, '⚠️ Anda masih memiliki transaksi aktif', true);
    return userHandler.renderActiveOrderBlocker(ctx);
  }
  setSession(ctx.from.id, {
    action: 'buy_flow',
    step: 'region',
    category, tier, slot: parseInt(slot, 10),
    termsAcceptedAt: Number(termsSession.termsAcceptedAt),
  });
  // Admin notif — user memulai flow pembelian
  try { require('../services/adminNotifyService').notifyActivity(ctx.from, `Memulai Pembelian ${category.toUpperCase()}`, {
    '📦 Paket:': `${tier.toUpperCase()} #${slot}`,
    '💰 Harga:': String(price),
  }); } catch (_) {}
  await answerCb(ctx);
  return userHandler.renderRegion(ctx, getSession(ctx.from.id));
}

// Step 2: region selected
async function handleRegionSelect(ctx, idx) {
  const sel = getSession(ctx.from.id);
  if (!sel || sel.action !== 'buy_flow') { await answerCb(ctx, 'Sesi habis. Mulai ulang.', true); return userHandler.renderHome(ctx); }
  const s = await getSettings();
  const regions = regionsOf(s, sel.category);
  const region = regions[idx - 1];
  if (!region) { await answerCb(ctx, 'Region tidak valid', true); return; }
  sel.region = region;
  if (sel.category === 'vps') {
    sel.step = 'osFamily';
    setSession(ctx.from.id, sel);
    await answerCb(ctx);
    return userHandler.renderOsFamily(ctx, sel);
  }

  // Linux RDP has been removed from the user catalog. Before showing the
  // Windows menu, run a live precheck for EVERY configured OS. This proves
  // provider region/size capacity plus installer/source readiness, then only
  // enables OS versions that passed.
  sel.osType = 'windows';
  sel.osFamily = 'Windows';
  sel.osVersion = '';
  sel.rdpOsAvailability = null;
  return prepareRdpVersionAvailability(ctx, sel, { forceRefresh: false, answer: true });
}

// Step 3a (VPS): OS family selected
async function handleOsFamilySelect(ctx, idx) {
  const sel = getSession(ctx.from.id);
  if (!sel || sel.action !== 'buy_flow' || sel.category !== 'vps') { await answerCb(ctx, 'Sesi tidak valid', true); return; }
  const s = await getSettings();
  const families = vpsOsFamilies(s);
  const fam = families[idx - 1];
  if (!fam) { await answerCb(ctx, 'OS tidak valid', true); return; }
  sel.osFamily = fam;
  sel.step = 'osVersion';
  setSession(ctx.from.id, sel);
  await answerCb(ctx);
  return userHandler.renderOsVersion(ctx, sel);
}

// Step 4 (VPS): OS version selected → go to auth method picker
async function handleVpsOsVersionSelect(ctx, idx) {
  const sel = getSession(ctx.from.id);
  if (!sel || sel.action !== 'buy_flow' || sel.category !== 'vps') { await answerCb(ctx, 'Sesi tidak valid', true); return; }
  const s = await getSettings();
  const versions = vpsOsVersionsOf(s, sel.osFamily);
  const ver = versions[idx - 1];
  if (!ver) { await answerCb(ctx, 'Versi tidak valid', true); return; }
  sel.osVersion = ver;
  sel.step = 'authMethod';
  setSession(ctx.from.id, sel);
  await answerCb(ctx);
  return userHandler.renderAuthMethod(ctx, sel);
}

// Step 4 (RDP): version selected → confirmation.
// The RDP password is generated automatically exactly once when the order is
// confirmed, then persisted on the Order and reused unchanged by provisioning,
// Windows/Linux login proof, and final credential delivery.
async function handleRdpVersionSelect(ctx, idx) {
  const sel = getSession(ctx.from.id);
  if (!sel || sel.action !== 'buy_flow' || sel.category !== 'rdp') { await answerCb(ctx, 'Sesi tidak valid', true); return; }
  const s = await getSettings();
  const versions = rdpWindowsVersions(s);
  const availabilitySvc = require('../services/rdpOsAvailabilityService');
  if (!availabilitySvc.isFresh(sel.rdpOsAvailability, {
    region: sel.region, tier: sel.tier, slot: sel.slot, versions,
  })) {
    await answerCb(ctx, 'Hasil pre-check sudah kedaluwarsa. Sistem memeriksa ulang...', true);
    return prepareRdpVersionAvailability(ctx, sel, { forceRefresh: true, answer: false });
  }
  const ver = versions[idx - 1];
  const status = sel.rdpOsAvailability.results.find((item) => Number(item.index) === Number(idx));
  if (!ver || !status || status.label !== ver) {
    await answerCb(ctx, 'Versi tidak valid atau hasil pengecekan tidak cocok', true);
    return;
  }
  if (!status.ok) {
    await answerCb(ctx, `OS belum siap: ${String(status.reason || 'pre-check gagal').slice(0, 150)}`, true);
    return;
  }
  sel.osType = 'windows';
  sel.osFamily = 'Windows';
  sel.osVersion = ver;
  sel.authMethod = 'password';
  sel.sshPublicKey = '';
  sel.step = 'confirm';
  setSession(ctx.from.id, sel);
  await answerCb(ctx);
  return userHandler.renderConfirmation(ctx, sel);
}

async function handleRdpAvailabilityRefresh(ctx) {
  const sel = getSession(ctx.from.id);
  if (!sel || sel.action !== 'buy_flow' || sel.category !== 'rdp' || !sel.region) {
    await answerCb(ctx, 'Sesi RDP tidak valid. Pilih paket dan region kembali.', true);
    return userHandler.renderHome(ctx);
  }
  return prepareRdpVersionAvailability(ctx, sel, { forceRefresh: true, answer: true });
}

// Step 4b: auth method chosen
async function handleAuthMethodSelect(ctx, method) {
  const sel = getSession(ctx.from.id);
  if (!sel || sel.action !== 'buy_flow' || sel.step !== 'authMethod') { await answerCb(ctx, 'Sesi tidak valid', true); return; }
  if (sel.category === 'rdp' && method !== 'password') {
    await answerCb(ctx, 'RDP wajib menggunakan password agar kredensial desktop dapat diverifikasi.', true);
    return;
  }
  sel.authMethod = method;
  if (method === 'ssh') {
    sel.step = 'sshInput';
    openInputSession(ctx, sel);
    await answerCb(ctx);
    return userHandler.renderSshInput(ctx, sel);
  }
  sel.step = 'confirm';
  setSession(ctx.from.id, sel);
  await answerCb(ctx);
  return userHandler.renderConfirmation(ctx, sel);
}

// Step 4c: SSH key text received
async function handleSshInputText(ctx, text) {
  const sel = getSession(ctx.from.id);
  if (!sel || sel.action !== 'buy_flow' || sel.step !== 'sshInput') return false;
  const key = String(text || '').trim();
  if (!/^(ssh-(rsa|ed25519|dss|ecdsa)|ecdsa-sha2)\s+\S+/.test(key)) {
    const { respondInSession } = require('../utils/safeEdit');
    await respondInSession(ctx, '⚠️ Format SSH public key tidak valid. Kirim ulang (harus diawali `ssh-rsa`, `ssh-ed25519`, dsb).', { parse_mode: 'Markdown' });
    return true;
  }
  sel.sshPublicKey = key;
  sel.step = 'confirm';
  setSession(ctx.from.id, sel);
  try { await ctx.deleteMessage(); } catch (_) {}
  // Re-render confirmation on the SAME anchor message (edit-in-place).
  const { getAnchor } = require('./sessionStore');
  const anchor = getAnchor(ctx.from.id);
  if (anchor && anchor.chatId && anchor.messageId) {
    // Build a synthetic ctx.callbackQuery so downstream safeEditText targets the anchor.
    ctx.callbackQuery = { message: { chat: { id: anchor.chatId }, message_id: anchor.messageId } };
  }
  await userHandler.renderConfirmation(ctx, sel);
  return true;
}

// Back navigation within buy flow
async function handleBack(ctx, where) {
  const sel = getSession(ctx.from.id);
  if (!sel || sel.action !== 'buy_flow') { await answerCb(ctx); return userHandler.renderHome(ctx); }
  await answerCb(ctx);
  if (where === 'region') {
    sel.step = 'region'; sel.osFamily = ''; sel.osType = ''; sel.osVersion = ''; sel.rdpOsAvailability = null; sel.rdpPrecheckToken = '';
    setSession(ctx.from.id, sel);
    return userHandler.renderRegion(ctx, sel);
  }
  if (where === 'osf') {
    sel.step = 'osFamily'; sel.osVersion = '';
    setSession(ctx.from.id, sel);
    return userHandler.renderOsFamily(ctx, sel);
  }
  if (where === 'osv') {
    sel.step = 'osVersion';
    setSession(ctx.from.id, sel);
    return userHandler.renderOsVersion(ctx, sel);
  }
  if (where === 'rdpv') {
    const s = await getSettings();
    const versions = rdpWindowsVersions(s);
    const availabilitySvc = require('../services/rdpOsAvailabilityService');
    if (!availabilitySvc.isFresh(sel.rdpOsAvailability, {
      region: sel.region, tier: sel.tier, slot: sel.slot, versions,
    })) {
      return prepareRdpVersionAvailability(ctx, sel, { forceRefresh: false, answer: false });
    }
    sel.step = 'osVersion';
    setSession(ctx.from.id, sel);
    return userHandler.renderRdpVersion(ctx, sel);
  }
  if (where === 'auth') {
    sel.step = 'authMethod'; sel.sshPublicKey = ''; sel.authMethod = '';
    setSession(ctx.from.id, sel);
    return userHandler.renderAuthMethod(ctx, sel);
  }
}

// Step 5: Confirm → create order → render payment
async function handleConfirmOrder(ctx) {
  const sel = getSession(ctx.from.id);
  if (!sel || sel.action !== 'buy_flow' || sel.step !== 'confirm') {
    await answerCb(ctx, 'Sesi tidak valid. Mulai ulang.', true);
    return userHandler.renderHome(ctx);
  }
  const lockKey = `buy:${ctx.from.id}:${sel.category}:${sel.tier}:${sel.slot}`;
  if (!tryLock(lockKey)) { await answerCb(ctx, '⏳ Memproses...'); return; }

  const active = await orderService.userActiveOrders(ctx.from.id);
  if (active && active.length > 0) {
    await answerCb(ctx, '⚠️ Anda masih memiliki transaksi aktif', true);
    return userHandler.renderActiveOrderBlocker(ctx);
  }

  // Re-check immediately before the expensive preflight/order creation. The
  // terms screen may have been open while other users filled the ten slots.
  const capacityBeforeOrder = await require('../services/provisionQueueCapacityService').stats();
  if (capacityBeforeOrder.available <= 0) {
    clearLock(lockKey);
    clearSession(ctx.from.id);
    await answerCb(ctx, '⛔ Antrean maksimal 10 pengguna sudah penuh', true);
    return userHandler.renderQueueFull(ctx);
  }

  const s = await getSettings();
  // ═══ SINGLE SOURCE OF PRICE — must match renderConfirmation exactly. ═══
  const promoSvc = require('../services/promoService');
  const eff = await promoSvc.resolveEffectivePrice(s, sel.category, sel.tier, sel.slot);
  const { spec, originalPrice, price, promo } = eff;
  if (!originalPrice || originalPrice <= 0) {
    // Admin mengubah Base Price → 0 di tengah flow. Batalkan sesi, tampilkan
    // halaman "Paket tidak tersedia" tanpa membuat Order/Invoice.
    clearLock(lockKey);
    clearSession(ctx.from.id);
    await answerCb(ctx);
    return userHandler.renderSpecUnavailable(ctx, sel.category, sel.tier);
  }

  const warranty = warrantyOf(s, sel.tier);
  const purchasePreflightChecks = [];

  // Validate the paid RDP spec BEFORE creating an invoice. The provider
  // adapter is intentionally fail-closed and will never downsize, so an
  // incomplete/free-form spec or a CPU/RAM/disk combination that has no exact
  // DigitalOcean slug must be rejected while the user can still choose again.
  let rdpCapacitySpec = null;
  if (sel.category === 'rdp') {
    const { parseSpecText, deriveDoSizeSlug } = require('../utils/specMapping');
    const parsedSpec = parseSpecText(spec);
    const exactSizeSlug = deriveDoSizeSlug(parsedSpec);
    if (!parsedSpec.cpu || !parsedSpec.ramMb || !parsedSpec.diskGb || !exactSizeSlug) {
      clearLock(lockKey);
      await answerCb(ctx,
        'Spec RDP belum valid untuk provisioning otomatis. Pastikan CPU, RAM, dan SSD membentuk size DigitalOcean yang tersedia.',
        true);
      return userHandler.renderSpecUnavailable(ctx, sel.category, sel.tier);
    }
    purchasePreflightChecks.push({
      check: 'spec', ok: true, sizeSlug: exactSizeSlug,
      cpu: parsedSpec.cpu, ramMb: parsedSpec.ramMb, diskGb: parsedSpec.diskGb,
    });
    rdpCapacitySpec = {
      category: 'rdp',
      tier: sel.tier,
      region: sel.region,
      sizeSlug: exactSizeSlug,
      cpu: parsedSpec.cpu,
      ramMb: parsedSpec.ramMb,
      diskGb: parsedSpec.diskGb,
      osFamily: 'Ubuntu',
      osVersion: '22.04',
      strictRegion: true,
      strictImage: true,
    };
  }

  // RDP OS preflight runs BEFORE an Order/Invoice is created. This validates
  // the exact selected Windows image so users are never asked
  // to pay for an option that cannot be installed by the current runtime.
  if (sel.category === 'rdp') {
    try {
      await answerCb(ctx, '🔎 Memvalidasi installer OS...');
      await require('../provision/rdp/osCatalog').preflightSelectedRdpOs({
        osType: sel.osType,
        osVersion: sel.osVersion,
      });
      purchasePreflightChecks.push({ check: 'os', ok: true, osType: sel.osType, osVersion: sel.osVersion });
    } catch (e) {
      clearLock(lockKey);
      await answerCb(ctx, `OS belum siap dipasang: ${String(e.message).slice(0, 180)}`, true);
      return userHandler.renderRdpVersion(ctx, sel);
    }
  }

  // ═══ SELLABLE STOCK + PROVIDER COMPATIBILITY — before invoice ═══
  // LOCKED means temporarily busy, not sold out. The invoice may still be
  // created while a token is provisioning another order, provided remaining
  // quota (after active invoice reservations) is greater than zero.
  let preferredApiIds = [];
  if (sel.category === 'vps' || sel.category === 'rdp') {
    await answerCb(ctx, '🔎 Memeriksa ketersediaan provider...');
    const providerService = require('../services/providerService');
    try {
      const sellable = await require('../services/catalogService').getBuyMenuStock();
      if (!sellable.stock || sellable.stock <= 0) {
        clearLock(lockKey);
        return userHandler.renderStockEmpty(ctx, sel.category);
      }
      const pool = await providerService.purchasePreflightPool({
        providers: sel.category === 'rdp' ? ['digitalocean'] : undefined,
      });
      if (!pool.length) {
        clearLock(lockKey);
        const { safeEditText } = require('../utils/safeEdit');
        const { Markup } = require('telegraf');
        return safeEditText(ctx,
`━━━━━━━━━━━━━━━━━━
❌ *STOK ${sel.category.toUpperCase()} TIDAK TERSEDIA*

Maaf, saat ini provider yang kompatibel untuk ${sel.category.toUpperCase()} sedang tidak tersedia.

Mohon coba beberapa saat lagi, atau hubungi Admin untuk informasi lebih lanjut.
━━━━━━━━━━━━━━━━━━`,
          { parse_mode: 'Markdown', ...Markup.inlineKeyboard([
            [Markup.button.callback('🔄 Coba Lagi', 'confirm:order')],
            [Markup.button.callback('⬅️ Menu Utama', 'menu:home')],
          ]) });
      }
      if (sel.category === 'rdp') {
        const providers = require('../providers');
        const adapter = providers.get('digitalocean');
        const capable = [];
        const failures = [];
        for (const api of pool) {
          try {
            await adapter.checkRdpCapacity(api, rdpCapacitySpec);
            capable.push(api);
          } catch (e) {
            failures.push(String(e.message || e).slice(0, 220));
          }
        }
        if (!capable.length) {
          clearLock(lockKey);
          const reason = failures[0] || 'Tidak ada token DigitalOcean yang mendukung image, region, dan size pilihan.';
          await answerCb(ctx, `Provider belum mampu membuat spec/region pilihan: ${reason}`.slice(0, 190), true);
          return userHandler.renderSpecUnavailable(ctx, sel.category, sel.tier);
        }
        preferredApiIds = capable.map(a => String(a._id));
      } else {
        preferredApiIds = pool.map(a => String(a._id));
      }
      purchasePreflightChecks.push({
        check: 'provider', ok: true, compatibleApis: preferredApiIds.length,
        category: sel.category, region: sel.region || '',
      });
    } catch (e) {
      console.error('[buy] purchasePreflightPool error:', e.message);
      // Fail closed only when no compatible credential/quota can be proven.
      // Temporary LOCKED state is handled by the post-payment queue.
      clearLock(lockKey);
      await answerCb(ctx,
        `Gagal memvalidasi provider ${sel.category.toUpperCase()}: ${String(e.message).slice(0, 140)}`,
        true);
      return userHandler.renderSpecUnavailable(ctx, sel.category, sel.tier);
    }
  }

  // Generate one copy-friendly, Windows-safe RDP password per order.
  // It is generated only after OS/provider preflight succeeds, then the same
  // exact value is persisted and reused end-to-end. No orchestrator may rotate it.
  let autoRdpPassword = '';
  if (sel.category === 'rdp') {
    const { generateAdminPassword } = require('../utils/passwordGen');
    const { validateWindowsPassword } = require('../provision/rdp/rdpConfig');
    // Use the existing Admin Panel → Credential Manager as the only source
    // of password configuration. Environment variables must not override it.
    const requestedLength = Math.max(12, Math.min(64,
      parseInt(s.passwordLength, 10) || 12));
    const excludeAmbiguous = (s.passwordExcludeAmbiguous || 'on') === 'on';
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = generateAdminPassword(requestedLength, excludeAmbiguous);
      if (validateWindowsPassword(candidate, 'administrator').ok) {
        autoRdpPassword = candidate;
        break;
      }
    }
    if (!autoRdpPassword) {
      clearLock(lockKey);
      throw new Error('Gagal membuat password RDP otomatis yang valid.');
    }
  }

  const order = await orderService.createOrder({
    from: ctx.from,
    category: sel.category, tier: sel.tier, slot: sel.slot,
    spec, price,
    originalPrice: originalPrice,
    promoName: (promo && promo.name) || '',
    promoOff: eff.off || 0,
    region: sel.region,
    osType: sel.osType || '',
    osFamily: sel.osFamily,
    osVersion: sel.osVersion,
    warranty,
    replace: replaceOf(s, sel.category, sel.tier),
    purchasePreflightChecks,
  });

  // Atomically reserve one of ten potential waiting slots BEFORE exposing a
  // QRIS invoice. This is what guarantees that concurrent webhook payments can
  // all be admitted immediately instead of creating an unpaid/paid overflow.
  let queueAdmission;
  try {
    queueAdmission = await require('../services/provisionQueueCapacityService').reserve(order);
  } catch (error) {
    await orderService.setStatus(order._id, 'cancelled', {
      rejectReason: `queue admission error: ${String(error && error.message || error).slice(0, 180)}`,
    }).catch(() => {});
    clearLock(lockKey);
    clearSession(ctx.from.id);
    await answerCb(ctx, 'Gagal menyiapkan antrean. Tidak ada invoice pembayaran yang dibuat.', true);
    return userHandler.renderHome(ctx);
  }
  if (!queueAdmission.ok) {
    await orderService.setStatus(order._id, 'cancelled', {
      rejectReason: 'provision queue full before payment invoice creation',
    });
    clearLock(lockKey);
    clearSession(ctx.from.id);
    await answerCb(ctx, '⛔ Antrean maksimal 10 pengguna sudah penuh', true);
    return userHandler.renderQueueFull(ctx);
  }

  // ===== REWARD-ORDER FAST PATH =====
  if (sel.isReward) {
    const rewardService = require('../services/rewardService');
    const cfg = await rewardService.getConfig();
    const tier = (sel.rewardKind === 'loyalty' ? cfg.loyaltyTiers : cfg.referralTiers).find(t => t.threshold === sel.rewardThreshold);
    if (!tier || !tier.active) {
      await orderService.setStatus(order._id, 'cancelled', {
        rejectReason: 'reward tier inactive before provisioning',
      });
      clearLock(lockKey);
      await answerCb(ctx, 'Reward tier tidak aktif', true);
      return userHandler.renderHome(ctx);
    }
    const p = await rewardService.ensureProgress(ctx.from.id);
    const claimedList = sel.rewardKind === 'loyalty' ? p.claimedLoyalty : p.claimedReferral;
    if (claimedList.includes(sel.rewardThreshold)) {
      await orderService.setStatus(order._id, 'cancelled', {
        rejectReason: 'reward already claimed before provisioning',
      });
      clearLock(lockKey);
      await answerCb(ctx, 'Sudah pernah diklaim', true);
      return userHandler.renderHome(ctx);
    }
    let genPass = '';
    if (sel.authMethod !== 'ssh') {
      if (sel.category === 'rdp') {
        genPass = autoRdpPassword;
      } else {
        const { generatePassword } = require('../utils/password');
        const len = parseInt(s.passwordLength, 10) || 12;
        const excludeAmbig = (s.passwordExcludeAmbiguous || 'on') === 'on';
        genPass = generatePassword(len, excludeAmbig);
      }
    }
    await orderService.setStatus(order._id, 'processing', {
      authMethod: sel.authMethod === 'ssh' ? 'ssh' : 'password',
      sshPublicKey: sel.sshPublicKey || '',
      generatedPassword: genPass,
      preferredApiIds,
      isRewardOrder: true,
      rewardKind: sel.rewardKind,
      rewardThreshold: sel.rewardThreshold,
      total: 0, price: 0,
      autoProvision: true,
      provisionStatus: 'queued',
      provisionRequestedAt: new Date(),
      paidAt: new Date(),
      paymentGateway: 'reward',
    });
    await rewardService.recordClaim(ctx.from.id, sel.rewardKind, tier);
    clearSession(ctx.from.id);
    clearLock(lockKey);
    await answerCb(ctx, '🎁 Reward diproses');
    const s2 = await getSettings();
    const { safeEditMedia } = require('../utils/safeEdit');
    const anchorMsg = ctx.callbackQuery && ctx.callbackQuery.message;
    const msg = await safeEditMedia(ctx, {
      type: 'photo', media: s2.homeBanner,
      caption:
`🎁 *KLAIM REWARD DIPROSES*

🧾 Invoice: \`${order.invoice}\`
🛍 Produk : ${order.productName}
🎯 Tier   : ${sel.rewardKind === 'loyalty' ? 'Loyalty' : 'Referral'} ${sel.rewardThreshold}

_Sistem sedang membuat VPS reward Anda..._`,
      parse_mode: 'Markdown',
    }, { reply_markup: { inline_keyboard: [] } });
    try {
      const chatId = anchorMsg ? anchorMsg.chat.id : ctx.from.id;
      const messageId = anchorMsg ? anchorMsg.message_id : (msg && msg.message_id);
      if (chatId && messageId) {
        await orderService.setStatus(order._id, 'processing', { progressChatId: chatId, progressMessageId: messageId });
      }
    } catch (_) {}
    const fresh = await orderService.getById(order._id);
    const bot = ctx.telegram && { telegram: ctx.telegram };
    require('../provision/orchestrator').provisionOrder(bot, fresh).catch(err =>
      console.error('reward provision:', err && err.message));
    return;
  }

  // RDP: persist the single automatically generated password.
  // VPS password mode keeps the existing system-generated password behaviour.
  let generatedPassword = '';
  if (sel.authMethod !== 'ssh') {
    if (sel.category === 'rdp') {
      generatedPassword = autoRdpPassword;
    } else {
      const { generatePassword } = require('../utils/password');
      const len = parseInt(s.passwordLength, 10) || 12;
      const excludeAmbig = (s.passwordExcludeAmbiguous || 'on') === 'on';
      generatedPassword = generatePassword(len, excludeAmbig);
    }
  }
  // Persist auth choice + vetted provider pool from stock validation.
  await orderService.setStatus(order._id, 'waiting_payment', {
    authMethod: sel.authMethod === 'ssh' ? 'ssh' : 'password',
    sshPublicKey: sel.sshPublicKey || '',
    generatedPassword,
    preferredApiIds,
  });
  clearSession(ctx.from.id);
  await answerCb(ctx, '✅ Invoice dibuat');

  // Route based on enabled payment methods
  const enabled = await require('../services/settingService').enabledPaymentMethodsAsync(s);
  if (!enabled.length) {
    await orderService.setStatus(order._id, 'cancelled', {
      rejectReason: 'no active payment method after invoice creation',
    });
    await answerCb(ctx, 'Belum ada metode pembayaran aktif', true);
    return userHandler.renderHome(ctx);
  }
  if (enabled.length === 1) {
    await orderService.setStatus(order._id, 'waiting_payment', { paymentMethod: enabled[0].key });
    return userHandler.renderPayment(ctx, order._id.toString());
  }
  return userHandler.renderMethodSelector(ctx, order._id.toString());
}

// User picks a payment method
async function handlePickMethod(ctx, key, orderId) {
  const o = await orderService.getById(orderId);
  if (!o || String(o.userId) !== String(ctx.from.id)) { await answerCb(ctx, 'Pesanan tidak ditemukan', true); return; }
  if (o.status !== 'waiting_payment') { await answerCb(ctx, 'Status tidak valid', true); return; }
  if (o.paymentGatewayRef && o.paymentMethod && o.paymentMethod !== key) {
    await answerCb(ctx, 'Invoice pembayaran sudah aktif. Batalkan invoice terlebih dahulu.', true);
    return userHandler.renderPayment(ctx, orderId);
  }
  const s = await getSettings();
  const m = await require('../services/settingService').paymentMethodByKeyAsync(s, key);
  if (!m || !m.enabled) { await answerCb(ctx, 'Metode tidak tersedia', true); return; }
  // If switching to a different auto-gateway, drop cached invoice so a fresh
  // one is created for the new gateway (prevents stale QR/checkout leaking).
  const patch = { paymentMethod: key };
  if (o.paymentGateway && o.paymentGateway !== (m.gateway || '')) {
    patch.paymentGateway = '';
    patch.paymentGatewayRef = '';
    patch.paymentQrUrl = '';
    patch.paymentCheckoutUrl = '';
    patch.paymentExpiryTime = '';
    patch.paymentLastCheckedAt = null;
    patch.paymentCheckCount = 0;
    patch.paymentLastStatus = '';
    patch.paymentLastError = '';
    patch.cryptoWalletAddress = '';
    patch.cryptoNetwork = '';
    patch.cryptoTokenContract = '';
    patch.cryptoExpectedAmount = '';
    patch.cryptoExpectedAmountAtomic = '';
    patch.cryptoInvoiceCreatedAt = null;
    patch.cryptoInvoiceExpiresAt = null;
    patch.cryptoTxId = undefined;
    patch.cryptoDetectedAt = null;
    patch.cryptoLastCheckedAt = null;
  }
  await orderService.setStatus(o._id, 'waiting_payment', patch);
  await answerCb(ctx, `✅ Metode ${m.label} dipilih`);
  return userHandler.renderPayment(ctx, orderId);
}

// User wants to change method
async function handleChangeMethod(ctx, orderId) {
  const o = await orderService.getById(orderId);
  if (!o || String(o.userId) !== String(ctx.from.id)) {
    await answerCb(ctx, 'Pesanan tidak ditemukan', true);
    return;
  }
  if (o.paymentGatewayRef) {
    await answerCb(ctx, 'Invoice pembayaran sudah aktif. Batalkan invoice terlebih dahulu.', true);
    return userHandler.renderPayment(ctx, orderId);
  }
  await answerCb(ctx);
  return userHandler.renderMethodSelector(ctx, orderId);
}

// ============ CANCEL ============
async function handleCancel(ctx, orderId) {
  const o = await orderService.getById(orderId);
  if (!o || String(o.userId) !== String(ctx.from.id)) {
    await answerCb(ctx, 'Pesanan tidak ditemukan', true);
    return;
  }
  if (o.status !== 'waiting_payment') {
    await answerCb(ctx, 'Pesanan tidak dapat dibatalkan', true);
    return userHandler.renderOrderDetail(ctx, orderId);
  }

  // Never cancel a paid QRIS locally. Verify the gateway first, then either
  // start provisioning immediately or cancel the still-pending QRIS upstream.
  if (o.paymentGateway === 'autogopay' && o.paymentGatewayRef) {
    await answerCb(ctx, '⏳ Memeriksa invoice sebelum dibatalkan...');
    const autogopay = require('../payments/autogopay');
    const statusResult = await autogopay.getStatus(o.paymentGatewayRef);
    if (!statusResult.ok) {
      await answerCb(ctx, `Pembatalan ditunda: ${statusResult.error || 'status gateway tidak dapat diperiksa'}`, true);
      return userHandler.renderPayment(ctx, orderId);
    }

    const tx = statusResult.transaction || autogopay.parseTransaction(statusResult.data || {});
    if (autogopay.isPaidStatus(tx.status)) {
      const { processPaidOrder } = require('../services/paymentProcessor');
      const bot = ctx.telegram ? { telegram: ctx.telegram } : null;
      await processPaidOrder(bot, o._id, {
        gateway: 'autogopay',
        gatewayRef: tx.id || o.paymentGatewayRef,
        actor: 'autogopay:cancel-race-protection',
      });
      await answerCb(ctx, '✅ Pembayaran sudah diterima. Provisioning dimulai otomatis.', true);
      return;
    }

    if (['expire', 'expired', 'cancel', 'cancelled'].includes(String(tx.status || '').toLowerCase())) {
      await orderService.setStatus(o._id, 'cancelled', {
        paymentLastCheckedAt: new Date(),
        paymentLastStatus: tx.status,
        paymentLastError: '',
      });
      clearSession(ctx.from.id);
      await answerCb(ctx, '❌ Invoice sudah tidak aktif');
      return userHandler.renderOrders(ctx);
    }

    const cancellation = await autogopay.refundInvoice({
      orderId: String(o._id),
      gatewayRef: o.paymentGatewayRef,
    });
    if (!cancellation.ok) {
      // A payment may settle between the status check and cancel request. Recheck
      // once before refusing so a paid order can never be discarded.
      const recheck = await autogopay.getStatus(o.paymentGatewayRef);
      const latest = recheck.ok
        ? (recheck.transaction || autogopay.parseTransaction(recheck.data || {}))
        : null;
      if (latest && autogopay.isPaidStatus(latest.status)) {
        const { processPaidOrder } = require('../services/paymentProcessor');
        const bot = ctx.telegram ? { telegram: ctx.telegram } : null;
        await processPaidOrder(bot, o._id, {
          gateway: 'autogopay',
          gatewayRef: latest.id || o.paymentGatewayRef,
          actor: 'autogopay:cancel-race-recheck',
        });
        await answerCb(ctx, '✅ Pembayaran sudah diterima. Provisioning dimulai otomatis.', true);
        return;
      }
      await answerCb(ctx, `Invoice belum dapat dibatalkan: ${cancellation.error || 'gateway menolak pembatalan'}`, true);
      return userHandler.renderPayment(ctx, orderId);
    }
  }

  await orderService.setStatus(o._id, 'cancelled');
  clearSession(ctx.from.id);
  await answerCb(ctx, '❌ Pesanan dibatalkan');
  return userHandler.renderOrders(ctx);
}

module.exports = {
  handlePurchaseTermsStart,
  handlePurchaseTermsDecision,
  handleSpecSelect,
  handleRegionSelect,
  handleOsFamilySelect,
  handleVpsOsVersionSelect,
  handleRdpVersionSelect,
  handleRdpAvailabilityRefresh,
  handleAuthMethodSelect,
  handleSshInputText,
  handleBack,
  handleConfirmOrder,
  handlePickMethod,
  handleChangeMethod,
  handleCancel,
};
