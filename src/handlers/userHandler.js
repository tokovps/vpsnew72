const { safeEditMedia, safeEditText, answerCb } = require('../utils/safeEdit');
const { mainMenu, backHome, tierMenu, slotButtons, paymentActions, paymentMethodKeyboard, joinGateKeyboard, ordersList, orderActions, blockerMenu,
  regionKeyboard, osFamilyKeyboard, osVersionKeyboard, rdpAvailabilityKeyboard, confirmKeyboard,
} = require('../keyboards/user');
const { getSettings, tierFields, specOf,
  regionsOf, vpsOsFamilies, vpsOsVersionsOf, rdpWindowsVersions, warrantyOf, replaceOf,
} = require('../services/settingService');
const orderService = require('../services/orderService');
const { config } = require('../config');
const { statusLabel } = require('../utils/format');
const { formatMarketPrice } = require('../utils/priceFormat');
const i18n = require('../services/i18nService');

async function buildSpecList(settings, category, tier, ctx) {
  const divider = '━━━━━━━━━━━━━━━━━━━━';
  const promoSvc = require('../services/promoService');
  const blocks = await Promise.all([1, 2, 3].map(async i => {
    // ═══ STATUS PRODUK DITENTUKAN OLEH BASE PRICE (Setting → Edit Harga) ═══
    // Base Price > 0  → Aktif (spec normal, promo boleh diskon)
    // Base Price = 0  → Nonaktif (spec + harga strikethrough, tombol tetap tampil
    //                   tapi checkout diblokir di handleSpecSelect)
    // Promo TIDAK menentukan status; hanya menampilkan harga diskon.
    const { spec, price } = specOf(settings, category, tier, i);
    const specLines = spec.split('\n').map(l => l.trim()).filter(Boolean);
    if (!price || price <= 0) {
      // NONAKTIF — strikethrough seluruh spec + harga (Rp 0), plus label
      // "🚫 STOCK KOSONG" tepat di bawah spesifikasi agar user paham.
      const struckSpec = specLines.length
        ? specLines.map(l => `~~${l}~~`).join('\n')
        : '_Belum diatur_';
      const priceTxt = specLines.length ? '~~Rp 0 / $0.00~~' : '_Belum diatur_';
      return `[ ${i} ] ${struckSpec}\n└─➤ ${priceTxt}\n🚫 *STOCK KOSONG*`;
    }
    // AKTIF — harga normal + promo bila ada
    const r = await promoSvc.applyToPrice(price, category, tier);
    let priceTxt;
    if (r.promo && r.discounted !== r.original) {
      const oldTxt = await formatMarketPrice(ctx, r.original);
      const newTxt = await formatMarketPrice(ctx, r.discounted);
      priceTxt = `~~${oldTxt}~~  ${newTxt} 🔥`;
    } else {
      priceTxt = await formatMarketPrice(ctx, price);
    }
    return `[ ${i} ] ${specLines.join('\n')}\n└─➤ ${priceTxt}`;
  }));
  return `${divider}\n${blocks.join(`\n${divider}\n`)}\n${divider}`;
}

// Halaman "Paket tidak tersedia" — ditampilkan bila user menekan Spec dengan
// Base Price = 0. TIDAK membuat Order, TIDAK membuat Invoice, TIDAK Checkout.
async function renderSpecUnavailable(ctx, category, tier) {
  const s = await getSettings();
  const { banner: bField } = tierFields(category, tier);
  const { Markup } = require('telegraf');
  const caption =
`━━━━━━━━━━━━━━━━━━

⚠️ *Mohon Maaf*

Paket ini sedang tidak tersedia.
Silakan pilih Spec lainnya.

━━━━━━━━━━━━━━━━━━`;
  const kb = Markup.inlineKeyboard([
    [Markup.button.callback('⬅️ Kembali', `tier:${category}:${tier}`)],
  ]);
  return safeEditMedia(ctx, {
    type: 'photo', media: s[bField],
    caption, parse_mode: 'Markdown',
  }, kb);
}

async function renderHome(ctx) {
  const s = await getSettings();
  const caption = await require('../services/homeCaptionService').buildHomeCaption(ctx);
  await safeEditMedia(ctx, {
    type: 'photo', media: s.homeBanner,
    caption, parse_mode: 'Markdown',
  }, mainMenu());
}


