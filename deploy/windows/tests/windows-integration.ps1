<#
 REAL Windows test of the installer and the service (run it in CI on windows-latest, or in a throw-away VM, from an ELEVATED pwsh).
 It really builds the release zip, installs it, starts the Windows Service under the Service Control Manager, talks to it over the
 real tray pipe, kills it, upgrades it and uninstalls it. It changes this machine: never run it on your own PC.

 What it does NOT cover (needs a person at a desktop): the tray UI, the QR window, a real pairing, lock/shutdown.
#>
param([string]$Work = (Join-Path ([IO.Path]::GetTempPath()) ("palmdeck-it-" + [guid]::NewGuid().ToString('N').Substring(0, 8))))
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$deploy = (Resolve-Path (Join-Path $here '..')).Path
$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Run this from an elevated PowerShell." }

$script:fail = 0
function Check([string]$Name, [bool]$Ok, [string]$Detail = '') {
  if ($Ok) { Write-Host "PASS  $Name" } else { Write-Host "FAIL  $Name  $Detail"; $script:fail++ }
}
function Info([string]$Msg) { Write-Host "INFO  $Msg" }
function Step([string]$Msg) { Write-Host "`n== $Msg" }

# Runs a script the way the README tells people to: Windows PowerShell 5.1, bypass policy. Returns exit code + output.
function Run-PS([string]$File, [string[]]$ScriptArgs = @()) {
  $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $File @ScriptArgs 2>&1 | Out-String
  [pscustomobject]@{ Code = $LASTEXITCODE; Out = $out }
}
function Svc { Get-Service PalmdeckConnector -ErrorAction SilentlyContinue }
function SvcPid { (Get-CimInstance Win32_Service -Filter "Name='PalmdeckConnector'").ProcessId }
function Wait-Until([scriptblock]$Cond, [int]$Seconds = 20) {
  $end = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $end) { if (& $Cond) { return $true }; Start-Sleep -Milliseconds 300 }
  return $false
}

# --- talking to the service's tray pipe like the tray does -----------------------------------------------------------
function Open-Pipe {
  $p = New-Object IO.Pipes.NamedPipeClientStream('.', 'palmdeck-agent', [IO.Pipes.PipeDirection]::InOut, [IO.Pipes.PipeOptions]::Asynchronous)
  $p.Connect(8000)
  [pscustomobject]@{ Pipe = $p; Reader = New-Object IO.StreamReader($p, [Text.Encoding]::UTF8); Writer = New-Object IO.StreamWriter($p, (New-Object Text.UTF8Encoding($false))) }
}
function Read-State($c, [int]$Ms = 5000) {
  $task = $c.Reader.ReadLineAsync()
  if (-not $task.Wait($Ms)) { return $null }
  ($task.Result | ConvertFrom-Json)
}
function Send-Line($c, [string]$Json) { $c.Writer.WriteLine($Json); $c.Writer.Flush() }

New-Item -ItemType Directory -Force $Work | Out-Null
$files = Join-Path $Work 'files'; New-Item -ItemType Directory -Force $files | Out-Null
Set-Content (Join-Path $files 'dummy.txt') 'dummy'
$installDir = Join-Path $env:ProgramFiles 'Palmdeck'
$data = Join-Path $env:ProgramData 'Palmdeck'
if (Svc) { throw "PalmdeckConnector is already installed on this machine: refusing to run (use a clean machine)." }

