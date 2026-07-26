const { adminMenu, adminBack, cancelKb, bannerMenu, captionMenu, priceMenu, priceTierMenu, priceSlotMenu, specMenu, listMenu, osvFamilyMenu, replaceMenu,
  advancedMenu, paymentMethodsMenu, paymentMethodEdit, gateMenu, broadcastPreviewMenu,
} = require('../keyboards/admin');
const { safeEditText, answerCb, respondInSession, respondSaved } = require('../utils/safeEdit');
const { clearSession, getSession, openInputSession } = require('./sessionStore');
const { getPanel } = require('./adminPanelStore');
const orderService = require('../services/orderService');
const userService = require('../services/userService');
const { getSettings, updateSetting, BANNER_SCOPES, CAPTION_SCOPES, specOf, vpsOsFamilies,
  allPaymentMethods, paymentMethodByKey,
} = require('../services/settingService');
const { rupiah, statusLabel } = require('../utils/format');

// Edit the admin panel message with a new result + main menu (single-message UX).
// Also deletes the admin's input message so chat stays clean.
async function editPanel(ctx, text, kb = adminMenu()) {
  const panel = getPanel(ctx.from.id);
  // Best-effort: delete admin's text/photo input
  if (ctx.message) { try { await ctx.deleteMessage(ctx.message.message_id); } catch (_) {} }
  if (panel) {
    try {
      await ctx.telegram.editMessageText(panel.chatId, panel.messageId, undefined, text, {
        parse_mode: 'Markdown', ...kb,
      });
      return;
    } catch (_) { /* fallthrough to reply */ }
  }
  await ctx.reply(text, { parse_mode: 'Markdown', ...kb });
}

async function renderAdminHome(ctx) {
  const text =
`👑 *ADMIN CONTROL CENTER*

Kelola toko melalui kategori di bawah.
Menu dibuat ringkas agar lebih nyaman digunakan dari HP.`;
  return safeEditText(ctx, text, { parse_mode: 'Markdown', ...adminMenu() });
}

async function renderDashboard(ctx) {
  const [stats, users] = await Promise.all([orderService.dashboardStats(), userService.countUsers()]);
  const text =
`📊 *DASHBOARD REALTIME*

👥 Total User: *${users}*
🧾 Total Order: *${stats.totalOrders}*
📅 Order Hari Ini: *${stats.todayOrders}*

🕐 Pending Payment: *${stats.waitingPayment}*
🔎 Waiting Confirmation: *${stats.waitingReview}*
⚙️ Processing: *${stats.processing}*
✅ Success: *${stats.success}*

💰 Revenue: *${rupiah(stats.revenue)}*`;
  return safeEditText(ctx, text, { parse_mode: 'Markdown', ...adminBack() });
}

