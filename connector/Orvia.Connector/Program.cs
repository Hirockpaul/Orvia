using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

// Step 2.1: connect OUT to the backend, authenticate with a dev key, send heartbeats.
// Step 2.2 adds reconnect/backoff; 2.3 replaces the dev key with pairing + device keys.

string Env(string name) =>
    Environment.GetEnvironmentVariable(name) is { Length: > 0 } v ? v : throw new InvalidOperationException($"Missing env var {name}");

var baseUrl = Environment.GetEnvironmentVariable("ORVIA_URL") ?? "ws://127.0.0.1:3100";
var pcId = Env("ORVIA_PC_ID");
var devKey = Env("ORVIA_DEV_KEY"); // never logged
var heartbeatSeconds = int.TryParse(Environment.GetEnvironmentVariable("ORVIA_HEARTBEAT_SECONDS"), out var h) ? h : 15;

using var cts = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; cts.Cancel(); };

using var ws = new ClientWebSocket();
ws.Options.SetRequestHeader("Authorization", $"Bearer {devKey}");
var uri = new Uri($"{baseUrl.TrimEnd('/')}/ws/connector?pcId={Uri.EscapeDataString(pcId)}");

try
{
    await ws.ConnectAsync(uri, cts.Token);
    Console.WriteLine($"[orvia] connected to {uri.Host}:{uri.Port} as PC {pcId}");

    var receiver = ReceiveLoopAsync(ws, cts.Token);
    var heartbeat = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { type = "heartbeat" }));

    using var timer = new PeriodicTimer(TimeSpan.FromSeconds(heartbeatSeconds));
    do
    {
        if (ws.State != WebSocketState.Open) break;
        await ws.SendAsync(heartbeat, WebSocketMessageType.Text, true, cts.Token);
        Console.WriteLine($"[orvia] {DateTime.Now:HH:mm:ss} heartbeat sent");
    } while (await timer.WaitForNextTickAsync(cts.Token) && !receiver.IsCompleted);

    await receiver;
}
catch (OperationCanceledException)
{
    Console.WriteLine("[orvia] stopping");
    if (ws.State == WebSocketState.Open)
        await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye", CancellationToken.None);
}
catch (WebSocketException e)
{
    Console.Error.WriteLine($"[orvia] connection failed: {e.Message}");
    return 1;
}
return 0;

static async Task ReceiveLoopAsync(ClientWebSocket ws, CancellationToken ct)
{
    var buf = new byte[8192];
    while (ws.State == WebSocketState.Open && !ct.IsCancellationRequested)
    {
        var r = await ws.ReceiveAsync(buf, ct);
        if (r.MessageType == WebSocketMessageType.Close)
        {
            Console.WriteLine($"[orvia] server closed: {(int?)ws.CloseStatus} {ws.CloseStatusDescription}");
            return;
        }
        Console.WriteLine($"[orvia] server: {Encoding.UTF8.GetString(buf, 0, r.Count)}");
    }
}
