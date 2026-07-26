# Deploy to Render — Native Web Service

## Render service settings

```text
Service Type: Web Service
Runtime: Node
Root Directory: (leave empty)
Build Command: npm install
Start Command: npm start
Health Check Path: /health
```

After replacing the repository contents, use:

```text
Manual Deploy -> Clear build cache & deploy
```

## Required environment variables

```env
BOT_TOKEN=telegram_bot_token
ADMIN_ID=telegram_numeric_admin_id
ADMIN_USERNAME=username_without_at
MONGODB_URI=mongodb_connection_string
NODE_ENV=production
NODE_VERSION=20.18.1
```

Optional Telegram webhook:

```env
WEBHOOK_URL=https://your-render-service.onrender.com
```

For long polling, leave `WEBHOOK_URL` empty. Render supplies `PORT` automatically; do not set it manually.

## RDP operational values

```env
RDP_TARGET_MINUTES=25
RDP_SERVER_TARGET_MINUTES=25
RDP_MAX_PROVIDER_ATTEMPTS=2
RDP_PORT=3389
```

Keep the safety values at their defaults unless real production logs justify a change:

```env
RDP_WINDOWS_FINALIZER_MAX_MIN=10
RDP_READY_PROOF_TIMEOUT_MS=720000
RDP_REINSTALL_MAX_TIMEOUT_MS=2700000
RDP_REINSTALL_ACTIVE_GRACE_MS=1800000
RDP_REINSTALL_ABSOLUTE_MAX_TIMEOUT_MS=4500000
```

## Windows ISO overrides

Original/server versions have resolver fallbacks, but an operator-controlled direct HTTPS ISO is preferred when available:

```env
WIN_ISO_SERVER_2012=
WIN_ISO_SERVER_2019=
WIN_ISO_SERVER_2022=
WIN_ISO_SERVER_2025=
WIN_ISO_WIN_10=
WIN_ISO_WIN_11=
```

Modified variants require both fields and remain hidden when either is missing:

```env
WIN_ISO_TINY10=
WIN_IMAGE_TINY10=Windows 10 Pro
WIN_ISO_TINY11=
WIN_IMAGE_TINY11=Windows 11 Pro
WIN_ISO_WIN10_SUPERLITE=
WIN_IMAGE_WIN10_SUPERLITE=
WIN_ISO_WIN10_AIO=
WIN_IMAGE_WIN10_AIO=
WIN_ISO_WIN11_SUPERLITE=
WIN_IMAGE_WIN11_SUPERLITE=
WIN_ISO_WIN11_AIO=
WIN_IMAGE_WIN11_AIO=
```

Every ISO value must be a direct HTTPS `.iso` download. Do not use a landing page, password-protected archive, Google Drive preview page, or a URL requiring cookies/login.

## First staging test

Run one low-cost order first. Verify:

1. Invoice is blocked if exact region/size/image capacity is unavailable.
2. Base VPS is Ubuntu 22.04 with the selected size.
3. Installer reaches reboot without a forced interruption.
4. Windows callback reports localized admin username and exact-password proof.
5. The bot observes three stable RDP handshakes.
6. The delivered credentials log in through Remote Desktop.
