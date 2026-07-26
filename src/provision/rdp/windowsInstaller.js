// ================================================================
// WINDOWS INSTALLER — fully-automated ISO resolver & preflight
// ----------------------------------------------------------------
// DESIGN (round 5 — no operator config required):
//
// Historical bug: reinstall.sh scrapes massgrave.dev on the VPS to guess
// a Microsoft Software Download URL. Those URLs now require a session
// cookie (Microsoft's "Sentinel" anti-abuse system), so `test_url_grace`
// fails, the script falls through to an interactive `read` prompt, and
// SSH non-interactive stdin = EOF → "ISO Link is empty" → exit 1.
//
// Round-4 required an operator-managed ENV per version. That was rejected
// as too fragile (Microsoft rotates URLs, operator must chase them).
//
// Round-5 design:
//   • Each supported Windows version has a **stable archive.org identifier**
//     (a "collection" that Microsoft's own eval ISOs live under, curated by
//     the Internet Archive since 2019–2024). Archive.org URLs are curl-able
//     without cookies and are stable for years — the Internet Archive's
//     mission is exactly permanent preservation.
//   • At install time, the VPS itself calls archive.org's *metadata* API
//     to look up the current .iso filename inside the collection (in case
//     of rename), then constructs the download URL:
//         https://archive.org/download/<identifier>/<filename>.iso
//   • The URL is HEAD-checked (content-type=image + size ≥ 100 MB) BEFORE
//     the reinstall command actually launches.
//   • Operator MAY override via `WIN_ISO_<VERSION>` ENV for any version
//     (private mirror, VLSC ISO), but this is entirely optional.
//   • If BOTH ENV and archive.org resolution fail → STOP with a specific
//     technical reason. No droplet is created past this gate.
//
// Verified sizes (2026-01 audit):
//   Server 2019:  4.6 GB   ← eval
//   Server 2022:  4.5 GB   ← eval
//   Server 2025:  5.7 GB   ← eval
//   Windows 10:   5.9 GB   ← retail 22H2
//   Windows 11:   5.5 GB   ← retail 24H2
//
// LICENSE NOTE:
// The Server ISOs are 180-day Microsoft Evaluation editions (fully
// functional, extendable via `slmgr /rearm`, convertible to full via DISM).
// The client (10/11) ISOs are Microsoft's retail media (no key required
// during install; Windows will nag/watermark until activated). Operators
// wanting fully-licensed installs can override any version via ENV.
//
// ROUND-10 FIX (audit — Windows Installer pipeline only):
//
// BUG #1 — wrong-language ISO could be selected.
//   `wserver2012r2eval` is a MULTI-LANGUAGE collection (DE-DE, EN-US, ES-ES,
//   FR-FR, IT-IT, JA-JP, RU-RU — verified against archive.org, all ~4.2-4.3
//   GB, i.e. indistinguishable by size). The old resolver picked "biggest
//   file wins", which for this collection is arbitrary and could silently
//   install a non-English build. Fix: entries may now declare `language`
//   (e.g. 'en-us'). When set, candidate .iso files are FIRST filtered so
//   only filenames matching that language token survive; size is only used
//   to break ties *within* that already-language-filtered set. If the
//   requested language has NO match in the collection, we do NOT fall back
//   to "just pick one" — we throw a specific, non-retryable error naming
//   the languages actually found, so this can never silently install the
//   wrong language.
//
// BUG #2 — weak image preflight.
//   HTTP status/headers alone can point to an HTML error page. The resolver
//   records the source's best available checksum metadata, while precheck
//   performs a bounded 1 MiB ISO9660/UDF signature probe from the VPS. It does
//   NOT stream the full 4–6 GB ISO a second time: the real installer remains
//   the only full download, which avoids adding many minutes to every order.
//   Modified/community builds are additionally fail-closed unless the operator
//   supplies their own explicitly vetted direct ISO URL.
// ================================================================
const https = require('https');
const http = require('http');
const { NodeSSH } = require('node-ssh');
const { BAT_FILENAME, PS1_FILENAME, PATCH_MARKER, IMAGE_PATCH_MARKER } = require('./confhomeMirror/transShPatch');

// Overridable only for testing / an operator-run archive.org mirror.
// Defaults to the real Internet Archive for all production behaviour.
const ARCHIVE_ORG_BASE = (process.env.ARCHIVE_ORG_BASE || 'https://archive.org').replace(/\/+$/, '');

