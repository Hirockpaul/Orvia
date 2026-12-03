# Installing Orvia on Windows

> **Status: written and compiled, but NOT yet run on Windows.** Everything shared with Linux (the Stop switch,
> the service ⇄ tray pipe, pairing prompts, approvals, file guard) is covered by automated tests. The parts below
> that only exist on Windows (service host, installer, tray UI, DPAPI, `LockWorkStation`, `shutdown.exe`) need the
> VM test at the bottom before you trust them. Test in the Windows VM, never first on your real PC.

## Two programs, one reason
Windows services run in a hidden "Session 0" and cannot show windows or touch your desktop.

| Program | Runs as | Does |
|---|---|---|
| `Orvia.Service` | Windows Service, starts at boot | network, device key, file actions, approval checks, shutdown |
| `Orvia.Tray` | you, at login | icon, **"AI is controlling this PC" banner**, **STOP**, pairing prompts, lock / close-app |

They talk over a local named pipe (`orvia-agent`) that only SYSTEM, Administrators and the logged-in desktop user can open.

## Build and install (in the VM, elevated PowerShell)
```powershell
cd deploy\windows
.\publish.ps1
.\install.ps1 -BackendUrl https://hirock.themidst.xyz      # http:// only allowed for localhost
```
Then sign out and in, and click the tray icon → **Pair this PC with my phone…**.

No inbound firewall ports are opened. Remove everything with `.\uninstall.ps1` (add `-RemoveData` to delete the key).

## VM test checklist (this is step 2.6's "done when")
Take a "clean" snapshot first.
- [ ] `Get-Service OrviaConnector` is **Running** after install
- [ ] Tray icon appears at login and is grey/yellow/green as expected
- [ ] Pair: code shows in a window, claim from the phone side, the Allow dialog appears, **Deny is the default button**
- [ ] After Allow the PC shows online in `GET /pcs`
- [ ] **Reboot the VM** without logging in: service is Running and the PC is online before anyone logs in
- [ ] Kill the service process in Task Manager: it restarts by itself within ~5 s
- [ ] Approved **lock** really locks the screen; the banner shows while a command runs
- [ ] Approved **close app** on `notepad.exe` closes Notepad; on `explorer` it is refused
- [ ] **STOP** in the tray: the next command (even a safe search) is refused with `stopped_by_owner`
- [ ] Reboot while stopped: still stopped until you choose "Let the AI work again"
- [ ] Standard user cannot read `C:\ProgramData\Orvia\device.key`
- [ ] Revoke the PC from the phone side: tray shows it needs pairing again
- [ ] Windows-only file rules: a path like `C:\...\a.txt:hidden`, `NUL`, `\\server\share` is refused

## Known limits
- The service runs as **LocalSystem** (simplest; needed for shutdown). A least-privilege virtual account is a later hardening step.
- Any process running as the *same logged-in user* can open the pipe. It could press Stop (harmless) or answer the pairing
  prompt. Pairing still needs a phone with the owner's login, but treat "malware running as you" as out of scope for v0.1.
- Pairing allow-level is chosen at the PC. Changing it later means re-pairing.
- DPAPI scope for the device key is the service account; see `KeyStore.cs`.
