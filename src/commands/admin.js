const { adminMenu } = require('../keyboards/admin');
const { setPanel } = require('../handlers/adminPanelStore');

async function adminCommand(ctx) {
  const msg = await ctx.reply(
`👑 *ADMIN CONTROL CENTER*

Kelola toko melalui kategori di bawah.
Menu dibuat ringkas agar lebih nyaman digunakan dari HP.`,
    { parse_mode: 'Markdown', ...adminMenu() });
  setPanel(ctx.from.id, msg.chat.id, msg.message_id);
}

module.exports = { adminCommand };
