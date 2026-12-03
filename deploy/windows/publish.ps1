# Builds both Windows programs into .\publish\service and .\publish\tray. Needs the .NET 8 SDK. No admin needed.
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..\connector')
$out  = Join-Path $PSScriptRoot 'publish'
dotnet publish "$root\Orvia.Service" -c Release -r win-x64 --self-contained false -o "$out\service"
dotnet publish "$root\Orvia.Tray"    -c Release -r win-x64 --self-contained false -o "$out\tray"
Write-Host "Published to $out"
