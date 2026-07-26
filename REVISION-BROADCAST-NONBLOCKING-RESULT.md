# Broadcast Non-Blocking Revision Result

## Root cause

The manual admin broadcast callback awaited every user delivery, pin, unpin, and
pacing delay. For broadcasts lasting more than 90 seconds, Telegraf raised:

```text
Bot error for callback_query TimeoutError: Promise timed out after 90000 milliseconds
```

Because the update handler stayed open, later user updates could be delayed.

## Implemented fix

- Added `src/services/broadcastJobService.js`.
- Manual broadcasts are copied into a background job and the admin callback
  returns immediately.
- Automatic new-provider stock announcements use the same queue.
- Jobs run sequentially so two broadcasts cannot compete for Telegram limits.
- Admin receives a job ID immediately and a completion/failure report later.
- Broadcast API actions use conservative pacing with configurable headroom.
- Auto-translate, language routing, media captions, auto-pin, and previous-pin
  replacement remain enabled.
- No new npm dependency was added.

## Optional environment settings

```env
BROADCAST_API_GAP_MS=75
BROADCAST_RECIPIENT_GAP_MS=125
```

The defaults favor responsive user menus over maximum broadcast speed.

## Validation completed

- Syntax check: 171 JavaScript files passed.
- Broadcast Indonesian/English routing passed.
- Broadcast auto-pin and safe previous-pin replacement passed.
- Detached queue/event-loop responsiveness regression test passed.
- Sequential job isolation passed.
- Selective-loading navigation regression passed.
- User language switch/runtime tests passed.
- USDT TRC20 automatic payment tests passed.
- IDR/USD dual-price tests passed.
- `package.json` parsed successfully.

The Render preflight script could not complete in this environment because
runtime dependencies such as `@aws-sdk/client-ec2` are not installed locally.
This revision does not add or change runtime dependencies.

## Runtime note

The background queue is process-local. Do not restart or redeploy the Render
service while a large broadcast is still running, because an active in-memory
job will stop with the process.
