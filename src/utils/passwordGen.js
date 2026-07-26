// Cryptographically-strong Administrator password generator for auto-created RDP.
// Rules chosen to satisfy Windows Default Password Policy AND to remain
// copy-friendly on Telegram (avoids visually ambiguous chars & shell-hostile
// characters like backticks / quotes / spaces).
const crypto = require('crypto');

const SAFE_UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';  // no I,O
const SAFE_LOWER = 'abcdefghijkmnpqrstuvwxyz';  // no l,o
const SAFE_DIGIT = '23456789';                  // no 0,1
const FULL_UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const FULL_LOWER = 'abcdefghijklmnopqrstuvwxyz';
const FULL_DIGIT = '0123456789';
const SYMBOL = '!@#_-+=?';                      // copy-friendly; avoids cmd/shell metacharacters

function pickOne(pool) {
  const idx = crypto.randomInt(0, pool.length);
  return pool[idx];
}

function shuffle(str) {
  const arr = str.split('');
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.join('');
}

/**
 * Generate a strong, copy-friendly Administrator password.
 * @param {number} length - total length from Admin Panel Credential Manager
 * @param {boolean} excludeAmbiguous - honor Admin Panel ambiguous-character toggle
 * @returns {string}
 */
function generateAdminPassword(length = 12, excludeAmbiguous = true) {
  // Windows RDP credentials remain fail-safe even if the global admin setting
  // is configured below 12 characters. Values 12/16/24 are honored exactly.
  length = Math.max(12, Math.min(64, parseInt(length, 10) || 12));
  const upper = excludeAmbiguous ? SAFE_UPPER : FULL_UPPER;
  const lower = excludeAmbiguous ? SAFE_LOWER : FULL_LOWER;
  const digit = excludeAmbiguous ? SAFE_DIGIT : FULL_DIGIT;
  const required = [
    pickOne(upper), pickOne(upper),
    pickOne(lower), pickOne(lower),
    pickOne(digit), pickOne(digit),
    pickOne(SYMBOL),
  ];
  const pool = upper + lower + digit + SYMBOL;
  const remaining = length - required.length;
  let rest = '';
  for (let i = 0; i < remaining; i++) rest += pickOne(pool);
  return shuffle(required.join('') + rest);
}

module.exports = { generateAdminPassword };
