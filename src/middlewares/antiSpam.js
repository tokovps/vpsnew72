// Prevent duplicate execution of the exact same callback while its handler is
// still running. There is intentionally no fixed cooldown after completion:
// normal user/admin navigation must be immediately tappable again.
const inFlightCallbacks = new Set();

function antiSpamCallback() {
  return async (ctx, next) => {
    if (!ctx.callbackQuery || !ctx.from) return next();
    const key = `${ctx.from.id}:${String(ctx.callbackQuery.data || '')}`;
    if (inFlightCallbacks.has(key)) {
      try { await ctx.answerCbQuery('⏳ Proses yang sama masih berjalan'); } catch (_) {}
      return;
    }
    inFlightCallbacks.add(key);
    try {
      return await next();
    } finally {
      inFlightCallbacks.delete(key);
    }
  };
}

function _resetForTests() { inFlightCallbacks.clear(); }

module.exports = { antiSpamCallback, _resetForTests };
