using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

namespace Orvia.Connector;

public sealed record SessionResult(bool EverConnected, TimeSpan Lasted, int? CloseCode, string Reason);

/// <summary>One connection attempt: connect, heartbeat, watch for dead sockets. Returns why it ended.</summary>
public sealed class Session(Uri uri, string pcId, DeviceKey key, TimeSpan heartbeat, Action<string> log)
{
    public async Task<SessionResult> RunAsync(CancellationToken ct)
    {
        using var ws = new ClientWebSocket();
        // Fresh signature per connection attempt: proves we hold the device private key.
        var ts = Protocol.Now();
        ws.Options.SetRequestHeader("x-orvia-ts", ts.ToString());
        ws.Options.SetRequestHeader("x-orvia-sig", key.Sign(Protocol.WsMessage(pcId, ts)));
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
        var lastAck = DateTime.UtcNow;
        var receiver = Task.Run(async () =>
        {
            var buf = new byte[8192];
            while (ws.State == WebSocketState.Open)
            {
                var r = await ws.ReceiveAsync(buf, ct);
                if (r.MessageType == WebSocketMessageType.Close) return;
                lastAck = DateTime.UtcNow;
            }
        }, ct);

        var ping = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { type = "heartbeat" }));
        try
        {
            using var timer = new PeriodicTimer(heartbeat);
            while (!receiver.IsCompleted && ws.State == WebSocketState.Open)
            {
                await ws.SendAsync(ping, WebSocketMessageType.Text, true, ct);
                if (!await timer.WaitForNextTickAsync(ct)) break;
                // No reply for 2.5 heartbeats means the link is dead even though TCP hasn't noticed yet.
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
        catch (Exception e) when (e is WebSocketException or IOException)
        {
            return new SessionResult(true, DateTime.UtcNow - started, null, $"connection lost: {e.Message}");
        }
    }
}
