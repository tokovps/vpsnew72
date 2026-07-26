'use strict';

// Per-order Windows finalizer assets. The PowerShell payload is deliberately
// stored in a separate file: embedding it in `powershell -EncodedCommand`
// exceeds cmd.exe's command-line limit and can silently truncate the script.
const BAT_FILENAME = 'windows-rdp-finalize.bat';
const PS1_FILENAME = 'windows-rdp-finalize.ps1';
const PATCH_MARKER = 'PATCH-MARKER:windows-rdp-finalize-v3-after-network';
const IMAGE_PATCH_MARKER = 'PATCH-MARKER:rdp-server-desktop-image-v1';
const IMAGE_ERROR_FILE = '/rdp-image-selection-error';

// Inject at the LAST safe point inside modify_windows(): immediately before
// upstream chooses SetupComplete vs machine-startup GPO. At this point all
// resize/network/password helper BATs have already been appended to `bats`.
const FINAL_INSERT_ANCHOR_RE = /(^[ \t]*if\s+\$use_gpo;\s*then\s*$)/m;

function functionSlice(text, name) {
  const start = text.indexOf(`${name}() {`);
  if (start < 0) return null;
  const tail = text.slice(start);
  const close = /^}\s*$/m.exec(tail);
  if (!close) return null;
  const end = start + close.index + close[0].length;
  return { start, end, body: text.slice(start, end) };
}

function buildInsertedBlock(indent) {
  return (
    `${indent}# Per-order Windows RDP credential/service finalizer (local mirror)\n` +
    `${indent}# ${PATCH_MARKER}\n` +
    `${indent}download $confhome/${PS1_FILENAME} $os_dir/${PS1_FILENAME}\n` +
    `${indent}download $confhome/${BAT_FILENAME} $os_dir/${BAT_FILENAME}\n` +
    `${indent}bats="$bats ${BAT_FILENAME}"\n\n`
  );
}

function applyFinalizerPatch(text) {
  if (text.includes(PATCH_MARKER)) {
    return { patched: text, applied: true, reason: 'finalizer already patched' };
  }
  const fn = functionSlice(text, 'modify_windows');
  if (!fn) return { patched: text, applied: false, reason: 'modify_windows() not found or could not be bounded' };
  if (!fn.body.includes('windows-set-netconf-') || !fn.body.includes('if $use_gpo; then')) {
    return { patched: text, applied: false, reason: 'safe final insertion anchor missing' };
  }
  const match = FINAL_INSERT_ANCHOR_RE.exec(fn.body);
  if (!match) return { patched: text, applied: false, reason: 'if $use_gpo anchor not found inside modify_windows()' };
  const indent = (/^([ \t]*)/.exec(match[1]) || [null, '    '])[1];
  const globalInsertAt = fn.start + match.index;
  const patched = text.slice(0, globalInsertAt) + buildInsertedBlock(indent) + text.slice(globalInsertAt);

  const patchedFn = functionSlice(patched, 'modify_windows');
  const idxNetwork = patchedFn && patchedFn.body.lastIndexOf('windows-set-netconf-');
  const idxPs1 = patchedFn && patchedFn.body.indexOf(PS1_FILENAME);
  const idxBat = patchedFn && patchedFn.body.indexOf(BAT_FILENAME);
  const idxGpo = patchedFn && patchedFn.body.indexOf('if $use_gpo; then');
  if (!patchedFn || idxNetwork < 0 || idxPs1 <= idxNetwork || idxBat <= idxPs1 || idxGpo <= idxBat) {
    return { patched: text, applied: false, reason: 'finalizer postcondition failed' };
  }
  return { patched, applied: true, reason: 'finalizer inserted after network scripts' };
}

