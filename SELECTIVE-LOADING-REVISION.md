# Selective Loading Revision

## Behaviour

The full-screen three-frame animation is now limited to user actions that can legitimately wait:

- Buy VPS: live active-order and stock/provider check.
- Buy RDP: live active-order and stock/provider check.
- Confirm order: OS/provider preflight and order creation.
- Select automatic payment method: invoice/QR creation.
- Check payment status: gateway query.
- Claim reward: eligibility and claim processing.

All ordinary navigation is immediate: home, back, menus, product/tier/spec/region/OS selection, order details, settings, profile, pagination, and similar callbacks.

The admin panel has no generic full-screen animation. Long admin jobs retain their own dedicated progress output, including database migration/backup/restore, provider health checks, broadcasts, stock publication, and provisioning actions.

The old global callback popup middleware was removed so it no longer consumes handler alerts or shows “Memuat...” for every button.
