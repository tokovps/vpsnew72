// Handle admin media uploads → banners, QRIS images, or localized broadcasts.
// Uses respondSaved so ordinary admin edits stay on the context menu.
const { respondSaved } = require('../utils/safeEdit');
const { getSession, clearSession } = require('./sessionStore');
const { updateSetting } = require('../services/settingService');

function extractMedia(ctx) {
  if (ctx.message && Array.isArray(ctx.message.photo) && ctx.message.photo.length) {
    return {
      type: 'photo',
      fileId: ctx.message.photo[ctx.message.photo.length - 1].file_id,
    };
  }
  if (ctx.message && ctx.message.video && ctx.message.video.file_id) {
    return { type: 'video', fileId: ctx.message.video.file_id };
  }
  return null;
}

async function handleAdminPhoto(ctx) {
  const s = getSession(ctx.from.id);
  if (!s) return false;
  const returnTo = s.returnTo || 'a:home';
  const media = extractMedia(ctx);
  if (!media) return false;

  if (s.action === 'admin_edit_banner' && media.type === 'photo') {
    await updateSetting({ [s.field]: media.fileId });
    clearSession(ctx.from.id);
    await respondSaved(ctx, `✅ Banner *${s.label}* berhasil diubah.`, returnTo);
    return true;
  }

  if (s.action === 'admin_broadcast_input') {
    await require('./adminHandler').prepareBroadcastDraft(ctx, {
      message: ctx.message.caption || '',
      media,
    });
    return true;
  }

  return false;
}

module.exports = { extractMedia, handleAdminPhoto };
