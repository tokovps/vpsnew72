const { config } = require('../config');
const Admin = require('../models/Admin');
const { upsertUser } = require('../services/userService');
const { clearSession } = require('../handlers/sessionStore');

async function attachUser(ctx, next) {
  if (ctx.from && !ctx.from.is_bot) {
    try {
      ctx.state.user = await upsertUser(ctx.from);
      ctx.state.isNewUser = Boolean(ctx.state.user && ctx.state.user.$locals && ctx.state.user.$locals.wasCreated);
    } catch (_) {
      ctx.state.isNewUser = false;
    }
    ctx.state.isAdmin = await isAdmin(ctx.from.id);
  }
  return next();
}

async function isAdmin(telegramId) {
  const id = String(telegramId);
  if (id === String(config.adminId)) return true;
  const a = await Admin.findOne({ telegramId: id });
  return !!a;
}


function blockedUserGate() {
  return async (ctx, next) => {
    if (!ctx.from || ctx.state.isAdmin) return next();
    const user = ctx.state.user;
    if (!user || user.botBlocked !== true) return next();

    clearSession(ctx.from.id);

    // Silent deny: blocked users must not receive any explanatory message.
    // For callback queries we only acknowledge the tap without text so the
    // Telegram loading spinner stops; no alert/toast is shown to the user.
    if (ctx.callbackQuery) {
      try { await ctx.answerCbQuery(); } catch (_) {}
    }
    return;
  };
}

function adminOnly() {
  return async (ctx, next) => {
    if (!ctx.from) return;
    if (!(await isAdmin(ctx.from.id))) {
      // Silently ignore — admin panel must be hidden.
      return;
    }
    return next();
  };
}

module.exports = { attachUser, isAdmin, blockedUserGate, adminOnly };
