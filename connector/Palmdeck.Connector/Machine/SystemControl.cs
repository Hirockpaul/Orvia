using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using Palmdeck.Connector.Files;

namespace Palmdeck.Connector.Machine;

/// <summary>Things that act on the whole machine. Only ever called after approval has been verified.</summary>
public interface ISystemControl
{
    Task<CommandReply> LockAsync(CancellationToken ct);
    Task<CommandReply> ShutdownAsync(int delaySeconds, CancellationToken ct);
    Task<CommandReply> CloseAppAsync(string processName, CancellationToken ct);
    /// <summary>Moves ONE already-validated file to the Recycle Bin. Never a permanent delete (AGENTS.md rule 6).</summary>
    Task<CommandReply> RecycleAsync(string realPath, CancellationToken ct);
    /// <summary>Prints ONE already-validated file (approved folder, printable kind, approval verified) on the default printer.</summary>
    Task<CommandReply> PrintAsync(string realPath, CancellationToken ct);
}

/// <summary>Processes the AI may never close, even with an approval: the OS itself and security software.</summary>
public static class ProtectedProcesses
{
    private static readonly HashSet<string> Names = new(StringComparer.OrdinalIgnoreCase)
    {
        "system", "idle", "registry", "smss", "csrss", "wininit", "winlogon", "services", "lsass", "lsaiso", "svchost",
        "dwm", "explorer", "fontdrvhost", "sihost", "taskhostw", "ctfmon", "spoolsv", "msmpeng", "nissrv",
        "securityhealthservice", "securityhealthsystray", "mssense", "taskmgr", "palmdeck", "palmdeck.connector", "palmdeck.service", "palmdeck.tray",
        "systemd", "init", "dbus-daemon", "sshd", "launchd",
    };

    public static string Normalize(string name)
    {
        var n = name.Trim();
        return n.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? n[..^4] : n;
    }

    public static bool IsProtected(string name) => Names.Contains(Normalize(name)) || Normalize(name).Length == 0;
}

/// <summary>Safe default for development: records what WOULD happen and touches nothing.</summary>
public sealed class DryRunSystemControl(Action<string>? log = null) : ISystemControl
{
    public List<string> Calls { get; } = new();
    private Task<CommandReply> Do(string what) { Calls.Add(what); log?.Invoke($"[dry-run] would {what}"); return Task.FromResult(new CommandReply(true, new { dryRun = true, action = what })); }
    public Task<CommandReply> LockAsync(CancellationToken ct) => Do("lock");
    public Task<CommandReply> ShutdownAsync(int delaySeconds, CancellationToken ct) => Do($"shutdown in {delaySeconds}s");
    public Task<CommandReply> CloseAppAsync(string processName, CancellationToken ct) => Do($"close {processName}");
    public Task<CommandReply> RecycleAsync(string realPath, CancellationToken ct) => Do($"recycle {Path.GetFileName(realPath)}");   // touches nothing
    public Task<CommandReply> PrintAsync(string realPath, CancellationToken ct) => Do($"print {Path.GetFileName(realPath)}");       // touches nothing
}

[SupportedOSPlatform("windows")]
public sealed class WindowsSystemControl : ISystemControl
{
    [DllImport("user32.dll")] private static extern bool LockWorkStation();

    // NOTE: LockWorkStation and window closing only work in the logged-in user's session (the tray app), not Session 0.
    public Task<CommandReply> LockAsync(CancellationToken ct) =>
        Task.FromResult(LockWorkStation() ? new CommandReply(true, new { locked = true }) : CommandReply.Fail("lock_failed"));

