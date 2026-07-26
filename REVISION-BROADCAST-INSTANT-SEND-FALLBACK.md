# Broadcast Instant-Send Fallback Revision

## Behavior

- The **Send Broadcast** button is always available.
- Missing or failed external translation APIs never block broadcast delivery.
- The bot prepares a built-in best-effort English version automatically.
- Administrators may still use **Translate Again** or **Edit English**, but neither is required before sending.
- Broadcast delivery remains queued in the non-blocking background worker, so user menus and callback buttons remain responsive.
- Auto Pin and Replace Previous Bot Pin behavior is unchanged.

## Translation safety

URLs, Telegram usernames, TRON addresses, invoices, IP addresses, code blocks, placeholders, emails, account numbers, and IDR/USD/USDT prices remain protected during translation.
