#Requires -RunAsAdministrator
<# Removes the service, the tray autostart and the program files. Add -RemoveData to ALSO delete the device key
   and paired identity. Remember to revoke the PC from the phone app too. #>
param([string]$InstallDir = "$env:ProgramFiles\Orvia", [switch]$RemoveData)
$ErrorActionPreference = 'Continue'
Get-Process Orvia.Tray -ErrorAction SilentlyContinue | Stop-Process -Force
if (Get-Service OrviaConnector -ErrorAction SilentlyContinue) {
  Stop-Service OrviaConnector -Force; sc.exe delete OrviaConnector | Out-Null
}
Remove-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'OrviaTray' -ErrorAction SilentlyContinue
[Environment]::SetEnvironmentVariable('ORVIA_URL', $null, 'Machine')
[Environment]::SetEnvironmentVariable('ORVIA_APPROVED_FOLDERS', $null, 'Machine')
Remove-Item $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
if ($RemoveData) { Remove-Item (Join-Path $env:ProgramData 'Orvia') -Recurse -Force -ErrorAction SilentlyContinue }
Write-Host "Uninstalled. Access ends as soon as the PC is revoked in the phone app."
