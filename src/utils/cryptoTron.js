'use strict';

const crypto = require('crypto');

const TOKEN_DECIMALS = 6n;
const TOKEN_ATOMIC = 10n ** TOKEN_DECIMALS;

function decodeBase58(value) {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = 0n;
  for (const ch of String(value || '')) {
    const digit = alphabet.indexOf(ch);
    if (digit < 0) return null;
    n = n * 58n + BigInt(digit);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  let body = hex ? Buffer.from(hex, 'hex') : Buffer.alloc(0);
  let leading = 0;
  for (const ch of String(value || '')) {
    if (ch !== '1') break;
    leading += 1;
  }
  if (leading) body = Buffer.concat([Buffer.alloc(leading), body]);
  return body;
}

function validTronAddress(value) {
  const address = String(value || '').trim();
  if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) return false;
  const decoded = decodeBase58(address);
  if (!decoded || decoded.length !== 25 || decoded[0] !== 0x41) return false;
  const payload = decoded.subarray(0, 21);
  const checksum = decoded.subarray(21);
  const first = crypto.createHash('sha256').update(payload).digest();
  const expected = crypto.createHash('sha256').update(first).digest().subarray(0, 4);
  return crypto.timingSafeEqual(checksum, expected);
}

function atomicToText(value) {
  const n = BigInt(String(value));
  const whole = n / TOKEN_ATOMIC;
  const fraction = (n % TOKEN_ATOMIC).toString().padStart(6, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function usdToBaseAtomic(amountUsd) {
  const n = Number(amountUsd);
  if (!Number.isFinite(n) || n <= 0) throw new Error('Nominal USDT tidak valid');
  return BigInt(Math.ceil((n - Number.EPSILON) * 100)) * 10000n;
}

module.exports = { validTronAddress, atomicToText, usdToBaseAtomic };
