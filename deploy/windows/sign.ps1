<#
 Authenticode-signs files (SIGN BEFORE you hash or zip: a signature changes the file's bytes). Windows only; needs the Windows SDK's signtool.
 NOT YET RUN: needs a real certificate. See SIGNING.md for where to get one. The certificate and its key are NEVER stored in this repo.

   .\sign.ps1 -Path .\publish\service\Palmdeck.Service.exe, .\publish\tray\Palmdeck.Tray.exe -CertThumbprint <sha1 of a cert in your store>
   (or set PALMDECK_SIGN_THUMBPRINT). With a hardware token or a cloud signing service, pass its signtool switches in -ExtraArgs.
#>
param(
  [Parameter(Mandatory)][string[]]$Path,
  [string]$CertThumbprint = $env:PALMDECK_SIGN_THUMBPRINT,
  [string]$TimestampUrl = 'http://timestamp.digicert.com',   # RFC 3161. Without a timestamp the signature dies when the certificate expires.
  [string[]]$ExtraArgs = @()
)
$ErrorActionPreference = 'Stop'
if (-not $CertThumbprint -and -not $ExtraArgs) { throw "No certificate: pass -CertThumbprint (or PALMDECK_SIGN_THUMBPRINT), or signtool switches in -ExtraArgs." }
$signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
if (-not $signtool) { throw "signtool.exe not found. Install the Windows SDK (signing tools)." }

foreach ($f in $Path) {
  if (-not (Test-Path -LiteralPath $f)) { throw "Missing file: $f" }
  $signArgs = @('sign', '/fd', 'SHA256', '/tr', $TimestampUrl, '/td', 'SHA256')
  if ($CertThumbprint) { $signArgs += @('/sha1', $CertThumbprint) }
  $signArgs += $ExtraArgs
  & $signtool.FullName @signArgs $f
  if ($LASTEXITCODE -ne 0) { throw "signtool failed for $f" }
  # Trust nothing: check what Windows itself thinks of the result.
  $sig = Get-AuthenticodeSignature -LiteralPath $f
  if ($sig.Status -ne 'Valid') { throw "$f is not validly signed afterwards: $($sig.Status) $($sig.StatusMessage)" }
  if (-not $sig.TimeStamperCertificate) { throw "$f has no timestamp" }
  Write-Host "signed: $f  ($($sig.SignerCertificate.Subject))"
}
