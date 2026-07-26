'use strict';

// Purchase-terms approval is intentionally scoped to one active checkout flow.
// It survives navigation between tier/spec/region/OS screens, but disappears
// when the session is cleared (home, cancel, completed invoice, restart) or the
// approval marker expires.
const PURCHASE_TERMS_TTL_MS = 30 * 60 * 1000;
const ACCEPTED_SESSION_ACTIONS = new Set(['purchase_terms_accepted', 'buy_flow']);

function normalizePurchaseCategory(category) {
  return String(category || '').toLowerCase() === 'rdp' ? 'rdp' : 'vps';
}

function hasAcceptedPurchaseTerms(session, category, now = Date.now()) {
  if (!session || !ACCEPTED_SESSION_ACTIONS.has(String(session.action || ''))) return false;

  const normalized = normalizePurchaseCategory(category);
  if (String(session.category || '').toLowerCase() !== normalized) return false;

  const acceptedAt = Number(session.termsAcceptedAt);
  const currentTime = Number(now);
  if (!Number.isFinite(acceptedAt) || !Number.isFinite(currentTime)) return false;

  const ageMs = currentTime - acceptedAt;
  return ageMs >= 0 && ageMs <= PURCHASE_TERMS_TTL_MS;
}

function acceptedPurchaseTermsSession(category, termsAcceptedAt = Date.now()) {
  return {
    action: 'purchase_terms_accepted',
    category: normalizePurchaseCategory(category),
    termsAcceptedAt: Number(termsAcceptedAt),
  };
}

module.exports = {
  PURCHASE_TERMS_TTL_MS,
  normalizePurchaseCategory,
  hasAcceptedPurchaseTerms,
  acceptedPurchaseTermsSession,
};