try {
  # ------------------------------------------------------------------------------------------------------------------
  Step "Build the release package (real dotnet publish, self-contained win-x64)"
  Push-Location $deploy
  & pwsh -NoProfile -File .\package.ps1
  Pop-Location
  $zip = Get-ChildItem (Join-Path $deploy 'dist') -Filter '*.zip' | Select-Object -First 1
  Check "package: zip was built" ($null -ne $zip)
  $want = ((Get-Content "$($zip.FullName).sha256" -Raw).Split(' ')[0]).Trim()
  Check "package: zip hash equals the published .sha256" ((Get-FileHash -Algorithm SHA256 $zip.FullName).Hash.ToLowerInvariant() -eq $want)
  Info ("zip size: {0:N1} MB" -f ($zip.Length / 1MB))

  function Fresh-Copy([string]$Name) {
    $d = Join-Path $Work $Name
    Expand-Archive $zip.FullName -DestinationPath $d
    $pkg = Get-ChildItem $d -Directory | Select-Object -First 1
    Get-ChildItem $pkg.FullName -Recurse | Unblock-File
    $pkg.FullName
  }

  # ------------------------------------------------------------------------------------------------------------------
  Step "The installer refuses bad packages and installs nothing"
  $t = Fresh-Copy 'tamper'
  $exe = Join-Path $t 'service\Palmdeck.Service.exe'
  $bytes = [IO.File]::ReadAllBytes($exe); $bytes[1000] = $bytes[1000] -bxor 0xFF; [IO.File]::WriteAllBytes($exe, $bytes)
  $r = Run-PS (Join-Path $t 'install.ps1') @('-BackendUrl', 'http://127.0.0.1:3100', '-ApprovedFolders', $files)
  Check "tampered exe: install refused" ($r.Code -ne 0 -and $r.Out -match 'do not match SHA256SUMS') $r.Out
  Check "tampered exe: nothing was installed" ((-not (Svc)) -and (-not (Test-Path $installDir)))

  $e = Fresh-Copy 'extra'
  Set-Content (Join-Path $e 'service\evil.dll') 'not part of the release'
  $r = Run-PS (Join-Path $e 'install.ps1') @('-BackendUrl', 'http://127.0.0.1:3100', '-ApprovedFolders', $files)
  Check "extra file: install refused" ($r.Code -ne 0 -and $r.Out -match 'SHA256SUMS') $r.Out
  Check "extra file: nothing was installed" ((-not (Svc)) -and (-not (Test-Path $installDir)))

  $u = Fresh-Copy 'unsigned'
  $r = Run-PS (Join-Path $u 'install.ps1') @('-BackendUrl', 'http://127.0.0.1:3100', '-ApprovedFolders', $files, '-RequireSigned')
  Check "-RequireSigned refuses the unsigned package" ($r.Code -ne 0 -and $r.Out -match 'not validly signed') $r.Out
  Check "-RequireSigned: nothing was installed" ((-not (Svc)) -and (-not (Test-Path $installDir)))

  $r = Run-PS (Join-Path $u 'install.ps1') @('-BackendUrl', 'http://evil.example.com', '-ApprovedFolders', $files)
  Check "a plain-http remote server is refused" ($r.Code -ne 0 -and $r.Out -match 'https://') $r.Out

  # ------------------------------------------------------------------------------------------------------------------
  Step "Install for real (Windows PowerShell 5.1, as the README says)"
  $good = Fresh-Copy 'good'
  $r = Run-PS (Join-Path $good 'install.ps1') @('-BackendUrl', 'http://127.0.0.1:3100', '-ApprovedFolders', $files)
  Check "install exits 0" ($r.Code -eq 0) $r.Out
  Check "install said every file was verified" ($r.Out -match 'Checked every file against SHA256SUMS: OK') $r.Out
  Check "install warned that the programs are unsigned" ($r.Out -match 'NOT signed') $r.Out
  Check "the service is Running" ((Wait-Until { (Svc).Status -eq 'Running' } 30)) ("status: " + (Svc).Status)
  Check "the service starts automatically at boot" ((Get-CimInstance Win32_Service -Filter "Name='PalmdeckConnector'").StartMode -eq 'Auto')
  Check "the service runs as LocalSystem" ((Get-CimInstance Win32_Service -Filter "Name='PalmdeckConnector'").StartName -eq 'LocalSystem')
  Check "machine settings were written" (([Environment]::GetEnvironmentVariable('PALMDECK_URL', 'Machine') -eq 'http://127.0.0.1:3100') -and ([Environment]::GetEnvironmentVariable('PALMDECK_APPROVED_FOLDERS', 'Machine') -eq $files))
  Check "the tray starts at login (Run key)" ($null -ne (Get-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run' -Name PalmdeckTray -ErrorAction SilentlyContinue))
  Check "no inbound firewall rule was added for Palmdeck" (-not (Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like '*Palmdeck*' }))

  # Who may write where
  # Which rules let ordinary users CHANGE things? Only write-type bits count: "Modify" shares bits with plain read rights, so testing against it
  # would flag a normal read rule.
  $writeBits = [Security.AccessControl.FileSystemRights]::WriteData -bor [Security.AccessControl.FileSystemRights]::AppendData -bor
    [Security.AccessControl.FileSystemRights]::WriteExtendedAttributes -bor [Security.AccessControl.FileSystemRights]::WriteAttributes -bor
    [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor
    [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership
  function Users-WriteRules([string]$Path) {
    @((Get-Acl $Path).Access | Where-Object {
      $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -match '^(BUILTIN\\Users|Everyone|NT AUTHORITY\\Authenticated Users)$' -and
      (($_.FileSystemRights -band $writeBits) -ne 0)
    } | ForEach-Object { "$($_.IdentityReference.Value): $($_.FileSystemRights)" })
  }
  $w = Users-WriteRules $installDir
  Check "standard users cannot write into the install folder" ($w.Count -eq 0) ($w -join '; ')
  $w = Users-WriteRules (Join-Path $installDir 'service\Palmdeck.Service.exe')
  Check "standard users cannot replace the service program" ($w.Count -eq 0) ($w -join '; ')
  $dataUsers = @((Get-Acl $data).Access | Where-Object { $_.IdentityReference.Value -match '^(BUILTIN\\Users|Everyone|NT AUTHORITY\\Authenticated Users)$' })
  Check "standard users have NO access at all to the data folder (device key)" ($dataUsers.Count -eq 0) (($dataUsers | ForEach-Object { $_.IdentityReference.Value }) -join ',')

  # ------------------------------------------------------------------------------------------------------------------
  Step "Talk to the running service over the real tray pipe"
  $c = $null
  try { $c = Open-Pipe } catch { Check "the pipe 'palmdeck-agent' accepts a connection" $false $_.Exception.Message }
  if ($c) {
    $s = Read-State $c
    Check "pipe: the service sends its state first" ($s -and $s.type -eq 'state') ($s | ConvertTo-Json -Compress)
    Check "pipe: starts not stopped and not paired" ($s -and -not $s.snapshot.Stopped -and -not $s.snapshot.Paired)
    Send-Line $c '{"type":"stop"}'
    $stopped = Wait-Until { $x = Read-State $c 1500; $x -and $x.snapshot.Stopped } 8
    Check "pipe: STOP is accepted and broadcast back" $stopped
    Check "STOP is written to disk (survives a reboot)" (Wait-Until { Test-Path (Join-Path $data 'stopped.flag') } 5)
    $c.Pipe.Dispose()

    Restart-Service PalmdeckConnector; Wait-Until { (Svc).Status -eq 'Running' } 30 | Out-Null
    $c = Open-Pipe; $s = Read-State $c
    Check "after a service restart it is STILL stopped (until the owner resumes)" ($s -and $s.snapshot.Stopped)
    Send-Line $c '{"type":"resume"}'
    Check "resume clears it" (Wait-Until { -not (Test-Path (Join-Path $data 'stopped.flag')) } 8)
    Send-Line $c '{"type":"launch-missiles"}'; Send-Line $c 'not json'; Send-Line $c '[]'
    Start-Sleep -Milliseconds 500
    Check "garbage on the pipe is ignored (service still Running)" ((Svc).Status -eq 'Running')
    $c.Pipe.Dispose()
  }

  # ------------------------------------------------------------------------------------------------------------------
  Step "Crash recovery"
  $pid1 = SvcPid
  Stop-Process -Id $pid1 -Force
  $back = Wait-Until { (Svc).Status -eq 'Running' -and (SvcPid) -ne $pid1 -and (SvcPid) -ne 0 } 40
  Check "killed service process is restarted by Windows by itself" $back ("pid before $pid1, after $(SvcPid), status $((Svc).Status)")

  # ------------------------------------------------------------------------------------------------------------------
  Step "Upgrade over an existing install keeps the data"
  Set-Content (Join-Path $data 'marker.txt') 'must survive an upgrade'
  $up = Fresh-Copy 'upgrade'
  $r = Run-PS (Join-Path $up 'install.ps1') @('-BackendUrl', 'http://127.0.0.1:3100', '-ApprovedFolders', $files)
  Check "upgrade exits 0" ($r.Code -eq 0) $r.Out
  Check "upgrade: service is Running again" (Wait-Until { (Svc).Status -eq 'Running' } 30)
  Check "upgrade: existing data survived" ((Get-Content (Join-Path $data 'marker.txt') -Raw).Trim() -eq 'must survive an upgrade')

  # ------------------------------------------------------------------------------------------------------------------
  Step "The tray program (information only: this machine may have no desktop)"
  $tray = Start-Process (Join-Path $installDir 'tray\Palmdeck.Tray.exe') -PassThru
  Start-Sleep -Seconds 8
  if ($tray.HasExited) { Info "Palmdeck.Tray.exe exited by itself after < 8 s (exit code $($tray.ExitCode)); needs a real desktop to judge" }
  else { Info "Palmdeck.Tray.exe started and is still running after 8 s (pid $($tray.Id))"; Stop-Process -Id $tray.Id -Force }

  # ------------------------------------------------------------------------------------------------------------------
  Step "Uninstall"
  $r = Run-PS (Join-Path $good 'uninstall.ps1')
  Check "uninstall exits 0" ($r.Code -eq 0) $r.Out
  Check "service is gone" (Wait-Until { -not (Svc) } 15)
  Check "program files are gone" (-not (Test-Path $installDir))
  Check "tray autostart is gone" ($null -eq (Get-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run' -Name PalmdeckTray -ErrorAction SilentlyContinue))
  Check "machine settings are gone" (-not [Environment]::GetEnvironmentVariable('PALMDECK_URL', 'Machine') -and -not [Environment]::GetEnvironmentVariable('PALMDECK_APPROVED_FOLDERS', 'Machine'))
  Check "the data (device key) is KEPT by default" (Test-Path $data)
  $r = Run-PS (Join-Path $good 'uninstall.ps1') @('-RemoveData')
  Check "-RemoveData deletes the data too" (-not (Test-Path $data))
}
catch {
  Write-Host "FAIL  the test run itself crashed: $($_.Exception.Message)"; Write-Host $_.ScriptStackTrace; $script:fail++
}
finally {
  # Diagnostics for CI logs, then leave the machine as we found it.
  if (Svc) {
    Write-Host "`n-- service left behind (cleaning up): $((Svc).Status)"
    Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Level = 1, 2, 3 } -MaxEvents 15 -ErrorAction SilentlyContinue |
      Where-Object { $_.Message -match 'Palmdeck' } | ForEach-Object { Write-Host "event: $($_.Message.Split("`n")[0])" }
    Get-Process Palmdeck.Tray -ErrorAction SilentlyContinue | Stop-Process -Force
    Stop-Service PalmdeckConnector -Force -ErrorAction SilentlyContinue; sc.exe delete PalmdeckConnector | Out-Null
  }
  Remove-Item $installDir -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host ""
if ($script:fail) { Write-Host "$($script:fail) CHECK(S) FAILED"; exit 1 } else { Write-Host "all Windows integration checks passed"; exit 0 }
