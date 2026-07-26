const { randomUUID } = require('crypto');

function generateInvoice() {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = randomUUID().split('-')[0].toUpperCase();
  return `INV-${ts}-${rand}`;
}

module.exports = { generateInvoice };