async function handleAdminText(ctx, bot) {
  const session = getSession(ctx.from.id);
  if (!session || !session.action || !session.action.startsWith('admin_')) {
    if (session && (session.action === 'promo_add' || session.action === 'promo_edit')) {
      return require('./promoAdminHandler').handleText(ctx);
    }
    return false;
  }
  const text = ctx.message.text;

  if (session.action === 'admin_edit_banner') {
    await updateSetting({ [session.field]: text });
    clearSession(ctx.from.id);
    return respondSaved(ctx, `✅ Banner *${session.label}* berhasil diubah.\n\nPilih menu berikutnya:`, session.returnTo || 'a:home');
  }
  if (session.action === 'admin_edit_caption') {
    const val = text.trim() === '-' ? '' : text;
    await updateSetting({ [session.field]: val });
    clearSession(ctx.from.id);
    return respondSaved(ctx, `✅ *${session.label}* berhasil diubah.\n\nPilih menu berikutnya:`, session.returnTo || 'a:home');
  }
  if (session.action === 'admin_edit_price') {
    // Validasi Base Price:
    // • Hanya angka non-negatif (0, 1, 2, ..., n) yang diperbolehkan.
    // • 0 SAH → produk otomatis Nonaktif (dipakai oleh sistem status produk).
    // • Tolak: negatif, huruf, karakter khusus, kosong, null.
    const raw = String(text || '').trim();
    if (!/^\d+$/.test(raw)) {
      return respondInSession(ctx, '⚠️ Harga tidak valid. Kirim angka bulat ≥ 0 (contoh: 0, 5000, 20000):');
    }
    const price = parseInt(raw, 10);
    if (!Number.isFinite(price) || price < 0) {
      return respondInSession(ctx, '⚠️ Harga tidak valid. Kirim angka bulat ≥ 0:');
    }
    await updateSetting({ [session.field]: price });
    clearSession(ctx.from.id);
    const statusNote = price === 0
      ? '\n\n_Produk akan otomatis Nonaktif (Base Price = 0)._'
      : '';
    return respondSaved(ctx, `✅ Harga *${session.label}* berhasil diubah → ${rupiah(price)}.${statusNote}\n\nPilih menu berikutnya:`, session.returnTo || 'a:home');
  }
  if (session.action === 'admin_edit_spec') {
    await updateSetting({ [session.field]: text });
    clearSession(ctx.from.id);
    return respondSaved(ctx, `✅ Spesifikasi *${session.label}* berhasil diubah.\n\nPilih menu berikutnya:`, session.returnTo || 'a:home');
  }
  if (session.action === 'admin_broadcast_input') {
    return prepareBroadcastDraft(ctx, { message: text });
  }
  if (session.action === 'admin_broadcast_edit_en') {
    const englishText = String(text || '').trim();
    const limit = broadcastInputLimit(session.media);
    if (!englishText && session.sourceText) {
      return respondInSession(ctx, '⚠️ Teks bahasa Inggris tidak boleh kosong. Kirim versi bahasa Inggris yang sudah diperbaiki.');
    }
    if (englishText.length > limit) {
      return respondInSession(ctx, `⚠️ Teks bahasa Inggris terlalu panjang (${englishText.length}/${limit} karakter).`);
    }
    openInputSession(ctx, {
      ...session,
      action: 'admin_broadcast_preview',
      englishText,
      autoTranslate: true,
      translationReady: true,
      translationProvider: 'manual',
      translationError: '',
    });
    return renderBroadcastPreview(ctx);
  }
  if (session.action === 'admin_broadcast') {
    clearSession(ctx.from.id);
    return doBroadcast(ctx, bot, text);
  }
  if (session.action === 'admin_edit_list') {
    // text is newline-separated list
    const items = text.split('\n').map(s => s.trim()).filter(Boolean);
    if (!items.length) return respondInSession(ctx, '⚠️ List tidak boleh kosong. Kirim ulang:');
    await updateSetting({ [session.field]: items });
    clearSession(ctx.from.id);
    return respondSaved(ctx, `✅ List *${session.label}* diperbarui (${items.length} item).\n\nPilih menu berikutnya:`, session.returnTo || 'a:home');
  }
  if (session.action === 'admin_edit_osversions') {
    const items = text.split('\n').map(s => s.trim()).filter(Boolean);
    if (!items.length) return respondInSession(ctx, '⚠️ List tidak boleh kosong. Kirim ulang:');
    const s = await getSettings();
    const map = { ...(s.vpsOsVersions || {}) };
    map[session.family] = items;
    await updateSetting({ vpsOsVersions: map });
    clearSession(ctx.from.id);
    return respondSaved(ctx, `✅ Versi OS *${session.family}* diperbarui (${items.length} item).\n\nPilih menu berikutnya:`, session.returnTo || 'a:home');
  }
  if (session.action === 'admin_edit_replace') {
    // Kosongkan bila admin mengirim '-' → fallback ke global tierReplace.
    const val = String(text || '').trim() === '-' ? '' : text;
    await updateSetting({ [session.field]: val });
    clearSession(ctx.from.id);
    const shown = val || '(kosong → pakai fallback global)';
    return respondSaved(ctx, `✅ Replace *${session.label}* berhasil diubah → \`${shown}\`.\n\nPilih menu berikutnya:`, session.returnTo || 'a:rep:menu');
  }
  if (session.action === 'admin_edit_text') {
    await updateSetting({ [session.field]: text });
    clearSession(ctx.from.id);
    return respondSaved(ctx, `✅ *${session.label}* berhasil diubah.\n\nPilih menu berikutnya:`, session.returnTo || 'a:home');
  }
  if (session.action === 'admin_autocancel') {
    const raw = String(text || '').trim();
    if (!/^\d+$/.test(raw)) return respondInSession(ctx, '⚠️ Angka tidak valid. Kirim ulang (menit):');
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n) || n < 0 || n > 43_200) return respondInSession(ctx, '⚠️ Nilai harus 0–43200 menit:');
    await updateSetting({ autoCancelMinutes: n });
    clearSession(ctx.from.id);
    return respondSaved(ctx, `✅ Auto-cancel diatur ke *${n} menit*.\n\nPilih menu berikutnya:`, session.returnTo || 'a:home');
  }
  if (session.action === 'admin_user_notify_ttl' || session.action === 'admin_admin_notify_ttl') {
    const raw = String(text || '').trim();
    if (!/^\d+$/.test(raw)) return respondInSession(ctx, '⚠️ Kirim angka bulat dalam hitungan detik (0–86400):');
    const seconds = parseInt(raw, 10);
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 86_400) {
      return respondInSession(ctx, '⚠️ Nilai harus 0–86400 detik. 0 berarti tidak dihapus:');
    }
    const isUser = session.action === 'admin_user_notify_ttl';
    const field = isUser ? 'userNotifyTTL' : 'adminNotifyTTL';
    await updateSetting({ [field]: seconds });
    clearSession(ctx.from.id);
    const target = isUser ? 'notifikasi user' : 'notifikasi admin';
    const shown = seconds === 0 ? 'tidak dihapus' : `${seconds} detik`;
    return respondSaved(ctx, `✅ Auto-delete ${target} diatur menjadi *${shown}*.`, session.returnTo || 'a:notify:menu');
  }
  if (session.action === 'admin_receipt_channel') {
    clearSession(ctx.from.id);
    return respondSaved(ctx, 'ℹ️ Resi sekarang dikirim langsung ke user pemilik order. Channel tidak lagi diperlukan.', session.returnTo || 'a:adv:menu');
  }
  if (session.action === 'admin_catalog_channel') {
    clearSession(ctx.from.id);
    return respondSaved(ctx, 'ℹ️ Katalog sekarang dikirim langsung melalui bot. Channel katalog tidak lagi diperlukan.', 'a:catalog:menu');
  }
  // ─── Database Manager: URI input (Test / Migrate) ─────────────────────
  if (session.action === 'admin_db_test_uri' || session.action === 'admin_db_migrate_uri') {
    const uri = text.trim();
    clearSession(ctx.from.id);
    const dbAction = session.action === 'admin_db_test_uri' ? 'test' : 'migrate';
    const admDb = require('../handlers/dbAdminHandler');
    return admDb.handleUriInput(ctx, uri, dbAction);
  }
  if (session.action === 'admin_gate_list') {
    const items = text.split('\n').map(s => s.trim()).filter(Boolean);
    await updateSetting({ requiredChannels: items });
    clearSession(ctx.from.id);
    return respondSaved(ctx, `✅ Daftar channel diperbarui (${items.length} channel).\n\nPilih menu berikutnya:`, session.returnTo || 'a:home');
  }
  if (session.action === 'admin_send_credentials') {
    const o = await orderService.getById(session.orderId);
    if (!o) { clearSession(ctx.from.id); return respondSaved(ctx, '❌ Order tidak ditemukan.', session.returnTo || 'a:home'); }
    await orderService.setStatus(o._id, o.status, { credentials: text });
    clearSession(ctx.from.id);
    try {
      const payload = await require('../services/i18nService').localizeDirect(
        o.userId,
`🔐 *KREDENSIAL PESANAN ANDA*

🧾 Invoice: \`${o.invoice}\`
🛍 Produk: ${o.productName}

\`\`\`
${text}
\`\`\`

_Simpan baik-baik. Jika ada kendala silakan hubungi admin._`,
        { parse_mode: 'Markdown' },
      );
      await bot.telegram.sendMessage(o.userId, payload.text, payload.extra);
    } catch (e) { console.error('Send credentials failed:', e.message); }
    return editPanel(ctx, `✅ Kredensial terkirim ke user untuk invoice \`${o.invoice}\`.\n\nPilih menu berikutnya:`);
  }
  return false;
}

// ===== LIST EDITOR (regions / os families / versions) =====
async function showListMenu(ctx) {
  await answerCb(ctx);
  return safeEditText(ctx,
`🌍 *REGION / OS / VERSI*

Pilih daftar yang ingin diubah:
- Region VPS / RDP
- OS Family (VPS)
- Versi OS VPS per family
- Versi Windows / Linux RDP
- Teks garansi & replace`,
    { parse_mode: 'Markdown', ...listMenu() });
}

