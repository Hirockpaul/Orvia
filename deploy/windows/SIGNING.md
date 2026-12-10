# Code signing and distribution plan

> **Status: a plan plus scripts that are written but NOT yet run with a real certificate or on Windows.**
> Facts about third-party services below came from a quick search on the date in WORKFLOW.md and can change: check each
> provider's own page before you pay or apply. Anything marked **(unverified)** I could not confirm.

## Why signing matters more for Palmdeck than for most apps
Palmdeck can lock, shut down and send files from a PC, runs as a service and talks to the internet. That is exactly what antivirus
heuristics and Windows SmartScreen are suspicious of. Unsigned, people see "Unknown publisher" or "Windows protected your PC",
and some antivirus products may quarantine it. A signature does not make software safe; it proves **who built it and that it
was not changed afterwards**. Together with published hashes it is how a user can tell a real download from a fake.

## What gets signed, and in what order
1. `Palmdeck.Service.exe`, `Palmdeck.Tray.exe` (sign with a **timestamp**, or the signature dies when the certificate expires).
2. Then compute `SHA256SUMS` (a signature changes the bytes, so hashing first would be wrong). `package.ps1` already does it in this order.
3. Then zip, then publish the zip's SHA-256 next to the download (`<name>.zip.sha256`).
4. Later: the installer program itself, if there is one. PowerShell scripts can also be signed (otherwise users need an execution-policy workaround, see below).

## Options for the certificate
| Option | Cost | Good | Catch |
|---|---|---|---|
| **SignPath Foundation** (free signing for open-source projects) | free | no hardware token to buy; works with GitHub Actions | needs an OSI-approved **open-source license** and a public repo (Palmdeck's license is still "TBD"); everyone with access needs MFA; the certificate names the *Foundation* as publisher; signed releases must carry their attribution line; **no liability accepted** by them. Approval is theirs to give. |
| **Microsoft's managed signing service** (Azure "Trusted Signing", now called Artifact Signing) | monthly fee, billing starts when the account is created; price list was blank in what I could see | no certificate or hardware to manage | whether it is available to **individuals in India** and what it costs in INR: **(unverified)**, check Microsoft's eligibility page first |
| **Commercial certificate** (OV or EV, from a CA) | yearly fee, varies by CA | works anywhere | the private key must live on a hardware token or cloud HSM (**check with the CA**); identity checks take days; EV no longer gives instant SmartScreen trust |
| **Self-signed** | free | fine for the Windows **test VM** | nobody else trusts it. Never hand it to other people. |

**Recommendation:** for the VM tests now, use an unsigned build or a self-signed one. Before anyone else installs Palmdeck, decide the license
(a **decision for the project owner**), and if it is open source, apply to SignPath Foundation. If not, evaluate the managed Microsoft service
and a CA certificate. Do not buy anything before the VM test passes.

### Self-signed certificate, for your own test VM only
```powershell
$c = New-SelfSignedCertificate -Type CodeSigningCert -Subject "CN=Palmdeck TEST ONLY" -CertStoreLocation Cert:\CurrentUser\My
# Trust it in the VM only (Cert:\LocalMachine\Root and TrustedPublisher), never on a real machine:
Export-Certificate -Cert $c -FilePath palmdeck-test.cer
.\package.ps1 -Sign -CertThumbprint $c.Thumbprint
```

## Release process (target)
1. Tag the commit; a CI job (GitHub Actions) builds from that tag. No one builds a release on their own laptop.
2. CI runs the test suites (`test-all.sh`), then `package.ps1 -Sign`.
3. Publish: the zip, `<zip>.sha256`, and the `SHA256SUMS` inside it. Release notes list the hash.
4. Submit the signed files to Microsoft's security-intelligence false-positive form and, if flagged, to the antivirus vendors.
5. Expect SmartScreen to keep warning for a while: its trust grows with downloads, even for signed software from a new publisher.

**Secrets:** the certificate, its password and any hardware-token PIN never go in this repo. `sign.ps1` takes only a certificate
*thumbprint* (or signtool switches) from the environment. In CI the credentials live in the CI secret store.

## How a user checks a download
```powershell
(Get-FileHash .\Palmdeck-Connector-0.1.0-win-x64.zip -Algorithm SHA256).Hash     # must equal the published .sha256
Get-AuthenticodeSignature .\service\Palmdeck.Service.exe                         # Status: Valid, with the expected publisher
```
`install.ps1` also checks every file against `SHA256SUMS` before it installs anything, and `-RequireSigned` refuses unsigned programs.
Note: `SHA256SUMS` travels *inside* the zip, so on its own it only catches damage and sloppy edits; it is the **zip's hash
published separately** (and the signature) that stops a deliberate swap.

## Installer format: what we ship now and what comes next
| Stage | Format | Why |
|---|---|---|
| **Now (v0.1, VM and friends who are comfortable with PowerShell)** | zip + `install.ps1` | free, no extra tool, every step is readable. |
| **Next (anyone else)** | **Inno Setup** `.exe` | free; one file; adds an entry in "Apps & features"; can run our checks and be signed; double-click instead of PowerShell. Needs a Windows machine to compile. |
| Later, only if needed | MSI (WiX) for company deployment; a `winget` manifest once releases are signed; MSIX is **not** planned (service and pipe permissions are awkward inside MSIX). |

### Why zip + PowerShell is not enough for ordinary people
- Windows clients block scripts by default. Until the scripts are signed, run it with
  `powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -BackendUrl https://…` from an **administrator** PowerShell,
  and unblock the downloaded files first: `Get-ChildItem -Recurse | Unblock-File`.
- The package is about **100 MB** (two self-contained programs, so no .NET install is needed). Shrinking it later: trimming does not work for the
  Windows Forms tray; the service could become a smaller native-AOT build; or ship framework-dependent and check for the runtime in the installer.
