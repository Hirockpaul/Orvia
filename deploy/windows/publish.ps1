<#
 Builds both Windows programs as SELF-CONTAINED single files (no .NET install needed on the user's PC) into .\publish\service and .\publish\tray.
 Needs the .NET 8 SDK. No admin needed. Works from Linux/macOS too (the result only RUNS on Windows).
#>
param([string]$Version = (Get-Content (Join-Path $PSScriptRoot 'VERSION') -Raw).Trim())
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..' '..' 'connector')).Path
$out  = Join-Path $PSScriptRoot 'publish'
if (Test-Path $out) { Remove-Item $out -Recurse -Force }

$common = @('-c', 'Release', '-r', 'win-x64', '--self-contained', 'true',
  '-p:PublishSingleFile=true', '-p:EnableCompressionInSingleFile=true', '-p:IncludeNativeLibrariesForSelfExtract=true',
  '-p:DebugType=none', "-p:Version=$Version", '--nologo')
foreach ($p in @(@('Palmdeck.Service', 'service'), @('Palmdeck.Tray', 'tray'))) {
  dotnet publish (Join-Path $root $p[0]) @common -o (Join-Path $out $p[1])
  if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed for $($p[0])" }
}
# The developer console tool and its leftovers are not part of the product.
foreach ($f in 'service/Palmdeck.Connector.exe', 'service/Palmdeck.Connector.runtimeconfig.json', 'tray/Palmdeck.Connector.runtimeconfig.json') {
  Remove-Item (Join-Path $out $f) -ErrorAction SilentlyContinue
}
foreach ($f in 'service/Palmdeck.Service.exe', 'tray/Palmdeck.Tray.exe') {
  if (-not (Test-Path (Join-Path $out $f))) { throw "expected $f was not produced" }
}
Write-Host "Published version $Version to $out"
