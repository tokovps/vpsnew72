const { Markup } = require('telegraf');
const User = require('../models/User');
const UserProgress = require('../models/UserProgress');
const { isAdmin } = require('../middlewares/auth');
const { answerCb, safeEditText, respondInSession } = require('../utils/safeEdit');
const { clearSession, getSession, openInputSession } = require('./sessionStore');

const PAGE_SIZE = 8;

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeUsername(value) {
  return String(value || '').trim().replace(/^@+/, '');
}

function userLabel(user) {
  const username = normalizeUsername(user && user.username);
  return username ? `@${username}` : String(user && user.telegramId || '-');
}

async function protectedAdmin(user) {
  if (!user) return false;
  if (String(user.role || '').toLowerCase() === 'admin') return true;
  return isAdmin(user.telegramId);
}

async function renderMenu(ctx, page = 1) {
  const filter = {};
  const [total, blocked] = await Promise.all([
    User.countDocuments(filter),
    User.countDocuments({ botBlocked: true }),
  ]);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(Math.max(Number.parseInt(page, 10) || 1, 1), totalPages);
  const users = await User.find(filter)
    .sort({ createdAt: -1 })
    .skip((current - 1) * PAGE_SIZE)
    .limit(PAGE_SIZE)
    .lean();

  const lines = users.map((user, index) => {
    const number = (current - 1) * PAGE_SIZE + index + 1;
    return `${number}. ${user.botBlocked ? '🚫' : '✅'} <code>${esc(user.telegramId)}</code> · ${esc(userLabel(user))}`;
  }).join('\n');

  const rows = users.map((user, index) => {
    const number = (current - 1) * PAGE_SIZE + index + 1;
    return [Markup.button.callback(
      `${user.botBlocked ? '🚫' : '👤'} ${number}. ${userLabel(user).slice(0, 28)}`,
      `a:users:d:${user._id}`,
    )];
  });
  const nav = [];
  if (current > 1) nav.push(Markup.button.callback('⬅️', `a:users:list:${current - 1}`));
  nav.push(Markup.button.callback(`${current}/${totalPages}`, 'noop'));
  if (current < totalPages) nav.push(Markup.button.callback('➡️', `a:users:list:${current + 1}`));
  rows.push(nav);
  rows.push([Markup.button.callback('🔍 Cari Username', 'a:users:search')]);
  rows.push([Markup.button.callback('⬅️ Back', 'a:home')]);

  await answerCb(ctx);
  return safeEditText(ctx,
    `<b>👥 USER MANAGEMENT</b>\n\nTotal user: <b>${total}</b>\nDiblokir: <b>${blocked}</b>\nAktif: <b>${Math.max(0, total - blocked)}</b>\n\n${lines || '<i>Belum ada user.</i>'}`,
    { parse_mode: 'HTML', ...Markup.inlineKeyboard(rows) });
}

async function renderDetail(ctx, userId) {
  const user = await User.findById(userId).lean();
  if (!user) {
    await answerCb(ctx, 'User tidak ditemukan', true);
    return renderMenu(ctx, 1);
  }
  const isProtected = await protectedAdmin(user);
  const status = user.botBlocked ? '🚫 DIBLOKIR' : '✅ AKTIF';
  const rows = [];
  if (!isProtected) {
    rows.push([Markup.button.callback(
      user.botBlocked ? '✅ Buka Blokir User' : '🚫 Blokir User',
      `a:users:block:${user._id}`,
    )]);
    rows.push([Markup.button.callback('🗑 Hapus User', `a:users:delete:${user._id}`)]);
  }
  rows.push([Markup.button.callback('⬅️ Kembali', 'a:users:menu')]);

  await answerCb(ctx);
  return safeEditText(ctx,
    `<b>👤 DETAIL USER</b>\n\n` +
    `Telegram ID: <code>${esc(user.telegramId)}</code>\n` +
    `Username: ${esc(userLabel(user))}\n` +
    `Nama: ${esc(user.name || '-')}\n` +
    `Role: ${esc(user.role || 'user')}\n` +
    `Status bot: <b>${status}</b>\n` +
    `Terdaftar: ${user.createdAt ? esc(new Date(user.createdAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })) : '-'}\n\n` +
    (isProtected
      ? '<i>Akun admin dilindungi dan tidak dapat diblokir/dihapus dari menu ini.</i>'
      : '<i>Hapus User hanya menghapus profil user dan progress reward. Order serta VPS tetap disimpan untuk audit.</i>'),
    { parse_mode: 'HTML', ...Markup.inlineKeyboard(rows) });
}

