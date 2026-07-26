// ================================================================
// SELECTIVE PROCESS LOADING ENGINE
// ----------------------------------------------------------------
// The full-screen loading animation is intentionally limited to user
// actions that perform real work and may take noticeable time.
//
// Normal navigation (open menu, back, pagination, detail pages, settings)
// renders immediately without an artificial delay. Admin-panel callbacks
// never use this global animation; long admin jobs keep using their own
// operation-specific progress renderer (backup, migration, health check,
// broadcast, provisioning, and similar handlers).
// ================================================================

const FRAMES = [
  { bar: '▱□□□□□□□□□', label: '🔄 Memulai proses...' },
  { bar: '▰▰▰▰▱□□□□□', label: '📡 Menghubungi layanan...' },
  { bar: '▰▰▰▰▰▰▰▰▱□', label: '✨ Hampir selesai...' },
];
const FINAL_FRAME = { bar: '▰▰▰▰▰▰▰▰▰▰', label: '✅ Proses dilanjutkan' };

const FRAME_DELAY_MS = Number(process.env.ANIM_FRAME_MS || 260);
const SHOW_FINAL_FRAME_MS = Number(process.env.ANIM_FINAL_MS || 180);

// Only these USER actions receive the full-screen animation.
// Keep this allow-list narrow: an entry belongs here only when the handler
// performs a stock/provider/API/database operation that can visibly wait.
const PROCESS_CALLBACKS = [
  /^menu:(vps|rdp)$/,                         // live stock + active order check
  /^confirm:order$/,                          // final OS/provider preflight + order creation
  /^rdpcheck:refresh$/,                       // re-check every Windows source + region capacity
  /^pm:(autogopay|cryptotrc20):[a-f0-9]+$/,   // create/select payment invoice
  /^pay:[a-f0-9]+$/,                          // query payment gateway
  /^rw:claim:[LR]\d+$/,                      // validate and record reward claim
];

// Admin areas use these prefixes. They must never receive the generic global
// animation. Their genuinely long operations already show dedicated progress.
const ADMIN_CALLBACK_PREFIXES = ['a:', 'v:', 'r:', 'e:'];

function isAdminPanelCallback(data) {
  return ADMIN_CALLBACK_PREFIXES.some(prefix => data.startsWith(prefix));
}

function shouldAnimate(data) {
  if (!data || isAdminPanelCallback(data)) return false;
  return PROCESS_CALLBACKS.some(re => re.test(data));
}

// Backward-compatible export for existing code/tests.
function shouldSkipAnimation(data) {
  return !shouldAnimate(data);
}

const TITLE_MAP = [
  [/^menu:vps$/, '☁️ CEK STOCK VPS'],
  [/^menu:rdp$/, '🖥 CEK STOCK RDP'],
  [/^confirm:order$/, '📝 MEMPROSES PESANAN'],
  [/^rdpcheck:refresh$/, '🔎 CEK WINDOWS RDP'],
  [/^pm:/, '💳 MEMBUAT PEMBAYARAN'],
  [/^pay:/, '💳 CEK PEMBAYARAN'],
  [/^rw:claim:/, '🎁 MEMPROSES KLAIM'],
];

function titleFor(data) {
  for (const [re, label] of TITLE_MAP) if (re.test(data)) return label;
  return '⏳ MEMPROSES';
}

function buildFrame(title, frame) {
  return `━━━━━━━━━━━━━━━━━━
${title}
━━━━━━━━━━━━━━━━━━

${frame.label}
${frame.bar}

━━━━━━━━━━━━━━━━━━`;
}

async function editFrame(ctx, text) {
  const msg = ctx.callbackQuery && ctx.callbackQuery.message;
  if (!msg) return false;
  const opts = { parse_mode: 'Markdown' };
  try {
    if (msg.photo || msg.video || msg.document) {
      await ctx.editMessageCaption(text, opts);
    } else {
      await ctx.editMessageText(text, opts);
    }
    return true;
  } catch (err) {
    const d = err && err.description || '';
    if (/message is not modified/i.test(d)) return true;
    return false;
  }
}

async function playAnimation(ctx, data) {
  const title = titleFor(data);
  const ok = await editFrame(ctx, buildFrame(title, FRAMES[0]));
  if (!ok) return false;
  await new Promise(resolve => setTimeout(resolve, FRAME_DELAY_MS));
  await editFrame(ctx, buildFrame(title, FRAMES[1]));
  await new Promise(resolve => setTimeout(resolve, FRAME_DELAY_MS));
  await editFrame(ctx, buildFrame(title, FRAMES[2]));
  await new Promise(resolve => setTimeout(resolve, FRAME_DELAY_MS));
  await editFrame(ctx, buildFrame(title, FINAL_FRAME));
  await new Promise(resolve => setTimeout(resolve, SHOW_FINAL_FRAME_MS));
  return true;
}

function globalMiddleware() {
  return async (ctx, next) => {
    if (!ctx.callbackQuery) return next();
    const data = ctx.callbackQuery.data || '';
    if (!shouldAnimate(data)) return next();
    if (String(process.env.ANIM_DISABLED || '').toLowerCase() === '1') return next();
    try {
      await playAnimation(ctx, data);
      ctx.state.animPlayed = true;
    } catch (error) {
      console.warn('[anim] play error (non-fatal):', error && error.message);
    }
    return next();
  };
}

module.exports = {
  globalMiddleware,
  playAnimation,
  shouldAnimate,
  shouldSkipAnimation,
  isAdminPanelCallback,
  titleFor,
  buildFrame,
  FRAMES,
  FINAL_FRAME,
  PROCESS_CALLBACKS,
};
