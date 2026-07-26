'use strict';

const cfg = require('./rdpConfig');

const ERROR_MESSAGES = {
  'length<12': 'minimal 12 karakter',
  'no-uppercase': 'harus ada huruf besar A-Z',
  'no-lowercase': 'harus ada huruf kecil a-z',
  'no-digit': 'harus ada angka 0-9',
  'no-symbol': 'harus ada simbol seperti ! @ # % ^ & * - _ = + ?',
  'contains-username': 'jangan mengandung kata Administrator',
  'contains-shell-hostile-char': 'jangan memakai spasi, tanda kutip, backtick, backslash, atau tanda $',
};

function validateRdpUserPassword(password = '') {
  return cfg.validateWindowsPassword(String(password || ''), 'administrator');
}

function explainPasswordErrors(errors = []) {
  return errors.map((code) => ERROR_MESSAGES[code] || code);
}

function passwordRulesText() {
  return [
    'Minimal 12 karakter',
    'Ada huruf besar, huruf kecil, angka, dan simbol',
    'Tidak mengandung kata Administrator',
    'Tanpa spasi, tanda kutip, backtick, backslash, atau tanda $',
  ].join('\n');
}

module.exports = { validateRdpUserPassword, explainPasswordErrors, passwordRulesText };
