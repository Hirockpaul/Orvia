# Installing Palmdeck on Windows

> **Status: the installer and the Windows Service now run for real on every push** (`tests/windows-integration.ps1` on a GitHub Windows runner, with admin rights; see "Automated Windows test" below). **Still NOT done by a person on a desktop:** the tray UI, the QR/pairing window, a real pairing, and approved lock/shutdown/close-app. (The script helpers, the hash check and the packaging are also tested on Linux: `tests/run.sh`.) Everything shared with Linux (the Stop switch,
> the service ⇄ tray pipe, pairing prompts, approvals, file guard) is covered by automated tests. The parts below
> that only exist on Windows (service host, installer, tray UI, DPAPI, `LockWorkStation`, `shutdown.exe`) need the
> VM test at the bottom before you trust them. Test in the Windows VM, never first on your real PC.

## Two programs, one reason
Windows services run in a hidden "Session 0" and cannot show windows or touch your desktop.

| Program | Runs as | Does |
|---|---|---|
| `Palmdeck.Service` | Windows Service, starts at boot | network, device key, file actions, approval checks, shutdown |
| `Palmdeck.Tray` | you, at login | icon, **"AI is controlling this PC" banner**, **STOP**, pairing prompts, lock / close-app |

They talk over a local named pipe (`palmdeck-agent`) that only SYSTEM, Administrators and the logged-in desktop user can open.

## Build a release package (any machine with the .NET 8 SDK; it can even be built on Linux)
```powershell
cd deploy\windows
.\package.ps1                      # -> dist\Palmdeck-Connector-0.1.0-win-x64.zip  +  .zip.sha256   (UNSIGNED: for the VM)
.\package.ps1 -Sign -CertThumbprint <sha1>      # signs first; see SIGNING.md
```
The programs are **self-contained** (no .NET install needed on the PC) and the zip is about 100 MB. Inside: `service\`, `tray\`, `install.ps1`,
`uninstall.ps1`, `lib.ps1`, `VERSION` and `SHA256SUMS`.

## Install (in the VM, from an ADMINISTRATOR PowerShell, in the unzipped folder)
```powershell
Get-ChildItem -Recurse | Unblock-File                       # files from the internet are marked; this clears the mark
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -BackendUrl https://hirock.themidst.xyz    # http:// only allowed for localhost
```
`install.ps1` first checks **every file against SHA256SUMS** and refuses to install if anything differs, then reports who signed the programs
(`-RequireSigned` refuses unsigned ones). Compare the zip's hash with the published `.zip.sha256` yourself: the hash file inside the zip cannot protect against a
swapped zip. Then sign out and in, and click the tray icon → **Pair this PC with my phone…**.

From a source checkout instead of the zip: run `.\publish.ps1`, then `.\install.ps1` as above (no SHA256SUMS, so it warns that nothing is verified).

No inbound firewall ports are opened. Remove everything with `.\uninstall.ps1` (add `-RemoveData` to delete the key).

## Automated Windows test (runs in CI on every push)
`tests/windows-integration.ps1` builds the release zip, then on a throw-away Windows machine: refuses a tampered exe, an extra file, `-RequireSigned` with an unsigned package and a plain-http remote server (each installs nothing); installs with Windows PowerShell 5.1; checks the service is Running, Automatic, LocalSystem, settings written, no firewall rule, standard users cannot write to the install folder or read the data folder; talks to the real tray pipe (state, STOP, STOP survives a restart, resume, garbage ignored); kills the service process and waits for Windows to restart it; upgrades over the top keeping data; uninstalls (and `-RemoveData`). `Palmdeck.Tray.exe` is only started to see that it does not crash. It changes the machine it runs on: only run it in CI or a throw-away VM. Its first run found a real installer bug (`$PSScriptRoot` is empty in `param()` defaults on Windows PowerShell 5.1, so `install.ps1` crashed before doing anything).

## VM test checklist (this is step 2.6's "done when")
Items that the automated test above already covers are marked (auto); the rest need a person.
Take a "clean" snapshot first.
- [x] (auto) `Get-Service PalmdeckConnector` is **Running** after install
- [ ] Tray icon appears at login and is grey/yellow/green as expected
- [ ] Pair: code shows in a window, claim from the phone side, the Allow dialog appears, **Deny is the default button**
- [ ] After Allow the PC shows online in `GET /pcs`
- [ ] **Reboot the VM** without logging in: service is Running and the PC is online before anyone logs in
- [x] (auto) Kill the service process: it restarts by itself (tested with a 40 s allowance)
- [ ] Approved **lock** really locks the screen; the banner shows while a command runs
- [ ] Approved **print**: a PDF and a text file come out of the default printer (try also "Microsoft Print to PDF", which may open a save dialog: note what happens); a `.bat` file is refused
- [ ] Approved **close app** on `notepad.exe` closes Notepad; on `explorer` it is refused
- [~] (auto) STOP over the pipe is accepted and written to disk; refusal of the next command is covered by Linux tests; the tray button itself needs a person
- [~] (auto) a service RESTART keeps it stopped until resumed; a full reboot still needs a person
- [x] (auto) standard users have no access at all to `C:\ProgramData\Palmdeck` (checked on the folder ACL; reading as a real standard user is not tried)
- [ ] Revoke the PC from the phone side: tray shows it needs pairing again
- [x] (auto, xunit on Windows) path/file rules and hard links, 255 tests pass on windows-latest

## Installer test checklist (step 6.3: scripts are written, NONE of this has run on Windows)
Use the "clean" snapshot. Build the zip on the host or in the VM.
- [ ] `Get-FileHash` of the zip equals the `.zip.sha256`
- [ ] Unblock + install from the unzipped folder: prints "Checked every file against SHA256SUMS: OK", then warns the programs are unsigned
- [x] (auto) **Tamper test:** change one byte in `service\Palmdeck.Service.exe`, run `install.ps1`: it must refuse and install nothing
- [x] (auto) **Extra-file test:** drop an extra `.dll` next to the service exe, run `install.ps1`: it must refuse
- [~] (auto: the unsigned refusal) `-RequireSigned` with the unsigned package refuses; after `package.ps1 -Sign` with a **self-signed test cert** trusted in the VM, it accepts
- [~] (auto: service restarts, data survives) Install over an existing install (upgrade): service restarts, the device key and paired state survive, the PC comes back online without re-pairing (the last part needs a real pairing)
- [x] (auto) `uninstall.ps1`: service gone (`Get-Service PalmdeckConnector` errors), no tray autostart, `C:\Program Files\Palmdeck` gone, `PALMDECK_*` machine variables gone, `C:\ProgramData\Palmdeck` kept; with `-RemoveData` it is gone too
- [ ] After uninstall the phone app shows the PC offline; after revoking it, it is gone
- [ ] Windows Defender scan of the unzipped folder: no detection (write down anything that flags it and the exact wording)
- [ ] On a PC **without** .NET installed (a second clean VM): the service and tray both start (this is why they are self-contained)
- [x] (auto) Standard (non-admin) user cannot write into `C:\Program Files\Palmdeck` (ACL check)
- [ ] Windows 10 and Windows 11 both work

## Known limits
- The service runs as **LocalSystem** (simplest; needed for shutdown). A least-privilege virtual account is a later hardening step.
- Any process running as the *same logged-in user* can open the pipe. It could press Stop (harmless) or answer the pairing
  prompt. Pairing still needs a phone with the owner's login, but treat "malware running as you" as out of scope for v0.1.
- Pairing allow-level is chosen at the PC. Changing it later means re-pairing.
- DPAPI scope for the device key is the service account; see `KeyStore.cs`.
