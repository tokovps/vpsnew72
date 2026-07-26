const { NodeSSH } = require('node-ssh');
const { rdpHandshake, tcpProbe } = require('./rdpValidator');
const cfg = require('./rdpConfig');

const LINUX_RDP_MATRIX = [
  {
    keys: ['ubuntu 22.04', 'ubuntu 22', '22.04'],
    displayName: 'Ubuntu 22.04 LTS',
    osFamily: 'Ubuntu',
    osVersion: '22.04',
    desktop: 'XFCE',
  },
  {
    keys: ['ubuntu 24.04', 'ubuntu 24', '24.04'],
    displayName: 'Ubuntu 24.04 LTS',
    osFamily: 'Ubuntu',
    osVersion: '24.04',
    desktop: 'XFCE',
  },
];

const DEFAULT_LINUX_RDP_VERSIONS = LINUX_RDP_MATRIX.map((entry) => entry.displayName);

function resolveLinuxTarget(label = '') {
  const normalized = String(label || '').trim().toLowerCase();
  const entry = LINUX_RDP_MATRIX.find((item) => item.keys.some((key) => normalized.includes(key)));
  if (!entry) {
    const err = new Error(
      `Linux RDP version "${label || '(kosong)'}" tidak didukung. ` +
      `Versi aktif: ${DEFAULT_LINUX_RDP_VERSIONS.join(', ')}.`,
    );
    err.code = 'LINUX_RDP_VERSION_UNSUPPORTED';
    throw err;
  }
  return { ...entry };
}

function validateLinuxRdpPassword(password = '') {
  const value = String(password || '');
  const errors = [];
  if (value.length < 12) errors.push('length<12');
  if (/\r|\n|\0/.test(value)) errors.push('control-character');
  return { ok: errors.length === 0, errors };
}

function buildInstallScript({ username = 'rdpuser', password, rdpPort = cfg.RDP_PORT } = {}) {
  if (!/^[a-z_][a-z0-9_-]{0,30}$/.test(username)) {
    const err = new Error(`Username Linux RDP tidak valid: ${username}`);
    err.code = 'LINUX_RDP_USERNAME_INVALID';
    throw err;
  }
  const pwdCheck = validateLinuxRdpPassword(password);
  if (!pwdCheck.ok) {
    const err = new Error(`Password Linux RDP tidak valid: ${pwdCheck.errors.join(', ')}`);
    err.code = 'LINUX_RDP_PASSWORD_INVALID';
    throw err;
  }
  const passwordB64 = Buffer.from(String(password), 'utf8').toString('base64');
  const port = Number(rdpPort) || 3389;

  return `#!/usr/bin/env bash
set -Eeuo pipefail
export DEBIAN_FRONTEND=noninteractive
RDP_USER='${username}'
RDP_PORT='${port}'
RDP_PASSWORD="$(printf '%s' '${passwordB64}' | base64 -d)"
cleanup_secret() {
  RDP_PASSWORD=''
  rm -f /tmp/rdp-pam-check.log "$0"
}
trap cleanup_secret EXIT

if ! command -v apt-get >/dev/null 2>&1; then
  echo 'ERROR: Linux RDP installer saat ini hanya mendukung image Ubuntu/Debian berbasis apt.' >&2
  exit 31
fi

apt-get update -y
apt-get install -y --no-install-recommends \
  xfce4 xfce4-goodies xrdp xorgxrdp dbus-x11 sudo ssl-cert ufw pamtester

if ! id -u "$RDP_USER" >/dev/null 2>&1; then
  useradd -m -s /bin/bash "$RDP_USER"
fi
printf '%s:%s\n' "$RDP_USER" "$RDP_PASSWORD" | chpasswd
usermod -aG sudo "$RDP_USER"
adduser xrdp ssl-cert >/dev/null 2>&1 || true

printf '%s\n' 'startxfce4' > "/home/$RDP_USER/.xsession"
printf '%s\n' 'startxfce4' > "/home/$RDP_USER/.Xclients"
chmod 700 "/home/$RDP_USER/.Xclients"
chown -R "$RDP_USER:$RDP_USER" "/home/$RDP_USER"

sed -ri "s/^port=.*/port=$RDP_PORT/" /etc/xrdp/xrdp.ini
sed -ri 's/^#?AllowRootLogin=.*/AllowRootLogin=false/' /etc/xrdp/sesman.ini || true
systemctl enable xrdp
systemctl restart xrdp

ufw allow "$RDP_PORT/tcp" >/dev/null 2>&1 || true

# Verify the exact password through PAM, not merely that the account exists.
printf '%s\n' "$RDP_PASSWORD" | pamtester login "$RDP_USER" authenticate >/tmp/rdp-pam-check.log 2>&1
systemctl is-active --quiet xrdp
ss -lnt | awk '{print $4}' | grep -Eq "[:.]$RDP_PORT$"

printf '__LINUX_RDP_READY__ user=%s port=%s desktop=XFCE\n' "$RDP_USER" "$RDP_PORT"
`;
}

