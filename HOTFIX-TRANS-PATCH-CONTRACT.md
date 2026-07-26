# Hotfix: false failure `transpatchcontract`

## Symptom

The bot aborted before provisioning with a message similar to:

```
Precheck GAGAL (transpatchcontract): Mirror trans.sh tidak memuat patch finalizer v3 ...
NET=8067 FINAL=3488 GPO=3492
```

## Root cause

The finalizer patch itself was correctly located around the `modify_windows()` network/GPO block. The precheck validator used a global command:

```
grep -n 'windows-set-netconf-' trans.sh | tail -1
```

The upstream script has another `windows-set-netconf-*` reference much later in the WIM/offline-install path. The validator selected that unrelated line (for example 8067), compared it to the finalizer around 3488, and raised a false failure.

## Fix

The validator now:

1. Locates the finalizer patch marker.
2. Searches for the last network helper only before that marker.
3. Searches for PS1, BAT and `if $use_gpo; then` only from the marker forward.
4. Verifies the exact local ordering:

```
network helper < patch marker <= PS1 <= BAT < GPO dispatch
```

A regression fixture includes a deliberately unrelated network reference after the GPO block. The exact old failure pattern is now accepted only when the local `modify_windows()` ordering is valid.

## Scope

Runtime change:

- `src/provision/rdp/windowsInstaller.js`

Regression test:

- `tests/windows-installer-round11.test.js`

No menu, payment, catalog, provider credentials, VPS sizing, ISO mapping, Windows finalizer payload, password generation, or RDP readiness logic was changed by this hotfix.