    public Task<CommandReply> ShutdownAsync(int delaySeconds, CancellationToken ct)
    {
        if (delaySeconds is < 0 or > 3600) return Task.FromResult(CommandReply.Fail("invalid_args"));
        // ArgumentList (never a shell string): the only variable is a validated integer.
        var psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "shutdown.exe")) { UseShellExecute = false, CreateNoWindow = true };
        foreach (var a in new[] { "/s", "/t", delaySeconds.ToString(), "/c", "Palmdeck: shutdown approved on your phone. Cancel with: shutdown /a" }) psi.ArgumentList.Add(a);
        using var p = Process.Start(psi);
        return Task.FromResult(p is null ? CommandReply.Fail("shutdown_failed") : new CommandReply(true, new { scheduledInSeconds = delaySeconds }));
    }

    // SHFileOperation with FOF_ALLOWUNDO sends to the Recycle Bin of the user this code runs as, so it must run in the tray
    // (the user's session), not in the service (SYSTEM's bin). FOF_NOCONFIRMATION is deliberately NOT set and FOF_WANTNUKEWARNING is:
    // if Windows cannot recycle the file (too big for the bin, or a drive without one) it ASKS instead of deleting for good.
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ShFileOpStruct
    {
        public IntPtr hwnd; public uint wFunc; [MarshalAs(UnmanagedType.LPWStr)] public string pFrom; [MarshalAs(UnmanagedType.LPWStr)] public string? pTo;
        public ushort fFlags; [MarshalAs(UnmanagedType.Bool)] public bool fAnyOperationsAborted; public IntPtr hNameMappings; [MarshalAs(UnmanagedType.LPWStr)] public string? lpszProgressTitle;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] private static extern int SHFileOperationW(ref ShFileOpStruct op);
    private const uint FoDelete = 0x3; private const ushort FofSilent = 0x4, FofAllowUndo = 0x40, FofNoConfirmMkdir = 0x200, FofNoErrorUi = 0x400, FofWantNukeWarning = 0x4000;

    public Task<CommandReply> RecycleAsync(string realPath, CancellationToken ct)
    {
        if (!File.Exists(realPath)) return Task.FromResult(CommandReply.Fail("not_found"));                  // files only, never a folder
        var op = new ShFileOpStruct { wFunc = FoDelete, pFrom = realPath + "\0\0", fFlags = (ushort)(FofAllowUndo | FofSilent | FofNoConfirmMkdir | FofNoErrorUi | FofWantNukeWarning) };
        var rc = SHFileOperationW(ref op);
        // Success only if Windows says so AND the file is really gone (it was moved, so it is no longer here).
        return Task.FromResult(rc == 0 && !op.fAnyOperationsAborted && !File.Exists(realPath) ? new CommandReply(true, new { recycled = true }) : CommandReply.Fail("recycle_failed"));
    }

    // The shell's "print" verb hands the file to the program Windows associates with it, which prints to the default printer.
    // There is no command string and no argument list: the only variable is a path the service already validated. Like the Recycle Bin,
    // this must run in the user's session (the tray), because the service has no printers and no desktop.
    public Task<CommandReply> PrintAsync(string realPath, CancellationToken ct)
    {
        if (!File.Exists(realPath) || !PrintableTypes.IsAllowed(realPath)) return Task.FromResult(CommandReply.Fail("not_printable"));
        try
        {
            var psi = new ProcessStartInfo(realPath) { Verb = "print", UseShellExecute = true, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden };
            using var p = Process.Start(psi);
            return Task.FromResult(new CommandReply(true, new { printing = true }));
        }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            return Task.FromResult(CommandReply.Fail("print_failed"));     // no program set up to print this kind of file
        }
    }

    public Task<CommandReply> CloseAppAsync(string processName, CancellationToken ct)
    {
        if (ProtectedProcesses.IsProtected(processName)) return Task.FromResult(CommandReply.Fail("protected_process"));
        var procs = Process.GetProcessesByName(ProtectedProcesses.Normalize(processName));
        if (procs.Length == 0) return Task.FromResult(CommandReply.Fail("not_running"));
        var closed = 0;
        foreach (var p in procs)
        {
            using (p) { try { if (p.CloseMainWindow()) closed++; } catch (InvalidOperationException) { } } // polite close; never Kill()
        }
        return Task.FromResult(new CommandReply(true, new { requestedToClose = closed, found = procs.Length }));
    }
}