// Upstream obtains the WIM labels with `wiminfo` and then compares the caller's
// --image-name with grep -Fix. The old bot sent SERVERSTANDARD, which is an
// EditionID rather than the WIM display Name. After reboot Alpine therefore
// reached the interactive /image-name prompt and waited forever.
//
// This patch resolves Server 2019/2022/2025 against the labels that are ACTUALLY
// present in install.wim. It deliberately selects Standard + Desktop Experience
// and works for both retail media and Evaluation media, whose label contains an
// extra "Evaluation" word. If no safe desktop image exists it writes a machine-
// readable marker and exits instead of waiting for impossible interactive input.
function buildServerImageBlock(indent) {
  return [
    `${indent}# ${IMAGE_PATCH_MARKER}`,
    `${indent}rm -f ${IMAGE_ERROR_FILE}`,
    `${indent}case "$image_name" in`,
    `${indent}    *"Windows Server 2019"*) rdp_server_year=2019 ;;`,
    `${indent}    *"Windows Server 2022"*) rdp_server_year=2022 ;;`,
    `${indent}    *"Windows Server 2025"*) rdp_server_year=2025 ;;`,
    `${indent}    *) rdp_server_year= ;;`,
    `${indent}esac`,
    `${indent}if [ -n "$rdp_server_year" ]; then`,
    `${indent}    rdp_server_image=$(printf '%s\\n' "$all_image_names" \\`,
    `${indent}        | grep -iF "Windows Server $rdp_server_year" \\`,
    `${indent}        | grep -i 'Standard' \\`,
    `${indent}        | grep -iF '(Desktop Experience)' \\`,
    `${indent}        | grep -iv 'Datacenter' \\`,
    `${indent}        | head -1 || true)`,
    `${indent}    if [ -n "$rdp_server_image" ]; then`,
    `${indent}        info false "RDP image resolver: $image_name -> $rdp_server_image"`,
    `${indent}        image_name=$rdp_server_image`,
    `${indent}    else`,
    `${indent}        {`,
    `${indent}            echo "code=RDP_SERVER_DESKTOP_IMAGE_NOT_FOUND"`,
    `${indent}            echo "requested=$image_name"`,
    `${indent}            echo "year=$rdp_server_year"`,
    `${indent}            printf 'available=%s\\n' "$all_image_names"`,
    `${indent}        } >${IMAGE_ERROR_FILE}`,
    `${indent}        error "No Standard Desktop Experience image found for Windows Server $rdp_server_year"`,
    `${indent}        cat ${IMAGE_ERROR_FILE} >&2`,
    `${indent}        exit 86`,
    `${indent}    fi`,
    `${indent}fi`,
    '',
  ].join('\n');
}

function applyServerImagePatch(text) {
  if (text.includes(IMAGE_PATCH_MARKER)) {
    return { patched: text, applied: true, reason: 'server image resolver already patched' };
  }
  const anchor = '    if [ "$image_count" = 1 ]; then';
  const at = text.indexOf(anchor);
  if (at < 0) {
    return { patched: text, applied: false, reason: 'wim image_count selection anchor not found' };
  }
  const patched = text.slice(0, at) + buildServerImageBlock('    ') + text.slice(at);
  const markerAt = patched.indexOf(IMAGE_PATCH_MARKER);
  const namesAt = patched.lastIndexOf('all_image_names=', markerAt);
  const exactAt = patched.indexOf('grep -Fix "$image_name"', markerAt);
  if (markerAt < 0 || namesAt < 0 || exactAt <= markerAt || !patched.includes(IMAGE_ERROR_FILE)) {
    return { patched: text, applied: false, reason: 'server image resolver postcondition failed' };
  }
  return { patched, applied: true, reason: 'server 2019/2022/2025 desktop WIM resolver inserted' };
}

function applyRdpCompatPatch(transShText) {
  if (typeof transShText !== 'string') {
    return { patched: transShText, applied: false, reason: 'upstream trans.sh is not text' };
  }
  const image = applyServerImagePatch(transShText);
  if (!image.applied) return image;
  const finalizer = applyFinalizerPatch(image.patched);
  if (!finalizer.applied) return finalizer;
  return {
    patched: finalizer.patched,
    applied: true,
    reason: `${image.reason}; ${finalizer.reason}`,
  };
}

module.exports = {
  BAT_FILENAME,
  PS1_FILENAME,
  PATCH_MARKER,
  IMAGE_PATCH_MARKER,
  IMAGE_ERROR_FILE,
  applyRdpCompatPatch,
};
