#!/usr/bin/env bash
# Checks the Windows scripts WITHOUT Windows: every .ps1 must parse, and the shared helpers (hash file, URL rule) are tested.
# Uses the official PowerShell container:  docker pull mcr.microsoft.com/powershell:lts-ubuntu-22.04   (about 400 MB, once)
# This does NOT run the installer itself (that needs Windows: see ../README.md "VM test checklist").
set -euo pipefail
IMG=mcr.microsoft.com/powershell:lts-ubuntu-22.04
here="$(cd "$(dirname "$0")/.." && pwd)"
if ! docker image inspect "$IMG" >/dev/null 2>&1; then echo "SKIPPED: PowerShell image not present (docker pull $IMG)"; exit 0; fi
docker run --rm -v "$here":/w:ro "$IMG" pwsh -NoProfile -Command '
$bad = 0
foreach ($f in Get-ChildItem /w -Filter *.ps1 -Recurse) {
  $errs = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$null, [ref]$errs)
  if ($errs.Count) { $bad++; "PARSE ERROR in $($f.Name):"; $errs | ForEach-Object { "  line $($_.Extent.StartLineNumber): $($_.Message)" } } else { "parsed ok: $($f.FullName.Substring(3))" }
}
if ($bad) { exit 1 }'
docker run --rm -v "$here":/w:ro "$IMG" pwsh -NoProfile -File /w/tests/lib.tests.ps1