const LIST_LABELS = {
  vpsRegions: 'Region VPS',
  rdpRegions: 'Region RDP',
  vpsOsFamilies: 'OS Family VPS',
  rdpWindowsVersions: 'Versi Windows RDP',
  rdpLinuxVersions: 'Versi Linux RDP',
};

async function startEditList(ctx, field) {
  const label = LIST_LABELS[field];
  if (!label) { await answerCb(ctx, 'Tidak valid', true); return; }
  const s = await getSettings();
  const current = Array.isArray(s[field]) ? s[field] : [];
  openInputSession(ctx, { action: 'admin_edit_list', field, label, returnTo: 'a:list:menu' });
  await answerCb(ctx);
  return safeEditText(ctx,
`📝 *EDIT ${label.toUpperCase()}*

List saat ini:
\`\`\`
${current.join('\n') || '(kosong)'}
\`\`\`

Kirim *list baru* (satu item per baris). Item akan menggantikan list yang ada.`,
    { parse_mode: 'Markdown', ...cancelKb('a:list:menu') });
}

async function showRdpOsStatusMenu(ctx) {
  const { Markup } = require('telegraf');
  const catalog = require('../provision/rdp/osCatalog');
  const settings = await getSettings();
  const statuses = settings.rdpOsStatuses || {};
  const rows = [];
  const addRows = (type, labels, icon) => {
    labels.forEach((label, index) => {
      const stable = catalog.isOsStable(statuses, type, label);
      rows.push([Markup.button.callback(
        `${stable ? '🟢 Stable' : '⚫ Nonaktif'} • ${icon} ${label}`,
        `a:rdpstatus:${type === 'windows' ? 'w' : 'l'}:${index}`,
      )]);
    });
  };
  addRows('windows', settings.rdpWindowsVersions || [], '🪟');
  addRows('linux', settings.rdpLinuxVersions || [], '🐧');
  rows.push([Markup.button.callback('⬅️ Back', 'a:list:menu')]);
  await answerCb(ctx);
  return safeEditText(ctx,
`🧪 *STATUS OS RDP*

🟢 *Stable* muncul kepada user setelah jalur installer tersedia.
⚫ *Nonaktif* tetap tersimpan di Admin Panel tetapi tidak muncul di menu user.

Tiga OS yang saat ini berjalan tidak diubah otomatis. Aktifkan versi lain satu per satu setelah diuji.`,
    { parse_mode: 'Markdown', ...Markup.inlineKeyboard(rows) });
}

async function toggleRdpOsStatus(ctx, typeCode, index) {
  const type = typeCode === 'l' ? 'linux' : 'windows';
  const field = type === 'windows' ? 'rdpWindowsVersions' : 'rdpLinuxVersions';
  const settings = await getSettings();
  const labels = Array.isArray(settings[field]) ? settings[field] : [];
  const label = labels[index];
  if (!label) { await answerCb(ctx, 'OS tidak ditemukan', true); return showRdpOsStatusMenu(ctx); }

  const catalog = require('../provision/rdp/osCatalog');
  const statuses = { ...(settings.rdpOsStatuses || {}) };
  const key = catalog.statusKey(type, label);
  const enabling = !catalog.isOsStable(statuses, type, label);
  if (enabling) {
    try {
      if (type === 'windows') {
        const entry = require('../provision/rdp/windowsInstaller').resolveEntry(label);
        if (!entry || !catalog.isWindowsEntrySelectable(entry)) {
          await answerCb(ctx, 'ISO/image OS ini belum siap. Konfigurasikan sumbernya terlebih dahulu.', true);
          return showRdpOsStatusMenu(ctx);
        }
      } else {
        require('../provision/rdp/linuxInstaller').resolveLinuxTarget(label);
      }
    } catch (e) {
      await answerCb(ctx, `OS belum dapat diaktifkan: ${String(e.message).slice(0, 130)}`, true);
      return showRdpOsStatusMenu(ctx);
    }
  }
  statuses[key] = enabling ? catalog.STATUS_STABLE : catalog.STATUS_DISABLED;
  await updateSetting({ rdpOsStatuses: statuses });
  await answerCb(ctx, enabling ? '✅ OS diaktifkan sebagai Stable' : '⚫ OS dinonaktifkan');
  return showRdpOsStatusMenu(ctx);
}

async function showOsvFamilyMenu(ctx) {
  const s = await getSettings();
  const fams = vpsOsFamilies(s);
  if (!fams.length) { await answerCb(ctx, 'OS Family kosong, edit dulu', true); return; }
  await answerCb(ctx);
  return safeEditText(ctx, '📦 *VERSI OS VPS*\n\nPilih OS family untuk mengubah daftar versinya:',
    { parse_mode: 'Markdown', ...osvFamilyMenu(fams) });
}

async function startEditOsVersions(ctx, famIdx) {
  const s = await getSettings();
  const fams = vpsOsFamilies(s);
  const family = fams[famIdx];
  if (!family) { await answerCb(ctx, 'Family tidak valid', true); return; }
  const current = (s.vpsOsVersions && s.vpsOsVersions[family]) || [];
  openInputSession(ctx, { action: 'admin_edit_osversions', family, returnTo: 'a:osv:menu' });
  await answerCb(ctx);
  return safeEditText(ctx,
`📝 *EDIT VERSI ${family.toUpperCase()}*

List saat ini:
\`\`\`
${current.join('\n') || '(kosong)'}
\`\`\`

Kirim *list versi baru* (satu item per baris).`,
    { parse_mode: 'Markdown', ...cancelKb('a:osv:menu') });
}

const TEXT_LABELS = {
  tierWarrantyLow: 'Garansi LOW',
  tierWarrantyBasic: 'Garansi BASIC',
  tierWarrantyMedium: 'Garansi MEDIUM',
};

const REPLACE_LABELS = {
  'vps:low':    { key: 'vpsLowReplace',    label: '☁ VPS LOW' },
  'vps:basic':  { key: 'vpsBasicReplace',  label: '☁ VPS BASIC' },
  'vps:medium': { key: 'vpsMediumReplace', label: '☁ VPS MEDIUM' },
  'rdp:low':    { key: 'rdpLowReplace',    label: '🖥 RDP LOW' },
  'rdp:basic':  { key: 'rdpBasicReplace',  label: '🖥 RDP BASIC' },
  'rdp:medium': { key: 'rdpMediumReplace', label: '🖥 RDP MEDIUM' },
};

