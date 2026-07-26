'use strict';

const { PS1_FILENAME } = require('./confhomeMirror/transShPatch');

function psSingleQuote(value) {
  return String(value == null ? '' : value).replace(/'/g, "''");
}

function buildPowerShell({ password, rdpPort = 3389, callbackUrl, maxMinutes = 12 }) {
  const pwd = psSingleQuote(password);
  const callback = psSingleQuote(callbackUrl);
  const port = Number(rdpPort) || 3389;
  const minutes = Math.max(4, Math.min(30, Number(maxMinutes) || 12));

  return String.raw`$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Password = '${pwd}'
$RdpPort = ${port}
$CallbackUrl = '${callback}'
$Root = Join-Path $env:ProgramData 'RdpReady'
$Log = Join-Path $Root 'finalize.log'
$ProofMarker = Join-Path $Root 'proof.accepted'
$CertificateRepairCountFile = Join-Path $Root 'certificate-repair.count'
$Launcher = Join-Path $env:SystemDrive 'windows-rdp-finalize.bat'
New-Item -ItemType Directory -Force -Path $Root | Out-Null

$LockHandle = $null
$LockFile = Join-Path $Root 'guard.lock'
try {
  $LockHandle = [System.IO.File]::Open(
    $LockFile,
    [System.IO.FileMode]::OpenOrCreate,
    [System.IO.FileAccess]::ReadWrite,
    [System.IO.FileShare]::None
  )
} catch { exit 0 }

function Write-ReadyLog([string]$Message) {
  try { Add-Content -LiteralPath $Log -Value (('[{0:u}] {1}' -f (Get-Date), $Message)) } catch { }
}

$native = @"
using System;
using System.IO;
using System.Net.Security;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Authentication;
using System.Security.Cryptography.X509Certificates;

public static class RdpCredentialVerifier {
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool LogonUser(string username, string domain, string password, int logonType, int logonProvider, out IntPtr token);
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool CloseHandle(IntPtr token);
}

public static class RdpTlsVerifier {
  public static string LastError = "";

  private static bool AcceptCertificate(object sender, X509Certificate certificate, X509Chain chain, SslPolicyErrors errors) {
    return true;
  }

  private static bool ReadExact(Stream stream, byte[] buffer, int offset, int count) {
    int total = 0;
    while (total < count) {
      int read = stream.Read(buffer, offset + total, count - total);
      if (read <= 0) return false;
      total += read;
    }
    return true;
  }

  public static bool Test(string host, int port) {
    TcpClient client = null;
    SslStream ssl = null;
    try {
      LastError = "";
      client = new TcpClient();
      IAsyncResult pending = client.BeginConnect(host, port, null, null);
      if (!pending.AsyncWaitHandle.WaitOne(8000)) {
        LastError = "connect-timeout";
        client.Close();
        return false;
      }
      client.EndConnect(pending);
      client.ReceiveTimeout = 8000;
      client.SendTimeout = 8000;
      NetworkStream stream = client.GetStream();
      byte[] request = new byte[] {
        0x03,0x00,0x00,0x13,0x0e,0xe0,0x00,0x00,0x00,0x00,0x00,
        0x01,0x00,0x08,0x00,0x0b,0x00,0x00,0x00
      };
      stream.Write(request, 0, request.Length);
      stream.Flush();

      byte[] header = new byte[4];
      if (!ReadExact(stream, header, 0, header.Length)) { LastError = "short-tpkt-header"; return false; }
      if (header[0] != 0x03 || header[1] != 0x00) { LastError = "invalid-tpkt"; return false; }
      int length = (header[2] << 8) | header[3];
      if (length < 11 || length > 4096) { LastError = "invalid-tpkt-length"; return false; }
      byte[] response = new byte[length];
      Buffer.BlockCopy(header, 0, response, 0, 4);
      if (!ReadExact(stream, response, 4, length - 4)) { LastError = "short-tpkt-body"; return false; }
      if (response[5] != 0xd0) { LastError = "x224-confirm-missing"; return false; }
      if (length < 19) return true;
      if (response[11] == 0x03) { LastError = "rdp-neg-failure"; return false; }
      if (response[11] != 0x02) { LastError = "rdp-neg-response-missing"; return false; }
      int selected = response[15] | (response[16] << 8) | (response[17] << 16) | (response[18] << 24);
      if (selected == 0) return true;
      if (selected != 1 && selected != 2 && selected != 8) { LastError = "unsupported-protocol"; return false; }

      ssl = new SslStream(stream, false, new RemoteCertificateValidationCallback(AcceptCertificate));
      ssl.ReadTimeout = 8000;
      ssl.WriteTimeout = 8000;
      ssl.AuthenticateAsClient("localhost", null, SslProtocols.Tls | SslProtocols.Tls11 | SslProtocols.Tls12, false);
      if (!ssl.IsAuthenticated || !ssl.IsEncrypted) { LastError = "tls-not-authenticated"; return false; }
      return true;
    } catch (Exception ex) {
      LastError = ex.GetType().Name + ":" + ex.Message;
      return false;
    } finally {
      try { if (ssl != null) ssl.Close(); } catch { }
      try { if (client != null) client.Close(); } catch { }
    }
  }
}
"@
try { Add-Type -TypeDefinition $native -ErrorAction Stop } catch { }

function Get-BuiltinAdministratorName {
  $account = $null
  try {
    $account = Get-CimInstance Win32_UserAccount -Filter "LocalAccount=True" -ErrorAction Stop |
      Where-Object { [string]$_.SID -match '-500$' } | Select-Object -First 1
  } catch {
    try {
      $account = Get-WmiObject Win32_UserAccount -Filter "LocalAccount=True" -ErrorAction Stop |
        Where-Object { [string]$_.SID -match '-500$' } | Select-Object -First 1
    } catch { }
  }
  if ($account -and $account.Name) { return [string]$account.Name }
  return 'Administrator'
}

function Get-EditionInfo {
  $cv = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction SilentlyContinue
  $os = $null
  try { $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop }
  catch { try { $os = Get-WmiObject Win32_OperatingSystem -ErrorAction Stop } catch { } }
  return @{
    editionId = [string]$cv.EditionID
    productName = [string]$cv.ProductName
    installationType = [string]$cv.InstallationType
    displayVersion = [string]$(if ($cv.DisplayVersion) { $cv.DisplayVersion } else { $cv.ReleaseId })
    currentBuild = [string]$cv.CurrentBuildNumber
    osCaption = [string]$(if ($os) { $os.Caption } else { '' })
    windowsVersion = [string][Environment]::OSVersion.VersionString
  }
}

function Test-RdpHostCapable([hashtable]$Edition) {
  $combined = ('{0} {1} {2}' -f $Edition.editionId, $Edition.productName, $Edition.osCaption)
  if ($combined -match '(?i)\b(Home|Core|Starter)\b|CoreSingleLanguage|CoreCountrySpecific') { return $false }
  if ($combined -match '(?i)Windows Server|Professional|Pro\b|Enterprise|Education|IoT') { return $true }
  return $false
}

function Set-AdministratorReady([string]$AdminName) {
  $user = [ADSI]("WinNT://./{0},user" -f $AdminName)
  $user.SetPassword($Password)
  $flags = [int]$user.UserFlags.Value
  $user.UserFlags = ($flags -band (-bnot 2))
  $user.SetInfo()
  & net.exe user "$AdminName" /active:yes | Out-Null
  & net.exe user "$AdminName" /passwordchg:yes | Out-Null
  & net.exe accounts /maxpwage:unlimited | Out-Null
}

function Unlock-Administrator([string]$AdminName) {
  try {
    if (Get-Command Unlock-LocalUser -ErrorAction SilentlyContinue) {
      Unlock-LocalUser -Name $AdminName -ErrorAction SilentlyContinue
    }
  } catch { }
  try {
    $user = [ADSI]("WinNT://./{0},user" -f $AdminName)
    if ([bool]$user.IsAccountLocked) {
      $user.IsAccountLocked = $false
      $user.SetInfo()
    }
  } catch { }
}

function Get-RegDword([string]$Path, [string]$Name, [int]$Fallback = 0) {
  try {
    $item = Get-ItemProperty -LiteralPath $Path -Name $Name -ErrorAction Stop
    return [int]$item.$Name
  } catch { return $Fallback }
}

function Get-CertificateRepairCount {
  try {
    if (Test-Path -LiteralPath $CertificateRepairCountFile) {
      return [int](Get-Content -LiteralPath $CertificateRepairCountFile -ErrorAction Stop | Select-Object -First 1)
    }
  } catch { }
  return 0
}

function Repair-RdpCertificate {
  $count = Get-CertificateRepairCount
  if ($count -ge 2) {
    Write-ReadyLog ('RDP certificate repair skipped; max attempts reached count=' + $count)
    return $false
  }
  try {
    Set-Content -LiteralPath $CertificateRepairCountFile -Value ($count + 1) -Force
    Write-ReadyLog ('repairing RDP TLS certificate; attempt=' + ($count + 1))
    try { Stop-Service -Name TermService -Force -ErrorAction SilentlyContinue } catch { }
    Start-Sleep -Seconds 2
    try {
      Remove-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp' -Name SSLCertificateSHA1Hash -Force -ErrorAction SilentlyContinue
    } catch { }
    try {
      $rdpStore = 'Cert:\LocalMachine\Remote Desktop'
      if (Test-Path -LiteralPath $rdpStore) {
        Get-ChildItem -LiteralPath $rdpStore -ErrorAction SilentlyContinue |
          ForEach-Object { try { Remove-Item -LiteralPath $_.PSPath -Force -ErrorAction SilentlyContinue } catch { } }
      }
    } catch { }
    try { Start-Service -Name TermService -ErrorAction Stop } catch { }
    Start-Sleep -Seconds 10
    return $true
  } catch {
    Write-ReadyLog ('RDP certificate repair failed: ' + $_.Exception.Message)
    return $false
  }
}

function Test-RdpTlsLocal {
  try {
    $ok = [RdpTlsVerifier]::Test('127.0.0.1', $RdpPort)
    if (-not $ok) { Write-ReadyLog ('local RDP TLS failed: ' + [RdpTlsVerifier]::LastError) }
    return [bool]$ok
  } catch {
    Write-ReadyLog ('local RDP TLS verifier exception: ' + $_.Exception.Message)
    return $false
  }
}

function Test-RdpListener {
  try {
    $conn = Get-NetTCPConnection -State Listen -LocalPort $RdpPort -ErrorAction Stop | Select-Object -First 1
    if ($conn) { return [string]$conn.LocalAddress }
  } catch { }
  $pattern = ':${port}\s+.*LISTENING'
  $line = (& netstat.exe -ano -p tcp 2>$null | Select-String -Pattern $pattern | Select-Object -First 1)
  if ($line) { return 'netstat-listener' }
  return ''
}

function Set-RdpReady {
  $rdpTcpKey = 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp'
  $tsKey = 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server'
  $policyKey = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\Terminal Services'
  New-Item -Path $policyKey -Force | Out-Null

  $oldPort = 0
  $oldPort = Get-RegDword $rdpTcpKey 'PortNumber' 0
  New-ItemProperty -LiteralPath $tsKey -Name fDenyTSConnections -PropertyType DWord -Value 0 -Force | Out-Null
  New-ItemProperty -LiteralPath $policyKey -Name fDenyTSConnections -PropertyType DWord -Value 0 -Force | Out-Null
  New-ItemProperty -LiteralPath $rdpTcpKey -Name UserAuthentication -PropertyType DWord -Value 1 -Force | Out-Null
  New-ItemProperty -LiteralPath $rdpTcpKey -Name SecurityLayer -PropertyType DWord -Value 1 -Force | Out-Null
  New-ItemProperty -LiteralPath $rdpTcpKey -Name PortNumber -PropertyType DWord -Value $RdpPort -Force | Out-Null

  try {
    $setting = Get-WmiObject -Namespace 'root\cimv2\terminalservices' -Class Win32_TerminalServiceSetting -ErrorAction Stop
    if ($setting) { $setting.SetAllowTSConnections(1, 1) | Out-Null }
  } catch { }

  & sc.exe config TermService start= auto | Out-Null
  & netsh.exe advfirewall firewall delete rule name='RDP Bot Managed TCP' | Out-Null
  & netsh.exe advfirewall firewall delete rule name='RDP Bot Managed UDP' | Out-Null
  & netsh.exe advfirewall firewall add rule name='RDP Bot Managed TCP' dir=in action=allow protocol=TCP localport=$RdpPort profile=any enable=yes | Out-Null
  $tcpRc = $LASTEXITCODE
  & netsh.exe advfirewall firewall add rule name='RDP Bot Managed UDP' dir=in action=allow protocol=UDP localport=$RdpPort profile=any enable=yes | Out-Null
  $udpRc = $LASTEXITCODE
  try { Enable-NetFirewallRule -Name 'RemoteDesktop*' -ErrorAction SilentlyContinue | Out-Null } catch { }

  $service = Get-Service -Name TermService -ErrorAction Stop
  $listener = Test-RdpListener
  if ($service.Status -ne 'Running') {
    Start-Service -Name TermService -ErrorAction Stop
    Start-Sleep -Seconds 3
  } elseif (($oldPort -ne $RdpPort) -or (-not $listener)) {
    Restart-Service -Name TermService -Force -ErrorAction Stop
    Start-Sleep -Seconds 3
  }
  return (($tcpRc -eq 0) -and ($udpRc -eq 0))
}

function Test-TerminalPolicy {
  try {
    $deny = Get-RegDword 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server' 'fDenyTSConnections' 1
    $policy = Get-RegDword 'HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\Terminal Services' 'fDenyTSConnections' 1
    return (($deny -eq 0) -and ($policy -eq 0))
  } catch { return $false }
}

function Test-NetworkReady {
  try {
    $nic = Get-CimInstance Win32_NetworkAdapterConfiguration -Filter 'IPEnabled=True' -ErrorAction Stop |
      Where-Object { $_.IPAddress -and $_.DefaultIPGateway } | Select-Object -First 1
    return [bool]$nic
  } catch {
    try {
      $nic = Get-WmiObject Win32_NetworkAdapterConfiguration -Filter 'IPEnabled=True' -ErrorAction Stop |
        Where-Object { $_.IPAddress -and $_.DefaultIPGateway } | Select-Object -First 1
      return [bool]$nic
    } catch { return $false }
  }
}

function Test-Credential([string]$AdminName) {
  $token = [IntPtr]::Zero
  $ok = [RdpCredentialVerifier]::LogonUser($AdminName, $env:COMPUTERNAME, $Password, 2, 0, [ref]$token)
  if ($token -ne [IntPtr]::Zero) { [RdpCredentialVerifier]::CloseHandle($token) | Out-Null }
  return [bool]$ok
}

function Send-Proof([hashtable]$Payload) {
  $json = $Payload | ConvertTo-Json -Compress
  try {
    Invoke-RestMethod -Method Post -Uri $CallbackUrl -ContentType 'application/json' -Body $json -TimeoutSec 20 | Out-Null
    return $true
  } catch {
    try {
      $wc = New-Object System.Net.WebClient
      $wc.Headers['Content-Type'] = 'application/json'
      $wc.UploadString($CallbackUrl, 'POST', $json) | Out-Null
      return $true
    } catch {
      Write-ReadyLog ('callback failed: ' + $_.Exception.Message)
      return $false
    }
  }
}

$Deadline = (Get-Date).AddMinutes(${minutes})
$LastError = ''
$AdminName = Get-BuiltinAdministratorName
Write-ReadyLog ("guard started; administrator={0}; port={1}" -f $AdminName, $RdpPort)
Start-Sleep -Seconds 8
try {
  while ((Get-Date) -lt $Deadline) {
    try {
      $AdminName = Get-BuiltinAdministratorName
      $Edition = Get-EditionInfo
      $rdpHostCapable = Test-RdpHostCapable $Edition
      Set-AdministratorReady $AdminName
      Unlock-Administrator $AdminName
      $firewallReady = Set-RdpReady
      Start-Sleep -Seconds 4

      $account = [ADSI]("WinNT://./{0},user" -f $AdminName)
      $accountEnabled = (([int]$account.UserFlags.Value -band 2) -eq 0)
      Unlock-Administrator $AdminName
      $credentialVerified = Test-Credential $AdminName
      $service = Get-Service -Name TermService -ErrorAction Stop
      $termServiceRunning = ($service.Status -eq 'Running')
      $listenerAddress = Test-RdpListener
      $rdpListening = -not [string]::IsNullOrWhiteSpace($listenerAddress)
      $terminalPolicyReady = Test-TerminalPolicy
      $networkReady = Test-NetworkReady
      $rdpTlsLocalReady = Test-RdpTlsLocal
      if (-not $rdpTlsLocalReady) {
        if (Repair-RdpCertificate) {
          $service = Get-Service -Name TermService -ErrorAction Stop
          $termServiceRunning = ($service.Status -eq 'Running')
          $listenerAddress = Test-RdpListener
          $rdpListening = -not [string]::IsNullOrWhiteSpace($listenerAddress)
          $rdpTlsLocalReady = Test-RdpTlsLocal
        }
      } else {
        try { Remove-Item -LiteralPath $CertificateRepairCountFile -Force -ErrorAction SilentlyContinue } catch { }
      }

      Write-ReadyLog ("checks edition={0} hostCapable={1} account={2} credential={3} service={4} listener={5} firewall={6} policy={7} network={8} localTls={9}" -f $Edition.editionId, $rdpHostCapable, $accountEnabled, $credentialVerified, $termServiceRunning, $rdpListening, $firewallReady, $terminalPolicyReady, $networkReady, $rdpTlsLocalReady)
      $allReady = $rdpHostCapable -and $accountEnabled -and $credentialVerified -and $termServiceRunning -and $rdpListening -and $firewallReady -and $terminalPolicyReady -and $networkReady -and $rdpTlsLocalReady
      if ($allReady) {
        if (-not (Test-Path -LiteralPath $ProofMarker)) {
          $proof = @{
            status = 'ok'
            adminUsername = $AdminName
            accountEnabled = $true
            credentialVerified = $true
            termServiceRunning = $true
            rdpListening = $true
            firewallReady = $true
            terminalPolicyReady = $true
            networkReady = $true
            rdpHostCapable = $true
            rdpTlsLocalReady = $true
            rdpPort = $RdpPort
            listenerAddress = $listenerAddress
            computerName = $env:COMPUTERNAME
            windowsVersion = $Edition.windowsVersion
            osCaption = $Edition.osCaption
            editionId = $Edition.editionId
            productName = $Edition.productName
            installationType = $Edition.installationType
            displayVersion = $Edition.displayVersion
            currentBuild = $Edition.currentBuild
            checkedAt = (Get-Date).ToUniversalTime().ToString('o')
          }
          if (Send-Proof $proof) {
            Set-Content -LiteralPath $ProofMarker -Value (Get-Date).ToUniversalTime().ToString('o') -Force
            Write-ReadyLog 'proof accepted; persistent RDP guard remains installed'
          } else {
            Start-Sleep -Seconds 8
            continue
          }
        }
        try { Remove-Item -LiteralPath $Launcher -Force -ErrorAction SilentlyContinue } catch { }
        exit 0
      }
      if (-not $rdpHostCapable) { $LastError = ('Installed edition does not support RDP host: ' + $Edition.productName + ' / ' + $Edition.editionId) }
    } catch {
      $LastError = $_.Exception.Message
      Write-ReadyLog ('attempt failed: ' + $LastError)
    }
    Start-Sleep -Seconds 8
  }

  if (-not (Test-Path -LiteralPath $ProofMarker)) {
    try {
      $Edition = Get-EditionInfo
      Send-Proof @{
        status = 'failed'
        adminUsername = $AdminName
        accountEnabled = $false
        credentialVerified = $false
        termServiceRunning = $false
        rdpListening = $false
        firewallReady = $false
        terminalPolicyReady = $false
        networkReady = $false
        rdpHostCapable = (Test-RdpHostCapable $Edition)
        rdpTlsLocalReady = $false
        rdpPort = $RdpPort
        osCaption = $Edition.osCaption
        editionId = $Edition.editionId
        productName = $Edition.productName
        installationType = $Edition.installationType
        currentBuild = $Edition.currentBuild
        error = $(if ($LastError) { $LastError } else { 'Windows finalizer deadline reached without all readiness checks passing.' })
        checkedAt = (Get-Date).ToUniversalTime().ToString('o')
      } | Out-Null
    } catch { }
  }
  Write-ReadyLog 'guard timed out; scheduled task will retry automatically'
  exit 1
} finally {
  try { if ($LockHandle) { $LockHandle.Dispose() } } catch { }
}
`;
}

// SetupComplete/GPO launcher. Two SYSTEM tasks are registered:
//   • ONSTART: repairs RDP immediately after every reboot.
//   • MINUTE /MO 2: persistent guard that restores policy/firewall/service if
//     a Windows update or late setup phase changes them after initial success.
function buildWindowsFinalizeBat() {
  return [
    '@echo off',
    'setlocal EnableExtensions',
    'set "START_TASK=RdpBotFinalizeOnStart"',
    'set "GUARD_TASK=RdpBotRdpGuard"',
    `set "PS1=%SystemDrive%\\${PS1_FILENAME}"`,
    'set "LOG=%ProgramData%\\RdpReady\\launcher.log"',
    'if not exist "%ProgramData%\\RdpReady" mkdir "%ProgramData%\\RdpReady"',
    'echo [%DATE% %TIME%] registering persistent RDP finalizer and guard>>"%LOG%"',
    'if not exist "%PS1%" (echo [%DATE% %TIME%] ERROR missing %PS1%>>"%LOG%" & exit /b 91)',
    'set "RUN=powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File %PS1%"',
    'schtasks.exe /Create /TN "%START_TASK%" /SC ONSTART /RU SYSTEM /RL HIGHEST /F /TR "%RUN%" >>"%LOG%" 2>&1',
    'set "START_RC=%ERRORLEVEL%"',
    'schtasks.exe /Create /TN "%GUARD_TASK%" /SC MINUTE /MO 2 /RU SYSTEM /RL HIGHEST /F /TR "%RUN%" >>"%LOG%" 2>&1',
    'set "GUARD_RC=%ERRORLEVEL%"',
    'if "%GUARD_RC%"=="0" schtasks.exe /Run /TN "%GUARD_TASK%" >>"%LOG%" 2>&1',
    'if not "%GUARD_RC%"=="0" if "%START_RC%"=="0" schtasks.exe /Run /TN "%START_TASK%" >>"%LOG%" 2>&1',
    'if not "%GUARD_RC%"=="0" if not "%START_RC%"=="0" start "" /b powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%PS1%" >>"%LOG%" 2>&1',
    'echo [%DATE% %TIME%] launcher complete start_rc=%START_RC% guard_rc=%GUARD_RC%>>"%LOG%"',
    'exit /b 0',
    '',
  ].join('\r\n');
}

module.exports = { buildPowerShell, buildWindowsFinalizeBat };
