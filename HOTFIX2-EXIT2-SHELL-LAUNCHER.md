# Hotfix 2 — reinstall launcher exit=2

## Incident reproduced

The paid RDP order failed before `reinstall.sh` could execute. The previous command builder joined shell fragments with ` ; ` while one fragment intentionally ended in `&` for a background reboot. The final command therefore contained the invalid sequence:

```sh
... >/tmp/rdp-reboot.log 2>&1 & ; echo ...
```

Both Bash and POSIX sh reject the whole command during parsing with exit code 2. The launcher also placed Bash-only `set -o pipefail` in the outer SSH command even though the remote login shell is not guaranteed to be Bash.

## Fix

- The reinstall operation is now built as a real multi-line Bash launcher.
- The launcher is base64 transported and explicitly executed using `/bin/bash`.
- The outer SSH wrapper is POSIX-shell compatible.
- Password, image name, ISO URL, username, language and installer URL are transported as base64 values, then decoded inside Bash.
- The upstream pipeline exit code is read from `PIPESTATUS[1]`.
- The background reboot command is on its own line and can no longer form `& ;`.
- Invalid username, port, language, URL, empty image and empty password are rejected before SSH dispatch.
- A regression test executes the launcher with the same special-character password shape seen in production and verifies every received upstream argument exactly.

## Scope

Runtime changes:

- `src/provision/rdp/rdpConfig.js`
- `src/provision/rdp/rdpOrchestrator.js` (specific diagnostic for future shell exit=2)

Test changes only:

- launcher regression test and existing command-assembly assertions.

No payment, catalog, Telegram menu, database schema, provider credentials or Windows finalizer behavior was changed.