async function renderPurchaseTerms(ctx, category) {
  const { Markup } = require('telegraf');
  const label = String(category || '').toLowerCase() === 'rdp' ? 'RDP' : 'VPS';
  const text = `━━━━━━━━━━━━━━━━━━
📜 *SYARAT & KETENTUAN PEMBELIAN ${label}*
━━━━━━━━━━━━━━━━━━

Dengan melanjutkan pembelian, pembeli dianggap telah membaca, memahami, dan menyetujui seluruh ketentuan berikut:

*1 — VPS/RDP Berasal dari Program Free Trial*

VPS/RDP dibuat menggunakan akun atau kredit promosi/free trial provider cloud seperti DigitalOcean/Linode sesuai ketersediaan sistem. Masa aktif server tidak dapat dijamin karena akun dapat terkena pembatasan, suspend, perubahan kebijakan, atau penghapusan oleh provider sewaktu-waktu.

*2 — Pembeli Wajib Melakukan Backup Data*

Pembeli wajib mencadangkan seluruh data penting secara rutin. Kehilangan data akibat suspend, penghapusan server, gangguan provider, kesalahan konfigurasi, penggunaan berlebihan, atau kelalaian pembeli bukan tanggung jawab penjual.

*3 — Dilarang untuk Aktivitas Ilegal*

VPS/RDP dilarang digunakan untuk DDoS, phishing, carding, malware, spam, penipuan, mining yang melanggar ketentuan provider, brute force, atau aktivitas lain yang melanggar hukum dan kebijakan provider.

*4 — Garansi dan Penggantian*

Garansi tidak berlaku apabila masalah disebabkan pelanggaran, penggunaan resource berlebihan, salah konfigurasi, tindakan pembeli, atau perubahan di luar kendali sistem. Jika penggantian disetujui, server, IP, password, region, dan data dapat berubah atau hilang.

*5 — Pembelian Berarti Menyetujui Risiko*

Setelah pembayaran dilakukan, pembeli dianggap memahami bahwa VPS/RDP free trial memiliki risiko operasional lebih tinggi daripada server dari akun berbayar. Refund atau penggantian hanya diberikan sesuai ketentuan garansi yang berlaku pada paket yang dibeli.

Dengan menekan *Saya Setuju*, saya menyatakan sudah membaca, memahami, dan menyetujui seluruh syarat, ketentuan, serta risiko pembelian ${label}.`;

  const kb = Markup.inlineKeyboard([
    [Markup.button.callback('✅ Saya Setuju', `terms:agree:${String(category).toLowerCase()}`)],
    [Markup.button.callback('❌ Saya Tidak Setuju', 'terms:decline')],
  ]);

  // A Telegram media caption is limited to 1024 characters. Terms are shown as
  // a normal text message so the complete agreement is never truncated.
  const msg = ctx.callbackQuery && ctx.callbackQuery.message;
  if (msg && (msg.photo || msg.video || msg.document)) {
    try { await ctx.deleteMessage(); } catch (_) {}
    return ctx.reply(i18n.translateOutput(text, i18n.languageForContext(ctx)), i18n.localizeExtra({ parse_mode: 'Markdown', ...kb }, i18n.languageForContext(ctx)));
  }
  return safeEditText(ctx, text, { parse_mode: 'Markdown', ...kb });
}

async function renderQueueFull(ctx) {
  const { Markup } = require('telegraf');
  return safeEditText(ctx, `━━━━━━━━━━━━━━━━━━
⛔ *ANTREAN PROVISIONING PENUH*
━━━━━━━━━━━━━━━━━━

Saat ini sudah ada *10 pengguna* yang memegang slot antrean pembayaran/provisioning.

Demi mencegah pembayaran masuk melebihi kapasitas antrean, invoice baru belum dapat dibuat. Silakan coba lagi setelah salah satu pesanan mulai diproses atau dibatalkan.
━━━━━━━━━━━━━━━━━━`, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([
      [Markup.button.callback('🔄 Coba Lagi', 'menu:home')],
      [Markup.button.callback('⬅️ Menu Utama', 'menu:home')],
    ]),
  });
}

async function renderStockEmpty(ctx, category) {
  const s = await getSettings();
  const { Markup } = require('telegraf');
  const label = category === 'vps' ? 'VPS' : 'RDP';
  const caption =
`━━━━━━━━━━━━━━━━━━━━━━

❌ *STOCK ${label} SEDANG KOSONG*

━━━━━━━━━━━━━━━━━━━━━━

Mohon maaf, seluruh provider sedang penuh.
Silakan coba lagi beberapa saat lagi
atau hubungi Admin untuk info restock.

_Kami menjamin transaksi hanya berjalan bila stock benar-benar tersedia._`;
  const kb = Markup.inlineKeyboard([
    [Markup.button.url('📞 Hubungi Admin', `https://t.me/${config.adminUsername}`)],
    [Markup.button.callback('⬅️ Kembali', 'menu:home')],
  ]);
  return safeEditMedia(ctx, {
    type: 'photo', media: s.homeBanner,
    caption, parse_mode: 'Markdown',
  }, kb);
}

// Compatibility page for old inline buttons/messages. Buying is no longer
// blocked while providers are busy: the customer can continue, pay, and the
// paid order will be queued automatically until a provider token is free.
async function renderBuyQueue(ctx, category) {
  const s = await getSettings();
  const catalog = require('../services/catalogService');
  const { Markup } = require('telegraf');
  const label = category === 'vps' ? 'VPS' : 'RDP';
  const av = await catalog.getBuyMenuStock();
  const caption =
`━━━━━━━━━━━━━━━━━━━━━━

🛒 *PEMBELIAN ${label} TETAP DIBUKA*

━━━━━━━━━━━━━━━━━━━━━━

Provider sedang menyelesaikan provisioning
pelanggan lain, tetapi stock masih tersedia.

📦 *Stock ${label} tersedia : ${av.stock}*

Silakan lanjut memilih paket dan melakukan
pembayaran seperti biasa.

Setelah pembayaran terdeteksi, order Anda akan
otomatis masuk antrean. Bot akan memulai
provisioning segera setelah token provider
tersedia—tanpa perlu menekan *Coba Lagi* atau
menghubungi Admin.

━━━━━━━━━━━━━━━━━━━━━━`;
  const kb = Markup.inlineKeyboard([
    [Markup.button.callback('🛒 Lanjut Pilih Paket', `menu:${category}`)],
    [Markup.button.callback('⬅️ Kembali', 'menu:home')],
  ]);
  return safeEditMedia(ctx, {
    type: 'photo', media: s.homeBanner,
    caption, parse_mode: 'Markdown',
  }, kb);
}

async function renderTiers(ctx, category) {
  const s = await getSettings();
  const stock = await require('../services/catalogService').getBuyMenuStock();
  const caption =
`━━━━━━━━━━━━━━━━━━━━━━

🚀 *TOKO VPS & RDP*

${stock.statusLine}
${stock.stockLine}
${stock.etaLine}

━━━━━━━━━━━━━━━━━━━━━━

_Silakan pilih paket yang tersedia._`;
  await safeEditMedia(ctx, {
    type: 'photo', media: s.homeBanner,
    caption, parse_mode: 'Markdown',
  }, tierMenu(category));
}