// ─────────────────────────────────────────────────────────────────
// SUPPORTED WINDOWS MATRIX (curated, updated in-bot on each release)
// ─────────────────────────────────────────────────────────────────
const WINDOWS_MATRIX = [
  {
    keys: ['server 2025', '2025'],
    imageName: 'Windows Server 2025 Standard (Desktop Experience)',
    displayName: 'Windows Server 2025 Standard Desktop Experience',
    serverYear: '2025',
    imageEnv: 'WIN_IMAGE_SERVER_2025',
    archiveId: '26100.1742.240906-0331.ge-release-svc-refresh-server-eval-x-64-fre-en-us',
    isoEnv: 'WIN_ISO_SERVER_2025',
  },
  {
    keys: ['server 2022', '2022'],
    imageName: 'Windows Server 2022 Standard (Desktop Experience)',
    displayName: 'Windows Server 2022 Standard Desktop Experience',
    serverYear: '2022',
    imageEnv: 'WIN_IMAGE_SERVER_2022',
    archiveId: '20348.169.210806-1117.-fe-release-svc-prod-1-server-x-64-fre-en-us',
    isoEnv: 'WIN_ISO_SERVER_2022',
  },
  {
    keys: ['server 2019', '2019'],
    imageName: 'Windows Server 2019 Standard (Desktop Experience)',
    displayName: 'Windows Server 2019 Standard Desktop Experience',
    serverYear: '2019',
    imageEnv: 'WIN_IMAGE_SERVER_2019',
    archiveId: 'en_windows_server_2019_x64_dvd_4cb967d8',
    isoEnv: 'WIN_ISO_SERVER_2019',
  },
  // ROUND-8 FIX: "Windows Server 2012 R2" exists on the user-facing menu
  // (Setting.rdpWindowsVersions, admin-editable) but had NO entry here,
  // so resolveEntry() returned null and resolveWindowsTarget() threw
  // `Windows version "Windows Server 2012 R2" tidak dikenali` — exactly
  // the failure users reported. Root cause was menu/installer drift, not
  // a missing ISO. No other key contains "2012" so this cannot collide.
  {
    keys: ['server 2012 r2', 'server 2012', '2012 r2', '2012'],
    imageName: 'Windows Server 2012 R2 SERVERSTANDARD',
    displayName: 'Windows Server 2012 R2 Standard',
    archiveId: 'Win-Server-2012-R2',
    isoEnv: 'WIN_ISO_SERVER_2012',
    // ROUND-10 FIX (BUG #1): this collection contains one .iso PER LANGUAGE
    // (DE-DE / EN-US / ES-ES / FR-FR / IT-IT / JA-JP / RU-RU), all near-
    // identical in size. Without this, "pick the biggest file" is a coin
    // flip across 7 languages. reinstall.sh's Windows installer flow is
    // driven in en-us (see --lang en-us in buildReinstallCommand), so the
    // ISO itself must match. See resolveArchiveOrgIsoUrl().
    language: 'en-us',
  },
  // Lightweight/community builds use a dedicated archive.org item plus strict
  // filename rules. An operator can still override any source with WIN_ISO_*.
  {
    keys: ['tiny11', 'tiny 11', 'tiny-11'],
    imageName: 'Windows 11 Pro',
    displayName: 'Tiny11',
    archiveId: 'tiny-11-NTDEV',
    filenameTokens: ['tiny11', '23h2', 'x64'],
    filenameExcludes: ['a64', 'b1', 'b2'],
    isoEnv: 'WIN_ISO_TINY11',
  },
  {
    keys: ['tiny10', 'tiny 10', 'tiny-10'],
    imageName: 'Windows 10 Enterprise LTSC 2021',
    displayName: 'Tiny10',
    archiveId: 'tiny-10-23-h2',
    filenameTokens: ['tiny10', 'x64', '23h2'],
    isoEnv: 'WIN_ISO_TINY10',
  },
  // ─── RDP-safe lightweight / multi-edition choices (Windows 11) ────────
  // Ghost Spectre Superlite can remove Remote Desktop components. The user-
  // facing Superlite choice therefore resolves to Microsoft IoT Enterprise
  // LTSC 2024: a lean Enterprise edition with the RDP host still present.
  {
    keys: ['windows 11 superlite', 'win 11 superlite', '11 superlite'],
    imageName: 'Windows 11 IoT Enterprise LTSC 2024',
    displayName: 'Windows 11 Superlite (RDP-safe LTSC)',
    archiveId: 'windows-11-iot-enterprise-ltsc-2024',
    filenameTokens: ['en-us', 'windows11', 'iot', 'enterprise', 'ltsc', '2024', 'x64'],
    isoEnv: 'WIN_ISO_WIN11_SUPERLITE',
  },
  // Microsoft's consumer ISO is multi-edition; select Pro explicitly because
  // Pro includes the RDP host and is compatible with unattended provisioning.
  {
    keys: ['windows 11 all in one', 'win 11 all in one', '11 all in one', '11 aio'],
    imageName: 'Windows 11 Pro',
    displayName: 'Windows 11 All In One (Pro RDP)',
    archiveId: 'windows-11-24h2-iso_202501',
    filenameTokens: ['win11', '24h2', 'english', 'x64'],
    filenameExcludes: ['arm64', 'englishinternational'],
    isoEnv: 'WIN_ISO_WIN11_AIO',
  },
  {
    // Generic Windows 11 catch-all — "Windows 11 Original" and anything
    // else lands here. MUST stay after the more specific entries above.
    keys: ['win 11', 'windows 11', '11'],
    imageName: 'Windows 11 Pro',
    displayName: 'Windows 11 Pro (24H2)',
    archiveId: 'windows-11-24h2-iso_202501',
    filenameTokens: ['win11', '24h2', 'english', 'x64'],
    filenameExcludes: ['arm64', 'englishinternational'],
    isoEnv: 'WIN_ISO_WIN_11',
  },
  // ─── RDP-safe lightweight / multi-edition choices (Windows 10) ────────
  // Tiny10 23H2 is LTSC 2021 based and keeps the Terminal Services/RDP host;
  // use it for the Superlite menu alias instead of a build that removes RDP.
  {
    keys: ['windows 10 superlite', 'win 10 superlite', '10 superlite'],
    imageName: 'Windows 10 Enterprise LTSC 2021',
    displayName: 'Windows 10 Superlite (RDP-safe LTSC)',
    archiveId: 'tiny-10-23-h2',
    filenameTokens: ['tiny10', 'x64', '23h2'],
    isoEnv: 'WIN_ISO_WIN10_SUPERLITE',
  },
  {
    keys: ['windows 10 all in one', 'win 10 all in one', '10 all in one', '10 aio'],
    imageName: 'Windows 10 Pro',
    displayName: 'Windows 10 All In One (Pro RDP)',
    archiveId: 'Win10_22H2_English_x64v1',
    isoEnv: 'WIN_ISO_WIN10_AIO',
  },
  {
    // Generic Windows 10 catch-all — "Windows 10 Original" and anything
    // else lands here. MUST stay after the more specific entries above.
    keys: ['win 10', 'windows 10', '10'],
    imageName: 'Windows 10 Pro',
    displayName: 'Windows 10 Pro (22H2)',
    archiveId: 'Win10_22H2_English_x64v1',
    isoEnv: 'WIN_ISO_WIN_10',
  },
];

const DEFAULT_ENTRY = WINDOWS_MATRIX.find(e => e.serverYear === '2022');

