// Immediately stop Telegram's callback spinner for callbacks that only
// navigate/read data. The acknowledgement is fire-and-forget, so rendering
// starts in parallel instead of waiting for a Bot API round-trip.
//
// Mutations, validations, destructive actions, payment, provisioning and live
// pre-check callbacks are deliberately excluded because their handlers own a
// meaningful toast/alert or a real progress screen.

const EXACT = new Set([
  'noop',
  'menu:home', 'menu:orders', 'menu:contact', 'menu:claim', 'menu:settings',
  'u:cur:menu', 'u:lang:menu',
  'rw:menu', 'rf:menu', 'rf:detail', 'ach:menu', 'ach:vps', 'ach:ref',
  'lb:menu', 'lb:buyer', 'lb:ref', 'lb:badge', 'lb:reward', 'pf:show',
  'a:home', 'a:dashboard',
  'v:home', 'v:susp:home', 'v:hc:settings',
  'r:home', 'e:home',
]);

const SAFE_PATTERNS = [
  /^tier:(vps|rdp):(low|basic|medium)$/,
  /^reg:\d+$/, /^osf:\d+$/, /^osv:\d+$/, /^am:(password|ssh)$/,
  /^back:(region|osf|osv|auth)$/,
  /^order:[a-f0-9]+$/,
  /^claim:(?:user:\d+|pick:[a-f0-9]+:\d+|status:[a-f0-9]+:\d+)$/,
  /^a:claim:(?:list:\d+|d:[a-f0-9]+:\d+)$/,
  /^a:section:/,
  /^a:(banner|caption|price|spec|content|home|promo|users|credmgr|notify|catalog|maint|db|rw):(?:menu|home)$/,
  /^a:(?:promo|users|rw):(?:list|history|lb)(?::|$)/,
  /^v:(?:list:\d+|d:[a-f0-9]+|sl:[a-z]+:\d+|sd:[a-f0-9]+:[a-z]+:\d+)$/,
  /^r:(?:list:\d+|d:[a-f0-9]+)$/,
  /^e:(?:prov:list|prov:menu|pay:menu|cur:menu|lang:menu|queue:menu|queue:live|queue:failed|queue:success|audit:menu|bak:menu|dash:providers|pay:monitor)$/,
  /^e:(?:prov:api|queue:order|audit|lang:list):/,
];

const ADMIN_MUTATION = /(?:^|:)(?:tog|set|del|delete|send|post|refresh|reset|clear|success|reject|approve|confirm|cancel|proc|start|stop|reboot|hc|healthall|sync|export|import|backup|restore|migrate|force|switch|test|claim|add|cred)(?::|$)/;

function shouldAckImmediately(data) {
  const value = String(data || '');
  if (EXACT.has(value) || SAFE_PATTERNS.some((pattern) => pattern.test(value))) return true;
  if (/^(a|v|r|e):/.test(value)) {
    if (/^v:(a|sw):/.test(value)) return false;
    if (ADMIN_MUTATION.test(value)) return false;
    return true;
  }
  return false;
}

function instantCallbackAck() {
  return async (ctx, next) => {
    if (!ctx.callbackQuery || !shouldAckImmediately(ctx.callbackQuery.data)) return next();
    const original = ctx.answerCbQuery.bind(ctx);
    let acknowledged = false;
    const pending = Promise.resolve(original()).catch(() => {}).finally(() => { acknowledged = true; });

    // Navigation handlers commonly call answerCbQuery again after rendering.
    // Suppress that redundant empty answer; meaningful routes are not included
    // in the safe list above.
    ctx.answerCbQuery = async (text, extra) => {
      if (text || (extra && extra.show_alert)) {
        // A stale navigation button can still discover an error after the
        // callback has already been acknowledged. Preserve that information as
        // a normal chat message instead of silently losing it.
        await pending;
        const message = String(text || '').trim();
        if (message && (extra && extra.show_alert || /^[❌⚠️⛔]/.test(message))) {
          try { return await ctx.reply(message); } catch (_) {}
        }
        return;
      }
      if (!acknowledged) return pending;
    };
    return next();
  };
}

module.exports = { instantCallbackAck, shouldAckImmediately, EXACT, SAFE_PATTERNS, ADMIN_MUTATION };
