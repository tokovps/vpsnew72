# Broadcast Auto Translation

The Admin Panel broadcast flow now creates one English version for every Indonesian announcement and routes the correct version using each user's saved `language` field.

## Admin workflow

1. Open **Admin Panel → Broadcast**.
2. Send Indonesian text, a photo, or a video. Photos/videos may include a caption.
3. Review the Indonesian and English previews.
4. Use **Translate Again**, **Edit English**, or switch **Auto Translate** off when required.
5. Press **Send Broadcast**.

Broadcast sending is never blocked. If no external translation API is configured or the provider fails, the bot prepares a built-in best-effort English version and keeps the Send Broadcast button available. The administrator may optionally edit the English wording before sending.

## Translation provider

The bot does not add a new npm dependency. It uses the existing `axios` package and supports these providers:

### Google Cloud Translation v2

```env
BROADCAST_TRANSLATION_PROVIDER=google
GOOGLE_TRANSLATE_API_KEY=your_api_key
```

`TRANSLATION_API_KEY` may be used as a generic fallback for the Google key.

### DeepL

```env
BROADCAST_TRANSLATION_PROVIDER=deepl
DEEPL_API_KEY=your_api_key
# Optional; the default is the DeepL Free endpoint
DEEPL_API_URL=https://api-free.deepl.com/v2/translate
```

### LibreTranslate

```env
BROADCAST_TRANSLATION_PROVIDER=libretranslate
LIBRETRANSLATE_URL=https://your-libretranslate-server.example
LIBRETRANSLATE_API_KEY=optional_api_key
```

Optional timeout:

```env
BROADCAST_TRANSLATION_TIMEOUT_MS=15000
```

When `BROADCAST_TRANSLATION_PROVIDER=auto` or is omitted, the bot selects Google, DeepL, or LibreTranslate based on the available environment variables.

## Protected content

Before text is sent to the translation API, the bot masks and later restores:

- URLs and Telegram usernames
- TRON wallet addresses
- invoice/transaction identifiers
- IP addresses and long hexadecimal identifiers
- code blocks and inline code
- template placeholders
- IDR, USD, and USDT prices

The translated text is generated once per broadcast and stored in MongoDB together with the delivery totals for Indonesian and English recipients.