async function renderTierProducts(ctx, category, tier) {
  const s = await getSettings();
  const { banner: bField, caption: cField } = tierFields(category, tier);
  const banner = s[bField];
  const header = s[cField];
  const label = category === 'vps' ? 'VPS' : 'RDP';

  const caption =
`${header}

🖥 *PILIH SPESIFIKASI ${label}*

${await buildSpecList(s, category, tier, ctx)}

_Silahkan pilih nomor spesifikasi._`;

  return safeEditMedia(ctx, {
    type: 'photo', media: banner,
    caption, parse_mode: 'Markdown',
  }, slotButtons(category, tier));
}

async function renderOrders(ctx) {
  const orders = await orderService.userActiveOrders(ctx.from.id);
  const s = await getSettings();
  if (!orders.length) {
    return safeEditMedia(ctx, {
      type: 'photo', media: s.myOrdersBanner,
      caption: `${s.myOrdersCaption}\n\n_Tidak ada pesanan aktif._`,
      parse_mode: 'Markdown',
    }, backHome());
  }
  return safeEditMedia(ctx, {
    type: 'photo', media: s.myOrdersBanner,
    caption: s.myOrdersCaption,
    parse_mode: 'Markdown',
  }, ordersList(orders));
}

async function renderOrderDetail(ctx, orderId) {
  const o = await orderService.getById(orderId);
  if (!o || String(o.userId) !== String(ctx.from.id)) {
    await answerCb(ctx, 'Pesanan tidak ditemukan', true);
    return renderOrders(ctx);
  }
  const s = await getSettings();
  // Promo snapshot from order (preserves the deal even if promo is disabled).
  const promoLine = (o.promoName && o.originalPrice && o.originalPrice > o.total)
    ? `\n🔥 Promo: *${o.promoName}* (hemat ${await formatMarketPrice(ctx, o.originalPrice - o.total)})`
    : '';
  const caption =
`📦 *DETAIL PESANAN*

🧾 Invoice: \`${o.invoice}\`
🛍 Produk: ${o.productName}
${o.description ? `\n📝 Spesifikasi:\n${o.description}\n` : ''}${o.replace ? `🔁 Replace: ${o.replace}\n` : ''}💵 Harga: *${await formatMarketPrice(ctx, o.total)}*${promoLine}
📌 Status: *${statusLabel(o.status)}*`;
  return safeEditMedia(ctx, {
    type: 'photo', media: s.myOrdersBanner,
    caption, parse_mode: 'Markdown',
  }, orderActions(o._id.toString(), o.status));
}

async function renderContact(ctx) {
  const s = await getSettings();
  const { Markup } = require('telegraf');
  const kb = Markup.inlineKeyboard([
    [Markup.button.url('💬 Chat Admin', `https://t.me/${config.adminUsername}`)],
    [Markup.button.callback('⬅️ Kembali', 'menu:home')],
  ]);
  return safeEditMedia(ctx, {
    type: 'photo', media: s.homeBanner,
    caption: s.contactAdminCaption,
    parse_mode: 'Markdown',
  }, kb);
}

async function renderPayment(ctx, orderId) {
  const o = await orderService.getById(orderId);
  if (!o || String(o.userId) !== String(ctx.from.id)) {
    await answerCb(ctx, 'Pesanan tidak ditemukan', true);
    return renderOrders(ctx);
  }
  const s = await getSettings();
  const enabled = await require('../services/settingService').enabledPaymentMethodsAsync(s);
  if (!enabled.length) {
    await answerCb(ctx, 'Metode pembayaran belum diaktifkan admin', true);
    return;
  }
  // If user has no method yet or chosen method is disabled, ask to pick first
  const method = await require('../services/settingService').paymentMethodByKeyAsync(s, o.paymentMethod);
  if (!method || !method.enabled) {
    return renderMethodSelector(ctx, orderId);
  }
  // ===== AUTO GATEWAY BRANCH =====
  if (method.auto) {
    return renderAutoGatewayPayment(ctx, o, method);
  }
  const detailLines = [
    o.region ? `🌍 Region: ${o.region}` : null,
    o.osFamily ? `💿 OS: ${o.osFamily}` : null,
    o.osVersion ? `📦 Versi: ${o.osVersion}` : null,
    o.warranty ? `🛡 Garansi: ${o.warranty}` : null,
    o.replace ? `🔁 Replace: ${o.replace}` : null,
  ].filter(Boolean).join('\n');
  const promoLine = (o.promoName && o.originalPrice && o.originalPrice > o.total)
    ? `\n🔥 Promo: *${o.promoName}* (hemat ${await formatMarketPrice(ctx, o.originalPrice - o.total)})`
    : '';
  const caption =
`${method.caption}

━━━━━━━━━━━━━━━━━━━━
🧾 *INVOICE #${o.invoice}*
💳 Metode: *${method.label}*

Produk:
${o.productName}

Spesifikasi:
${o.description || '-'}
${detailLines ? `\n${detailLines}\n` : ''}
Harga:
*${await formatMarketPrice(ctx, o.total)}*${promoLine}

📌 Status: *${statusLabel(o.status)}*
━━━━━━━━━━━━━━━━━━━━`;

  return safeEditMedia(ctx, {
    type: 'photo', media: method.image,
    caption, parse_mode: 'Markdown',
  }, paymentActions(o._id.toString()));
}

