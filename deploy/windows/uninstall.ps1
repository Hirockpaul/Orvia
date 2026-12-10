#Requires -RunAsAdministrator
<# Removes the service, the tray autostart and the program files. Add -RemoveData to ALSO delete the device key
   and paired identity. Remember to revoke the PC from the phone app too. #>
param([string]$InstallDir = "$env:ProgramFiles\Palmdeck", [switch]$RemoveData)
$ErrorActionPreference = 'Continue'
Get-Process Palmdeck.Tray -ErrorAction SilentlyContinue | Stop-Process -Force
if (Get-Service PalmdeckConnector -ErrorAction SilentlyContinue) {
  Stop-Service PalmdeckConnector -Force; sc.exe delete PalmdeckConnector | Out-Null
}
Remove-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'PalmdeckTray' -ErrorAction SilentlyContinue
[Environment]::SetEnvironmentVariable('PALMDECK_URL', $null, 'Machine')
[Environment]::SetEnvironmentVariable('PALMDECK_APPROVED_FOLDERS', $null, 'Machine')
Remove-Item $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
if ($RemoveData) { Remove-Item (Join-Path $env:ProgramData 'Palmdeck') -Recurse -Force -ErrorAction SilentlyContinue }
Write-Host "Uninstalled. Access ends as soon as the PC is revoked in the phone app."
