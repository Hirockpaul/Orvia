using System.IO.Pipes;
using System.Text.Json;
using Palmdeck.Connector.Control;
using Palmdeck.Connector.Files;

namespace Palmdeck.Connector.Ipc;

/// <summary>Tray side of the link. The tray UI binds to these events; all logic stays here so it is testable without Windows.</summary>
public sealed class AgentClient(string pipeName = AgentServer.DefaultPipeName)
{
    private readonly SemaphoreSlim _sendLock = new(1);
    private Stream? _stream;

    /// <summary>True while the link to the service is up. The tray must show this: a Stop that was not delivered is not a Stop.</summary>
    public bool Connected => _stream is not null;

    public event Action<StateSnapshot>? State;
    public event Action<string, DateTime, string?>? PairCode;
    public event Action<string>? PairAsk;
    public event Action<string>? Info;
    /// <summary>The service asks this (user-session) process to act. Return success/error; the result goes back to the service.</summary>
    public Func<string, string?, Task<CommandReply>>? UserAction { get; set; }

    public async Task RunAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                await using var pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
                await pipe.ConnectAsync(2000, ct);
                _stream = pipe;
                var reader = new LineReader(pipe);
                while (await reader.ReadLineAsync(ct) is { } line) _ = HandleAsync(line, ct);
            }
            catch (OperationCanceledException) { break; }
            catch (Exception e) when (e is IOException or TimeoutException or InvalidDataException or UnauthorizedAccessException) { }
            _stream = null;
            try { await Task.Delay(1500, ct); } catch (OperationCanceledException) { break; }
        }
    }

    private async Task HandleAsync(string line, CancellationToken ct)
    {
        try
        {
            using var doc = JsonDocument.Parse(line);
            var r = doc.RootElement;
            switch (r.GetProperty("type").GetString())
            {
                case "state": State?.Invoke(r.GetProperty("snapshot").Deserialize<StateSnapshot>(Protocol.Json)!); break;
                case "pair-code": PairCode?.Invoke(r.GetProperty("code").GetString()!, r.GetProperty("expiresUtc").GetDateTime(), r.TryGetProperty("link", out var l) && l.ValueKind == JsonValueKind.String ? l.GetString() : null); break;
                case "pair-ask": PairAsk?.Invoke(r.GetProperty("userHint").GetString()!); break;
                case "info": Info?.Invoke(r.GetProperty("message").GetString()!); break;
                case "user-action":
                    var id = r.GetProperty("id").GetString()!;
                    var action = r.GetProperty("action").GetString()!;
                    var proc = r.TryGetProperty("processName", out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;
                    var result = UserAction is null ? CommandReply.Fail("not_supported") : await UserAction(action, proc);
                    _ = await SendAsync(new { type = "user-action-result", id, ok = result.Ok, error = result.Error }, ct);
                    break;
            }
        }
        catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException or FormatException) { }
    }

    /// <returns>true only if the message was actually written to the service.</returns>
    private async Task<bool> SendAsync(object msg, CancellationToken ct)
    {
        var s = _stream;
        if (s is null) return false;
        try { await Framing.WriteAsync(s, _sendLock, msg, ct); return true; }
        catch (Exception e) when (e is IOException or ObjectDisposedException) { return false; }
    }

    public Task<bool> StopAsync(CancellationToken ct = default) => SendAsync(new { type = "stop" }, ct);
    public Task<bool> ResumeAsync(CancellationToken ct = default) => SendAsync(new { type = "resume" }, ct);
    public Task<bool> RequestPairingAsync(CancellationToken ct = default) => SendAsync(new { type = "pair" }, ct);
    /// <param name="level">"basic"|"standard"|"full" to allow; null to deny.</param>
    public Task<bool> AnswerAllowAsync(string? level, CancellationToken ct = default) => SendAsync(new { type = "allow", level }, ct);
}