async function renderAutoGatewayPayment(ctx, o, method) {
  const { Markup } = require('telegraf');
  const s = await getSettings();
  const priceStr = await formatMarketPrice(ctx, o.total);

  // Persist the invoice-message anchor so orchestrator can edit-in-place.
  try {
    const msg = ctx.callbackQuery && ctx.callbackQuery.message;
    if (msg && (o.progressChatId !== msg.chat.id || o.progressMessageId !== msg.message_id)) {
      await orderService.setStatus(o._id, o.status, {
        progressChatId: msg.chat.id, progressMessageId: msg.message_id,
      });
    }
  } catch (_) {}

  // Restore any invoice we've already created for this order (idempotent).
  let ref         = o.paymentGatewayRef || '';
  let qrUrl       = o.paymentQrUrl || '';
  let checkoutUrl = o.paymentCheckoutUrl || '';
  let expiry      = o.paymentExpiryTime || '';
  let errMsg      = '';

  if (!ref) {
    // Show a "Membuat Invoice..." loading state BEFORE hitting the gateway so
    // the user sees immediate feedback even if the API takes a few seconds.
    try {
      await safeEditMedia(ctx, {
        type: 'photo', media: s.homeBanner,
        caption:
`⏳ *Membuat Invoice ${method.label}...*

🧾 Invoice: \`${o.invoice}\`
💰 Total: *${priceStr}*

_Mohon tunggu, sedang menghubungi payment gateway..._`,
        parse_mode: 'Markdown',
      }, Markup.inlineKeyboard([[Markup.button.callback('❌ Batalkan Pesanan', `cancel:${o._id}`)]]));
    } catch (_) { /* best-effort */ }

    try {
      if (method.gateway === 'autogopay') {
        const r = await require('../payments/autogopay').createInvoice({
          orderId: String(o._id), amountIdr: o.total, description: o.productName,
        });
        if (!r.ok) throw new Error(String(r.error || 'unknown error'));
        const d = r.data || {};
        ref         = d.transaction_id || d.id || '';
        qrUrl       = d.qr_url || (ref ? `https://v1-gateway.autogopay.site/qris/${ref}/qr-code` : '');
        checkoutUrl = d.checkout_url || '';
        expiry      = d.expiry_time || '';
        if (!ref) throw new Error('Response AutoGoPay tidak mengandung transaction_id');
        await orderService.setStatus(o._id, 'waiting_payment', {
          paymentGateway: 'autogopay',
          paymentGatewayRef: ref,
          paymentQrUrl: qrUrl,
          paymentCheckoutUrl: checkoutUrl,
          paymentExpiryTime: expiry,
          autoProvision: true,
          paymentLastCheckedAt: null,
          paymentCheckCount: 0,
          paymentLastStatus: 'pending',
          paymentLastError: '',
        });
        // Webhook is primary. This delayed server-side check is a safety net if
        // the callback is delayed during a Render cold start; the user never
        // needs to press a manual status button.
        require('../services/autogopayPaymentWatcher').scheduleOrderCheck(o._id, 1_000);
      } else if (method.gateway === 'cryptotrc20') {
        const { idrToUsd } = require('../utils/priceFormat');
        const usd = await idrToUsd(o.total);
        const r = await require('../payments/cryptotrc20').createInvoice({
          orderId: String(o._id), amountUsd: usd,
        });
        if (!r.ok) throw new Error(String(r.error || 'Gagal membuat invoice USDT TRC20'));
        const data = r.data || {};
        ref = data.reference || '';
        expiry = data.expiresAt ? new Date(data.expiresAt).toISOString() : '';
        await orderService.setStatus(o._id, 'waiting_payment', {
          paymentGateway: 'cryptotrc20',
          paymentGatewayRef: ref,
          paymentExpiryTime: expiry,
          autoProvision: true,
        });
      }
    } catch (e) { errMsg = e.message; }
  }

  const freshOrder = await orderService.getById(o._id);

  // Buttons
  const rows = [];
  if (checkoutUrl) rows.push([Markup.button.url('💳 Bayar via Link', checkoutUrl)]);
  if (method.gateway === 'cryptotrc20') {
    rows.push([
      Markup.button.callback('📋 Salin Alamat', `crypto:address:${o._id}`),
      Markup.button.callback('📋 Salin Jumlah', `crypto:amount:${o._id}`),
    ]);
  }
  // Once a dynamic gateway invoice exists, lock the method to that order.
  // Switching after scanning/paying could detach the callback transaction ID.
  if (!ref || errMsg) rows.push([Markup.button.callback('🔀 Ganti Metode', `chgmethod:${o._id}`)]);
  rows.push([Markup.button.callback('❌ Batalkan Pesanan', `cancel:${o._id}`)]);

  // AutoGoPay may provide a dynamic QR image. Crypto uses the configured banner.
  const displayImage = qrUrl || method.image || s.homeBanner;

  const cryptoCaption = method.gateway === 'cryptotrc20' && !errMsg
    ? `🪙 *PEMBAYARAN USDT TRC20*

━━━━━━━━━━━━━━━━━━━━
🧾 *INVOICE #${o.invoice}*
🛍 Produk: ${o.productName}
💰 Harga: *${priceStr}*

🌐 Network: *TRC20*
🪙 Token: *USDT*
📬 Alamat:
\`${freshOrder.cryptoWalletAddress || '-'}\`

💵 Kirim tepat:
*${freshOrder.cryptoExpectedAmount || '-'} USDT*

⏰ Expired: ${expiry || freshOrder.paymentExpiryTime || '-'}
━━━━━━━━━━━━━━━━━━━━

_Pastikan network TRC20 dan nominal sama persis. Biaya jaringan dibayar terpisah. Bot memantau transaksi terkonfirmasi secara otomatis; tidak perlu kirim bukti atau menunggu approval admin._`
    : '';

  const caption = cryptoCaption || (errMsg
    ? `⚠️ *Gagal membuat invoice ${method.label}*

🧾 Invoice: \`${o.invoice}\`
💰 Total: *${priceStr}*

_${errMsg}_

Silakan pilih metode lain atau hubungi admin.`
    : `⚡ *${method.label}*

━━━━━━━━━━━━━━━━━━━━
🧾 *INVOICE #${o.invoice}*
🛍 Produk: ${o.productName}
💰 Total: *${priceStr}*
${expiry ? `⏰ Expired: ${expiry}\n` : ''}${ref ? `🔖 Ref: \`${ref}\`\n` : ''}━━━━━━━━━━━━━━━━━━━━

${qrUrl ? '_Scan QRIS di atas untuk membayar._' : '_Klik tombol di bawah untuk melakukan pembayaran._'}

✅ *Pembayaran dipantau otomatis setiap ±1 detik.*
_Setelah gateway mengonfirmasi pembayaran, pesan ini langsung berubah dan provisioning VPS/RDP dimulai. Jangan membayar ulang dan tidak perlu menghubungi admin._`);

  return safeEditMedia(ctx, {
    type: 'photo', media: displayImage,
    caption, parse_mode: 'Markdown',
  }, Markup.inlineKeyboard(rows));
}

async function renderMethodSelector(ctx, orderId) {
  const o = await orderService.getById(orderId);
  if (!o || String(o.userId) !== String(ctx.from.id)) {
    await answerCb(ctx, 'Pesanan tidak ditemukan', true);
    return renderOrders(ctx);
  }
  const s = await getSettings();
  const enabled = await require('../services/settingService').enabledPaymentMethodsAsync(s);
  if (!enabled.length) {
    await answerCb(ctx, 'Metode pembayaran belum diaktifkan admin', true);
    return;
  }
  const caption =
`💳 *PILIH METODE PEMBAYARAN*

🧾 Invoice: \`${o.invoice}\`
🛍 Produk: ${o.productName}
💰 Total: *${await formatMarketPrice(ctx, o.total)}*

_Pilih metode pembayaran di bawah:_`;
  return safeEditMedia(ctx, {
    type: 'photo', media: s.homeBanner,
    caption, parse_mode: 'Markdown',
  }, paymentMethodKeyboard(enabled, o._id.toString()));
}

