// Normalize and classify provider API failures.
//
// Permanent access failures (HTTP 401/403, invalid/expired token, suspended or
// closed account) mean the bot can no longer verify or manage resources under
// that ProviderApi. Temporary failures (timeout, DNS, 429, provider 5xx) must
// never be treated as suspension because doing so would hide healthy VPSes.

const PERMANENT_PATTERNS = [
  'unauthorized',
  'invalid token',
  'invalid api key',
  'invalid access token',
  'invalid credential',
  'authentication failed',
  'account closed',
  'account has been closed',
  'account suspended',
  'account is suspended',
  'account locked',
  'account is locked',
  'suspended',
  'forbidden',
  'access denied',
  'token expired',
  'token has expired',
  'status code 401',
  'status code 403',
  'http 401',
  'http 403',
];

const TRANSIENT_PATTERNS = [
  'timeout',
  'timed out',
  'econnreset',
  'econnrefused',
  'enotfound',
  'eai_again',
  'socket hang up',
  'network error',
  'temporary failure',
  'rate limit',
  'too many requests',
  'status code 429',
  'http 429',
];

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (value && typeof value === 'object') {
      try { return JSON.stringify(value); } catch (_) { /* ignore */ }
    }
  }
  return '';
}

function normalizeProviderError(errorOrMessage) {
  const err = errorOrMessage || '';
  const response = err && typeof err === 'object' ? err.response : null;
  const data = response && response.data;
  const status = Number(
    (response && response.status)
    || (err && err.statusCode)
    || (err && err.httpStatus)
    || 0
  ) || null;
  const code = firstString(
    err && err.code,
    data && data.id,
    data && data.code,
    data && data.error && data.error.code
  );
  const providerMessage = firstString(
    data && data.message,
    data && data.detail,
    data && data.error_description,
    data && data.error && data.error.message,
    typeof data === 'string' ? data : ''
  );
  const baseMessage = firstString(err && err.message, typeof err === 'string' ? err : 'Provider API error');
  const parts = [baseMessage];
  if (status) parts.push(`HTTP ${status}`);
  if (code && !baseMessage.toLowerCase().includes(code.toLowerCase())) parts.push(code);
  if (providerMessage && !baseMessage.toLowerCase().includes(providerMessage.toLowerCase())) parts.push(providerMessage);
  const message = parts.filter(Boolean).join(' | ').slice(0, 1000);

  return { status, code, providerMessage, message };
}

function classifyProviderFailure(errorOrMessage) {
  const normalized = normalizeProviderError(errorOrMessage);
  const msg = normalized.message.toLowerCase();
  const status = normalized.status;

  if (status === 401) return { kind: 'unauthorized', permanent: true, ...normalized };
  if (status === 403) return { kind: 'suspended', permanent: true, ...normalized };
  if (status === 404) return { kind: 'not_found', permanent: false, ...normalized };
  if (status === 429) return { kind: 'rate_limited', permanent: false, ...normalized };
  if (status && status >= 500) return { kind: 'transient', permanent: false, ...normalized };

  if (PERMANENT_PATTERNS.some((p) => msg.includes(p))) {
    const kind = msg.includes('suspend') || msg.includes('locked') || msg.includes('forbidden')
      ? 'suspended'
      : 'unauthorized';
    return { kind, permanent: true, ...normalized };
  }
  if (TRANSIENT_PATTERNS.some((p) => msg.includes(p))) {
    return { kind: msg.includes('rate') || msg.includes('429') ? 'rate_limited' : 'transient', permanent: false, ...normalized };
  }
  return { kind: 'unknown', permanent: false, ...normalized };
}

function isPermanentProviderFailure(errorOrMessage) {
  return classifyProviderFailure(errorOrMessage).permanent;
}

module.exports = {
  normalizeProviderError,
  classifyProviderFailure,
  isPermanentProviderFailure,
};