// Menampilkan daftar paket untuk pemilihan Replace Text (per paket).
async function showReplaceMenu(ctx) {
  const s = await getSettings();
  const { replaceOf } = require('../services/settingService');
  const rows = [];
  for (const [k, v] of Object.entries(REPLACE_LABELS)) {
    const [cat, tier] = k.split(':');
    const val = replaceOf(s, cat, tier) || '(kosong)';
    rows.push(`• ${v.label} → \`${val}\``);
  }
  await answerCb(ctx);
  return safeEditText(ctx,
`🔁 *EDIT REPLACE TEXT (PER PAKET)*

Pilih paket untuk mengubah teks Replace-nya. Nilai kosong akan otomatis memakai teks fallback global (\`tierReplace\`).

${rows.join('\n')}`,
    { parse_mode: 'Markdown', ...replaceMenu() });
}

// Mulai sesi input teks Replace untuk paket (category, tier).
async function startEditReplace(ctx, category, tier) {
  const cfg = REPLACE_LABELS[`${category}:${tier}`];
  if (!cfg) { await answerCb(ctx, 'Paket tidak valid', true); return; }
  const s = await getSettings();
  const { replaceOf } = require('../services/settingService');
  const current = replaceOf(s, category, tier);
  openInputSession(ctx, {
    action: 'admin_edit_replace',
    field: cfg.key,
    label: cfg.label,
    returnTo: 'a:rep:menu',
  });
  await answerCb(ctx);
  return safeEditText(ctx,
`📝 *EDIT REPLACE — ${cfg.label}*

Nilai saat ini:
\`\`\`
${current || '(kosong → pakai fallback global)'}
\`\`\`

Kirim teks Replace baru untuk *${cfg.label}*.
Contoh: \`1x\`, \`2x\`, atau kalimat bebas seperti \`1x Replace selama masa garansi\`.
Ketik \`-\` untuk mengosongkan (agar memakai fallback global).`,
    { parse_mode: 'Markdown', ...cancelKb('a:rep:menu') });
}

async function startEditText(ctx, field) {
  const label = TEXT_LABELS[field];
  if (!label) { await answerCb(ctx, 'Tidak valid', true); return; }
  const s = await getSettings();
  const current = s[field] || '';
  openInputSession(ctx, { action: 'admin_edit_text', field, label, returnTo: 'a:list:menu' });
  await answerCb(ctx);
  return safeEditText(ctx,
`📝 *EDIT ${label.toUpperCase()}*

Nilai saat ini:
\`\`\`
${current}
\`\`\`

Kirim teks baru:`,
    { parse_mode: 'Markdown', ...cancelKb('a:list:menu') });
}

// ===== Banner =====
async function showBannerMenu(ctx) {
  await answerCb(ctx);
  return safeEditText(ctx, '🖼 *UBAH BANNER*\n\nPilih banner yang ingin diubah:', {
    parse_mode: 'Markdown', ...bannerMenu(),
  });
}
async function startEditBanner(ctx, scopeKey) {
  const scope = BANNER_SCOPES[scopeKey];
  if (!scope) { await answerCb(ctx, 'Scope tidak valid', true); return; }
  openInputSession(ctx, { action: 'admin_edit_banner', field: scope.banner, label: scope.label, returnTo: 'a:banner:menu' });
  await answerCb(ctx);
  return safeEditText(ctx,
    `🖼 *UBAH BANNER ${scope.label.toUpperCase()}*\n\nKirim *foto* baru atau *URL gambar*:`,
    { parse_mode: 'Markdown', ...cancelKb('a:banner:menu') });
}

// ===== Caption =====
async function showCaptionMenu(ctx) {
  await answerCb(ctx);
  return safeEditText(ctx, '📝 *UBAH CAPTION*\n\nPilih caption yang ingin diubah:', {
    parse_mode: 'Markdown', ...captionMenu(),
  });
}
async function startEditCaption(ctx, scopeKey) {
  const scope = CAPTION_SCOPES[scopeKey];
  if (!scope) { await answerCb(ctx, 'Scope tidak valid', true); return; }
  const s = await getSettings();
  const currentVal = s[scope.caption] || '';
  openInputSession(ctx, { action: 'admin_edit_caption', field: scope.caption, label: scope.label, returnTo: 'a:caption:menu' });
  await answerCb(ctx);
  return safeEditText(ctx,
`📝 *EDIT CAPTION ${scope.label.toUpperCase()}*

Caption saat ini:
\`\`\`
${currentVal.slice(0, 800)}
\`\`\`

Kirim *teks caption baru* (Markdown didukung):`,
    { parse_mode: 'Markdown', ...cancelKb('a:caption:menu') });
}

// ===== Price & Spec =====
// Tampilan top-level: pilih kategori (VPS / RDP) atau ubah spesifikasi.
async function showPriceMenu(ctx) {
  const s = await getSettings();
  const lines = [];
  for (const cat of ['vps', 'rdp']) {
    for (const tier of ['low', 'basic', 'medium']) {
      const tierLabel = tier.toUpperCase();
      const slotsTxt = [1, 2, 3].map(i => {
        const { price } = specOf(s, cat, tier, i);
        return `  • Spec ${i}: ${price > 0 ? rupiah(price) : '_belum diatur_'}`;
      }).join('\n');
      lines.push(`*${cat.toUpperCase()} ${tierLabel}*\n${slotsTxt}`);
    }
  }
  await answerCb(ctx);
  return safeEditText(ctx,
`💰 *KELOLA HARGA & SPESIFIKASI*

${lines.join('\n\n')}

_Setiap kombinasi Paket + Spesifikasi memiliki harga sendiri._
_Pilih menu di bawah:_`,
    { parse_mode: 'Markdown', ...priceMenu() });
}

// Pilih tier untuk satu kategori
async function showPriceTierMenu(ctx, category) {
  const s = await getSettings();
  const lines = ['low', 'basic', 'medium'].map(tier => {
    const slots = [1, 2, 3].map(i => {
      const { price } = specOf(s, category, tier, i);
      return `Spec ${i}: ${price > 0 ? rupiah(price) : '_-_'}`;
    }).join(' | ');
    return `*${tier.toUpperCase()}* — ${slots}`;
  });
  await answerCb(ctx);
  return safeEditText(ctx,
`💰 *KELOLA HARGA ${category.toUpperCase()}*

${lines.join('\n')}

_Pilih paket yang ingin diubah:_`,
    { parse_mode: 'Markdown', ...priceTierMenu(category) });
}

