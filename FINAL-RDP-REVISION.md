# Final RDP Revision — vpsnew28 baseline

## Baseline and scope

This revision was produced directly from `vpsnew28-main.zip`. No application source was copied from the user's deployment repository. Changes are limited to the RDP provisioning path, exact provider capacity checks, Windows finalization/proof, RDP progress/ETA, and regression tests.

## Root cause fixed

The failed production run showed that `reinstall.sh` exited with status 0 and the VPS rebooted, but the bot never received reliable proof that the Windows account/password and RDP service were ready.

The previous Windows finalizer had two structural risks:

1. It was inserted before all generated Windows network configuration scripts completed.
2. It relied on an oversized encoded PowerShell command passed through `cmd.exe`.

The finalizer is now deployed as separate `.ps1` and `.bat` files, registered as a SYSTEM scheduled task, and inserted after network scripts. It survives an additional reboot, retries the signed callback, finds the localized built-in Administrator account by SID `*-500`, applies the exact generated password, enables RDP, starts TermService, verifies the local listener, and proves the exact password with `LogonUser` before reporting success.

## Credential delivery gate

Credentials are sent only after all of these checks succeed:

1. Signed Windows callback for the correct order/token.
2. Local exact-password proof completed by Windows.
3. Local RDP service and listener proof.
4. External RDP X.224 handshake from the bot service.
5. Three consecutive stable readiness checks.
6. Every mandatory stage gate is marked PASS.

An open TCP port alone is never considered sufficient.

## Exact VPS image, region, and specification

For Windows RDP orders, the base VPS must use exact Ubuntu 22.04 before reinstallation. The selected DigitalOcean region is normalized to its provider slug and is strict for RDP orders. The provider cannot silently move the order to another region.

Before an invoice is created, the bot verifies that at least one eligible API token can provide:

- the exact selected region;
- the exact selected size slug;
- the exact Ubuntu 22.04 base image.

After creation, live vCPU, RAM, disk, and size slug are checked. A mismatched droplet is destroyed and is not delivered.

## Windows OS source policy

Default original/server entries have dedicated mappings and resolver/preflight logic:

- Windows Server 2012 R2 Standard
- Windows Server 2019 Standard
- Windows Server 2022 Standard
- Windows Server 2025 Standard
- Windows 10 Pro 22H2
- Windows 11 Pro 24H2

The preflight rejects landing pages, HTML responses, truncated payloads, non-ISO signatures, missing image mappings, and insufficient disk space. It reads only a bounded signature probe rather than downloading the full ISO twice.

Modified/community variants are fail-closed:

- Tiny10
- Tiny11
- Windows 10/11 Superlite
- Windows 10/11 All In One

They are hidden from the user menu until the operator supplies both an exact direct ISO URL and the exact `/IMAGE/NAME` in that ISO. The bot never silently substitutes ordinary Windows for a modified label.

## Time and progress behavior

The normal operational target is 25 minutes. Progress and ETA follow the current attempt and current stage. If a provider attempt fails, the UI resets to provider selection instead of remaining incorrectly at 60%.

The 45-minute reinstall timeout is a safety ceiling, not a mandatory wait. A successful installation completes immediately when all proof gates pass. The longer ceiling prevents interruption while the installer is actively writing a multi-gigabyte image.

## Render Web Service

This remains a native Render Web Service deployment, not Docker and not a background worker.

Recommended settings:

- Runtime: Node
- Root Directory: empty
- Build Command: `npm install`
- Start Command: `npm start`
- Health Check Path: `/health`

Required environment variables are documented in `.env.example`. Do not commit a real `.env` file.

## Production limitation

Static tests, integration-style mocks, clean dependency installation, parser checks, and readiness/proof contracts passed. A paid live DigitalOcean provisioning run followed by an actual MSTSC/FreeRDP GUI login was not performed in this environment because provider credentials and billing access were not supplied. The runtime is therefore fail-closed: it does not send credentials unless Windows itself proves the exact password and the bot independently observes a stable RDP handshake.
