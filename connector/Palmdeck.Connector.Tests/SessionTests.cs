using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using Palmdeck.Connector;
using Palmdeck.Connector.Approvals;
using Palmdeck.Connector.Control;
using Palmdeck.Connector.Files;
using Palmdeck.Connector.Machine;
using Xunit;

// How fast does the PC react when the server hangs up? Found by the 6.2 measurements: it used to wait for the next heartbeat tick (15 s).
public class SessionTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "palmdeck-session-" + Guid.NewGuid().ToString("N"));
    public SessionTests() => Directory.CreateDirectory(_dir);
    public void Dispose() { try { Directory.Delete(_dir, true); } catch { } }

    private static int FreePort() { var l = new TcpListener(IPAddress.Loopback, 0); l.Start(); var p = ((IPEndPoint)l.LocalEndpoint).Port; l.Stop(); return p; }

    private (Session session, Uri uri) Make(int port, TimeSpan heartbeat)
    {
        var router = new CommandRouter(new FileActions(new PathGuard(Array.Empty<string>()), new RefTable(), (_, _, _, _) => Task.FromResult("t")),
            new DryRunSystemControl(), new ApprovalVerifier("pc", null, new InMemoryNonceStore()), "basic");
        var uri = new Uri($"ws://127.0.0.1:{port}/ws/connector?pcId=pc");
        return (new Session(uri, "pc", DeviceKey.Generate(), heartbeat, router, new ControlState(Path.Combine(_dir, "stopped.flag")), _ => { }), uri);
    }

    /// <summary>A server that accepts one connection and then does `afterAccept` to it.</summary>
    private static async Task Serve(int port, Func<WebSocket, Task> afterAccept, CancellationToken ct)
    {
        using var http = new HttpListener();
        http.Prefixes.Add($"http://127.0.0.1:{port}/");
        http.Start();
        var ctx = await http.GetContextAsync().WaitAsync(ct);
        var ws = (await ctx.AcceptWebSocketAsync(null)).WebSocket;
        await afterAccept(ws);
        await Task.Delay(500, ct);
    }

    [Fact]
    public async Task A_close_from_the_server_ends_the_session_at_once_not_at_the_next_heartbeat()
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        int port = FreePort();
        var server = Serve(port, ws => ws.CloseOutputAsync((WebSocketCloseStatus)4403, "revoked", cts.Token)   /* not CloseAsync: on Windows it waits for the peer and throws if a message arrives first */, cts.Token);
        var (session, _) = Make(port, heartbeat: TimeSpan.FromSeconds(30));          // a long heartbeat: only a prompt reaction passes
        var sw = Stopwatch.StartNew();
        var result = await session.RunAsync(cts.Token);
        Assert.True(sw.Elapsed < TimeSpan.FromSeconds(3), $"took {sw.Elapsed.TotalSeconds:0.0} s to notice");
        Assert.Equal(4403, result.CloseCode);
        Assert.True(CloseCodes.IsFatal(result.CloseCode));                              // so the PC stops instead of retrying
        await server;
    }

    [Fact]
    public async Task A_connection_that_dies_ends_the_session_at_once_too()
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        int port = FreePort();
        var server = Serve(port, ws => { ws.Abort(); return Task.CompletedTask; }, cts.Token);       // no close frame: the server just vanishes
        var (session, _) = Make(port, heartbeat: TimeSpan.FromSeconds(30));
        var sw = Stopwatch.StartNew();
        var result = await session.RunAsync(cts.Token);
        Assert.True(sw.Elapsed < TimeSpan.FromSeconds(3), $"took {sw.Elapsed.TotalSeconds:0.0} s to notice");
        Assert.True(result.EverConnected);
        Assert.False(CloseCodes.IsFatal(result.CloseCode));                             // a crash is retried, not fatal
        await server;
    }
}