async function renderJoinGate(ctx) {
  const s = await getSettings();
  const channels = Array.isArray(s.requiredChannels) ? s.requiredChannels : [];
  const caption = s.joinChannelCaption || 'Mohon join channel terlebih dahulu.';
  try {
    if (ctx.callbackQuery) {
      return safeEditMedia(ctx, {
        type: 'photo', media: s.homeBanner,
        caption, parse_mode: 'Markdown',
      }, joinGateKeyboard(channels));
    }
    return ctx.replyWithPhoto(s.homeBanner, {
      caption, parse_mode: 'Markdown', ...joinGateKeyboard(channels),
    });
  } catch (_) {
    return ctx.reply(caption, { parse_mode: 'Markdown', ...joinGateKeyboard(channels) });
  }
}

async function renderActiveOrderBlocker(ctx) {
  const s = await getSettings();
  const caption =
`⚠️ *Anda masih memiliki transaksi yang belum selesai.*

Silakan selesaikan atau batalkan pesanan terlebih dahulu melalui menu *📋 Pesanan Saya*.`;
  return safeEditMedia(ctx, {
    type: 'photo', media: s.myOrdersBanner,
    caption, parse_mode: 'Markdown',
  }, blockerMenu());
}

// ===== NEW BUY FLOW RENDERERS =====
function numberedList(arr) {
  return arr.map((v, i) => `${i + 1}. ${v}`).join('\n');
}

async function renderRegion(ctx, sel) {
  // sel = { category, tier, slot }
  const s = await getSettings();
  const regions = regionsOf(s, sel.category);
  if (!regions.length) {
    await answerCb(ctx, 'Region belum diatur admin', true);
    return;
  }
  const { banner: bField } = tierFields(sel.category, sel.tier);
  const label = sel.category.toUpperCase();
  const caption =
`🌍 *PILIH REGION ${label}*

${numberedList(regions)}

_Silakan pilih nomor region._`;
  return safeEditMedia(ctx, {
    type: 'photo', media: s[bField],
    caption, parse_mode: 'Markdown',
  }, regionKeyboard(regions.length, `tier:${sel.category}:${sel.tier}`));
}

async function renderOsFamily(ctx, sel) {
  // VPS only
  const s = await getSettings();
  const families = vpsOsFamilies(s);
  if (!families.length) {
    await answerCb(ctx, 'OS belum diatur admin', true);
    return;
  }
  const { banner: bField } = tierFields(sel.category, sel.tier);
  const caption =
`💿 *PILIH OS IMAGE VPS*

${numberedList(families)}

_Silakan pilih nomor OS._`;
  return safeEditMedia(ctx, {
    type: 'photo', media: s[bField],
    caption, parse_mode: 'Markdown',
  }, osFamilyKeyboard(families.length, 'back:region'));
}

async function renderOsVersion(ctx, sel) {
  // VPS only
  const s = await getSettings();
  const versions = vpsOsVersionsOf(s, sel.osFamily);
  if (!versions.length) {
    await answerCb(ctx, 'Versi OS belum diatur admin', true);
    return;
  }
  const { banner: bField } = tierFields(sel.category, sel.tier);
  const caption =
`📦 *PILIH VERSI OS VPS*

OS: *${sel.osFamily}*

${numberedList(versions)}

_Silakan pilih nomor versi._`;
  return safeEditMedia(ctx, {
    type: 'photo', media: s[bField],
    caption, parse_mode: 'Markdown',
  }, osVersionKeyboard(versions.length, 'back:osf'));
}

function compactRdpCheckLine(item) {
  const label = String(item && item.label || '-').replace(/[\n\r]+/g, ' ').slice(0, 30);
  if (item && item.ok) return `${item.index}. ✅ ${label}`;
  const code = String(item && item.errorCode || '').toUpperCase();
  let tag = 'PRECHECK';
  if (/PROVIDER|REGION|SIZE|SPEC/.test(code)) tag = 'REGION/PROVIDER';
  else if (/TIMEOUT/.test(code)) tag = 'TIMEOUT';
  else if (/VERSION|MAPPING|IMAGE_NAME/.test(code)) tag = 'MAPPING';
  else if (/ISO/.test(code)) tag = 'SUMBER ISO';
  return `${item && item.index || '-'}. ❌ ${label} — ${tag}`;
}