// Pilih slot spec untuk (category, tier)
async function showPriceSlotMenu(ctx, category, tier) {
  const s = await getSettings();
  const slots = [1, 2, 3].map(i => {
    const { spec, price } = specOf(s, category, tier, i);
    return `*Spec ${i}* — ${price > 0 ? rupiah(price) : '_belum diatur_'}\n${spec.replace(/\n/g, ' | ')}`;
  }).join('\n\n');
  await answerCb(ctx);
  return safeEditText(ctx,
`💰 *${category.toUpperCase()} ${tier.toUpperCase()}*

${slots}

_Pilih Spec yang ingin diubah harganya:_`,
    { parse_mode: 'Markdown', ...priceSlotMenu(category, tier) });
}

// Prompt input harga untuk (category, tier, slot)
function capTier(t) { return t.charAt(0).toUpperCase() + t.slice(1); }
async function startEditPrice(ctx, category, tier, slot) {
  const label = `${category.toUpperCase()} ${tier.toUpperCase()} Spec ${slot}`;
  const field = `${category}${capTier(tier)}Price${slot}`;
  openInputSession(ctx, { action: 'admin_edit_price', field, label, returnTo: `a:price:c:${category}` });
  await answerCb(ctx);
  return safeEditText(ctx,
`💰 Kirim *harga baru* untuk *${label}* (angka saja, tanpa titik atau koma):`,
    { parse_mode: 'Markdown', ...cancelKb(`a:price:c:${category}`) });
}

// ===== Spec text (shared antar tier) =====
async function showSpecMenu(ctx) {
  const s = await getSettings();
  const lines = [];
  for (const cat of ['vps', 'rdp']) {
    for (const i of [1, 2, 3]) {
      const spec = s[`${cat}Spec${i}`] || '-';
      lines.push(`*${cat.toUpperCase()} Spec ${i}*\n${spec.replace(/\n/g, ' | ')}`);
    }
  }
  await answerCb(ctx);
  return safeEditText(ctx,
`📝 *UBAH SPESIFIKASI*

${lines.join('\n\n')}

_Spesifikasi berlaku untuk semua paket (LOW/BASIC/MEDIUM)._
_Pilih spec yang ingin diubah:_`,
    { parse_mode: 'Markdown', ...specMenu() });
}

async function startEditSpec(ctx, category, slot) {
  const label = `${category.toUpperCase()} Spec ${slot}`;
  openInputSession(ctx, { action: 'admin_edit_spec', field: `${category}Spec${slot}`, label, returnTo: 'a:spec:menu' });
  await answerCb(ctx);
  return safeEditText(ctx,
`📝 Kirim *spesifikasi baru* untuk *${label}* (multi-baris diperbolehkan).

Contoh:
\`\`\`
2GB RAM
2 CPU
60GB SSD
3TB BW
\`\`\``,
    { parse_mode: 'Markdown', ...cancelKb('a:spec:menu') });
}

const BROADCAST_TEXT_LIMIT = 3_900;
const BROADCAST_CAPTION_LIMIT = 900;

function broadcastInputLimit(media) {
  return media ? BROADCAST_CAPTION_LIMIT : BROADCAST_TEXT_LIMIT;
}

function truncatePreview(value, limit = 1_250) {
  const text = String(value == null ? '' : value);
  return text.length > limit ? `${text.slice(0, limit)}\n… [preview truncated]` : text;
}

async function editBroadcastPanelRaw(ctx, text, keyboard) {
  const session = getSession(ctx.from.id);
  const callbackMessage = ctx.callbackQuery && ctx.callbackQuery.message;
  const panel = getPanel(ctx.from.id);
  const anchor = callbackMessage
    ? { chatId: callbackMessage.chat.id, messageId: callbackMessage.message_id }
    : session && session.__anchor && session.__anchor.chatId
      ? session.__anchor
      : panel && { chatId: panel.chatId, messageId: panel.messageId };
  const extra = { ...(keyboard || {}) };
  try { if (ctx.message && ctx.message.message_id) await ctx.deleteMessage(ctx.message.message_id); } catch (_) {}
  if (anchor && anchor.chatId && anchor.messageId) {
    try {
      return await ctx.telegram.editMessageText(anchor.chatId, anchor.messageId, undefined, text, extra);
    } catch (err) {
      if (err && err.description && err.description.includes('message is not modified')) return;
    }
  }
  return ctx.telegram.sendMessage(ctx.chat.id, text, extra);
}

function broadcastPreviewText(session) {
  const media = session.media && session.media.type
    ? `Lampiran ${session.media.type.toUpperCase()}`
    : 'Hanya teks';
  const activeEnglish = session.autoTranslate === false ? session.sourceText : session.englishText;
  let status;
  if (session.autoTranslate === false) {
    status = 'OFF — user berbahasa Inggris akan menerima teks Indonesia asli.';
  } else if (/fallback/i.test(String(session.translationProvider || ''))) {
    status = `SIAP — ${session.translationProvider} (hasil otomatis; bahasa Inggris dapat diedit sebelum dikirim)`;
  } else {
    status = `SIAP — ${session.translationProvider || 'diterjemahkan'}`;
  }
  return [
    '📢 PRATINJAU BROADCAST',
    '',
    `Lampiran: ${media}`,
    `Terjemahan Otomatis: ${session.autoTranslate === false ? 'OFF' : 'ON'}`,
    `Status Terjemahan: ${status}`,
    'Semat Otomatis: AKTIF',
    'Sematan Lama: TETAP DISIMPAN',
    '',
    '🇮🇩 BAHASA INDONESIA',
    truncatePreview(session.sourceText || '(tanpa caption)'),
    '',
    '🇬🇧 ENGLISH',
    truncatePreview(activeEnglish || '(tanpa caption)'),
    '',
    session.autoTranslate && /fallback/i.test(String(session.translationProvider || ''))
      ? 'Siap dikirim. Versi Inggris memakai terjemahan cadangan otomatis; edit hanya bila ingin memperbaiki susunan kata.'
      : 'Periksa kedua versi, lalu kirim broadcast.',
  ].join('\n');
}

async function renderBroadcastPreview(ctx) {
  const session = getSession(ctx.from.id);
  if (!session || !['admin_broadcast_preview', 'admin_broadcast_edit_en'].includes(session.action)) {
    return startBroadcast(ctx);
  }
  return editBroadcastPanelRaw(ctx, broadcastPreviewText(session), broadcastPreviewMenu({
    autoTranslate: session.autoTranslate !== false,
  }));
}

