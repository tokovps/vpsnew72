# Non-Blocking Broadcast Queue

## Problem fixed

Previously, the admin callback `a:broadcast:send` awaited the complete delivery
loop. A large broadcast could keep the Telegram `callback_query` handler alive
for more than Telegraf's default 90-second handler timeout. While that update
batch remained open, new user interactions could be delayed.

Typical log before this revision:

```text
Bot error for callback_query TimeoutError: Promise timed out after 90000 milliseconds
```

## New behavior

1. The admin confirms a broadcast.
2. The callback is acknowledged immediately.
3. The approved Indonesian/English text and media are copied into an in-memory
   background job. Manual broadcasts always auto-pin and preserve older pins.
4. The admin panel immediately displays the queued job ID.
5. The callback handler returns; it does not wait for recipients.
6. One background worker delivers broadcast jobs sequentially.
7. The admin receives the final delivery and pin report after completion.

User menu callbacks, payment checks, order updates, and provisioning messages can
continue while the background job is running.

## Rate-limit headroom

Broadcast delivery intentionally uses conservative pacing so it does not consume
all Telegram Bot API capacity:

```env
BROADCAST_API_GAP_MS=75
BROADCAST_RECIPIENT_GAP_MS=125
```

- `BROADCAST_API_GAP_MS` is the pause between broadcast send/pin/unpin actions.
- `BROADCAST_RECIPIENT_GAP_MS` is the pause before the next recipient.

Increasing these values makes large broadcasts slower but leaves more capacity
for interactive traffic. Do not set both to zero in production.

## Queue guarantees

- Manual broadcast handlers never await the full recipient loop.
- Only one broadcast job runs at a time.
- A second broadcast is queued instead of competing for Telegram rate limits.
- One user's send or pin failure does not stop the remaining recipients.
- Admin completion or failure reports are sent asynchronously.
- No new npm dependency is required.

## Runtime limitation

The queue is process-local. A Render restart stops an active job. Completed
recipient counts remain recorded only when the delivery reaches its normal
completion and the `Broadcast` record is saved. Avoid redeploying while a large
broadcast is running.
