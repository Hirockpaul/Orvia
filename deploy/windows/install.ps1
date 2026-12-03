#Requires -RunAsAdministrator
<#
 Installs the Orvia connector as a Windows Service + tray app.
 NOT YET RUN on a real Windows machine: test it in the Windows VM first (see README.md in this folder).

 Usage (from an elevated PowerShell, after running publish.ps1):
   .\install.ps1 -BackendUrl https://hirock.themidst.xyz
   .\install.ps1 -BackendUrl http://127.0.0.1:3100 -ApprovedFolders "C:\Users\me\Downloads","C:\Users\me\Documents"
#>
param(
  [Parameter(Mandatory)][string]$BackendUrl,
  [string[]]$ApprovedFolders,
  [string]$InstallDir = "$env:ProgramFiles\Orvia",
  [string]$PublishDir = (Join-Path $PSScriptRoot "publish")
)
$ErrorActionPreference = 'Stop'

# Rule: remote connections must be encrypted. Plain http is only for this very machine.
if ($BackendUrl -notmatch '^https://' -and $BackendUrl -notmatch '^http://(127\.0\.0\.1|localhost)(:\d+)?(/|$)') {
  throw "BackendUrl must start with https:// (plain http is only allowed for localhost)."
}
foreach ($d in 'service','tray') { if (-not (Test-Path (Join-Path $PublishDir $d))) { throw "Missing $PublishDir\$d. Run publish.ps1 first." } }

# A service runs as SYSTEM, so "my Downloads" must be spelled out: the folders of the person who installed it.
if (-not $ApprovedFolders) {
  $ApprovedFolders = 'Downloads','Documents','Desktop' | ForEach-Object { Join-Path $env:USERPROFILE $_ }
}
$ApprovedFolders = $ApprovedFolders | Where-Object { Test-Path $_ }
if ($ApprovedFolders.Count -eq 0) { Write-Warning "No approved folders exist; file actions will find nothing." }

# Stop an existing install first (upgrade).
$svc = Get-Service OrviaConnector -ErrorAction SilentlyContinue
if ($svc) { Stop-Service OrviaConnector -Force; Start-Sleep 2 }
Get-Process Orvia.Tray -ErrorAction SilentlyContinue | Stop-Process -Force

New-Item -ItemType Directory -Force $InstallDir | Out-Null
Copy-Item (Join-Path $PublishDir 'service') (Join-Path $InstallDir 'service') -Recurse -Force
Copy-Item (Join-Path $PublishDir 'tray')    (Join-Path $InstallDir 'tray')    -Recurse -Force

# Device key + paired identity live here. Only SYSTEM and Administrators may read it; normal users may not.
$data = Join-Path $env:ProgramData 'Orvia'
New-Item -ItemType Directory -Force $data | Out-Null
icacls $data /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "BUILTIN\Administrators:(OI)(CI)F" | Out-Null

# Settings the service reads (machine scope; NOT secrets).
[Environment]::SetEnvironmentVariable('ORVIA_URL', $BackendUrl, 'Machine')
[Environment]::SetEnvironmentVariable('ORVIA_APPROVED_FOLDERS', ($ApprovedFolders -join ';'), 'Machine')

if (-not $svc) {
  New-Service -Name OrviaConnector -DisplayName 'Orvia Connector' `
    -Description 'Lets your Orvia phone app control this PC, only with the permissions you choose.' `
    -BinaryPathName "`"$InstallDir\service\Orvia.Service.exe`"" -StartupType Automatic | Out-Null
}
# Restart automatically if it ever crashes.
sc.exe failure OrviaConnector reset= 86400 actions= restart/5000/restart/5000/restart/30000 | Out-Null

# Tray icon at every login.
Set-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'OrviaTray' -Value "`"$InstallDir\tray\Orvia.Tray.exe`""

Start-Service OrviaConnector
Write-Host "Installed. Service state: $((Get-Service OrviaConnector).Status)"
Write-Host "No inbound firewall ports are opened: the connector only connects OUT to $BackendUrl."
Write-Host "Sign out and in (or run $InstallDir\tray\Orvia.Tray.exe as your normal user), then use the tray icon: 'Pair this PC with my phone…'"