async function prepareBroadcastDraft(ctx, { message = '', media = null } = {}) {
  const sourceText = String(message == null ? '' : message).trim();
  if (!sourceText && !media) {
    return respondInSession(ctx, '⚠️ Broadcast tidak boleh kosong. Kirim teks, foto, atau video dengan caption opsional.');
  }
  const limit = broadcastInputLimit(media);
  if (sourceText.length > limit) {
    return respondInSession(ctx, `⚠️ Pesan terlalu panjang (${sourceText.length}/${limit} karakter). Silakan diperpendek.`);
  }
  const result = await require('../services/broadcastTranslationService')
    .translateIndonesianToEnglish(sourceText);
  openInputSession(ctx, {
    action: 'admin_broadcast_preview',
    returnTo: 'a:home',
    sourceText,
    englishText: result.text,
    autoTranslate: true,
    translationReady: result.ok,
    translationProvider: result.provider,
    translationError: result.error || result.warning || '',
    media,
  });
  return renderBroadcastPreview(ctx);
}

async function startBroadcast(ctx) {
  openInputSession(ctx, { action: 'admin_broadcast_input', returnTo: 'a:home' });
  await answerCb(ctx);
  return safeEditText(ctx,
    '📢 Kirim materi broadcast dalam bahasa Indonesia. Kamu dapat mengirim teks, foto, atau video dengan caption opsional.\n\nBot akan membuat terjemahan bahasa Inggris, menampilkan kedua versi untuk diperiksa, lalu mengirim bahasa yang sesuai kepada setiap user. Setiap broadcast otomatis disematkan dan sematan broadcast lama tetap tersimpan.',
    { ...cancelKb('a:home') });
}

async function toggleBroadcastTranslation(ctx) {
  const session = getSession(ctx.from.id);
  if (!session || session.action !== 'admin_broadcast_preview') {
    await answerCb(ctx, 'Draft broadcast tidak ditemukan', true);
    return startBroadcast(ctx);
  }
  const nextEnabled = session.autoTranslate === false;
  openInputSession(ctx, {
    ...session,
    action: 'admin_broadcast_preview',
    autoTranslate: nextEnabled,
  });
  await answerCb(ctx, nextEnabled ? 'Terjemahan otomatis diaktifkan' : 'Terjemahan otomatis dinonaktifkan');
  return renderBroadcastPreview(ctx);
}

async function retryBroadcastTranslation(ctx) {
  const session = getSession(ctx.from.id);
  if (!session || session.action !== 'admin_broadcast_preview') {
    await answerCb(ctx, 'Draft broadcast tidak ditemukan', true);
    return startBroadcast(ctx);
  }
  const result = await require('../services/broadcastTranslationService')
    .translateIndonesianToEnglish(session.sourceText || '');
  openInputSession(ctx, {
    ...session,
    action: 'admin_broadcast_preview',
    autoTranslate: true,
    englishText: result.text,
    translationReady: result.ok,
    translationProvider: result.provider,
    translationError: result.error || result.warning || '',
  });
  await answerCb(ctx, /fallback/i.test(String(result.provider || '')) ? 'Terjemahan Inggris cadangan siap dikirim' : 'Terjemahan bahasa Inggris diperbarui');
  return renderBroadcastPreview(ctx);
}

async function startEditBroadcastEnglish(ctx) {
  const session = getSession(ctx.from.id);
  if (!session || session.action !== 'admin_broadcast_preview') {
    await answerCb(ctx, 'Draft broadcast tidak ditemukan', true);
    return startBroadcast(ctx);
  }
  openInputSession(ctx, { ...session, action: 'admin_broadcast_edit_en' });
  await answerCb(ctx);
  return editBroadcastPanelRaw(ctx,
    `✏️ EDIT VERSI BAHASA INGGRIS\n\nTeks Inggris saat ini:\n${truncatePreview(session.englishText || '(kosong)', 1_800)}\n\nKirim teks bahasa Inggris yang sudah diperbaiki.`,
    cancelKb('a:broadcast:cancel'));
}

async function sendBroadcastDraft(ctx, bot) {
  const session = getSession(ctx.from.id);
  if (!session || session.action !== 'admin_broadcast_preview') {
    await answerCb(ctx, 'Draft broadcast tidak ditemukan', true);
    return startBroadcast(ctx);
  }
  const englishText = session.autoTranslate === false
    ? session.sourceText
    : (session.englishText || session.sourceText || '');
  const limit = broadcastInputLimit(session.media);
  if (String(englishText || '').length > limit) {
    await answerCb(ctx, `Teks bahasa Inggris melebihi ${limit} karakter.`, true);
    return renderBroadcastPreview(ctx);
  }

  // Never await the long recipient loop inside callback_query. Telegraf keeps
  // the current long-poll batch open until its update handlers settle; waiting
  // for a large broadcast here can delay unrelated user buttons and trigger the
  // default 90-second handler TimeoutError.
  await answerCb(ctx, 'Broadcast masuk antrean. Menu user tetap dapat digunakan.');
  const payload = {
    message: session.sourceText,
    messageEn: englishText,
    adminId: ctx.from.id,
    autoTranslate: session.autoTranslate !== false,
    translationProvider: session.translationProvider,
    translationError: session.translationError,
    media: session.media,
    autoPin: true,
    replacePreviousPin: false,
  };
  clearSession(ctx.from.id);
  const job = require('../services/broadcastJobService').enqueueBroadcastJob({ bot, payload });
  return respondSaved(ctx,
    `✅ Broadcast masuk antrean pengiriman.

🆔 Job: \`${job.id}\`
📥 Posisi antrean: ${job.queuePosition || 1}

Bot akan memberi notifikasi kepada admin setelah pengiriman selesai. Tombol dan menu user tetap responsif selama proses berjalan.`,
    'a:home');
}

async function cancelBroadcast(ctx) {
  clearSession(ctx.from.id);
  await answerCb(ctx, 'Broadcast dibatalkan');
  return renderAdminHome(ctx);
}