function safeProgressLabel(value, max = 31) {
  return String(value || '-')
    .replace(/[\n\r]+/g, ' ')
    .replace(/[*_`\[\]]/g, '')
    .trim()
    .slice(0, max);
}

function liveStatusIcon(status, frame = 0) {
  if (status === 'ok') return '✅';
  if (status === 'failed') return '❌';
  if (status === 'checking') return ['🔄', '⏳'][Math.abs(Number(frame) || 0) % 2];
  return '▫️';
}

function liveProgressBar(done, total, width = 10) {
  const safeTotal = Math.max(1, Number(total) || 1);
  const filled = Math.max(0, Math.min(width, Math.round((Number(done) || 0) / safeTotal * width)));
  return `${'▰'.repeat(filled)}${'▱'.repeat(width - filled)}`;
}

function buildRdpPrecheckCaption(sel, versions, progress = {}) {
  const items = Array.isArray(progress.os) && progress.os.length
    ? progress.os
    : (Array.isArray(versions) ? versions : []).map((label, index) => ({ index: index + 1, label, status: 'pending' }));
  const frame = Number(progress.frame) || 0;
  const done = items.filter((item) => item.status === 'ok' || item.status === 'failed').length;
  const ready = items.filter((item) => item.status === 'ok').length;
  const failed = items.filter((item) => item.status === 'failed').length;
  const providerStatus = progress.providerStatus || 'checking';
  const capacityStatus = progress.capacityStatus || 'pending';
  const osStatus = done >= items.length && items.length
    ? (ready > 0 ? 'ok' : 'failed')
    : (items.some((item) => item.status === 'checking' || item.status === 'ok' || item.status === 'failed') ? 'checking' : 'pending');
  const providerDetail = progress.providerDetail ? ` — ${safeProgressLabel(progress.providerDetail, 28)}` : '';
  const capacityDetail = progress.capacityDetail ? ` — ${safeProgressLabel(progress.capacityDetail, 28)}` : '';
  const lines = items.map((item) => {
    const icon = liveStatusIcon(item.status, frame + Number(item.index || 0));
    const suffix = item.status === 'ok'
      ? ' — siap'
      : (item.status === 'failed' ? ' — gagal' : (item.status === 'checking' ? ' — diperiksa' : ' — menunggu'));
    return `${item.index}. ${icon} ${safeProgressLabel(item.label, 24)}${suffix}`;
  }).join('\n');

  return `🔎 *PENGECEKAN WINDOWS RDP LIVE* ${['◐', '◓', '◑', '◒'][frame % 4]}\n\n` +
`🌍 Region: *${safeProgressLabel(sel.region, 35)}*\n` +
`📦 Paket: *RDP ${safeProgressLabel(String(sel.tier || '').toUpperCase(), 15)} Spec ${sel.slot || '-'}*\n` +
`💿 OS diperiksa: *${items.length} versi*\n\n` +
`*Status pemeriksaan langsung:*\n` +
`${liveStatusIcon(providerStatus, frame)} Token DigitalOcean aktif / slot antrean${providerDetail}\n` +
`${liveStatusIcon(capacityStatus, frame + 1)} Region dan size paket tersedia${capacityDetail}\n` +
`${liveStatusIcon(osStatus, frame + 2)} Mapping installer dan sumber ISO semua OS\n\n` +
`*Progres OS (${done}/${items.length}):*\n${lines}\n\n` +
`${liveProgressBar(done, items.length)}  *${done}/${items.length}*\n` +
`✅ Siap: *${ready}*  •  ❌ Gagal: *${failed}*\n\n` +
`_Token sibuk tetap dapat diantrekan; QRIS tidak diblokir._`;
}

async function renderRdpPrecheck(ctx, sel, versions = []) {
  const s = await getSettings();
  const { banner: bField } = tierFields(sel.category, sel.tier);
  const { Markup } = require('telegraf');
  const caption = buildRdpPrecheckCaption(sel, versions, {
    frame: 0,
    providerStatus: 'checking',
    capacityStatus: 'pending',
  });
  return safeEditMedia(ctx, {
    type: 'photo', media: s[bField],
    caption, parse_mode: 'Markdown',
  }, Markup.inlineKeyboard([[Markup.button.callback('⬅️ BATAL / GANTI REGION', 'back:region')]]));
}

async function updateRdpPrecheckProgress(ctx, sel, versions, progress, target) {
  if (!target || !target.chatId || !target.messageId || !ctx.telegram) return null;
  const { Markup } = require('telegraf');
  const lang = i18n.languageForContext(ctx);
  const caption = i18n.translateOutput(buildRdpPrecheckCaption(sel, versions, progress), lang);
  const localized = i18n.localizeExtra(
    Markup.inlineKeyboard([[Markup.button.callback('⬅️ BATAL / GANTI REGION', 'back:region')]]),
    lang,
  ) || {};
  try {
    return await ctx.telegram.editMessageCaption(
      target.chatId,
      target.messageId,
      undefined,
      caption,
      { parse_mode: 'Markdown', ...localized },
    );
  } catch (error) {
    const description = String(error && error.description || error && error.message || '');
    if (/message is not modified|message to edit not found|message can't be edited/i.test(description)) return null;
    // Live progress is best-effort. A temporary Telegram edit limit must never
    // cancel the real provider/ISO checks or create duplicate chat messages.
    return null;
  }
}

async function renderRdpVersion(ctx, sel) {
  const s = await getSettings();
  const versions = rdpWindowsVersions(s);
  if (!versions.length) {
    await answerCb(ctx, 'Versi Windows RDP belum diatur admin', true);
    return;
  }
  const { banner: bField } = tierFields(sel.category, sel.tier);
  const report = sel && sel.rdpOsAvailability;
  const results = report && Array.isArray(report.results)
    ? report.results
    : versions.map((label, index) => ({ index: index + 1, label, ok: false, reason: 'Belum diperiksa' }));
  const ready = results.filter((item) => item.ok).length;
  const checkedAt = report && report.checkedAt
    ? new Date(report.checkedAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' })
    : '-';
  const lines = results.map(compactRdpCheckLine).join('\n');
  const safeCommonError = String(report && report.commonError || '')
    .replace(/[\n\r]+/g, ' ')
    .replace(/[*_`\[\]]/g, '')
    .slice(0, 70);
  const providerLine = report && report.providerReady
    ? (report.providerBusy
      ? `⚠️ Provider sedang digunakan (${(report.compatibleApis || []).length} token kompatibel). Pembelian tetap bisa dilanjutkan dan setelah pembayaran akan masuk antrean.`
      : `✅ Provider/region siap (${(report.compatibleApis || []).length} token kompatibel)`)
    : `❌ Provider/region belum siap${safeCommonError ? `: ${safeCommonError}` : ''}`;
  const caption =
`💿 *PILIH WINDOWS VERSION YANG SIAP*

🌍 Region: *${sel.region || '-'}*
${providerLine}
🕐 Diperiksa: ${checkedAt} WIB

${lines}

✅ Siap dipilih: *${ready}/${results.length} OS*

_Nomor berstatus ✅ dapat dipilih. Jika token sedang provisioning, pre-check tetap dipertahankan sebagai informasi dan order yang lunas otomatis masuk antrean maksimal 10 pengguna._`;
  return safeEditMedia(ctx, {
    type: 'photo', media: s[bField],
    caption, parse_mode: 'Markdown',
  }, rdpAvailabilityKeyboard(results, 'back:region'));
}

