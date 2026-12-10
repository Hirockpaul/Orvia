<#
 Makes the release package:  dist\Palmdeck-Connector-<version>-win-x64.zip  +  .zip.sha256
 Inside the zip: service\, tray\, install.ps1, uninstall.ps1, lib.ps1, README.md, VERSION and SHA256SUMS (hashes of everything else).
 install.ps1 refuses to install if any file no longer matches SHA256SUMS.
   .\package.ps1            unsigned (fine for the Windows VM test, NOT for release)
   .\package.ps1 -Sign -CertThumbprint <sha1>     signs both programs first (see sign.ps1 / SIGNING.md)
#>
param([string]$Version = (Get-Content (Join-Path $PSScriptRoot 'VERSION') -Raw).Trim(), [switch]$Sign, [switch]$SkipPublish, [string]$CertThumbprint = $env:PALMDECK_SIGN_THUMBPRINT)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib.ps1')
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must look like 1.2.3" }

$name  = "Palmdeck-Connector-$Version-win-x64"
$dist  = Join-Path $PSScriptRoot 'dist'
$stage = Join-Path $dist $name
if (Test-Path $dist) { Remove-Item $dist -Recurse -Force }
New-Item -ItemType Directory -Force $stage | Out-Null

if (-not $SkipPublish) { & (Join-Path $PSScriptRoot 'publish.ps1') -Version $Version }   # -SkipPublish: reuse what is already in .\publish
$pub = Join-Path $PSScriptRoot 'publish'
foreach ($f in 'service/Palmdeck.Service.exe', 'tray/Palmdeck.Tray.exe') { if (-not (Test-Path (Join-Path $pub $f))) { throw "$f is missing in ${pub}: run publish.ps1 first" } }
Copy-Item (Join-Path $pub 'service') (Join-Path $stage 'service') -Recurse
Copy-Item (Join-Path $pub 'tray')    (Join-Path $stage 'tray')    -Recurse
foreach ($f in 'install.ps1', 'uninstall.ps1', 'lib.ps1', 'README.md') { Copy-Item (Join-Path $PSScriptRoot $f) $stage }
Set-Content -Path (Join-Path $stage 'VERSION') -Value $Version -NoNewline

if ($Sign) {
  & (Join-Path $PSScriptRoot 'sign.ps1') -CertThumbprint $CertThumbprint -Path (Join-Path $stage 'service' 'Palmdeck.Service.exe'), (Join-Path $stage 'tray' 'Palmdeck.Tray.exe')
} else {
  Write-Warning "UNSIGNED package: Windows will warn about an unknown publisher and antivirus may object. Use -Sign for a release."
}

Write-HashFile $stage                                   # after signing: a signature changes the bytes
$zip = Join-Path $dist "$name.zip"
Compress-Archive -Path $stage -DestinationPath $zip
$h = (Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash.ToLowerInvariant()
[IO.File]::WriteAllText("$zip.sha256", "$h  $name.zip`n", (New-Object Text.UTF8Encoding($false)))
Write-Host "Built $zip"
Write-Host "SHA-256 $h   (publish this next to the download so people can check it)"
