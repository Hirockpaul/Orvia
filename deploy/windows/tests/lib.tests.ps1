# Tests for lib.ps1 (no Pester needed).  Run:  pwsh deploy/windows/tests/lib.tests.ps1   -> exits 1 if anything fails.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..' 'lib.ps1')
$script:fails = 0
function It([string]$name, [scriptblock]$body) { try { & $body; Write-Host "ok    $name" } catch { Write-Host "FAIL  $name :: $_"; $script:fails++ } }
function Assert($cond, [string]$msg) { if (-not $cond) { throw "assertion failed: $msg" } }
function NewDir { $d = Join-Path ([IO.Path]::GetTempPath()) ("palmdeck-t-" + [guid]::NewGuid().ToString('N')); New-Item -ItemType Directory $d | Out-Null; $d }
function NewPackage {
  $d = NewDir
  New-Item -ItemType Directory (Join-Path $d 'service'), (Join-Path $d 'tray'), (Join-Path $d 'dir with space') | Out-Null
  Set-Content (Join-Path $d 'service/Palmdeck.Service.exe') 'service-bytes'; Set-Content (Join-Path $d 'tray/Palmdeck.Tray.exe') 'tray-bytes'
  Set-Content (Join-Path $d 'install.ps1') 'script'; Set-Content (Join-Path $d 'dir with space/naïve file.txt') 'unicode and spaces'
  Write-HashFile $d
  $d
}

It "accepts https and local http only" {
  foreach ($u in 'https://hirock.themidst.xyz', 'https://api.example.com:8443/x', 'http://127.0.0.1:3100', 'http://localhost', 'http://localhost:3100/') { Assert (Test-BackendUrl $u) "should accept $u" }
  foreach ($u in 'http://example.com', 'http://127.0.0.1.evil.com', 'http://localhost.evil.com', 'ftp://x', 'https://', 'https:// bad', '', 'javascript:alert(1)', 'http://192.168.1.5:3100') { Assert (-not (Test-BackendUrl $u)) "should refuse '$u'" }
}
It "a fresh package verifies clean" { $d = NewPackage; Assert ((Test-HashFile $d).Count -eq 0) "no problems expected" }
It "the hash file is sorted, uses forward slashes and excludes itself" {
  $d = NewPackage; $lines = Get-Content (Join-Path $d 'SHA256SUMS')
  Assert ($lines.Count -eq 4) "4 files expected, got $($lines.Count)"
  Assert (-not ($lines -match 'SHA256SUMS')) "must not list itself"
  Assert (-not ($lines -match '\\')) "no backslashes"
  $paths = $lines | ForEach-Object { $_.Substring(66) }; Assert (($paths -join '|') -ceq (($paths | Sort-Object -CaseSensitive) -join '|')) "sorted"
}
It "the same files always give the same hash file" { $d = NewPackage; $a = Get-Content -Raw (Join-Path $d 'SHA256SUMS'); Write-HashFile $d; Assert ($a -ceq (Get-Content -Raw (Join-Path $d 'SHA256SUMS'))) "deterministic" }
It "a changed file is caught" { $d = NewPackage; Add-Content (Join-Path $d 'service/Palmdeck.Service.exe') 'x'; $p = Test-HashFile $d; Assert (($p -join ';') -eq 'changed: service/Palmdeck.Service.exe') "got: $($p -join ';')" }
It "a missing file is caught" { $d = NewPackage; Remove-Item (Join-Path $d 'tray/Palmdeck.Tray.exe'); Assert ((Test-HashFile $d) -contains 'missing: tray/Palmdeck.Tray.exe') "missing" }
It "an extra file (something slipped in) is caught" { $d = NewPackage; Set-Content (Join-Path $d 'service/evil.dll') 'x'; Assert ((Test-HashFile $d) -contains 'not in hash file: service/evil.dll') "extra" }
It "a swapped file with the same size is caught" { $d = NewPackage; Set-Content (Join-Path $d 'install.ps1') 'scrips'; Assert ((Test-HashFile $d).Count -eq 1) "swap" }
It "a hash file cannot point outside the package" {
  $d = NewPackage; $evil = ('a' * 64) + '  ../../etc/passwd'; Add-Content (Join-Path $d 'SHA256SUMS') $evil
  Assert ((Test-HashFile $d) -match 'unsafe path') "traversal must be refused"
  Add-Content (Join-Path $d 'SHA256SUMS') (('b' * 64) + '  C:/Windows/win.ini'); $p = Test-HashFile $d; Assert (@($p | Where-Object { $_ -match 'unsafe path' }).Count -eq 2) "drive path refused too: $($p -join ' | ')"
}
It "a malformed hash file is reported, not trusted" { $d = NewPackage; Add-Content (Join-Path $d 'SHA256SUMS') 'not a hash line'; Assert ((Test-HashFile $d) -match 'malformed') "malformed" }
It "an emptied hash file does not pass a package that has files" { $d = NewPackage; Set-Content (Join-Path $d 'SHA256SUMS') ''; Assert ((Test-HashFile $d).Count -ge 4) "every file must be reported" }
It "the hash file works with the standard sha256sum tool (Linux only)" {
  if ($IsLinux) { $d = NewPackage; Push-Location $d; try { $out = & sha256sum -c SHA256SUMS 2>&1; Assert ($LASTEXITCODE -eq 0) "sha256sum said: $out" } finally { Pop-Location } }
}
if ($script:fails) { Write-Host "`n$script:fails test(s) FAILED"; exit 1 } else { Write-Host "`nall passed" }
