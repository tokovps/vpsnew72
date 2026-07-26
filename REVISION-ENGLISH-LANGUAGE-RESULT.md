# Revision Result — English UI and Working Language Selector

## Completed

1. English is the application default (`User.language` and global settings).
2. Existing Indonesian/default users are migrated to English once after deployment.
3. New users inherit the global default language, with English as fallback.
4. The user language selector now:
   - validates the selected language;
   - persists it to MongoDB;
   - updates the active Telegraf context immediately;
   - clears the direct-message language cache; and
   - re-renders the Settings menu in the newly selected language.
5. English and Indonesian remain selectable from the user Settings menu.
6. Legacy Indonesian source captions are translated at the Telegram output boundary for English users, including:
   - message/caption text;
   - photo/media captions;
   - inline and reply keyboard labels;
   - callback alerts/toasts;
   - session and panel edits;
   - automatic notifications; and
   - VPS/RDP provisioning progress, success, failure, and credential delivery.
7. Callback data and URLs are preserved.
8. Markdown inline code and fenced code blocks are protected from translation so invoices, wallet addresses, IP addresses, passwords, commands, and private keys are not modified.
9. No npm dependency was added.

## Validation completed

- JavaScript syntax check for every file under `src`, `scripts`, and `tests`.
- `npm run test:i18n`.
- `npm run test:crypto`.
- Selective-loading regression test.

The dependency-based full RDP suite requires `npm ci`; dependency installation could not complete in the build session because the npm registry connection stalled. The touched RDP/VPS files passed JavaScript syntax checks and dedicated localization wiring checks.
