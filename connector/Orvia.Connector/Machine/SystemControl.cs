using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using Orvia.Connector.Files;

namespace Orvia.Connector.Machine;

/// <summary>Things that act on the whole machine. Only ever called after approval has been verified.</summary>
public interface ISystemControl
{
    Task<CommandReply> LockAsync(CancellationToken ct);
    Task<CommandReply> ShutdownAsync(int delaySeconds, CancellationToken ct);
    Task<CommandReply> CloseAppAsync(string processName, CancellationToken ct);
}

/// <summary>Processes the AI may never close, even with an approval: the OS itself and security software.</summary>
public static class ProtectedProcesses
{
    private static readonly HashSet<string> Names = new(StringComparer.OrdinalIgnoreCase)
    {
        "system", "idle", "registry", "smss", "csrss", "wininit", "winlogon", "services", "lsass", "lsaiso", "svchost",
        "dwm", "explorer", "fontdrvhost", "sihost", "taskhostw", "ctfmon", "spoolsv", "msmpeng", "nissrv",
        "securityhealthservice", "securityhealthsystray", "mssense", "taskmgr", "orvia", "orvia.connector", "orvia.service", "orvia.tray",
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
        foreach (var a in new[] { "/s", "/t", delaySeconds.ToString(), "/c", "Orvia: shutdown approved on your phone. Cancel with: shutdown /a" }) psi.ArgumentList.Add(a);
        using var p = Process.Start(psi);
        return Task.FromResult(p is null ? CommandReply.Fail("shutdown_failed") : new CommandReply(true, new { scheduledInSeconds = delaySeconds }));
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
