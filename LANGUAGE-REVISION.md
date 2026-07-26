# English UI and User Language Switching

## What changed

- English is now the default language for the bot interface.
- Existing users are migrated to English once on the first startup after this revision.
- New users inherit the administrator's global default language; English is the safe fallback.
- Users can switch between English and Indonesian from **Settings → Language**.
- A language change is saved to the user profile, applied to the active Telegram context immediately, and the Settings menu is re-rendered in the selected language without restarting the bot.
- User-facing captions, inline-keyboard labels, callback alerts, payment screens, order screens, reward screens, maintenance notices, and VPS/RDP provisioning notifications follow the saved user language.
- Callback data, URLs, invoice values, wallet addresses, credentials, and other machine-readable values are never translated.

## Deployment

No new environment variable or npm dependency is required. Deploy the revised source normally and restart the application. The one-time English migration runs automatically after the database connection and translation seed complete.

## Verification

Run:

```bash
npm run test:i18n
npm run test:crypto
```

The i18n tests verify immediate language switching, persistence, English/Indonesian menu rendering, callback-data preservation, defaults, middleware wiring, and locale bundles.