async function doBroadcast(ctx, bot, message) {
  const job = require('../services/broadcastJobService').enqueueBroadcastJob({
    bot,
    payload: {
      message,
      adminId: ctx.from.id,
      autoPin: true,
      replacePreviousPin: false,
    },
  });
  return respondSaved(ctx,
    `✅ Broadcast masuk antrean pengiriman.

🆔 Job: \`${job.id}\`
📥 Posisi antrean: ${job.queuePosition || 1}

Hasil pengiriman akan dikirim ke admin secara otomatis.`,
    'a:home');
}

async function sendReceipt(bot, order, kind) {
  try {
    if (!order || !order.userId) return { ok: false, error: 'userId order kosong' };
    const { buildPublicReceipt } = require('../services/publicReceiptService');
    return require('../services/userNotificationService').notifyAllUsers({
      bot,
      text: buildPublicReceipt(order, kind),
      extra: { parse_mode: 'Markdown' },
    });
  } catch (e) {
    console.error('Send user receipt failed:', e.message);
    return { ok: false, error: e.message };
  }
}

// ===== Mark Success / Send Credentials =====
async function handleMarkSuccess(ctx, orderId, bot) {
  const o = await orderService.getById(orderId);
  if (!o) { await answerCb(ctx, 'Order tidak ditemukan', true); return; }
  if (!['processing', 'waiting_review'].includes(o.status)) {
    await answerCb(ctx, `Order sudah ${statusLabel(o.status)}`, true); return;
  }
  await orderService.setStatus(o._id, 'success');
  await answerCb(ctx, '✅ Success');
  try {
    await ctx.editMessageCaption(
      `🎉 *SUCCESS*\n\n🧾 ${o.invoice}\n🛍 ${o.productName}\n💵 ${rupiah(o.total)}`,
      { parse_mode: 'Markdown' });
  } catch (_) {}
  try {
    const payload = await require('../services/i18nService').localizeDirect(
      o.userId,
`🎉 *Pesanan Anda telah selesai!*

🧾 Invoice: \`${o.invoice}\`
🛍 Produk: ${o.productName}

Terima kasih telah berbelanja. Jika ada kendala silakan hubungi admin.`,
      { parse_mode: 'Markdown' },
    );
    await bot.telegram.sendMessage(o.userId, payload.text, payload.extra);
  } catch (e) { console.error('Notify success failed:', e.message); }
  await sendReceipt(bot, await orderService.getById(o._id), 'success');
}

async function startSendCredentials(ctx, orderId) {
  const o = await orderService.getById(orderId);
  if (!o) { await answerCb(ctx, 'Order tidak ditemukan', true); return; }
  openInputSession(ctx, { action: 'admin_send_credentials', orderId: String(o._id), returnTo: 'a:home' });
  await answerCb(ctx);
  return safeEditText(ctx,
`📝 *KIRIM KREDENSIAL*

🧾 Invoice: \`${o.invoice}\`
🛍 Produk: ${o.productName}

Kirim teks kredensial (IP, username, password, port, dst). Format bebas, akan diteruskan ke user.`,
    { parse_mode: 'Markdown', ...cancelKb('a:home') });
}

// ===== Advanced settings =====
async function showAdvancedMenu(ctx) {
  await answerCb(ctx);
  return safeEditText(ctx,
`⚙ *PENGATURAN BOT*

Semua pengaturan operasional utama dapat diubah dari menu ini:`,
    { parse_mode: 'Markdown', ...advancedMenu() });
}

async function startEditAutoCancel(ctx) {
  const s = await getSettings();
  openInputSession(ctx, { action: 'admin_autocancel', returnTo: 'a:adv:menu' });
  await answerCb(ctx);
  return safeEditText(ctx,
`⏰ *AUTO-CANCEL ORDER*

Nilai saat ini: *${s.autoCancelMinutes} menit*

Order dengan status \`waiting_payment\` lebih lama dari nilai ini akan otomatis dibatalkan.
_Kirim angka baru (menit). 0 = nonaktif._`,
    { parse_mode: 'Markdown', ...cancelKb('a:adv:menu') });
}

async function startEditReceiptChannel(ctx) {
  await answerCb(ctx);
  return safeEditText(ctx,
`🧾 *NOTIFIKASI RESI USER*

Resi pembayaran dan status selesai sekarang dikirim langsung oleh bot ke seluruh user yang sudah /start.

Channel resi tidak lagi diperlukan dan nilai lama tidak digunakan.`,
    { parse_mode: 'Markdown', ...cancelKb('a:adv:menu') });
}

// ===== DIRECT USER CATALOG =====
async function showCatalogMenu(ctx) {
  const { catalogMenu } = require('../keyboards/admin');
  const catalog = require('../services/catalogService');
  await answerCb(ctx);
  const stock = await catalog.getStock();
  return safeEditText(ctx,
`📣 *KATALOG & NOTIFIKASI USER*

Target: *seluruh user yang sudah /start bot*

Stock saat ini: *${stock.ready}* token READY
${stock.statusLine}
${stock.etaLine}

Katalog tidak lagi membutuhkan channel. Tombol kirim akan mengirim katalog langsung ke chat user.`,
    { parse_mode: 'Markdown', ...catalogMenu() });
}

async function startEditCatalogChannel(ctx) {
  await answerCb(ctx);
  return safeEditText(ctx,
`ℹ️ *CHANNEL KATALOG TIDAK DIGUNAKAN*

Katalog dapat dikirim langsung oleh bot kepada user yang sudah /start.

Tidak ada Channel ID yang perlu diisi.`,
    { parse_mode: 'Markdown', ...cancelKb('a:catalog:menu') });
}

async function refreshCatalogNow(ctx) {
  const catalog = require('../services/catalogService');
  const botLike = { telegram: ctx.telegram };
  // Never hold the admin callback (and Telegram long-poll batch) while hundreds
  // of DMs are delivered. The job runs after this handler has returned.
  await answerCb(ctx, '📨 Pengiriman katalog dimulai di background');
  setImmediate(() => {
    catalog.refreshChannel(botLike, { notifyUsers: true })
      .then((r) => require('../services/adminNotifyService').notifyRaw(
        r.ok
          ? `✅ *Katalog User Selesai*\n\n📨 Terkirim: *${r.sent || 0}*\n❌ Gagal: *${r.failed || 0}*`
          : `❌ *Katalog User Gagal*\n\n${String(r.error || 'Kesalahan tidak diketahui').slice(0, 500)}`,
      ))
      .catch((error) => require('../services/adminNotifyService').notifyRaw(
        `❌ *Katalog User Gagal*\n\n${String(error && error.message || error).slice(0, 500)}`,
      ));
  });
  return showCatalogMenu(ctx);
}

