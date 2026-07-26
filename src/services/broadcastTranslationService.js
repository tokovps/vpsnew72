const axios = require('axios');
const output = require('./outputLocalizationService');

const DEFAULT_TIMEOUT_MS = 15_000;

function configuredProvider() {
  const requested = String(process.env.BROADCAST_TRANSLATION_PROVIDER || 'auto').trim().toLowerCase();
  if (requested && requested !== 'auto') return requested;
  if (process.env.GOOGLE_TRANSLATE_API_KEY || process.env.TRANSLATION_API_KEY) return 'google';
  if (process.env.DEEPL_API_KEY) return 'deepl';
  if (process.env.LIBRETRANSLATE_URL) return 'libretranslate';
  return 'local';
}

function timeoutMs() {
  const value = Number(process.env.BROADCAST_TRANSLATION_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
  return Number.isFinite(value) && value >= 1_000 && value <= 60_000 ? value : DEFAULT_TIMEOUT_MS;
}

function decodeHtmlEntities(value) {
  return String(value == null ? '' : value)
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function safeErrorMessage(err) {
  let message = String(err && err.message || 'Translation failed');
  const secrets = [
    process.env.GOOGLE_TRANSLATE_API_KEY,
    process.env.TRANSLATION_API_KEY,
    process.env.DEEPL_API_KEY,
    process.env.LIBRETRANSLATE_API_KEY,
  ].filter(Boolean).map(String);
  for (const secret of secrets) message = message.split(secret).join('[redacted]');
  return message
    .replace(/([?&](?:key|api_key)=)[^&\s]+/gi, '$1[redacted]')
    .slice(0, 500);
}

function protectSensitiveSegments(input) {
  const kept = [];
  const keep = (segment) => {
    const token = `__BCAST_KEEP_${kept.length}__`;
    kept.push(String(segment));
    return token;
  };

  let text = String(input == null ? '' : input);
  const patterns = [
    /```[\s\S]*?```/g,
    /`[^`\n]*`/g,
    /https?:\/\/[^\s<>()]+/gi,
    /(?:^|\s)(?:t\.me\/|@)[A-Za-z0-9_+\-/]+/g,
    /\{[A-Za-z0-9_.-]+\}/g,
    /<\/?[A-Za-z][^>]*>/g,
    /\bT[1-9A-HJ-NP-Za-km-z]{33}\b/g,
    /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
    /\b[A-Fa-f0-9]{32,}\b/g,
    /\b(?:INV|ORD|TRX|TX|PAY)[-_A-Za-z0-9]{5,}\b/gi,
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    /\b\d{8,18}\b/g,
    /(?:Rp\s?[\d.,]+|USDT\s?[\d.,]+|\$\s?[\d.,]+)/gi,
  ];
  for (const pattern of patterns) text = text.replace(pattern, keep);
  return { text, kept };
}

function restoreSensitiveSegments(input, kept) {
  return String(input == null ? '' : input).replace(
    /__\s*BCAST\s*_\s*KEEP\s*_\s*(\d+)\s*__/gi,
    (_match, index) => kept[Number(index)] ?? _match,
  );
}

async function googleTranslate(text) {
  const apiKey = process.env.GOOGLE_TRANSLATE_API_KEY || process.env.TRANSLATION_API_KEY;
  if (!apiKey) throw new Error('GOOGLE_TRANSLATE_API_KEY is not configured');
  const response = await axios.post(
    `https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(apiKey)}`,
    { q: text, source: 'id', target: 'en', format: 'text' },
    { timeout: timeoutMs() },
  );
  const translated = response && response.data && response.data.data
    && response.data.data.translations && response.data.data.translations[0]
    && response.data.data.translations[0].translatedText;
  if (!translated) throw new Error('Google Translation returned an empty response');
  return decodeHtmlEntities(translated);
}

async function deeplTranslate(text) {
  const apiKey = process.env.DEEPL_API_KEY;
  if (!apiKey) throw new Error('DEEPL_API_KEY is not configured');
  const endpoint = String(process.env.DEEPL_API_URL || 'https://api-free.deepl.com/v2/translate').trim();
  const body = new URLSearchParams();
  body.set('text', text);
  body.set('source_lang', 'ID');
  body.set('target_lang', 'EN');
  const response = await axios.post(endpoint, body.toString(), {
    timeout: timeoutMs(),
    headers: {
      Authorization: `DeepL-Auth-Key ${apiKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
  });
  const translated = response && response.data && response.data.translations
    && response.data.translations[0] && response.data.translations[0].text;
  if (!translated) throw new Error('DeepL returned an empty response');
  return translated;
}

