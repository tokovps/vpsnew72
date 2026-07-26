const { Markup } = require('telegraf');
const claimService = require('../services/warrantyClaimService');
const { getSettings } = require('../services/settingService');
const { safeEditMedia, safeEditText, answerCb, respondInSession } = require('../utils/safeEdit');
const { getSession, setSession, clearSession, openInputSession } = require('./sessionStore');
const i18n = require('../services/i18nService');
const { parseReplacementCredentials } = require('../utils/warrantyClaimPolicy');

const USER_PAGE_SIZE = 6;
const ADMIN_PAGE_SIZE = 6;

function esc(value) {
  return String(value == null || value === '' ? '-' : value)
    .replace(/[_*`[\]\\]/g, (char) => `\\${char}`);
}

function shortInvoice(invoice) {
  const text = String(invoice || '-');
  return text.length > 14 ? text.slice(-14) : text;
}

function shortProduct(order) {
  const category = String(order && order.category || '').toUpperCase();
  const tier = String(order && order.tier || '').toUpperCase();
  return `${category} ${tier}`.trim() || 'LAYANAN';
}

function claimStatusLabel(status, deliveryStatus = '') {
  if (status === 'pending') return '⏳ Menunggu admin';
  if (status === 'processing' && deliveryStatus === 'failed') return '📭 Pengiriman gagal, siap dikirim ulang';
  if (status === 'processing') return '🛠 Sedang diproses';
  if (status === 'completed' && deliveryStatus === 'failed') return '📭 Selesai, pengiriman gagal';
  if (status === 'completed') return '✅ Selesai';
  if (status === 'rejected') return '❌ Ditolak';
  return String(status || '-');
}

function replaceUsageLabel(eligibility) {
  if (eligibility && eligibility.replaceUnlimited) {
    return `Unlimited (${eligibility.replaceUsed}x sudah diproses)`;
  }
  return `${eligibility.replaceUsed}/${eligibility.replaceLimit}`;
}

async function sendDirect(ctx, userId, text) {
  const payload = await i18n.localizeDirect(userId, text, { parse_mode: 'Markdown' });
  return ctx.telegram.sendMessage(userId, payload.text, payload.extra);
}

function userRows(items, page, totalPages) {
  const rows = items.map((item) => {
    if (item.type === 'active') {
      return [Markup.button.callback(
        `⏳ ${shortProduct(item.entry.order)} • ${shortInvoice(item.entry.order.invoice)}`,
        `claim:status:${item.entry.activeClaim._id}:${page}`,
      )];
    }
    return [Markup.button.callback(
      `${item.entry.order.category === 'rdp' ? '🖥' : '☁'} ${shortProduct(item.entry.order)} • ${shortInvoice(item.entry.order.invoice)}`,
      `claim:pick:${item.entry.order._id}:${page}`,
    )];
  });
  const nav = [];
  if (page > 1) nav.push(Markup.button.callback('⬅️', `claim:user:${page - 1}`));
  if (totalPages > 1) nav.push(Markup.button.callback(`${page}/${totalPages}`, 'noop'));
  if (page < totalPages) nav.push(Markup.button.callback('➡️', `claim:user:${page + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([Markup.button.callback('⬅️ Kembali', 'menu:home')]);
  return Markup.inlineKeyboard(rows);
}

async function renderUserHome(ctx, requestedPage = 1) {
  const [{ claimable, active }, settings] = await Promise.all([
    claimService.listUserOptions(ctx.from.id),
    getSettings(),
  ]);
  const items = [
    ...active.map((entry) => ({ type: 'active', entry })),
    ...claimable.map((entry) => ({ type: 'claimable', entry })),
  ];
  const totalPages = Math.max(1, Math.ceil(items.length / USER_PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(requestedPage) || 1), totalPages);
  const pageItems = items.slice((page - 1) * USER_PAGE_SIZE, page * USER_PAGE_SIZE);
  const caption = items.length
    ? `🛡 *CLAIM GARANSI / REPLACE*\n\nPilih layanan yang ingin diklaim.\nTanda ⏳ berarti claim masih aktif.`
    : `🛡 *CLAIM GARANSI / REPLACE*\n\nBelum ada layanan yang dapat diklaim.`;
  return safeEditMedia(ctx, {
    type: 'photo',
    media: settings.homeBanner,
    caption,
    parse_mode: 'Markdown',
  }, userRows(pageItems, page, totalPages));
}

async function renderUserConfirm(ctx, orderId, page = 1) {
  try {
    const entry = await claimService.getUserOrderEligibility(ctx.from.id, orderId);
    if (!entry.eligible) {
      await answerCb(ctx, entry.activeClaim
        ? 'Claim invoice ini masih aktif.'
        : 'Layanan ini sudah tidak dapat diklaim.', true);
      return renderUserHome(ctx, page);
    }
    const settings = await getSettings();
    const caption =
`🛡 *KONFIRMASI CLAIM*

🧾 \`${esc(entry.order.invoice)}\`
📦 ${esc(shortProduct(entry.order))}

Ajukan claim garansi / replace?`;
    const kb = Markup.inlineKeyboard([
      [Markup.button.callback('✅ Ajukan', `claim:submit:${entry.order._id}:${page}`)],
      [Markup.button.callback('❌ Batal', `claim:user:${page}`)],
    ]);
    return safeEditMedia(ctx, {
      type: 'photo', media: settings.homeBanner,
      caption, parse_mode: 'Markdown',
    }, kb);
  } catch (error) {
    await answerCb(ctx, error.message || 'Layanan tidak ditemukan.', true);
    return renderUserHome(ctx, page);
  }
}

async function submitUserClaim(ctx, orderId, page = 1) {
  try {
    const claim = await claimService.createClaim(ctx.from.id, orderId);
    try {
      require('../services/adminNotifyService').notifyRaw(
`━━━━━━━━━━━━━━━━━━
🛡 *CLAIM GARANSI BARU*

👤 ${claim.username ? `@${esc(claim.username)}` : '-'}
🧾 \`${esc(claim.invoice)}\`
📦 ${esc(shortProduct(claim))}
🔖 ${esc(claim.claimNo)}
━━━━━━━━━━━━━━━━━━`,
      );
    } catch (_) {}
    const settings = await getSettings();
    const caption =
`✅ *Claim berhasil dikirim.*

Status: ⏳ Menunggu admin.
Nomor: \`${esc(claim.claimNo)}\``;
    const kb = Markup.inlineKeyboard([
      [Markup.button.callback('🛡 Lihat Claim', `claim:status:${claim._id}:${page}`)],
      [Markup.button.callback('⬅️ Kembali', `claim:user:${page}`)],
    ]);
    await answerCb(ctx, '✅ Claim dikirim');
    return safeEditMedia(ctx, {
      type: 'photo', media: settings.homeBanner,
      caption, parse_mode: 'Markdown',
    }, kb);
  } catch (error) {
    await answerCb(ctx, error.message || 'Claim gagal dikirim.', true);
    return renderUserHome(ctx, page);
  }
}

async function renderUserStatus(ctx, claimId, page = 1) {
  try {
    const [claim, settings] = await Promise.all([
      claimService.getUserClaim(ctx.from.id, claimId),
      getSettings(),
    ]);
    const caption =
`🛡 *STATUS CLAIM*

🔖 \`${esc(claim.claimNo)}\`
🧾 \`${esc(claim.invoice)}\`
📦 ${esc(shortProduct(claim))}

${claimStatusLabel(claim.status)}`;
    return safeEditMedia(ctx, {
      type: 'photo', media: settings.homeBanner,
      caption, parse_mode: 'Markdown',
    }, Markup.inlineKeyboard([
      [Markup.button.callback('⬅️ Kembali', `claim:user:${page}`)],
    ]));
  } catch (error) {
    await answerCb(ctx, error.message || 'Claim tidak ditemukan.', true);
    return renderUserHome(ctx, page);
  }
}

function adminQueueRows(items, page, totalPages) {
  const rows = items.map((claim, index) => [Markup.button.callback(
    `${(page - 1) * ADMIN_PAGE_SIZE + index + 1}. ${claim.username ? `@${claim.username}` : claim.userId} • ${shortProduct(claim)}`,
    `a:claim:d:${claim._id}:${page}`,
  )]);
  if (totalPages > 1) {
    const nav = [];
    if (page > 1) nav.push(Markup.button.callback('⬅️', `a:claim:list:${page - 1}`));
    nav.push(Markup.button.callback(`${page}/${totalPages}`, 'noop'));
    if (page < totalPages) nav.push(Markup.button.callback('➡️', `a:claim:list:${page + 1}`));
    rows.push(nav);
  }
  rows.push([Markup.button.callback('🔄 Refresh', `a:claim:list:${page}`)]);
  rows.push([Markup.button.callback('⬅️ Admin Panel', 'a:home')]);
  return Markup.inlineKeyboard(rows);
}

async function renderAdminQueue(ctx, requestedPage = 1) {
  const data = await claimService.listAdminClaims(requestedPage, ADMIN_PAGE_SIZE);
  const lines = data.items.map((claim, index) => {
    const number = (data.page - 1) * ADMIN_PAGE_SIZE + index + 1;
    const owner = claim.username ? `@${claim.username}` : claim.userId;
    const marker = claim.deliveryStatus === 'failed' ? '📭' : claim.status === 'processing' ? '🛠' : '⏳';
    return `${number}. ${esc(owner)} • ${esc(shortProduct(claim))} • ${marker}`;
  }).join('\n');
  const text =
`🛡 *CLAIM GARANSI* (${data.total})

${lines || 'Belum ada claim aktif.'}`;
  await answerCb(ctx);
  return safeEditText(ctx, text, {
    parse_mode: 'Markdown',
    ...adminQueueRows(data.items, data.page, data.totalPages),
  });
}

async function renderAdminDetail(ctx, claimId, page = 1) {
  try {
    const { claim, eligibility } = await claimService.getClaimWithOrder(claimId);
    const submittedAt = new Date(claim.submittedAt);
    const warrantyEndsAt = new Date(claim.warrantyEndsAt);
    const submittedInWarranty = !Number.isNaN(submittedAt.getTime())
      && !Number.isNaN(warrantyEndsAt.getTime())
      && submittedAt <= warrantyEndsAt;
    const warranty = eligibility.warranty.active
      ? '✅ Aktif'
      : submittedInWarranty && ['pending', 'processing'].includes(claim.status)
        ? '✅ Claim valid'
        : '⌛ Habis';
    const text =
`🛡 *DETAIL CLAIM*

👤 ${claim.username ? `@${esc(claim.username)}` : `ID ${esc(claim.userId)}`}
🧾 \`${esc(claim.invoice)}\`
📦 ${esc(shortProduct(claim))}
♻️ Replace: *${replaceUsageLabel(eligibility)}*
🛡 Garansi: *${warranty}*
📌 Status: *${claimStatusLabel(claim.status, claim.deliveryStatus)}*`;
    const rows = [];
    if (claim.status === 'pending') {
      rows.push([Markup.button.callback('✅ Proses', `a:claim:proc:${claim._id}:${page}`)]);
      rows.push([Markup.button.callback('❌ Tolak', `a:claim:reject:${claim._id}:${page}`)]);
    } else if (claim.status === 'processing') {
      if (claim.deliveryStatus === 'failed' && claim.replacementMessage) {
        rows.push([Markup.button.callback('📨 Kirim Ulang', `a:claim:resend:${claim._id}:${page}`)]);
      }
      rows.push([Markup.button.callback(claim.replacementMessage ? '✏️ Ubah Pesan' : '📨 Masukkan Data', `a:claim:input:${claim._id}:${page}`)]);
      rows.push([Markup.button.callback('❌ Tolak', `a:claim:reject:${claim._id}:${page}`)]);
    } else if (claim.status === 'completed' && claim.deliveryStatus === 'failed') {
      rows.push([Markup.button.callback('📨 Kirim Ulang', `a:claim:resend:${claim._id}:${page}`)]);
    }
    rows.push([Markup.button.callback('⬅️ Daftar Claim', `a:claim:list:${page}`)]);
    await answerCb(ctx);
    return safeEditText(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(rows) });
  } catch (error) {
    await answerCb(ctx, error.message || 'Claim tidak ditemukan.', true);
    return renderAdminQueue(ctx, page);
  }
}

async function processAdminClaim(ctx, claimId, page = 1) {
  try {
    const claim = await claimService.startProcessing(claimId, ctx.from);
    await sendDirect(ctx, claim.userId,
`🛠 *Claim sedang diproses.*

🧾 \`${esc(claim.invoice)}\`
Mohon menunggu data pengganti dari admin.`).catch(() => {});
    await answerCb(ctx, '🛠 Claim diproses');
    return renderAdminDetail(ctx, claimId, page);
  } catch (error) {
    await answerCb(ctx, error.message || 'Claim gagal diproses.', true);
    return renderAdminDetail(ctx, claimId, page);
  }
}

function credentialPrompt() {
  return `📨 *KIRIM HASIL GARANSI*

Ketik pesan bebas yang akan dikirim ke user.
Boleh berisi IP, username, password, port, catatan, atau format lain sesuai kebutuhan admin.

Maksimal 3500 karakter.`;
}

async function startCredentialInput(ctx, claimId, page = 1) {
  try {
    const { claim } = await claimService.getClaimWithOrder(claimId);
    if (claim.status !== 'processing') {
      await answerCb(ctx, 'Claim harus diproses terlebih dahulu.', true);
      return renderAdminDetail(ctx, claimId, page);
    }
    openInputSession(ctx, { action: 'claim_message', claimId: String(claimId), page: Number(page) || 1 });
    await answerCb(ctx);
    return safeEditText(ctx, credentialPrompt(), {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', `a:claim:d:${claimId}:${page}`)]]),
    });
  } catch (error) {
    await answerCb(ctx, error.message || 'Claim tidak ditemukan.', true);
    return renderAdminQueue(ctx, page);
  }
}

const parseCredentials = parseReplacementCredentials;

function optionalStructuredCredentials(text) {
  try {
    return parseCredentials(text);
  } catch (_) {
    return null;
  }
}

async function handleCredentialText(ctx, session, text) {
  const message = String(text || '').trim();
  if (!message) {
    return respondInSession(ctx, `${credentialPrompt()}\n\n❌ Pesan tidak boleh kosong.`, {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', `a:claim:d:${session.claimId}:${session.page}`)]]),
    });
  }
  if (message.length > 3500) {
    return respondInSession(ctx, `${credentialPrompt()}\n\n❌ Pesan maksimal 3500 karakter.`, {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', `a:claim:d:${session.claimId}:${session.page}`)]]),
    });
  }
  const replacement = {
    message,
    credentials: optionalStructuredCredentials(message),
  };
  setSession(ctx.from.id, { ...session, action: 'claim_message_preview', replacement });
  return respondInSession(ctx,
`📨 KONFIRMASI PESAN KE USER

${message}`, {
    ...Markup.inlineKeyboard([
      [Markup.button.callback('✅ Kirim ke User', `a:claim:send:${session.claimId}:${session.page}`)],
      [Markup.button.callback('🔄 Ulangi', `a:claim:input:${session.claimId}:${session.page}`)],
      [Markup.button.callback('❌ Batal', `a:claim:d:${session.claimId}:${session.page}`)],
    ]),
  });
}

function legacyReplacementText(claim) {
  if (claim.replacementMessage) return String(claim.replacementMessage);
  if (!claim.replacementIp) return '';
  return [
    '✅ CLAIM GARANSI SELESAI',
    '',
    `Invoice: ${claim.invoice || '-'}`,
    `IP: ${claim.replacementIp}`,
    `Username: ${claim.replacementUsername}`,
    `Password: ${claim.replacementPassword}`,
    `Port: ${claim.replacementPort}`,
  ].join('\n');
}

async function deliverPreparedClaim(ctx, claim) {
  const text = legacyReplacementText(claim);
  if (!text) throw new Error('Pesan replace belum tersedia.');
  // Free-form admin messages are delivered exactly as entered, without
  // forced Markdown or translation that could alter credentials/content.
  return ctx.telegram.sendMessage(claim.userId, text);
}

async function sendCredentialToUser(ctx, claimId, page = 1) {
  const session = getSession(ctx.from.id);
  if (!session || session.action !== 'claim_message_preview'
      || String(session.claimId) !== String(claimId) || !session.replacement) {
    await answerCb(ctx, 'Pesan untuk user belum diisi.', true);
    return startCredentialInput(ctx, claimId, page);
  }
  try {
    const prepared = await claimService.prepareClaimDelivery(claimId, session.replacement);
    try {
      await deliverPreparedClaim(ctx, prepared);
    } catch (deliveryError) {
      await claimService.markDelivery(claimId, false, deliveryError.message);
      clearSession(ctx.from.id);
      await answerCb(ctx, '❌ Pengiriman gagal. Kuota belum dikurangi.', true);
      return renderAdminDetail(ctx, claimId, page);
    }
    await claimService.finalizeDeliveredClaim(claimId, ctx.from);
    clearSession(ctx.from.id);
    await answerCb(ctx, '✅ Pesan dikirim dan kuota replace diperbarui');
    return renderAdminQueue(ctx, page);
  } catch (error) {
    await answerCb(ctx, error.message || 'Claim gagal diselesaikan.', true);
    return renderAdminDetail(ctx, claimId, page);
  }
}

async function resendClaim(ctx, claimId, page = 1) {
  try {
    const { claim } = await claimService.getClaimWithOrder(claimId);
    if (!legacyReplacementText(claim)) {
      await answerCb(ctx, 'Pesan replace belum tersedia.', true);
      return renderAdminDetail(ctx, claimId, page);
    }
    try {
      await deliverPreparedClaim(ctx, claim);
    } catch (deliveryError) {
      await claimService.markDelivery(claimId, false, deliveryError.message);
      await answerCb(ctx, '❌ Pengiriman masih gagal. Kuota belum dikurangi.', true);
      return renderAdminDetail(ctx, claimId, page);
    }
    if (claim.status === 'processing') {
      await claimService.finalizeDeliveredClaim(claimId, ctx.from);
    } else {
      await claimService.markDelivery(claimId, true);
    }
    await answerCb(ctx, '✅ Pesan berhasil dikirim ulang');
    return renderAdminQueue(ctx, page);
  } catch (error) {
    await answerCb(ctx, error.message || 'Pengiriman gagal.', true);
    return renderAdminQueue(ctx, page);
  }
}

async function startRejectInput(ctx, claimId, page = 1) {
  openInputSession(ctx, { action: 'claim_reject', claimId: String(claimId), page: Number(page) || 1 });
  await answerCb(ctx);
  return safeEditText(ctx, '❌ *TOLAK CLAIM*\n\nKirim alasan penolakan dalam satu pesan.', {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', `a:claim:d:${claimId}:${page}`)]]),
  });
}

async function handleRejectText(ctx, session, text) {
  const reason = String(text || '').trim();
  if (!reason) {
    return respondInSession(ctx, '❌ *TOLAK CLAIM*\n\nAlasan tidak boleh kosong.', {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', `a:claim:d:${session.claimId}:${session.page}`)]]),
    });
  }
  try {
    const claim = await claimService.rejectClaim(session.claimId, ctx.from, reason);
    clearSession(ctx.from.id);
    await sendDirect(ctx, claim.userId,
`❌ *Claim ditolak.*

🧾 \`${esc(claim.invoice)}\`
Alasan: ${esc(claim.rejectReason)}`).catch(() => {});
    return respondInSession(ctx, '✅ Claim ditolak dan pemberitahuan dikirim ke user.', {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Daftar Claim', `a:claim:list:${session.page}`)]]),
    });
  } catch (error) {
    return respondInSession(ctx, `❌ ${esc(error.message || 'Claim gagal ditolak.')}`, {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Kembali', `a:claim:d:${session.claimId}:${session.page}`)]]),
    });
  }
}

async function handleAdminText(ctx, text) {
  const session = getSession(ctx.from.id);
  if (!session || !String(session.action || '').startsWith('claim_')) return false;
  if (session.action === 'claim_message' || session.action === 'claim_credentials') {
    await handleCredentialText(ctx, session, text);
    return true;
  }
  if (session.action === 'claim_reject') {
    await handleRejectText(ctx, session, text);
    return true;
  }
  if (session.action === 'claim_message_preview' || session.action === 'claim_credentials_preview') {
    await respondInSession(ctx, 'Gunakan tombol *Kirim ke User* atau *Ulangi* pada panel claim.', {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard([
        [Markup.button.callback('✅ Kirim ke User', `a:claim:send:${session.claimId}:${session.page}`)],
        [Markup.button.callback('🔄 Ulangi', `a:claim:input:${session.claimId}:${session.page}`)],
      ]),
    });
    return true;
  }
  return false;
}

module.exports = {
  renderUserHome,
  renderUserConfirm,
  submitUserClaim,
  renderUserStatus,
  renderAdminQueue,
  renderAdminDetail,
  processAdminClaim,
  startCredentialInput,
  sendCredentialToUser,
  resendClaim,
  startRejectInput,
  handleAdminText,
  parseCredentials,
  claimStatusLabel,
};