function resolveEntry(osVersion) {
  const v = String(osVersion || '').toLowerCase().trim();
  if (!v) return DEFAULT_ENTRY;
  for (const e of WINDOWS_MATRIX) {
    for (const k of e.keys) if (v.includes(k)) return e;
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────
// STARTUP VALIDATION
// Ensures every Windows Version label configured on the user-facing menu
// (Setting.rdpWindowsVersions, admin-editable) resolves to a
// WINDOWS_MATRIX entry. Called once at boot (see src/app.js) so a
// mismatch between the menu and the installer's mapping table — the
// exact class of bug that caused "Windows version ... tidak dikenali" —
// is caught immediately via console.error instead of surfacing as a
// failed paid order in production.
// Read-only / diagnostic only: does not throw, does not block boot.
// ─────────────────────────────────────────────────────────────────
function validateWindowsVersionMapping(versionLabels = []) {
  const labels = Array.isArray(versionLabels) ? versionLabels : [];
  const missing = labels.filter((label) => !resolveEntry(label));
  if (missing.length) {
    console.error(
      `[windowsInstaller] ❌ ${missing.length} Windows Version pada menu TIDAK memiliki mapping image: ` +
      missing.map((m) => `"${m}"`).join(', ') +
      `. Order dengan versi ini akan gagal dengan "tidak dikenali". ` +
      `Tambahkan/samakan entry di WINDOWS_MATRIX (src/provision/rdp/windowsInstaller.js).`
    );
  } else if (labels.length) {
    console.log(`[windowsInstaller] ✅ Semua ${labels.length} Windows Version pada menu memiliki mapping image (WINDOWS_MATRIX sinkron).`);
  }
  return missing;
}

// ─────────────────────────────────────────────────────────────────
// ARCHIVE.ORG METADATA RESOLVER
// The Internet Archive exposes /metadata/<identifier> as a stable JSON
// endpoint. We look for the .iso file(s); see filterIsosByLanguage() below
// for how the right language is picked BEFORE size is used as a tie-break.
// ─────────────────────────────────────────────────────────────────
function fetchRaw(url, { timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const mod = /^http:\/\//i.test(url) ? http : https;
    const req = mod.get(url, { timeout: timeoutMs, headers: { 'User-Agent': 'serversg22-rdp-bot/1.0' } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => body += c);
      res.on('end', () => resolve(body));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
  });
}

function fetchJson(url, opts) {
  return fetchRaw(url, opts).then((body) => {
    try { return JSON.parse(body); }
    catch (e) { throw new Error('invalid JSON from ' + url + ': ' + e.message); }
  });
}

function fetchText(url, opts) {
  return fetchRaw(url, opts);
}

// ─────────────────────────────────────────────────────────────────
// BUG #1 FIX — language-aware ISO selection.
// Normalises both the requested language token and each candidate filename
// down to bare a-z0-9 (so 'en-us', 'en_us', 'EN-US', 'enus' all compare
// equal), then keeps only filenames containing that token. Callers MUST
// treat an empty result as "cannot safely pick" — NOT as "fall back to
// picking anything" — see resolveArchiveOrgIsoUrl().
// ─────────────────────────────────────────────────────────────────
function normalizeLangToken(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function filterIsosByLanguage(isos, language) {
  if (!language) return isos;
  const want = normalizeLangToken(language);
  if (!want) return isos;
  return isos.filter((f) => normalizeLangToken(f.name).includes(want));
}

function normalizeFilenameToken(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function filterIsosByFilenameRules(isos, includeTokens = [], excludeTokens = []) {
  const includes = (Array.isArray(includeTokens) ? includeTokens : [])
    .map(normalizeFilenameToken)
    .filter(Boolean);
  const excludes = (Array.isArray(excludeTokens) ? excludeTokens : [])
    .map(normalizeFilenameToken)
    .filter(Boolean);
  return (Array.isArray(isos) ? isos : []).filter((file) => {
    const name = normalizeFilenameToken(file && file.name);
    return includes.every((token) => name.includes(token))
      && excludes.every((token) => !name.includes(token));
  });
}

// Best-effort extraction of the languages a collection actually contains,
// used only to produce a helpful error message when the requested language
// isn't found — never used to pick a substitute file.
const KNOWN_LANG_TOKENS = [
  'en-us', 'de-de', 'es-es', 'fr-fr', 'it-it', 'ja-jp', 'ru-ru', 'pt-br',
  'zh-cn', 'zh-tw', 'ko-kr', 'nl-nl', 'pl-pl', 'tr-tr', 'ar-sa',
];
function detectLanguagesPresent(isos) {
  const found = new Set();
  for (const f of isos) {
    const n = String(f.name || '').toLowerCase();
    for (const tok of KNOWN_LANG_TOKENS) {
      if (n.includes(tok) || n.includes(tok.replace('-', '_'))) found.add(tok);
    }
  }
  return [...found];
}

// ─────────────────────────────────────────────────────────────────
// BUG #2 FIX — best-available checksum for the exact chosen file.
// Priority: published companion file (.sha256 > .sha1 > .md5) > archive.org's
// own inline fixity fields on the file object (sha1 > md5 > crc32).
// Archive.org computes sha1+md5+crc32 automatically for every uploaded file
// as part of its own fixity system, so in practice a checksum is almost
// always available even when the uploader never published one explicitly.
// Returns null (not a throw) when nothing at all is available — the caller
// decides how to surface "no checksum published by source".
// ─────────────────────────────────────────────────────────────────
function extractHexFromText(text, hexLen) {
  const re = new RegExp(`[a-fA-F0-9]{${hexLen}}`);
  const m = re.exec(text || '');
  return m ? m[0].toLowerCase() : null;
}

async function extractChecksum(meta, fileEntry, archiveId) {
  const files = Array.isArray(meta.files) ? meta.files : [];
  const companionSpecs = [
    { ext: '.sha256', hexLen: 64, type: 'sha256' },
    { ext: '.sha1', hexLen: 40, type: 'sha1' },
    { ext: '.md5', hexLen: 32, type: 'md5' },
  ];
  for (const spec of companionSpecs) {
    const companion = files.find(
      (f) => f.name && f.name.toLowerCase() === (fileEntry.name + spec.ext).toLowerCase()
    );
    if (companion) {
      try {
        const url = `${ARCHIVE_ORG_BASE}/download/${encodeURIComponent(archiveId)}/${encodeURIComponent(companion.name)}`;
        const text = await fetchText(url, { timeoutMs: 15000 });
        const hex = extractHexFromText(text, spec.hexLen);
        if (hex) return { type: spec.type, value: hex, source: `companion-file:${companion.name}` };
      } catch (_) {
        // fall through to next-best source
      }
    }
  }
  // Archive.org's own inline fixity values on the file object.
  if (fileEntry.sha1 && /^[a-fA-F0-9]{40}$/.test(fileEntry.sha1)) {
    return { type: 'sha1', value: fileEntry.sha1.toLowerCase(), source: 'archive.org-fixity' };
  }
  if (fileEntry.md5 && /^[a-fA-F0-9]{32}$/.test(fileEntry.md5)) {
    return { type: 'md5', value: fileEntry.md5.toLowerCase(), source: 'archive.org-fixity' };
  }
  if (fileEntry.crc32 && /^[a-fA-F0-9]{8}$/.test(fileEntry.crc32)) {
    return { type: 'crc32', value: fileEntry.crc32.toLowerCase(), source: 'archive.org-fixity-weak' };
  }
  return null;
}

/**
 * Resolve the current direct-download URL for an archive.org Windows ISO
 * collection. Returns null on any failure (caller must fall back).
 *
 * ROUND-7 hardening: retry 3× with exponential backoff (1s, 3s, 7s). archive.org
 * metadata endpoint can 5xx/timeout transiently, and losing this call fails the
 * whole order pipeline at preflight — the retry loop is cheap insurance.
 */
async function resolveArchiveOrgIsoUrl(archiveId, {
  maxAttempts = 3,
  language = null,
  filenameTokens = [],
  filenameExcludes = [],
} = {}) {
  const url = `${ARCHIVE_ORG_BASE}/metadata/${encodeURIComponent(archiveId)}`;
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const meta = await fetchJson(url);
      if (!meta || !Array.isArray(meta.files)) {
        lastErr = new Error('archive.org metadata missing files[]');
      } else {
        const allIsos = meta.files
          .filter(f => /\.iso$/i.test(f.name) && !/\.(md5|sha1|sha256|torrent)$/i.test(f.name))
          .map(f => ({ ...f, name: f.name, size: Number(f.size || 0) }));

        // BUG #1 FIX: language filter runs BEFORE size is ever consulted.
        // A collection with no language filter configured (entry.language
        // is falsy) behaves exactly as before.
        const languageIsos = language ? filterIsosByLanguage(allIsos, language) : allIsos;
        const candidateIsos = filterIsosByFilenameRules(languageIsos, filenameTokens, filenameExcludes);

        if (language && allIsos.length && languageIsos.length === 0) {
          // Data exists, but none of it matches the requested language —
          // this is NOT a transient/retryable failure, and we must NEVER
          // silently install a different language. Fail immediately with a
          // specific, actionable message.
          const found = detectLanguagesPresent(allIsos);
          const err = new Error(
            `Collection archive.org "${archiveId}" tidak punya ISO berbahasa "${language}". ` +
            `Bahasa yang tersedia di collection: ${found.length ? found.join(', ') : '(tidak terdeteksi dari nama file)'}. ` +
            `Menolak memilih ISO bahasa lain secara diam-diam.`
          );
          err.code = 'WIN_ISO_LANGUAGE_NOT_FOUND';
          throw err;
        }

        if ((filenameTokens.length || filenameExcludes.length) && languageIsos.length && candidateIsos.length === 0) {
          const err = new Error(
            `Collection archive.org "${archiveId}" tidak punya ISO yang cocok dengan aturan filename ` +
            `(wajib: ${filenameTokens.join(', ') || '-'}; dilarang: ${filenameExcludes.join(', ') || '-'}). ` +
            `Menolak memilih file lain secara otomatis.`
          );
          err.code = 'WIN_ISO_FILENAME_NOT_FOUND';
          throw err;
        }

        const sorted = candidateIsos.slice().sort((a, b) => b.size - a.size);
        if (sorted.length) {
          const pick = sorted[0];
          const checksum = await extractChecksum(meta, pick, archiveId).catch(() => null);
          return {
            url: `${ARCHIVE_ORG_BASE}/download/${encodeURIComponent(archiveId)}/${encodeURIComponent(pick.name)}`,
            filename: pick.name,
            sizeBytes: pick.size,
            source: 'archive.org',
            checksum,
            language: language || null,
          };
        }
        lastErr = new Error('archive.org collection has no .iso files');
      }
    } catch (e) {
      if (e && ['WIN_ISO_LANGUAGE_NOT_FOUND', 'WIN_ISO_FILENAME_NOT_FOUND'].includes(e.code)) throw e;
      lastErr = e;
    }
    if (attempt < maxAttempts) {
      const backoffMs = [1000, 3000, 7000][attempt - 1] || 7000;
      await new Promise(r => setTimeout(r, backoffMs));
    }
  }
  // Attach last error message to null-return via thrown Error path in caller.
  const err = new Error(`archive.org resolve failed after ${maxAttempts} attempts: ${lastErr && lastErr.message}`);
  err.cause = lastErr;
  throw err;
}

// Exact WIM selection contract for the three actively sold Server releases.
// `SERVERSTANDARD` is an EditionID used by DISM/registry; it is NOT normally
// the human-readable WIM `Name:` that upstream trans.sh matches with grep -Fix.
// Keep the bot-side selector readable and let the patched trans.sh resolve the
// actual media label (retail vs Evaluation) from wiminfo at install time.
const SERVER_DESKTOP_DEFAULTS = Object.freeze({
  '2019': 'Windows Server 2019 Standard (Desktop Experience)',
  '2022': 'Windows Server 2022 Standard (Desktop Experience)',
  '2025': 'Windows Server 2025 Standard (Desktop Experience)',
});

function normalizeServerDesktopImageName(entry, value) {
  const raw = String(value || '').trim();
  if (!entry || !entry.serverYear) return raw;
  const expected = SERVER_DESKTOP_DEFAULTS[entry.serverYear];
  if (!expected) return raw;
  // Transparently repair the legacy value that caused Alpine to wait forever
  // at its interactive `/image-name` prompt after the first reboot.
  if (!raw || /SERVERSTANDARD/i.test(raw)) return expected;
  return raw;
}

function validateServerDesktopImageContract(entry, imageName) {
  if (!entry || !entry.serverYear || !SERVER_DESKTOP_DEFAULTS[entry.serverYear]) return { ok: true };
  const name = String(imageName || '');
  if (/SERVERSTANDARD/i.test(name)) {
    return { ok: false, reason: 'SERVERSTANDARD adalah EditionID, bukan exact WIM image name' };
  }
  if (!new RegExp(`Windows Server\\s+${entry.serverYear}`, 'i').test(name)) {
    return { ok: false, reason: `image name tidak menunjuk Windows Server ${entry.serverYear}` };
  }
  if (!/Standard/i.test(name) || !/Desktop Experience/i.test(name)) {
    return { ok: false, reason: 'RDP membutuhkan Standard Desktop Experience (bukan Server Core)' };
  }
  return { ok: true };
}

// ─────────────────────────────────────────────────────────────────
// PUBLIC RESOLVER
// resolveWindowsTarget()
//   1. Validate osVersion → get matrix entry (throws if unknown).
//   2. If ENV `WIN_ISO_<VERSION>` set → use it (operator override).
//   3. Else resolve archive.org via metadata API.
//   4. If BOTH fail → throw with specific reason.
// ─────────────────────────────────────────────────────────────────
async function resolveWindowsTarget(osVersion) {
  const entry = resolveEntry(osVersion);
  if (!entry) {
    const supported = WINDOWS_MATRIX.map(e => e.displayName).join(', ');
    const err = new Error(
      `Windows version "${osVersion || '(kosong)'}" tidak dikenali. ` +
      `Versi yang didukung: ${supported}.`
    );
    err.code = 'WIN_VERSION_UNSUPPORTED';
    throw err;
  }

  const envUrl = String(process.env[entry.isoEnv] || '').trim();
  const envImageName = entry.imageEnv ? String(process.env[entry.imageEnv] || '').trim() : '';
  if (entry.requiresExplicitImageName && envUrl && !envImageName) {
    const err = new Error(
      `${entry.displayName} membutuhkan nama image WIM yang tepat untuk ISO yang Anda pilih. ` +
      `Set ENV \`${entry.imageEnv}\` (contoh: "Windows 11 Pro"). Opsi disembunyikan sampai URL ISO dan nama image sama-sama lengkap.`
    );
    err.code = 'WIN_IMAGE_NAME_MISSING';
    throw err;
  }
  const resolvedImageName = normalizeServerDesktopImageName(entry, envImageName || entry.imageName);
  const imageContract = validateServerDesktopImageContract(entry, resolvedImageName);
  if (!imageContract.ok) {
    const err = new Error(`${entry.displayName}: ${imageContract.reason}. Nilai: \"${resolvedImageName}\"`);
    err.code = 'WIN_IMAGE_NAME_INVALID';
    throw err;
  }
  if (envUrl) {
    if (!/^https?:\/\//i.test(envUrl)) {
      const err = new Error(`ENV \`${entry.isoEnv}\` = "${envUrl.slice(0, 60)}..." — bukan URL http(s).`);
      err.code = 'WIN_ISO_URL_INVALID';
      throw err;
    }
    return {
      imageName: resolvedImageName,
      isoUrl: envUrl,
      displayName: entry.displayName,
      key: entry.keys[0],
      isoEnv: entry.isoEnv,
      imageEnv: entry.imageEnv || null,
      source: 'env-override',
      sizeBytes: 0,
      filename: '(operator override)',
      // Operator supplied their own URL — we have no known-good hash for it.
      // precheckOnVps records this as SKIPPED, never as PASSED.
      checksum: null,
      language: entry.language || null,
    };
  }

  // Only a dedicated archive collection may be auto-resolved. Every built-in
  // menu choice has one; an operator override remains available for a private mirror.
  const archiveId = entry.archiveId;
  if (!archiveId) {
    const err = new Error(
      `${entry.displayName} membutuhkan direct ISO khusus yang sudah diverifikasi. ` +
      `Set ENV \`${entry.isoEnv}\`; instalasi dihentikan sebelum membuat droplet agar tidak diam-diam memasang Windows Original.`
    );
    err.code = 'WIN_ISO_URL_MISSING';
    throw err;
  }

  // Auto-resolve from archive.org (language filter applies only when the
  // matrix entry declares one — see BUG #1 fix above).
  const resolved = await resolveArchiveOrgIsoUrl(archiveId, {
    language: entry.language || null,
    filenameTokens: entry.filenameTokens || [],
    filenameExcludes: entry.filenameExcludes || [],
  }).catch(err => {
    // BUG #1: preserve the specific, non-retryable language-mismatch code
    // instead of collapsing it into the generic resolve-failed code — this
    // is a distinct, actionable failure mode (wrong collection contents),
    // not a transient archive.org outage.
    if (err && ['WIN_ISO_LANGUAGE_NOT_FOUND', 'WIN_ISO_FILENAME_NOT_FOUND'].includes(err.code)) throw err;
    const e = new Error(
      `Gagal resolve archive.org metadata untuk ${entry.displayName} ` +
      `(id=${archiveId}): ${err.message}. ` +
      `Set ENV \`${entry.isoEnv}\` sebagai override, atau update archiveId di WINDOWS_MATRIX.`
    );
    e.code = 'WIN_ISO_RESOLVE_FAILED';
    throw e;
  });
  if (!resolved) {
    const err = new Error(
      `Archive.org tidak punya file .iso pada collection "${archiveId}" untuk ${entry.displayName}. ` +
      `Kemungkinan collection dihapus/di-rename. Set ENV \`${entry.isoEnv}\` sebagai override.`
    );
    err.code = 'WIN_ISO_RESOLVE_EMPTY';
    throw err;
  }

  return {
    imageName: resolvedImageName,
    isoUrl: resolved.url,
    displayName: entry.displayName,
    key: entry.keys[0],
    isoEnv: entry.isoEnv,
    imageEnv: entry.imageEnv || null,
    source: resolved.source,
    sizeBytes: resolved.sizeBytes,
    filename: resolved.filename,
    archiveId,
    // BUG #2: best-available checksum for THIS exact file (null if the
    // source genuinely publishes none — see extractChecksum()).
    checksum: resolved.checksum || null,
    language: resolved.language || entry.language || null,
  };
}

// ─────────────────────────────────────────────────────────────────
// SSH PRECHECK — on the freshly-created Ubuntu 22.04 VPS.
// Runs internet/DNS/script/ISO-reachability/disk probes plus (BUG #2 FIX)
// a bounded ISO signature probe (maximum 1 MiB), then throws with a
// specific code on the first failure. The full ISO is downloaded only once
// later by the unattended installer.
// ─────────────────────────────────────────────────────────────────
async function execRemote(ssh, cmd) {
  const t0 = Date.now();
  const r = await ssh.execCommand(cmd, { execOptions: { pty: false } });
  return {
    stdout: (r && r.stdout || '').toString(),
    stderr: (r && r.stderr || '').toString(),
    code:   (r && typeof r.code === 'number') ? r.code : (r && r.signal ? 128 : 0),
    durationMs: Date.now() - t0,
  };
}

const REINSTALL_SCRIPT_URL = process.env.REINSTALL_SCRIPT_URL
  || 'https://raw.githubusercontent.com/bin456789/reinstall/main/reinstall.sh';

async function precheckOnVps(host, credentials, target, { debug, scriptUrl = REINSTALL_SCRIPT_URL } = {}) {
  const ssh = new NodeSSH();
  const dbg = debug || { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
  const installerUrl = String(scriptUrl || '').trim();
  if (!/^https?:\/\//i.test(installerUrl)) {
    const err = new Error('URL installer sesi tidak valid.');
    err.code = 'RDP_INSTALLER_SESSION_URL_INVALID';
    throw err;
  }
  dbg.info('PRECHECK', 'Opening SSH for precheck', { host, installer: 'per-order signed mirror session' });
  await ssh.connect({
    host, port: 22,
    username: credentials.username || 'root',
    password: credentials.password,
    readyTimeout: 30000,
  });

  const isoHost = new URL(target.isoUrl).hostname;
  const scriptHost = new URL(installerUrl).hostname;
  const sessionBase = installerUrl.replace(/\/reinstall\.sh(?:[?#].*)?$/i, '');
  if (sessionBase === installerUrl) {
    const err = new Error('URL installer sesi harus berakhir dengan /reinstall.sh.');
    err.code = 'RDP_INSTALLER_SESSION_URL_INVALID';
    throw err;
  }
  const transUrl = `${sessionBase}/trans.sh`;
  const ps1Url = `${sessionBase}/${PS1_FILENAME}`;
  const batUrl = `${sessionBase}/${BAT_FILENAME}`;
  const checks = [
    {
      name: 'internet',
      cmd: 'curl -fsS --max-time 10 -o /dev/null -w "%{http_code}" https://1.1.1.1/cdn-cgi/trace || true',
      validate: (r) => {
        const code = (r.stdout || '').trim();
        return /^2\d\d$/.test(code)
          ? { ok: true, detail: `HTTP ${code}` }
          : { ok: false, detail: `VPS tidak bisa akses internet (curl 1.1.1.1 → "${code || 'no-response'}")` };
      },
    },
    {
      name: 'dns_iso_host',
      cmd: `getent hosts ${isoHost} 2>&1 || nslookup ${isoHost} 2>&1 | head -3`,
      validate: (r) => /(\d{1,3}\.){3}\d{1,3}|::/.test(r.stdout)
        ? { ok: true, detail: r.stdout.trim().split('\n')[0].slice(0, 120) }
        : { ok: false, detail: `DNS gagal resolve host ISO "${isoHost}"` },
    },
    {
      name: 'dns_script_host',
      cmd: `getent hosts ${scriptHost} 2>&1 || nslookup ${scriptHost} 2>&1 | head -3`,
      validate: (r) => /(\d{1,3}\.){3}\d{1,3}|::/.test(r.stdout)
        ? { ok: true, detail: 'ok' }
        : { ok: false, detail: `DNS gagal resolve mirror "${scriptHost}"` },
    },
    {
      name: 'reinstall_script_download',
      logCmd: 'curl <per-order-signed-mirror>/reinstall.sh',
      cmd:
        `curl -fsSL --max-time 45 -o /tmp/reinstall.sh "${installerUrl}" ` +
        `&& head -c 200 /tmp/reinstall.sh | tr '\\n' ' ' ` +
        `&& echo "" && echo "__SIZE__=$(wc -c </tmp/reinstall.sh)"`,
      validate: (r) => {
        if (r.code !== 0) return { ok: false, detail: `curl exit=${r.code} stderr=${(r.stderr || '').slice(0, 200)}` };
        const size = Number((r.stdout.match(/__SIZE__=(\d+)/) || [])[1] || 0);
        if (size < 50000) return { ok: false, detail: `reinstall.sh terlalu kecil (${size} bytes)` };
        if (!/^#!\/(bin|usr\/bin\/env)/.test(r.stdout)) return { ok: false, detail: 'reinstall.sh tidak diawali shebang' };
        return { ok: true, detail: `size=${size} bytes; signed session accepted` };
      },
    },
    {
      name: 'trans_patch_contract',
      logCmd: 'verify patched trans.sh finalizer ordering contract',
      // IMPORTANT: scope the network-script lookup to lines BEFORE our patch
      // marker. Upstream trans.sh contains another `windows-set-netconf-*`
      // reference much later in the file (the WIM/offline path). The previous
      // global `grep | tail -1` selected that unrelated occurrence, producing
      // false failures such as NET=8067 FINAL=3488 GPO=3492 even though the
      // finalizer was correctly placed inside modify_windows().
      cmd:
        `curl -fsSL --max-time 45 -o /tmp/rdp-trans.sh "${transUrl}" ` +
        `&& grep -Fq '${PATCH_MARKER}' /tmp/rdp-trans.sh ` +
        `&& grep -Fq '${IMAGE_PATCH_MARKER}' /tmp/rdp-trans.sh ` +
        `&& grep -Fq '${PS1_FILENAME}' /tmp/rdp-trans.sh ` +
        `&& grep -Fq '${BAT_FILENAME}' /tmp/rdp-trans.sh ` +
        `&& marker_line=$(grep -nF '${PATCH_MARKER}' /tmp/rdp-trans.sh | head -1 | cut -d: -f1) ` +
        `&& net_line=$(awk -v stop="$marker_line" 'NR < stop && index($0, "windows-set-netconf-") { n=NR } END { if (n) print n }' /tmp/rdp-trans.sh) ` +
        `&& fin_line=$(awk -v start="$marker_line" 'NR >= start && index($0, "${PS1_FILENAME}") { print NR; exit }' /tmp/rdp-trans.sh) ` +
        `&& bat_line=$(awk -v start="$marker_line" 'NR >= start && index($0, "${BAT_FILENAME}") { print NR; exit }' /tmp/rdp-trans.sh) ` +
        `&& gpo_line=$(awk -v start="$marker_line" 'NR > start && index($0, "if $use_gpo; then") { print NR; exit }' /tmp/rdp-trans.sh) ` +
        `&& echo "__NET__=$net_line __MARKER__=$marker_line __FINAL__=$fin_line __BAT__=$bat_line __GPO__=$gpo_line" ` +
        `&& test -n "$net_line" -a -n "$marker_line" -a -n "$fin_line" -a -n "$bat_line" -a -n "$gpo_line" ` +
        `&& test "$net_line" -lt "$marker_line" -a "$marker_line" -le "$fin_line" -a "$fin_line" -le "$bat_line" -a "$bat_line" -lt "$gpo_line"`,
      validate: (r) => r.code === 0
        ? { ok: true, detail: `runtime trans.sh contains ${PATCH_MARKER} + ${IMAGE_PATCH_MARKER}; exact Server Desktop WIM resolver and finalizer are active` }
        : { ok: false, detail: `Mirror trans.sh tidak memuat patch finalizer v3 yang aman (exit=${r.code}). ${String(r.stderr || r.stdout).slice(-320)}` },
    },
    {
      name: 'finalizer_ps1_contract',
      logCmd: 'verify Windows finalizer PowerShell asset',
      cmd:
        `curl -fsSL --max-time 30 -o /tmp/${PS1_FILENAME} "${ps1Url}" ` +
        `&& size=$(wc -c </tmp/${PS1_FILENAME}) ` +
        `&& grep -Fq 'Get-BuiltinAdministratorName' /tmp/${PS1_FILENAME} ` +
        `&& grep -Fq 'LogonUser($AdminName' /tmp/${PS1_FILENAME} ` +
        `&& grep -Fq 'credentialVerified = $true' /tmp/${PS1_FILENAME} ` +
        `&& grep -Fq 'adminUsername = $AdminName' /tmp/${PS1_FILENAME} ` +
        `&& grep -Fq 'Test-RdpHostCapable' /tmp/${PS1_FILENAME} ` +
        `&& grep -Fq 'firewallReady = $true' /tmp/${PS1_FILENAME} ` +
        `&& grep -Fq 'terminalPolicyReady = $true' /tmp/${PS1_FILENAME} ` +
        `&& grep -Fq 'networkReady = $true' /tmp/${PS1_FILENAME} ` +
        `&& grep -Fq 'persistent RDP guard remains installed' /tmp/${PS1_FILENAME} ` +
        `&& echo "__SIZE__=$size" && test "$size" -gt 8000`,
      validate: (r) => {
        const size = Number((r.stdout.match(/__SIZE__=(\d+)/) || [])[1] || 0);
        return r.code === 0 && size > 8000
          ? { ok: true, detail: `${PS1_FILENAME} size=${size}; edition/firewall/network proof + persistent guard present` }
          : { ok: false, detail: `PowerShell finalizer strict contract invalid/missing (exit=${r.code}, size=${size})` };
      },
    },
    {
      name: 'finalizer_launcher_contract',
      logCmd: 'verify non-blocking Windows finalizer BAT launcher',
      cmd:
        `curl -fsSL --max-time 30 -o /tmp/${BAT_FILENAME} "${batUrl}" ` +
        `&& grep -Fq 'schtasks.exe /Create' /tmp/${BAT_FILENAME} ` +
        `&& grep -Fq 'RdpBotFinalizeOnStart' /tmp/${BAT_FILENAME} ` +
        `&& grep -Fq 'RdpBotRdpGuard' /tmp/${BAT_FILENAME} ` +
        `&& grep -Fq '/SC MINUTE /MO 2' /tmp/${BAT_FILENAME} ` +
        `&& grep -Fq '${PS1_FILENAME}' /tmp/${BAT_FILENAME} ` +
        `&& ! grep -Fq -- '-EncodedCommand' /tmp/${BAT_FILENAME} ` +
        `&& max=$(awk '{ if (length > m) m=length } END { print m+0 }' /tmp/${BAT_FILENAME}) ` +
        `&& echo "__MAXLINE__=$max" && test "$max" -lt 4096`,
      validate: (r) => {
        const maxLine = Number((r.stdout.match(/__MAXLINE__=(\d+)/) || [])[1] || 0);
        return r.code === 0 && maxLine > 0 && maxLine < 4096
          ? { ok: true, detail: `${BAT_FILENAME} persistent ONSTART + 2-minute guard maxLine=${maxLine}; no EncodedCommand truncation risk` }
          : { ok: false, detail: `BAT launcher invalid/too long (exit=${r.code}, maxLine=${maxLine})` };
      },
    },
    {
      name: 'iso_url_reachable',
      cmd:
        `set +e; hdrs=$(curl -fsSLI --max-time 30 -L -o /dev/null -D - "${target.isoUrl}" 2>&1); code=$?; ` +
        `if [ $code -ne 0 ]; then hdrs=$(curl -fsSL --max-time 30 -L -r 0-0 -o /dev/null -D - "${target.isoUrl}" 2>&1); code=$?; fi; ` +
        `echo "__EXIT__=$code"; echo "$hdrs" | tail -30`,
      validate: (r) => {
        const exit = Number((r.stdout.match(/__EXIT__=(\d+)/) || [])[1] || -1);
        if (exit !== 0) return { ok: false, detail: `Direct ISO URL tidak dapat diakses dari VPS (curl exit=${exit})` };
        const statuses = [...r.stdout.matchAll(/^HTTP\/[\d.]+ (\d{3})/gm)].map(m => m[1]);
        const lastStatus = statuses[statuses.length - 1];
        const lastLength = [...r.stdout.matchAll(/^content-length:\s*(\d+)/gim)].map(m => Number(m[1])).pop() || 0;
        const lastType = [...r.stdout.matchAll(/^content-type:\s*([^\r\n]+)/gim)].map(m => m[1].trim()).pop() || '';
        if (lastStatus && !/^2/.test(lastStatus)) return { ok: false, detail: `ISO merespon HTTP ${lastStatus}` };
        if (lastLength && lastLength < 100 * 1024 * 1024) return { ok: false, detail: `Response hanya ${lastLength} bytes — bukan ISO` };
        if (lastType && !/iso|octet|application|binary/i.test(lastType)) return { ok: false, detail: `Content-Type bukan image biner ("${lastType}")` };
        return { ok: true, detail: `HTTP ${lastStatus || '2xx'} · ${lastLength ? Math.round(lastLength / 1024 / 1024) + ' MB' : 'size unknown'} · ${lastType || 'binary'}` };
      },
    },
    {
      // Read at most the first MiB and look for an ISO9660/UDF volume marker.
      // This catches HTML/error payloads without downloading a multi-GB image
      // that Alpine will necessarily download again during the real install.
      name: 'iso_signature',
      retries: 2,
      cmd:
        `set +e; rm -f /tmp/rdp-iso-probe.bin; ` +
        `(curl -fsSL --max-time 90 -L -r 0-1048575 "${target.isoUrl}" 2>/tmp/rdp-iso-probe.err | head -c 1048576 > /tmp/rdp-iso-probe.bin); ` +
        `size=$(wc -c </tmp/rdp-iso-probe.bin 2>/dev/null || echo 0); ` +
        `sig=$(LC_ALL=C grep -aEo -m1 'CD001|NSR02|NSR03' /tmp/rdp-iso-probe.bin 2>/dev/null || true); ` +
        `echo "__SIZE__=$size"; echo "__SIG__=$sig"; test "$size" -ge 65536 -a -n "$sig"`,
      validate: (r) => {
        const size = Number((r.stdout.match(/__SIZE__=(\d+)/) || [])[1] || 0);
        const sig = String((r.stdout.match(/__SIG__=([^\r\n]*)/) || [])[1] || '').trim();
        if (r.code !== 0 || size < 65536 || !/^(CD001|NSR02|NSR03)$/.test(sig)) {
          return { ok: false, detail: `Probe ISO tidak valid (size=${size}, signature=${sig || 'none'}). Sumber mungkin mengirim HTML/error.` };
        }
        return { ok: true, detail: `${size} byte probe · volume signature ${sig}; full ISO tidak didownload saat precheck` };
      },
    },
    {
      name: 'disk_space',
      cmd: `df -BM --output=avail / | tail -1 | tr -d ' M'`,
      validate: (r) => {
        const mb = Number((r.stdout || '').trim());
        const needMb = Number(process.env.RDP_PRECHECK_STAGING_FREE_MB || 2048);
        if (!mb || mb < needMb) return { ok: false, detail: `Free staging disk hanya ${mb || 0} MB (butuh ≥ ${needMb} MB)` };
        return { ok: true, detail: `${mb} MB free (minimum staging ${needMb} MB)` };
      },
    },
  ];

  const results = [];
  try {
    for (const check of checks) {
      const attempts = Math.max(1, Number(check.retries) || 1);
      let raw, verdict;
      for (let i = 1; i <= attempts; i++) {
        dbg.debug('PRECHECK', `run: ${check.name} (attempt ${i}/${attempts})`, { cmd: check.logCmd || check.cmd.slice(0, 200) });
        raw = await execRemote(ssh, check.cmd);
        verdict = check.validate(raw);
        if (verdict.ok || i === attempts) break;
        dbg.warn('PRECHECK', `${check.name}: FAIL on attempt ${i}/${attempts}, retrying`, { detail: verdict.detail });
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      results.push({ name: check.name, ...verdict, exitCode: raw.code });
      dbg.info('PRECHECK', `${check.name}: ${verdict.ok ? 'OK' : 'FAIL'}`, {
        detail: verdict.detail, exit: raw.code,
        stdout: raw.stdout.slice(-300), stderr: raw.stderr.slice(-300),
      });
      if (!verdict.ok) {
        const err = new Error(`Precheck GAGAL (${check.name}): ${verdict.detail}`);
        err.code = 'PRECHECK_' + check.name.toUpperCase();
        err.results = results;
        throw err;
      }
    }
    results.push({
      name: 'iso_checksum', ok: true, skipped: true, exitCode: null,
      detail: target.checksum
        ? `Checksum ${target.checksum.type} tersedia, tetapi full-hash sengaja tidak dijalankan agar ISO tidak didownload dua kali. Integritas transport dilindungi HTTPS dan image divalidasi lagi oleh Windows finalizer.`
        : 'Sumber tidak mempublikasikan checksum; full image tetap hanya didownload satu kali oleh installer.',
    });
    return { ok: true, results, localIsoPath: null, integrityMode: 'bounded-signature-probe + Windows-local-finalizer' };
  } finally {
    try { ssh.dispose(); } catch (_) {}
  }
}

function summarizeTarget(target) {
  return {
    windowsVersion: target.displayName,
    imageName:      target.imageName,
    isoUrl:         target.isoUrl,
    isoSource:      target.source,
    isoFilename:    target.filename,
    isoSizeMb:      target.sizeBytes ? Math.round(target.sizeBytes / 1024 / 1024) : null,
    isoEnv:         target.isoEnv,
    imageEnv:       target.imageEnv || null,
    archiveId:      target.archiveId || null,
    isoLanguage:    target.language || null,
    checksumType:   target.checksum ? target.checksum.type : null,
    checksumSource: target.checksum ? target.checksum.source : null,
  };
}

module.exports = {
  WINDOWS_MATRIX,
  DEFAULT_ENTRY,
  resolveEntry,
  resolveWindowsTarget,
  resolveArchiveOrgIsoUrl,
  precheckOnVps,
  summarizeTarget,
  validateWindowsVersionMapping,
  REINSTALL_SCRIPT_URL,
  // Exported for unit testing (BUG #1 / BUG #2 fixes) — not part of the
  // public integration surface used by rdpOrchestrator.js.
  normalizeLangToken,
  filterIsosByLanguage,
  normalizeFilenameToken,
  filterIsosByFilenameRules,
  detectLanguagesPresent,
  extractChecksum,
  SERVER_DESKTOP_DEFAULTS,
  normalizeServerDesktopImageName,
  validateServerDesktopImageContract,
  ARCHIVE_ORG_BASE,
};
