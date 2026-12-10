using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Palmdeck.Connector.Control;
using Palmdeck.Connector.Files;

namespace Palmdeck.Connector;

public sealed record SessionResult(bool EverConnected, TimeSpan Lasted, int? CloseCode, string Reason);

/// <summary>One connection attempt: connect, heartbeat, run commands, watch for dead sockets. Returns why it ended.</summary>
public sealed class Session(Uri uri, string pcId, DeviceKey key, TimeSpan heartbeat, CommandRouter router, ControlState state, Action<string> log)
{
    private volatile Func<byte[], Task>? _sink;
    /// <summary>Send an event (e.g. download finished) on the current connection. False if offline.</summary>
    public bool TrySendEvent(byte[] bytes) { var s = _sink; if (s is null) return false; _ = s(bytes).ContinueWith(_ => { }, TaskScheduler.Default); return true; }

    private const int MaxMessageBytes = 64 * 1024;
    private static readonly TimeSpan CommandTimeout = TimeSpan.FromSeconds(25);

    public async Task<SessionResult> RunAsync(CancellationToken ct)
    {
        using var ws = new ClientWebSocket();
        // Fresh signature per connection attempt: proves we hold the device private key.
        var ts = Protocol.Now();
        ws.Options.SetRequestHeader("x-palmdeck-ts", ts.ToString());
        ws.Options.SetRequestHeader("x-palmdeck-sig", key.Sign(Protocol.WsMessage(pcId, ts)));
        var started = DateTime.UtcNow;
        try
        {
            using var connectTimeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            connectTimeout.CancelAfter(TimeSpan.FromSeconds(10));
            await ws.ConnectAsync(uri, connectTimeout.Token);
        }
        catch (Exception e) when (e is WebSocketException or OperationCanceledException or HttpRequestException && !ct.IsCancellationRequested)
        {
            return new SessionResult(false, TimeSpan.Zero, null, $"connect failed: {e.Message}");
        }

        log($"connected to {uri.Host}:{uri.Port}");
        state.SetOnline(true);
        var lastAck = DateTime.UtcNow;
        var sendLock = new SemaphoreSlim(1);       // a WebSocket allows only one send at a time
        var oneCommandAtATime = new SemaphoreSlim(1);
        using var sessionCts = CancellationTokenSource.CreateLinkedTokenSource(ct);

        async Task SendAsync(byte[] bytes)
        {
            await sendLock.WaitAsync(sessionCts.Token);
            try { if (ws.State == WebSocketState.Open) await ws.SendAsync(bytes, WebSocketMessageType.Text, true, sessionCts.Token); }
            finally { sendLock.Release(); }
        }

        _sink = SendAsync;

        async Task RunCommandAsync(JsonElement root)
        {
            // Malformed commands are dropped; the backend will time out. We never guess what was meant.
            if (!root.TryGetProperty("stepId", out var sid) || sid.ValueKind != JsonValueKind.String || !Guid.TryParse(sid.GetString(), out _)) return;
            var stepId = sid.GetString()!;
            var action = root.TryGetProperty("action", out var a) && a.ValueKind == JsonValueKind.String ? a.GetString()! : "";
            var args = root.TryGetProperty("args", out var ar) ? ar : default;
            var approval = root.TryGetProperty("approval", out var ap) ? ap : default;

            await oneCommandAtATime.WaitAsync(sessionCts.Token);
            try
            {
                // Linked to the Stop switch, so pressing STOP interrupts a command that is already running.
                using var cmdCts = CancellationTokenSource.CreateLinkedTokenSource(sessionCts.Token, state.StopToken);
                cmdCts.CancelAfter(CommandTimeout);
                log($"command {action}");
                state.BeginCommand();                       // tray shows "AI is controlling this PC"
                CommandReply reply;
                try { reply = await router.HandleAsync(stepId, action, args, approval, cmdCts.Token); }
                finally { state.EndCommand(); }
                if (state.Stopped && !reply.Ok && reply.Error == "timeout") reply = CommandReply.Fail("stopped_by_owner");
                log($"  -> {(reply.Ok ? "ok" : reply.Error)}");
                await SendAsync(Protocol.SerializeResult(stepId, reply));
            }
            finally { oneCommandAtATime.Release(); }
        }

        var receiver = Task.Run(async () =>
        {
            var buf = new byte[8192];
            using var msg = new MemoryStream();
            while (ws.State == WebSocketState.Open)
            {
                var r = await ws.ReceiveAsync(buf, sessionCts.Token);
                if (r.MessageType == WebSocketMessageType.Close)
                {
                    // Finish the close handshake politely so the server sees a clean close (not a dropped connection).
                    try { await ws.CloseOutputAsync(ws.CloseStatus ?? WebSocketCloseStatus.NormalClosure, "", CancellationToken.None); } catch (Exception e) when (e is WebSocketException or IOException or ObjectDisposedException) { }
                    return;
                }
                msg.Write(buf, 0, r.Count);
                if (msg.Length > MaxMessageBytes) { await ws.CloseAsync(WebSocketCloseStatus.MessageTooBig, "too big", CancellationToken.None); return; }
                if (!r.EndOfMessage) continue;

                lastAck = DateTime.UtcNow;
                try
                {
                    using var doc = JsonDocument.Parse(msg.ToArray());
                    var root = doc.RootElement.Clone();
                    if (root.TryGetProperty("type", out var t) && t.GetString() == "command")
                        _ = Task.Run(() => RunCommandAsync(root), sessionCts.Token); // heartbeats keep flowing meanwhile
                }
                catch (JsonException) { /* ignore garbage */ }
                msg.SetLength(0);
            }
        }, sessionCts.Token);

        var ping = JsonSerializer.SerializeToUtf8Bytes(new { type = "heartbeat" });
        try
        {
            using var timer = new PeriodicTimer(heartbeat);
            // The wait between heartbeats must end the moment the receiver does (server closed or the link died), not at the next tick:
            // measured in step 6.2, a revoked PC used to stay connected for up to one heartbeat (15 s).
            using var receiverEnded = CancellationTokenSource.CreateLinkedTokenSource(ct);
            _ = receiver.ContinueWith(_ => { try { receiverEnded.Cancel(); } catch (ObjectDisposedException) { } }, TaskScheduler.Default);
            while (!receiver.IsCompleted && ws.State == WebSocketState.Open)
            {
                await SendAsync(ping);
                bool another;
                try { another = await timer.WaitForNextTickAsync(receiverEnded.Token); }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested) { another = false; }
                if (!another) break;
                // No traffic for 2.5 heartbeats means the link is dead even though TCP hasn't noticed yet.
                if (DateTime.UtcNow - lastAck > heartbeat * 2.5)
                    return new SessionResult(true, DateTime.UtcNow - started, null, "heartbeat timeout (no ack)");
            }
            if (receiver.IsFaulted) throw receiver.Exception!.GetBaseException();
            return new SessionResult(true, DateTime.UtcNow - started, (int?)ws.CloseStatus, CloseCodes.Describe((int?)ws.CloseStatus));
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            if (ws.State == WebSocketState.Open)
                await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye", CancellationToken.None);
            throw;
        }
        catch (Exception e) when (e is WebSocketException or IOException or OperationCanceledException && !ct.IsCancellationRequested)
        {
            // OperationCanceledException that the OWNER did not ask for: on Windows a send on a connection that just died surfaces this way
            // (found by the Windows CI run). It is a lost connection to retry, not a shutdown request.
            return new SessionResult(true, DateTime.UtcNow - started, null, $"connection lost: {e.Message}");
        }
        finally { _sink = null; sessionCts.Cancel(); }
    }
}