async function installLinuxRdp(host, sshCredentials, target, {
  username = 'rdpuser',
  password,
  rdpPort = cfg.RDP_PORT,
  timeoutSeconds = Number(process.env.LINUX_RDP_INSTALL_TIMEOUT_SECONDS || 2700),
  onLog = () => {},
  debug = console,
} = {}) {
  const script = buildInstallScript({ username, password, rdpPort });
  const encoded = Buffer.from(script, 'utf8').toString('base64');
  const ssh = new NodeSSH();
  await ssh.connect({
    host,
    port: 22,
    username: sshCredentials.username || 'root',
    password: sshCredentials.password,
    privateKey: sshCredentials.privateKey || undefined,
    readyTimeout: cfg.SSH_CONNECT_TIMEOUT_MS,
  });
  const command = `printf '%s' '${encoded}' | base64 -d >/root/install-linux-rdp.sh && chmod 700 /root/install-linux-rdp.sh && timeout ${Math.max(600, timeoutSeconds)} bash /root/install-linux-rdp.sh`;
  let combined = '';
  try {
    const result = await ssh.execCommand(command, {
      execOptions: { pty: false },
      onStdout: (buf) => { const text = buf.toString(); combined += text; onLog(text); },
      onStderr: (buf) => { const text = buf.toString(); combined += text; onLog(text); },
    });
    if (result.stdout) combined += result.stdout;
    if (result.stderr) combined += result.stderr;
    if (result.code !== 0 || !combined.includes('__LINUX_RDP_READY__')) {
      const err = new Error(
        `Instalasi Linux RDP gagal (exit=${result.code}). Log: ${combined.slice(-1400)}`,
      );
      err.code = result.code === 124 ? 'LINUX_RDP_INSTALL_TIMEOUT' : 'LINUX_RDP_INSTALL_FAILED';
      err.log = combined;
      throw err;
    }
    debug.info && debug.info('LINUX_RDP_INSTALL', 'Linux desktop + XRDP installed', {
      host, target: target.displayName, username, rdpPort,
    });
    return { ok: true, log: combined, username, password, rdpPort, target };
  } finally {
    try { ssh.dispose(); } catch (_) {}
  }
}

async function validateLinuxRdpReady(host, {
  rdpPort = cfg.RDP_PORT,
  attempts = Number(process.env.LINUX_RDP_VALIDATE_ATTEMPTS || 18),
  intervalMs = Number(process.env.LINUX_RDP_VALIDATE_INTERVAL_MS || 10000),
  stableRequired = Number(process.env.LINUX_RDP_STABLE_REQUIRED || 3),
  onCheck = () => {},
  debug = console,
} = {}) {
  let stableCount = 0;
  let last = { portOpen: false, handshake: false, sshOpen: false };
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const [portOpen, sshOpen] = await Promise.all([
      tcpProbe(host, rdpPort, 5000),
      tcpProbe(host, 22, 3000),
    ]);
    const handshake = portOpen ? await rdpHandshake(host, rdpPort, 7000) : false;
    last = { portOpen, handshake, sshOpen };
    stableCount = portOpen && handshake ? stableCount + 1 : 0;
    onCheck({ attempt, attempts, stableCount, stableRequired, ...last });
    debug.info && debug.info('LINUX_RDP_VALIDATE', `attempt=${attempt} stable=${stableCount}/${stableRequired}`, last);
    if (stableCount >= stableRequired) {
      return { ok: true, state: { ...last, stableCount, stableRequired } };
    }
    if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return { ok: false, reason: 'timeout', state: { ...last, stableCount, stableRequired } };
}

module.exports = {
  LINUX_RDP_MATRIX,
  DEFAULT_LINUX_RDP_VERSIONS,
  resolveLinuxTarget,
  validateLinuxRdpPassword,
  buildInstallScript,
  installLinuxRdp,
  validateLinuxRdpReady,
};
