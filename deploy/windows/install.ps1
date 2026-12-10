#Requires -RunAsAdministrator
<#
 Installs the Palmdeck connector as a Windows Service + tray app.
 NOT YET RUN on a real Windows machine: test it in the Windows VM first (see README.md in this folder).

 Usage (from an elevated PowerShell, after running publish.ps1):
   .\install.ps1 -BackendUrl https://hirock.themidst.xyz
   .\install.ps1 -BackendUrl http://127.0.0.1:3100 -ApprovedFolders "C:\Users\me\Downloads","C:\Users\me\Documents"
#>
param(
  [Parameter(Mandatory)][string]$BackendUrl,
  [string[]]$ApprovedFolders,
  [string]$InstallDir = "$env:ProgramFiles\Palmdeck",
  # Inside the release zip the programs sit next to this script; in a source checkout they are in .\publish. (Default set below the param
  # block: in Windows PowerShell 5.1 $PSScriptRoot is EMPTY inside param defaults. Found by the first real Windows run.)
  [string]$PublishDir,
  [switch]$RequireSigned   # refuse unsigned programs (use for anything you did not build yourself)
)
$ErrorActionPreference = 'Stop'
$root = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
if (-not $PublishDir) { $PublishDir = if (Test-Path (Join-Path $root 'service')) { $root } else { Join-Path $root 'publish' } }
. (Join-Path $root 'lib.ps1')
if (-not [Environment]::Is64BitOperatingSystem) { throw "Palmdeck needs 64-bit Windows." }

# Rule: remote connections must be encrypted. Plain http is only for this very machine.
if (-not (Test-BackendUrl $BackendUrl)) {
  throw "BackendUrl must start with https:// (plain http is only allowed for localhost)."
}
foreach ($d in 'service','tray') { if (-not (Test-Path (Join-Path $PublishDir $d))) { throw "Missing $PublishDir\$d. Run publish.ps1 (or unzip the release package) first." } }

# 1. Are these the files that were released? (A release package carries SHA256SUMS; compare it to the zip's published hash too.)
if (Test-Path (Join-Path $PublishDir 'SHA256SUMS')) {
  $bad = Test-HashFile $PublishDir
  if ($bad.Count -gt 0) { throw "These files do not match SHA256SUMS, nothing was installed:`n  $($bad -join "`n  ")" }
  Write-Host "Checked every file against SHA256SUMS: OK."
} else {
  Write-Warning "No SHA256SUMS here: this is a development build, its contents are not verified."
}
# 2. Who signed them?
foreach ($exe in 'service\Palmdeck.Service.exe', 'tray\Palmdeck.Tray.exe') {
  $sig = Get-AuthenticodeSignature -LiteralPath (Join-Path $PublishDir $exe)
  if ($sig.Status -eq 'Valid') { Write-Host "$exe signed by: $($sig.SignerCertificate.Subject)" }
  elseif ($RequireSigned) { throw "$exe is not validly signed ($($sig.Status)); refusing because of -RequireSigned." }
  else { Write-Warning "$exe is NOT signed (fine for your own test VM; do not hand this to other people)." }
}

# A service runs as SYSTEM, so "my Downloads" must be spelled out: the folders of the person who installed it.
if (-not $ApprovedFolders) {
  $ApprovedFolders = 'Downloads','Documents','Desktop' | ForEach-Object { Join-Path $env:USERPROFILE $_ }
}
$ApprovedFolders = $ApprovedFolders | Where-Object { Test-Path $_ }
if ($ApprovedFolders.Count -eq 0) { Write-Warning "No approved folders exist; file actions will find nothing." }

# Stop an existing install first (upgrade).
$svc = Get-Service PalmdeckConnector -ErrorAction SilentlyContinue
if ($svc) { Stop-Service PalmdeckConnector -Force; Start-Sleep 2 }
Get-Process Palmdeck.Tray -ErrorAction SilentlyContinue | Stop-Process -Force

New-Item -ItemType Directory -Force $InstallDir | Out-Null
Copy-Item (Join-Path $PublishDir 'service') (Join-Path $InstallDir 'service') -Recurse -Force
Copy-Item (Join-Path $PublishDir 'tray')    (Join-Path $InstallDir 'tray')    -Recurse -Force

# Device key + paired identity live here. Only SYSTEM and Administrators may read it; normal users may not.
$data = Join-Path $env:ProgramData 'Palmdeck'
New-Item -ItemType Directory -Force $data | Out-Null
icacls $data /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "BUILTIN\Administrators:(OI)(CI)F" | Out-Null

# Settings the service reads (machine scope; NOT secrets).
[Environment]::SetEnvironmentVariable('PALMDECK_URL', $BackendUrl, 'Machine')
[Environment]::SetEnvironmentVariable('PALMDECK_APPROVED_FOLDERS', ($ApprovedFolders -join ';'), 'Machine')

if (-not $svc) {
  New-Service -Name PalmdeckConnector -DisplayName 'Palmdeck Connector' `
    -Description 'Lets your Palmdeck phone app control this PC, only with the permissions you choose.' `
    -BinaryPathName "`"$InstallDir\service\Palmdeck.Service.exe`"" -StartupType Automatic | Out-Null
}
# Restart automatically if it ever crashes.
sc.exe failure PalmdeckConnector reset= 86400 actions= restart/5000/restart/5000/restart/30000 | Out-Null

if (Test-Path (Join-Path $PublishDir 'VERSION')) { Copy-Item (Join-Path $PublishDir 'VERSION') (Join-Path $InstallDir 'VERSION') -Force }

# Tray icon at every login.
Set-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'PalmdeckTray' -Value "`"$InstallDir\tray\Palmdeck.Tray.exe`""

Start-Service PalmdeckConnector
Write-Host "Installed. Service state: $((Get-Service PalmdeckConnector).Status)"
Write-Host "No inbound firewall ports are opened: the connector only connects OUT to $BackendUrl."
Write-Host "Sign out and in (or run $InstallDir\tray\Palmdeck.Tray.exe as your normal user), then use the tray icon: 'Pair this PC with my phone…'"
