# Broadcast Auto Translation Revision Result

## Implemented

- Indonesian source broadcast with one English translation per announcement.
- Per-user language routing using `User.language` (`id` or `en`).
- Admin preview for Indonesian and English versions.
- Auto Translate ON/OFF control.
- Retry translation and manual English editing.
- Safe send block when external translation is unavailable or fails.
- Text, photo-caption, and video-caption broadcasts.
- Persistent broadcast delivery (`deleteAfterSeconds: 0`).
- MongoDB storage of both language versions, provider status, error status, media metadata, and per-language delivery counts.
- Telegram Markdown parse-error fallback to plain text.
- Sensitive content masking for URLs, Telegram usernames, TRON addresses, invoice/transaction IDs, IPs, code, placeholders, account numbers, emails, and prices.
- Google Cloud Translation v2, DeepL, and LibreTranslate provider support without a new npm dependency.

## Validation

Passed:

```text
node tests/broadcast-auto-translate.test.js
node tests/persistent-broadcast-promo-stock.test.js
node tests/selective-loading-policy.test.js
find src tests scripts -name '*.js' | node -c
package.json JSON validation
render.yaml YAML validation
```

A complete `npm ci` could not finish in the build environment because the npm registry request timed out. No dependency was added; the feature uses the project's existing `axios` dependency.