async function resetCatalogMessageId(ctx) {
  await updateSetting({ catalogMessageId: '' });
  await answerCb(ctx, '✅ Data legacy Message ID dibersihkan; mode notifikasi user tetap aktif');
  return showCatalogMenu(ctx);
}

// Multi-payment menu
async function showPaymentMethodsMenu(ctx) {
  const s = await getSettings();
  const methods = allPaymentMethods(s);
  await answerCb(ctx);
  return safeEditText(ctx,
`💳 *METODE PEMBAYARAN*

Aktifkan/nonaktifkan dan atur gambar & caption tiap metode.
${methods.map(m => `• ${m.enabled ? '✅' : '❌'} ${m.label}`).join('\n')}`,
    { parse_mode: 'Markdown', ...paymentMethodsMenu(methods) });
}

async function showPaymentMethodEdit(ctx, key) {
  const s = await getSettings();
  const m = paymentMethodByKey(s, key);
  if (!m) { await answerCb(ctx, 'Tidak valid', true); return; }
  await answerCb(ctx);
  return safeEditText(ctx,
`💳 *${m.label}*

Status: ${m.enabled ? '🟢 Aktif' : '🔴 Nonaktif'}

Caption saat ini:
\`\`\`
${(m.caption || '').slice(0, 600)}
\`\`\``,
    { parse_mode: 'Markdown', ...paymentMethodEdit(m) });
}

async function togglePaymentMethod(ctx, key) {
  const s = await getSettings();
  const m = paymentMethodByKey(s, key);
  if (!m) { await answerCb(ctx, 'Tidak valid', true); return; }
  const nextVal = m.enabled ? 'off' : 'on';
  await updateSetting({ [m.togField]: nextVal });
  await answerCb(ctx, m.enabled ? '🔴 Dinonaktifkan' : '🟢 Diaktifkan');
  return showPaymentMethodEdit(ctx, key);
}

async function startEditPmImage(ctx, key) {
  const s = await getSettings();
  const m = paymentMethodByKey(s, key);
  if (!m) { await answerCb(ctx, 'Tidak valid', true); return; }
  // Reuse admin_edit_banner action which adminPhotoHandler also processes
  openInputSession(ctx, { action: 'admin_edit_banner', field: m.imgField, label: `Gambar ${m.label}`, returnTo: `a:pm:${m.key}` });
  await answerCb(ctx);
  return safeEditText(ctx,
`🖼 *UBAH GAMBAR ${m.label.toUpperCase()}*

Kirim *foto baru* atau *URL gambar*:`,
    { parse_mode: 'Markdown', ...cancelKb(`a:pm:${m.key}`) });
}

async function startEditPmCaption(ctx, key) {
  const s = await getSettings();
  const m = paymentMethodByKey(s, key);
  if (!m) { await answerCb(ctx, 'Tidak valid', true); return; }
  openInputSession(ctx, { action: 'admin_edit_caption', field: m.capField, label: `Caption ${m.label}`, returnTo: `a:pm:${m.key}` });
  await answerCb(ctx);
  return safeEditText(ctx,
`📝 *UBAH CAPTION ${m.label.toUpperCase()}*

Caption saat ini:
\`\`\`
${(m.caption || '').slice(0, 600)}
\`\`\`

Kirim *teks caption baru* (Markdown didukung):`,
    { parse_mode: 'Markdown', ...cancelKb(`a:pm:${m.key}`) });
}

// Join gate menu
async function showGateMenu(ctx) {
  const s = await getSettings();
  const enabled = (s.joinGateEnabled || 'off') === 'on';
  const channels = Array.isArray(s.requiredChannels) ? s.requiredChannels : [];
  await answerCb(ctx);
  return safeEditText(ctx,
`📢 *CHANNEL WAJIB JOIN*

Status: ${enabled ? '🟢 Aktif' : '🔴 Nonaktif'}
Channel terdaftar (${channels.length}):
\`\`\`
${channels.join('\n') || '(kosong)'}
\`\`\`

_Format channel: \`@username\` atau \`t.me/+invitehash\` atau \`https://t.me/joinchat/...\`. Bot harus jadi admin di channel privat agar bisa cek membership._`,
    { parse_mode: 'Markdown', ...gateMenu(enabled) });
}

async function toggleGate(ctx) {
  const s = await getSettings();
  const next = (s.joinGateEnabled || 'off') === 'on' ? 'off' : 'on';
  await updateSetting({ joinGateEnabled: next });
  await answerCb(ctx, next === 'on' ? '🟢 Gate diaktifkan' : '🔴 Gate dinonaktifkan');
  return showGateMenu(ctx);
}

async function startEditGateList(ctx) {
  const s = await getSettings();
  const channels = Array.isArray(s.requiredChannels) ? s.requiredChannels : [];
  openInputSession(ctx, { action: 'admin_gate_list', returnTo: 'a:gate:menu' });
  await answerCb(ctx);
  return safeEditText(ctx,
`📋 *EDIT DAFTAR CHANNEL WAJIB*

Daftar saat ini:
\`\`\`
${channels.join('\n') || '(kosong)'}
\`\`\`

Kirim daftar baru (satu channel per baris).`,
    { parse_mode: 'Markdown', ...cancelKb('a:gate:menu') });
}

module.exports = {
  renderAdminHome, renderDashboard,
  showBannerMenu, startEditBanner,
  showCaptionMenu, startEditCaption,
  showPriceMenu, showPriceTierMenu, showPriceSlotMenu, startEditPrice,
  showSpecMenu, startEditSpec,
  startBroadcast, prepareBroadcastDraft, renderBroadcastPreview, toggleBroadcastTranslation, retryBroadcastTranslation,
  startEditBroadcastEnglish, sendBroadcastDraft, cancelBroadcast,
  handleAdminText,
  showListMenu, startEditList, showRdpOsStatusMenu, toggleRdpOsStatus, showOsvFamilyMenu, startEditOsVersions, startEditText,
  showReplaceMenu, startEditReplace,
  handleMarkSuccess, startSendCredentials,
  showAdvancedMenu, startEditAutoCancel, startEditReceiptChannel,
  showCatalogMenu, startEditCatalogChannel, refreshCatalogNow, resetCatalogMessageId,
  showPaymentMethodsMenu, showPaymentMethodEdit, togglePaymentMethod, startEditPmImage, startEditPmCaption,
  showGateMenu, toggleGate, startEditGateList,
  sendReceipt,
};
