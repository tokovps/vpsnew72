# Final Test Result

Tanggal: 18 Juli 2026

## Ringkasan

| Pemeriksaan | Hasil |
|---|---|
| Parse seluruh JavaScript `src/` + `tests/` | PASS |
| ESLint modul RDP | PASS |
| Final RDP login-proof | 5/5 PASS |
| ISO speed/integrity | 3/3 PASS |
| Confhome mirror compatibility | PASS |
| RDP stage tracker | PASS |
| Stable RDP readiness | PASS |
| Installer regression rounds 3, 4, 6, 7, 10, 11 | PASS |
| Live paid cloud droplet + GUI login | NOT RUN — provider token/billing tidak tersedia |
| MongoDB integration suite | NOT RUN — binary/service `mongod` tidak tersedia di environment audit |

## Perintah yang dijalankan

```bash
find src tests -type f -name '*.js' -print0 | xargs -0 -n1 node --check
npm run lint:rdp
npm run test:rdp-final
```

## Output test RDP

```text
FINAL VERIFICATION — 2026-07-18T01:17:11Z

== Node syntax check ==
PASS: all JavaScript files parsed successfully.

== RDP ESLint ==

> telegram-vps-rdp-store@1.0.0 lint:rdp
> eslint --config eslintrc.json src/provision/rdp/**/*.js src/provision/rdp/*.js


== RDP regression suite ==

> telegram-vps-rdp-store@1.0.0 test:rdp-final
> node tests/rdp-final-login-proof.test.js && node tests/windows-installer-round11.test.js && node tests/confhome-mirror-rdp-compat.test.js && node tests/rdp-stage-tracker-round14.test.js && node tests/rdp-ready-detection-round11.test.js && node tests/rdp-fix-round3.test.js && node tests/rdp-fix-round4.test.js && node tests/rdp-fix-round6.test.js && node tests/rdp-fix-round7.test.js && node tests/rdp-fix-static.test.js && node tests/windows-installer-round10.test.js

✅ F1: Render public origin is auto-resolved; upstream installer is pinned; session URL is per-order
✅ F2: Windows finalizer sets and locally verifies the exact Administrator password, service, firewall, and listener
✅ F3: READY proof is fail-closed; every local check and exact port must pass
✅ F4: per-order URL is used but token/password are redacted from debug output
✅ F5: local proof + stable handshake + stage gate precede delivery; duplicate provisioning is blocked

FINAL RDP LOGIN-PROOF TESTS: 5/5 PASSED
✅ R11.1: precheck reads only a bounded 1 MiB signature probe; no duplicate full ISO download
✅ R11.2: HTML/truncated/non-ISO payload is rejected before reinstall dispatch
✅ R11.3: minimum staging free-space gate remains enforced without caching the ISO

FINAL speed/integrity tests: 3/3 PASSED
✅ 1. RDP-compat bat inserted using the same mechanism as windows-allow-ping.bat
✅ 2. Patch is idempotent — re-applying does not duplicate the inserted block
✅ 3. Fails open (serves unmodified upstream) if modify_windows() is restructured
✅ 4. confhome/confhome_cn rewrite is scoped + idempotent; SCRIPT_VERSION untouched
✅ 4b. Without CONFHOME_MIRROR_PUBLIC_URL configured, reinstall.sh is served unmodified
✅ 5. windows-fix-rdp-compat.bat audits every registry value before writing (idempotent)

All confhome-mirror RDP-compat tests passed.
✅ 8 stages defined in correct order (SSH → ... → READY)
✅ enter/pass sequence marks all stages PASS and gate opens
✅ Stage 5 failure blocks the gate + emits admin-visible log line
✅ audit summary lists runner + evidence source per stage

🎉 ROUND-14 stage-tracker tests PASSED
[RDP-DEBUG][validate][RDP_VALIDATE] Stability RESET (was 2/3) {"attempt":3,"host":"1.2.3.4","port22":false,"port3389":false,"handshake":false}
[RDP-DEBUG][validate][RDP_VALIDATE] TIMEOUT — Windows tidak mencapai stable 3/3 dalam 5 attempts {"host":"1.2.3.4","state":{"linuxDown":false,"portOpen":false,"rdpService":false,"booted":false,"stableCount":0,"stableRequired":3,"lastFailReason":"port3389-closed (Windows boot / TermService belum siap)"},"attempts":5}
[RDP-DEBUG][validate][RDP_VALIDATE] TIMEOUT — Windows tidak mencapai stable 3/3 dalam 5 attempts {"host":"1.2.3.4","state":{"linuxDown":true,"portOpen":true,"rdpService":false,"booted":true,"stableCount":0,"stableRequired":3,"lastFailReason":"rdp-handshake-failed (TermService belum menerima session)"},"attempts":5}
✅ FIX B1: --username administrator explicit (bypasses upstream Username: prompt)
✅ FIX B1: printf-pipe stdin (never EOF for future read prompts)
✅ FIX B1: --username sanitisation filters shell-hostile chars
✅ FIX A: Windows password policy validator (upper/lower/digit/symbol/length/username/shell-safe)
✅ FIX A: generateAdminPassword() output ALWAYS satisfies Windows policy (200/200 samples)
✅ FIX B: --rdp-port supported (verified against upstream long-opts list)
✅ FIX C: isAutoInstallSupported → always-true (gate moved to windowsInstaller.resolveWindowsTarget)
✅ FIX D: REINSTALL_MAX_TIMEOUT_MS = 45 min safety ceiling
✅ FIX E: buildReinstallCommand structure verified end-to-end (round-4: --iso mandatory)

════════════════════════════════════════════════
Round-3 fixes: 8/8 static assertions PASSED
════════════════════════════════════════════════
✅ R4.1: buildReinstallCommand refuses to run without --iso (fail-fast)
✅ R4.2: --iso URL passed to reinstall.sh + logged to stdout
✅ R4.3: matrix 12x; custom Superlite/AIO fail-closed without exact ISO ENV
✅ R4.4: windowsInstaller.precheckOnVps exported
✅ R4.5: legacy isAutoInstallSupported() now true-always (gate moved to windowsInstaller)
✅ R4.6: orchestrator wired to resolver + precheck + isoUrl + terminal codes + log fields

════════════════════════════════════════════════
Round-4 fixes: 6/6 static assertions PASSED
════════════════════════════════════════════════
✅ R6.1: DO adapter exposes powerOn/powerOff/powerCycle/rebootDroplet/getRecentActions
✅ R6.2: rdpSSH.probeRebootState exported
✅ R6.3: orchestrator wired for all 5 reboot-detection signals + power-on + force-reboot
✅ R6.4: 8 paths flip linuxWentDown=true across 5 signals
✅ R6.5: hard-fail includes full technical reason (no generic exit=1)

════════════════════════════════════════════════
Round-6 fixes: 5/5 static assertions PASSED
════════════════════════════════════════════════
✅ R7.1: bounded timeout — REINSTALL_MAX=45m, Alpine forced-cycle disabled
✅ R7.2: Force-reboot escalation ladder (reboot → power_cycle → power_off+power_on)
✅ R7.3: Default REBOOT_HARD_LIMIT extended to 10 min
✅ R7.4: Alpine staging/download/write is observed but never force-interrupted
✅ R7.5: archive.org resolver retry 3× with exponential backoff
✅ R7.6: Legacy one-shot flag removed

════════════════════════════════════════════════
Round-7 hardening: 6/6 assertions PASSED
════════════════════════════════════════════════
✅ FIX 4: reinstall command uses correct upstream syntax + explicit --iso
✅ FIX 4: WINDOWS_IMAGE_MAP covers 2019/2022/2025 + 10/11 with correct upstream names
✅ VPS legacy behaviour preserved: { region: 'sgp1', size: 's-1vcpu-1gb' }
✅ FIX 1+2: RDP tier=low → s-2vcpu-4gb @ sgp1: { region: 'sgp1', size: 's-2vcpu-4gb' }
✅ FIX 1+2: RDP tier=basic → s-4vcpu-8gb @ nyc3: { region: 'nyc3', size: 's-4vcpu-8gb' }
✅ FIX 1+2: RDP tier=medium → s-8vcpu-16gb @ fra1: { region: 'fra1', size: 's-8vcpu-16gb' }
✅ FIX 2: user-explicit sizeSlug honoured: { region: 'sgp1', size: 's-4vcpu-8gb' }
✅ FIX 1: under scarcity, RDP still Windows-capable (never 1GB): { region: 'sgp1', size: 's-4vcpu-8gb' }
✅ FIX 2: unavailable user region gracefully replaced with: sgp1
✅ FIX 3: SSH auth grace clock present (retry auth-fail for 3 min default)
✅ FIX 5: RDP provider pool uses SAME helpers as VPS (findReadyApis/tryLockApi/markUsed/recordAttempt) with default allowlist=all
✅ FIX 6: Progress bubble edit-only (sendMessage ONLY when anchor is truly gone)

════════════════════════════════════════
All 6 fixes validated (static + logic).
════════════════════════════════════════
✅ BUG#1a: filterIsosByLanguage() picks the correct language, never the biggest file
✅ BUG#1b: resolveArchiveOrgIsoUrl() end-to-end resolves EN-US, not the biggest file
✅ BUG#1c: missing requested language → WIN_ISO_LANGUAGE_NOT_FOUND (non-retryable, no silent substitute)
✅ BUG#1d: resolveWindowsTarget("Windows Server 2012 R2") resolves the EN-US ISO with a checksum attached
✅ BUG#2a: companion .sha256 file takes priority over inline sha1/md5
✅ BUG#2b: checksum fallback chain sha256 > sha1 > md5 > crc32 > null (never invented)
✅ BUG#2c: ENV override target reports checksum=null (never invented) — precheck records this as SKIPPED
✅ BUG#2d: checksum validate() logic hard-fails on mismatch, passes on exact match
✅ Matrix shape unchanged (12 entries); Server 2012 R2 now declares language: "en-us"

════════════════════════════════════════════════
Round-10 audit fixes: 9/9 assertions PASSED
════════════════════════════════════════════════
```

Catatan: test debug sengaja mencetak contoh timeout/reset untuk memastikan validator menolak kondisi tidak stabil. Baris tersebut merupakan skenario test yang lulus, bukan error test runner.
