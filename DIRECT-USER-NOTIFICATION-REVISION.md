# Direct User Notification Revision

Baseline: `vpsnew33-main.zip`

## Scope

Only notification delivery that previously depended on Telegram channels was changed.

Notifications now delivered through private bot chat:

- payment receipt: sent only to the user who owns the order;
- order-completed receipt: sent only to the user who owns the order;
- promo start/end announcement: sent to all non-blacklisted users who have started the bot;
- stock VPS/RDP announcement: sent to all non-blacklisted users who have started the bot;
- explicit catalog send from Admin Panel: sent to all non-blacklisted users who have started the bot.

Automatic catalog refresh hooks remain non-broadcasting to prevent a DM every five minutes.

## Unchanged

The following runtime areas are byte-identical to the uploaded baseline:

- `src/provision/` — VPS/RDP provisioning, Windows/Linux installers, password proof, ISO resolver;
- `src/providers/`;
- `src/payments/`;
- `src/queues/`;
- `src/models/Order.js`;
- `src/services/paymentProcessor.js`;
- `src/handlers/orderHandler.js`;
- `src/handlers/userHandler.js`.

The required-channel join gate (`requiredChannels`) remains active and unchanged. Only notification destinations were changed.

## OS menu explanation

The source default contains twelve Windows labels. Six standard/server entries have built-in archive mappings. Tiny/Superlite/AIO entries are hidden until their exact direct ISO URL and WIM image name are configured. If only three versions are currently visible, the existing MongoDB `rdpWindowsVersions` setting most likely contains only three selectable labels; schema defaults do not overwrite an existing settings document.
