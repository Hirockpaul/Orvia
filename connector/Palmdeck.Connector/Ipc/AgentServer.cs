using System.Collections.Concurrent;
using System.IO.Pipes;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.Json;
using Palmdeck.Connector.Control;
using Palmdeck.Connector.Files;
using Palmdeck.Connector.Host;

namespace Palmdeck.Connector.Ipc;

/// <summary>
/// Service side of the service ⇄ tray link. The service lives in hidden "Session 0" and cannot show UI or touch the
/// user's desktop, so the tray (in the user's session) shows the banner/Stop button/pairing prompts and performs
/// lock / close-app. One tray at a time. Trust model: only the interactive desktop user may connect (see CreatePipe).
/// </summary>
public sealed class AgentServer(ControlState state, string pipeName, Action<string> log) : IPairingUi, IAsyncDisposable
{
    public const string DefaultPipeName = "palmdeck-agent";
    public TimeSpan UserActionTimeout { get; set; } = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan AllowTimeout = TimeSpan.FromMinutes(3);

    private readonly CancellationTokenSource _cts = new();
    private readonly SemaphoreSlim _sendLock = new(1);
    private readonly ConcurrentDictionary<string, TaskCompletionSource<CommandReply>> _pendingActions = new();
    private TaskCompletionSource<string?>? _pendingAllow;
    private Stream? _client;
    private Task? _loop;

    public event Action? PairRequested;
    public bool TrayConnected => _client is not null;

    public void Start()
    {
        state.Changed += OnState;
        _loop = Task.Run(() => AcceptLoopAsync(_cts.Token));
    }

    // ---------------- pipe creation ----------------
    private NamedPipeServerStream CreatePipe()
    {
        if (OperatingSystem.IsWindows()) return CreateWindowsPipe(pipeName);
        return new NamedPipeServerStream(pipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
    }

    [SupportedOSPlatform("windows")]
    private static NamedPipeServerStream CreateWindowsPipe(string name)
    {
        // SYSTEM (us), Administrators, and users logged on at the desktop. Not "Everyone", not network users.
        var sec = new PipeSecurity();
        foreach (var (sid, rights) in new[]
        {
            (WellKnownSidType.LocalSystemSid, PipeAccessRights.FullControl),
            (WellKnownSidType.BuiltinAdministratorsSid, PipeAccessRights.FullControl),
            (WellKnownSidType.InteractiveSid, PipeAccessRights.ReadWrite),
        })
            sec.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(sid, null), rights, AccessControlType.Allow));
        // 64 KB buffers, not 0: with zero-size buffers a Windows pipe write blocks until the other side reads, so a tray that is slow or
        // not reading would stall the service before it reads anything (found by the Windows CI run; Linux sockets buffer and hid it).
        return NamedPipeServerStreamAcl.Create(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 64 * 1024, 64 * 1024, sec);
    }

    // ---------------- connection handling ----------------
    private async Task AcceptLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            NamedPipeServerStream pipe;
            try { pipe = CreatePipe(); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                // e.g. another service instance already owns the pipe. Say so and keep trying; do not die silently.
                log($"cannot create the tray pipe ({e.Message}); retrying in 5s");
                try { await Task.Delay(TimeSpan.FromSeconds(5), ct); } catch (OperationCanceledException) { break; }
                continue;
            }
            await using var _ = pipe;
            try
            {
                await pipe.WaitForConnectionAsync(ct);
                _client = pipe;
                log("tray connected");
                await SendAsync(new { type = "state", snapshot = state.Snapshot() }, ct);
                var reader = new LineReader(pipe);
                while (await reader.ReadLineAsync(ct) is { } line) Handle(line);
            }
            catch (OperationCanceledException) { break; }
            catch (Exception e) when (e is IOException or InvalidDataException or ObjectDisposedException) { log($"tray link dropped: {e.Message}"); }
            finally
            {
                _client = null;
                _pendingAllow?.TrySetResult(null);                                      // nobody to ask = deny
                foreach (var t in _pendingActions.Values) t.TrySetResult(CommandReply.Fail("tray_disconnected"));
                _pendingActions.Clear();
                log("tray disconnected");
            }
        }
    }

    private void Handle(string line)
    {
        try
        {
            using var doc = JsonDocument.Parse(line);
            var r = doc.RootElement;
            switch (r.TryGetProperty("type", out var t) ? t.GetString() : null)
            {
                case "stop": state.Stop(); log("STOP pressed on this PC"); break;
                case "resume": state.Resume(); log("AI resumed by the PC owner"); break;
                case "pair": PairRequested?.Invoke(); break;
                case "allow":
                    var level = r.TryGetProperty("level", out var l) && l.ValueKind == JsonValueKind.String ? l.GetString() : null;
                    _pendingAllow?.TrySetResult(level is "basic" or "standard" or "full" ? level : null);   // anything else = deny
                    break;
                case "user-action-result":
                    var id = r.GetProperty("id").GetString()!;
                    if (_pendingActions.TryRemove(id, out var tcs))
                        tcs.TrySetResult(r.GetProperty("ok").GetBoolean() ? new CommandReply(true, null) : CommandReply.Fail(r.TryGetProperty("error", out var e) ? e.GetString() ?? "failed" : "failed"));
                    break;
                // unknown message types are ignored on purpose
            }
        }
        catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException) { /* ignore garbage */ }
    }

    private async Task SendAsync(object msg, CancellationToken ct)
    {
        var c = _client;
        if (c is null) return;
        try { await Framing.WriteAsync(c, _sendLock, msg, ct); } catch (Exception e) when (e is IOException or ObjectDisposedException) { }
    }

    private void OnState(StateSnapshot s) => _ = SendAsync(new { type = "state", snapshot = s }, _cts.Token);

    // ---------------- user-session actions (lock, close app) ----------------
    public async Task<CommandReply> RunUserActionAsync(string action, string? processName, CancellationToken ct)
    {
        if (_client is null) return CommandReply.Fail("tray_not_running");
        var id = Guid.NewGuid().ToString("N");
        var tcs = new TaskCompletionSource<CommandReply>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pendingActions[id] = tcs;
        await SendAsync(new { type = "user-action", id, action, processName }, ct);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(UserActionTimeout);
        try { return await tcs.Task.WaitAsync(timeout.Token); }
        catch (OperationCanceledException) { _pendingActions.TryRemove(id, out _); return CommandReply.Fail("tray_timeout"); }
    }

    // ---------------- IPairingUi over the pipe ----------------
    public void ShowCode(string code, DateTime expiresUtc, string link) => _ = SendAsync(new { type = "pair-code", code, expiresUtc, link }, _cts.Token);
    public void Info(string message) { log(message); _ = SendAsync(new { type = "info", message }, _cts.Token); }

    public async Task<string?> AskAllowAsync(string userHint, CancellationToken ct)
    {
        if (_client is null) return null;           // no human at this PC to ask → deny
        _pendingAllow = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        await SendAsync(new { type = "pair-ask", userHint }, ct);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(AllowTimeout);
        try { return await _pendingAllow.Task.WaitAsync(timeout.Token); }
        catch (OperationCanceledException) { return null; }
        finally { _pendingAllow = null; }
    }

    public async ValueTask DisposeAsync()
    {
        state.Changed -= OnState;
        await _cts.CancelAsync();
        if (_loop is not null) try { await _loop; } catch { }
        _cts.Dispose();
    }
}