async function toggleBlock(ctx, userId) {
  const user = await User.findById(userId);
  if (!user) {
    await answerCb(ctx, 'User tidak ditemukan', true);
    return renderMenu(ctx, 1);
  }
  if (await protectedAdmin(user)) {
    await answerCb(ctx, 'Akun admin tidak dapat diblokir', true);
    return renderDetail(ctx, userId);
  }
  const next = !user.botBlocked;
  user.botBlocked = next;
  user.blockedAt = next ? new Date() : null;
  user.blockedBy = next ? String(ctx.from.id) : '';
  await user.save();
  if (next) clearSession(user.telegramId);
  await answerCb(ctx, next ? '🚫 User diblokir' : '✅ Blokir dibuka');
  return renderDetail(ctx, userId);
}

async function confirmDelete(ctx, userId) {
  const user = await User.findById(userId).lean();
  if (!user) {
    await answerCb(ctx, 'User tidak ditemukan', true);
    return renderMenu(ctx, 1);
  }
  if (await protectedAdmin(user)) {
    await answerCb(ctx, 'Akun admin tidak dapat dihapus', true);
    return renderDetail(ctx, userId);
  }
  await answerCb(ctx);
  return safeEditText(ctx,
    `<b>⚠️ HAPUS USER?</b>\n\nUser: ${esc(userLabel(user))}\nTelegram ID: <code>${esc(user.telegramId)}</code>\n\n` +
    'Profil user dan progress reward akan dihapus. Order, transaksi, dan VPS tidak dihapus.',
    { parse_mode: 'HTML', ...Markup.inlineKeyboard([
      [Markup.button.callback('✅ Ya, Hapus', `a:users:deleteok:${user._id}`)],
      [Markup.button.callback('❌ Batal', `a:users:d:${user._id}`)],
    ]) });
}

async function deleteUser(ctx, userId) {
  const user = await User.findById(userId);
  if (!user) {
    await answerCb(ctx, 'User sudah tidak ada', true);
    return renderMenu(ctx, 1);
  }
  if (await protectedAdmin(user)) {
    await answerCb(ctx, 'Akun admin tidak dapat dihapus', true);
    return renderDetail(ctx, userId);
  }
  const telegramId = String(user.telegramId);
  await Promise.all([
    User.deleteOne({ _id: user._id }),
    UserProgress.deleteOne({ userId: telegramId }),
  ]);
  clearSession(telegramId);
  await answerCb(ctx, '🗑 User berhasil dihapus');
  return renderMenu(ctx, 1);
}

async function startSearch(ctx) {
  openInputSession(ctx, { action: 'user_management_search', returnTo: 'a:users:menu' });
  await answerCb(ctx);
  return safeEditText(ctx,
    '<b>🔍 CARI USER</b>\n\nKirim username Telegram. Boleh memakai atau tanpa tanda @.\n\nContoh: <code>@tokovps</code>',
    { parse_mode: 'HTML', ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Back', 'a:users:menu')]]) });
}

async function handleSearchText(ctx, text) {
  const session = getSession(ctx.from.id);
  if (!session || session.action !== 'user_management_search') return false;
  clearSession(ctx.from.id);
  const username = normalizeUsername(text);
  if (!username) {
    await respondInSession(ctx, '⚠️ Username tidak valid.', {
      ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Kembali', 'a:users:menu')]]),
    });
    return true;
  }
  const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const users = await User.find({ username: new RegExp(escaped, 'i') }).sort({ createdAt: -1 }).limit(20).lean();
  if (!users.length) {
    await respondInSession(ctx, `🔍 User @${username} tidak ditemukan.`, {
      ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Kembali', 'a:users:menu')]]),
    });
    return true;
  }
  const rows = users.map((user) => [Markup.button.callback(
    `${user.botBlocked ? '🚫' : '👤'} ${userLabel(user).slice(0, 32)}`,
    `a:users:d:${user._id}`,
  )]);
  rows.push([Markup.button.callback('⬅️ Kembali', 'a:users:menu')]);
  await respondInSession(ctx, `<b>🔍 HASIL PENCARIAN</b>\n\nDitemukan: <b>${users.length}</b> user`, {
    parse_mode: 'HTML',
    ...Markup.inlineKeyboard(rows),
  });
  return true;
}

module.exports = {
  normalizeUsername,
  renderMenu,
  renderDetail,
  toggleBlock,
  confirmDelete,
  deleteUser,
  startSearch,
  handleSearchText,
};
