const UNLIMITED_REPLACE = -1;

function isUnlimitedReplace(value) {
  return /(?:unlimited|tanpa\s*batas|tak\s*terbatas|tidak\s*terbatas)/i
    .test(String(value == null ? '' : value));
}

function parseReplaceLimit(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Math.floor(value) === UNLIMITED_REPLACE) return UNLIMITED_REPLACE;
    return Math.max(0, Math.min(100, Math.floor(value)));
  }
  const text = String(value == null ? '' : value);
  if (isUnlimitedReplace(text)) return UNLIMITED_REPLACE;
  const match = text.match(/(\d+)\s*[x×]\s*(?:kali\s*)?replace/i)
    || text.match(/replace\D{0,20}(\d+)/i)
    || text.match(/\d+/);
  if (!match) return 0;
  const number = Number.parseInt(match[1] || match[0], 10);
  return Number.isFinite(number) ? Math.max(0, Math.min(100, number)) : 0;
}

function stripFieldPrefix(value) {
  return String(value || '')
    .replace(/^\s*(?:ip|host|username|user|password|pass|port)\s*[:=-]\s*/i, '')
    .trim();
}

function parseReplacementCredentials(text) {
  const lines = String(text || '')
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length !== 4) throw new Error('Kirim tepat 4 baris: IP, Username, Password, Port.');

  const ip = stripFieldPrefix(lines[0]);
  const username = stripFieldPrefix(lines[1]);
  const password = stripFieldPrefix(lines[2]);
  const portText = stripFieldPrefix(lines[3]);
  const port = Number.parseInt(portText, 10);

  if (!ip || /\s/.test(ip) || ip.length > 255) throw new Error('IP/host tidak valid.');
  if (!username || username.length > 100) throw new Error('Username tidak valid.');
  if (!password || password.length > 500) throw new Error('Password tidak valid.');
  if (!/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Port harus berupa angka 1–65535.');
  }
  return { ip, username, password, port };
}

module.exports = {
  UNLIMITED_REPLACE,
  isUnlimitedReplace,
  parseReplaceLimit,
  stripFieldPrefix,
  parseReplacementCredentials,
};
