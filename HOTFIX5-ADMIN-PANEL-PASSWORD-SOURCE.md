# Hotfix 5 — Admin Panel is the password source of truth

This revision removes the duplicate `RDP_PASSWORD_LENGTH` environment override.
Automatic RDP passwords now read the existing global Credential Manager settings:

- `passwordLength`
- `passwordExcludeAmbiguous`

For Windows RDP, the configured length is honored at 12 characters or above.
Admin values 8 or 10 are raised to 12 only for RDP safety; VPS password behavior is unchanged.
The generated password remains shell-safe and is persisted once, then reused by
provisioning, Windows-local credential proof, database delivery, and the final user card.