async function renderConfirmation(ctx, sel) {
  const s = await getSettings();
  // ═══ SINGLE SOURCE OF PRICE — resolveEffectivePrice honours active promo
  // so the number here MATCHES what checkout, invoice, payment, and DB use.
  const eff = await require('../services/promoService').resolveEffectivePrice(s, sel.category, sel.tier, sel.slot);
  const { spec, originalPrice, price, promo } = eff;
  const lines = spec.split('\n').map(l => l.trim()).filter(Boolean);
  const ram = lines.find(l => /ram/i.test(l)) || '-';
  const cpu = lines.find(l => /cpu|core/i.test(l)) || '-';
  const ssd = lines.find(l => /ssd|disk|gb/i.test(l) && !/ram/i.test(l)) || '-';
  const bw  = lines.find(l => /bw|bandwidth|tb/i.test(l)) || '-';
  const warranty = warrantyOf(s, sel.tier) || '-';
  // Replace text PER PAKET — tidak lagi memakai global tierReplace.
  const replaceTxt = replaceOf(s, sel.category, sel.tier) || '-';
  const osLabel = sel.category === 'vps'
    ? sel.osFamily
    : 'Windows';
  const { banner: bField } = tierFields(sel.category, sel.tier);
  const priceStr = await formatMarketPrice(ctx, price);
  const originalStr = await formatMarketPrice(ctx, originalPrice);
  const authLabel = sel.authMethod === 'ssh' ? '🔐 SSH Key' : (sel.category === 'rdp' ? '🔑 Password otomatis aman' : '🔑 Password');
  const passwordLine = sel.category === 'rdp' ? '\n🔑 Password   : Dibuat otomatis dan diverifikasi sebelum dikirim' : '';
  const isReward = !!sel.isReward;
  // Show strikethrough + fire emoji when promo is active — same visual as buildSpecList.
  const priceLine = isReward
    ? '🎁 *GRATIS (REWARD)*'
    : (promo ? `~~${originalStr}~~  *${priceStr}* 🔥 (Promo: ${promo.name})` : priceStr);
  const totalLine = isReward
    ? '🎁 GRATIS — Klaim Reward'
    : `💰 *Total Pembayaran: ${priceStr}*`;
  const caption =
`🧾 *KONFIRMASI ${isReward ? 'KLAIM REWARD' : 'PESANAN'}*

🖥 RAM        : ${ram}
⚙️ CPU        : ${cpu}
💾 SSD        : ${ssd}
🌐 Bandwidth  : ${bw}
🌍 Region     : ${sel.region}
💿 OS         : ${osLabel}
📦 Versi OS   : ${sel.osVersion}
📛 Paket      : ${sel.category.toUpperCase()} ${sel.tier.toUpperCase()}
🛡 Garansi    : ${warranty}
🔁 Replace    : ${replaceTxt}
🔐 Auth       : ${authLabel}${passwordLine}
💵 Harga      : ${priceLine}

━━━━━━━━━━━━━━━━━━━━
${totalLine}
━━━━━━━━━━━━━━━━━━━━

_Tekan tombol di bawah untuk melanjutkan._`;

  const backCb = sel.category === 'vps' ? 'back:osv' : 'back:rdpv';
  const { Markup } = require('telegraf');
  const confirmKb = sel.category === 'rdp'
    ? Markup.inlineKeyboard([
        [Markup.button.callback(isReward ? '🎁 KLAIM SEKARANG' : '💳 BAYAR SEKARANG', 'confirm:order')],
        [Markup.button.callback('↩ Kembali', backCb)],
      ])
    : (isReward
      ? Markup.inlineKeyboard([
          [Markup.button.callback('🎁 KLAIM SEKARANG', 'confirm:order')],
          [Markup.button.callback('↩ Kembali', backCb)],
        ])
      : confirmKeyboard(backCb));
  return safeEditMedia(ctx, {
    type: 'photo', media: s[bField],
    caption, parse_mode: 'Markdown',
  }, confirmKb);
}

