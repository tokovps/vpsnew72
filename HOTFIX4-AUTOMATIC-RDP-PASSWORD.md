# Hotfix 4 — Automatic RDP Password

- The manual two-entry password wizard was removed.
- After OS and provider preflight succeeds, the bot creates one cryptographically secure RDP password.
- Password configuration is read from Admin Panel → Credential Manager (`passwordLength` and `passwordExcludeAmbiguous`).
- Character set avoids ambiguous characters and Windows/cmd/shell-hostile symbols.
- The password is persisted once on the order and reused unchanged for Ubuntu bootstrap, Windows/Linux setup, local login proof, and final delivery.
- Provisioning fails closed if the persisted password is missing or invalid.
- Credentials are still withheld until password proof and stable RDP handshake succeed.
