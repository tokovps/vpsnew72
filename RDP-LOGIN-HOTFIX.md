# RDP Public Login Hotfix

This revision fixes a false-positive READY state where the bot could send RDP
credentials after seeing only an initial X.224 packet, even when the packet
contained an RDP negotiation failure or the listener disappeared during final
Windows setup.

## New READY contract

Credentials are sent only after all of the following pass:

1. Windows reports the built-in Administrator account enabled.
2. The generated password passes a local `LogonUser` verification.
3. The installed Windows family, build, and RDP-capable edition match the menu choice.
4. `TermService`, RDP policy, listener, firewall, and network/default gateway pass locally.
5. The callback originates from the provisioned VPS public IP.
6. The public endpoint passes strict X.224/RDP negotiation and TLS/NLA checks repeatedly.
7. The endpoint remains healthy for the initial soak window and a delayed second recheck.

The Windows finalizer registers an ONSTART task and a repeating two-minute
self-repair guard. The guard re-applies RDP policy, service startup, port, and
firewall rules after setup, reboot, or a policy/update change.

Windows Server 2012 R2 uses PowerShell 4-compatible registry access; no
PowerShell 5-only `Get-ItemPropertyValue` command is emitted.

## Render commands

```bash
npm install
npm start
```

The defaults are intentionally strict and can be adjusted with the documented
`RDP_VALIDATE_*`, `RDP_READY_*`, `RDP_POST_READY_*`, and `RDP_RECHECK_*`
environment variables only when necessary.