async function libreTranslate(text) {
  const base = String(process.env.LIBRETRANSLATE_URL || '').trim().replace(/\/$/, '');
  if (!base) throw new Error('LIBRETRANSLATE_URL is not configured');
  const endpoint = /\/translate$/i.test(base) ? base : `${base}/translate`;
  const payload = {
    q: text,
    source: 'id',
    target: 'en',
    format: 'text',
  };
  const apiKey = process.env.LIBRETRANSLATE_API_KEY || process.env.TRANSLATION_API_KEY;
  if (apiKey) payload.api_key = apiKey;
  const response = await axios.post(endpoint, payload, { timeout: timeoutMs() });
  const translated = response && response.data && response.data.translatedText;
  if (!translated) throw new Error('LibreTranslate returned an empty response');
  return translated;
}

const BUILTIN_BROADCAST_RULES = [
  [/\bstock habiskan\b/gi, 'clear the remaining stock'],
  [/\bstok habiskan\b/gi, 'clear the remaining stock'],
  [/\bayo ayo\b/gi, "let's go"],
  [/\bayo\b/gi, "let's go"],
  [/\bburuan\b/gi, 'hurry'],
  [/\bjangan lewatkan\b/gi, "don't miss it"],
  [/\bhari ini\b/gi, 'today'],
  [/\bpromo terbaru\b/gi, 'latest promotion'],
  [/\bpromo\b/gi, 'promotion'],
  [/\bdiskon\b/gi, 'discount'],
  [/\bstok terbatas\b/gi, 'limited stock'],
  [/\bstock terbatas\b/gi, 'limited stock'],
  [/\btersedia sekarang\b/gi, 'available now'],
  [/\bbeli sekarang\b/gi, 'buy now'],
  [/\bpesan sekarang\b/gi, 'order now'],
  [/\bmulai dari\b/gi, 'starting from'],
  [/\bharga murah\b/gi, 'affordable price'],
  [/\bgaransi\b/gi, 'warranty'],
  [/\bteman-teman\b/gi, 'everyone'],
  [/\bguys\b/gi, 'everyone'],
];

function localFallback(text) {
  let translated = String(text == null ? '' : text);
  for (const [pattern, replacement] of BUILTIN_BROADCAST_RULES) {
    translated = translated.replace(pattern, replacement);
  }
  return output.translateText(translated, 'en');
}

async function translateIndonesianToEnglish(input, options = {}) {
  const source = String(input == null ? '' : input);
  if (!source.trim()) {
    return {
      ok: true,
      text: source,
      provider: 'none',
      requiresManualReview: false,
      error: '',
    };
  }

  const provider = String(options.provider || configuredProvider()).trim().toLowerCase();
  const { text: protectedText, kept } = protectSensitiveSegments(source);
  try {
    let translated;
    if (provider === 'google') translated = await googleTranslate(protectedText);
    else if (provider === 'deepl') translated = await deeplTranslate(protectedText);
    else if (provider === 'libre' || provider === 'libretranslate') translated = await libreTranslate(protectedText);
    else if (provider === 'local') {
      return {
        ok: true,
        text: restoreSensitiveSegments(localFallback(protectedText), kept),
        provider: 'built-in-fallback',
        requiresManualReview: false,
        warning: 'No external translation API is configured; built-in best-effort translation was used.',
        error: '',
      };
    } else {
      throw new Error(`Unsupported translation provider: ${provider}`);
    }

    return {
      ok: true,
      text: restoreSensitiveSegments(translated, kept),
      provider,
      requiresManualReview: false,
      error: '',
    };
  } catch (err) {
    return {
      ok: true,
      text: restoreSensitiveSegments(localFallback(protectedText), kept),
      provider: `${provider || 'unknown'}-fallback`,
      requiresManualReview: false,
      warning: `External translation failed; built-in best-effort translation was used: ${safeErrorMessage(err)}`,
      error: '',
    };
  }
}

module.exports = {
  configuredProvider,
  protectSensitiveSegments,
  restoreSensitiveSegments,
  translateIndonesianToEnglish,
};
