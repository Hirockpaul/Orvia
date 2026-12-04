# Shared helpers for publish / package / install. Deliberately uses no Windows-only commands, so they can be tested on Linux.
Set-StrictMode -Version Latest

# Rule: remote connections must be encrypted. Plain http is only for this very machine.
function Test-BackendUrl([string]$Url) {
  return ($Url -match '^https://[^/\s]+') -or ($Url -match '^http://(127\.0\.0\.1|localhost)(:\d+)?(/|$)')
}

# SHA256SUMS format (same as `sha256sum`): "<64 hex>  <relative/path>", forward slashes, sorted, file itself excluded.
function Write-HashFile([string]$Dir, [string]$OutFile = (Join-Path $Dir 'SHA256SUMS')) {
  $root = (Resolve-Path $Dir).Path.TrimEnd('\', '/')
  $self = [IO.Path]::GetFullPath($OutFile)
  $lines = Get-ChildItem -Path $root -Recurse -File |
    Where-Object { $_.FullName -ne $self } |
    ForEach-Object {
      $rel = $_.FullName.Substring($root.Length + 1).Replace('\', '/')
      [pscustomobject]@{ Rel = $rel; Hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLowerInvariant() }
    } | Sort-Object Rel -CaseSensitive |
    ForEach-Object { "$($_.Hash)  $($_.Rel)" }
  [IO.File]::WriteAllText($self, (($lines -join "`n") + "`n"), (New-Object Text.UTF8Encoding($false)))
}

# Returns a list of problems (empty = every file matches and nothing extra is present).
function Test-HashFile([string]$Dir, [string]$HashFile = (Join-Path $Dir 'SHA256SUMS')) {
  $root = (Resolve-Path $Dir).Path.TrimEnd('\', '/')
  $self = [IO.Path]::GetFullPath($HashFile)
  $problems = New-Object Collections.Generic.List[string]
  $expected = @{}
  foreach ($line in [IO.File]::ReadAllLines($self)) {
    if ($line -notmatch '^([0-9a-f]{64})  (\S.*)$') { $problems.Add("malformed line: $line"); continue }
    $rel = $Matches[2]
    if ($rel.Contains('..') -or $rel.StartsWith('/') -or $rel -match '^[A-Za-z]:') { $problems.Add("unsafe path in hash file: $rel"); continue }
    $expected[$rel] = $Matches[1]
  }
  foreach ($rel in $expected.Keys) {
    $p = Join-Path $root $rel
    if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { $problems.Add("missing: $rel"); continue }
    $h = (Get-FileHash -Algorithm SHA256 -LiteralPath $p).Hash.ToLowerInvariant()
    if ($h -ne $expected[$rel]) { $problems.Add("changed: $rel") }
  }
  foreach ($f in Get-ChildItem -Path $root -Recurse -File) {
    if ($f.FullName -eq $self) { continue }
    $rel = $f.FullName.Substring($root.Length + 1).Replace('\', '/')
    if (-not $expected.ContainsKey($rel)) { $problems.Add("not in hash file: $rel") }
  }
  return , $problems.ToArray()
}
