# Broadcast Instant Send Revision Result

## Fixed

- Removed the blocking `Translation Needs Review` send state.
- `Send Broadcast` is always available in preview.
- Missing or failed external translation APIs now use a built-in best-effort English fallback.
- Admin may still retry translation or edit English, but neither action is required.
- Sensitive URLs, wallet addresses, invoice IDs, IPs, code, account numbers, and prices remain protected.
- Broadcast delivery remains detached in the non-blocking background queue.
- Auto Pin and Replace Previous Bot Pin remain supported.

## Verification

- `broadcast-auto-translate.test.js`: passed.
- `broadcast-auto-pin.test.js`: passed.
- `broadcast-nonblocking-queue.test.js`: passed.
- User language switch/runtime tests: passed.
- USDT TRC20 and dual IDR/USD price tests: passed.
- Syntax check for all JavaScript files in `src`, `scripts`, and `tests`: passed.
