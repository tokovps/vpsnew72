'use strict';

const { rupiah } = require('../utils/format');
const { parseSpecText } = require('../utils/specMapping');

function cleanText(value, fallback = '-') {
  const out = String(value || '').replace(/[\r\n\t]+/g, ' ').replace(/[`*_\[\]()~>#+=|{}.!]/g, '').trim();
  return out ? out.slice(0, 100) : fallback;
}

function publicUsername(value) {
  const username = String(value || '').trim().replace(/^@+/, '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 32);
  return username ? `@${username}` : 'User Telegram';
}

function maskInvoice(value) {
  const raw = String(value || '').trim();
  if (raw.length <= 6) return '***';
  return `${raw.slice(0, 4)}***${raw.slice(-3)}`;
}

function numericSpec(order) {
  const parsed = parseSpecText(order.description || '');
  return {
    cpu: Number(order.cpu) || Number(parsed.cpu) || 0,
    ramMb: Number(order.ramMb) || Number(parsed.ramMb) || 0,
    diskGb: Number(order.diskGb) || Number(parsed.diskGb) || 0,
    bwTb: Number(order.bwTb) || Number(parsed.bwTb) || 0,
  };
}

function formatRam(mb) {
  if (!mb) return '-';
  return mb % 1024 === 0 ? `${mb / 1024} GB RAM` : `${mb} MB RAM`;
}

function buildPublicReceipt(order, kind) {
  const spec = numericSpec(order || {});
  const date = new Date(order.updatedAt || order.createdAt || Date.now())
    .toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false });
  const success = kind === 'success';
  const osLabel = order.category === 'vps'
    ? cleanText(order.osFamily)
    : cleanText(order.osType === 'windows' ? 'Windows' : order.osType === 'linux' ? 'Linux' : order.osFamily);

  // Public receipts expose only the purchaser's Telegram username so other
  // recipients understand the transaction belongs to another user. Full name,
  // Telegram ID, public IP, credentials and other private data remain hidden.
  return `${success ? '🎉 *PESANAN SELESAI*' : '🧾 *PEMBAYARAN DITERIMA*'}

👤 Pemesan : \`${publicUsername(order.username)}\`
🧾 Invoice : \`${maskInvoice(order.invoice)}\`
📦 Produk : ${cleanText(order.productName)}
📛 Paket : ${cleanText(String(order.category || '').toUpperCase())} ${cleanText(String(order.tier || '').toUpperCase())}

🖥 RAM : ${formatRam(spec.ramMb)}
⚙ CPU : ${spec.cpu ? `${spec.cpu} vCPU` : '-'}
💾 SSD : ${spec.diskGb ? `${spec.diskGb} GB SSD` : '-'}
🌐 Bandwidth : ${spec.bwTb ? `${spec.bwTb} TB` : '-'}

📍 Region : ${cleanText(order.region)}
💿 OS : ${osLabel}
📀 Versi OS : ${cleanText(order.osVersion)}

💰 Harga : ${rupiah(Number(order.total) || 0)}
🕒 Tanggal : ${date}
📌 Status : ${success ? '✅ Selesai / Success' : '✅ Pembayaran Diterima'}`;
}

module.exports = { cleanText, publicUsername, maskInvoice, numericSpec, buildPublicReceipt };