async function renderAuthMethod(ctx, sel) {
  const s = await getSettings();
  const { banner: bField } = tierFields(sel.category, sel.tier);
  const { Markup } = require('telegraf');
  const kb = Markup.inlineKeyboard([
    [Markup.button.callback('🔑 Password', 'am:password')],
    [Markup.button.callback('🔐 SSH Public Key', 'am:ssh')],
    [Markup.button.callback('⬅️ Kembali', sel.category === 'vps' ? 'back:osv' : 'back:rdpv')],
  ]);
  return safeEditMedia(ctx, {
    type: 'photo', media: s[bField],
    caption: `🔐 *METODE AUTENTIKASI VPS*\n\nPilih cara login ke VPS Anda:\n\n🔑 *Password* — sistem membuatkan password random\n🔐 *SSH Public Key* — Anda kirim public key sendiri`,
    parse_mode: 'Markdown',
  }, kb);
}

async function renderSshInput(ctx, sel) {
  const s = await getSettings();
  const { banner: bField } = tierFields(sel.category, sel.tier);
  const { Markup } = require('telegraf');
  return safeEditMedia(ctx, {
    type: 'photo', media: s[bField],
    caption: `🔐 *KIRIM SSH PUBLIC KEY*\n\nSalin isi file \`~/.ssh/id_rsa.pub\` atau \`~/.ssh/id_ed25519.pub\` Anda lalu kirim sebagai pesan teks.\n\nContoh format:\n\`ssh-ed25519 AAAAC3Nz... user@host\``,
    parse_mode: 'Markdown',
  }, Markup.inlineKeyboard([[Markup.button.callback('⬅️ Kembali', 'back:auth')]]));
}

async function handleCryptoCopy(ctx, kind, orderId) {
  const order = await orderService.getById(orderId);
  if (!order || String(order.userId) !== String(ctx.from.id)) {
    return answerCb(ctx, 'Pesanan tidak ditemukan', true);
  }
  const value = kind === 'address'
    ? order.cryptoWalletAddress
    : `${order.cryptoExpectedAmount || '-'} USDT`;
  return answerCb(ctx, value || '-', true);
}

module.exports = {
  renderHome, renderPurchaseTerms, renderQueueFull, renderTiers, renderTierProducts, renderStockEmpty, renderBuyQueue,
  renderOrders, renderOrderDetail, renderContact, renderPayment,
  renderActiveOrderBlocker,
  renderRegion, renderOsFamily, renderOsVersion,
  renderRdpPrecheck, updateRdpPrecheckProgress, renderRdpVersion, renderConfirmation,
  renderMethodSelector, renderJoinGate,
  renderAuthMethod, renderSshInput,
  renderSpecUnavailable,
  handleCheckStatus, handleCryptoCopy,
  _buildRdpPrecheckCaption: buildRdpPrecheckCaption,
};

// ---------------------------------------------------------------------------
// Legacy callback compatibility for old Telegram messages that may still
// contain a Cek Status button. New payment screens no longer expose this action;
// signed webhooks plus autogopayPaymentWatcher perform detection automatically.
// ---------------------------------------------------------------------------
async function handleCheckStatus(ctx, orderId, bot) {
  const o = await orderService.getById(orderId);
  if (!o || String(o.userId) !== String(ctx.from.id)) {
    await answerCb(ctx, 'Pesanan tidak ditemukan', true);
    return renderOrders(ctx);
  }

  // Already past waiting_payment (paid / processing / success / cancelled).
  if (o.status !== 'waiting_payment') {
    await answerCb(ctx, `Status: ${o.status}`);
    return renderOrderDetail(ctx, orderId);
  }

  // No invoice created yet — just re-render the payment screen.
  if (!o.paymentGateway || !o.paymentGatewayRef) {
    await answerCb(ctx, 'Menunggu pembayaran...');
    return renderPayment(ctx, orderId);
  }

  await answerCb(ctx, '⏳ Mengecek status pembayaran ke gateway...');

  let paid = false;
  let statusLabel = '';
  try {
    if (o.paymentGateway === 'autogopay') {
      const autogopay = require('../payments/autogopay');
      const r = await autogopay.getStatus(o.paymentGatewayRef);
      if (r.ok) {
        const st = String((r.data && (r.data.status || r.data.transaction_status)) || '').toLowerCase();
        statusLabel = st;
        paid = ['settlement', 'paid', 'success', 'completed'].includes(st);
      } else {
        console.warn('[cekstatus:autogopay] error:', r.error);
      }
    } else if (o.paymentGateway === 'cryptotrc20') {
      const result = await require('../payments/cryptotrc20').checkOrder(
        bot || (ctx.telegram && { telegram: ctx.telegram }),
        o,
        'cekstatus:cryptotrc20',
      );
      statusLabel = result.status || 'pending';
      if (['processed', 'already'].includes(result.status)) {
        try { await ctx.answerCbQuery('✅ Pembayaran terkonfirmasi — memproses...'); } catch (_) {}
        return;
      }
    }
  } catch (e) {
    console.error('[cekstatus] error:', e.message);
  }

  if (paid) {
    const { processPaidOrder } = require('../services/paymentProcessor');
    const b = bot || (ctx.telegram && { telegram: ctx.telegram });
    const result = await processPaidOrder(b, o._id, {
      gateway: o.paymentGateway,
      gatewayRef: o.paymentGatewayRef,
      actor: 'cekstatus:' + o.paymentGateway,
    });
    if (result.status === 'processed' || result.status === 'already') {
      // Provisioning starts and will edit THIS same message (invoice anchor).
      // Just show a brief callback toast; no new chat message.
      try { await ctx.answerCbQuery('✅ Pembayaran terkonfirmasi — memproses...', { show_alert: false }); } catch (_) {}
      return;
    }
  }

  // Still not paid — re-render the invoice screen so the user sees the QRIS again.
  try {
    if (statusLabel) {
      await ctx.answerCbQuery(`Status gateway: ${statusLabel || 'pending'}`).catch(() => {});
    }
  } catch (_) { /* ignore */ }
  return renderPayment(ctx, orderId);
}
