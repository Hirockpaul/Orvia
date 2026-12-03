using Orvia.Connector;

string Env(string name) =>
    Environment.GetEnvironmentVariable(name) is { Length: > 0 } v ? v : throw new InvalidOperationException($"Missing env var {name}");

var baseUrl = Environment.GetEnvironmentVariable("ORVIA_URL") ?? "ws://127.0.0.1:3100";
var pcId = Env("ORVIA_PC_ID");
var devKey = Env("ORVIA_DEV_KEY"); // never logged
var hb = TimeSpan.FromSeconds(int.TryParse(Environment.GetEnvironmentVariable("ORVIA_HEARTBEAT_SECONDS"), out var h) ? h : 15);
var stableAfter = TimeSpan.FromSeconds(30); // a connection must last this long before backoff resets

void Log(string m) => Console.WriteLine($"[orvia] {DateTime.Now:HH:mm:ss} {m}");

using var cts = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; cts.Cancel(); };

var uri = new Uri($"{baseUrl.TrimEnd('/')}/ws/connector?pcId={Uri.EscapeDataString(pcId)}");
var backoff = new Backoff();
var session = new Session(uri, devKey, hb, Log);
Log($"starting as PC {pcId}");

try
{
    while (!cts.IsCancellationRequested)
    {
        var result = await session.RunAsync(cts.Token);
        Log(result.Reason);

        if (CloseCodes.IsFatal(result.CloseCode))
        {
            Log("not retrying: " + CloseCodes.Describe(result.CloseCode));
            return 1;
        }
        if (result.EverConnected && result.Lasted >= stableAfter) backoff.Reset();

        var delay = backoff.Next();
        Log($"reconnecting in {delay.TotalSeconds:0.0}s (attempt {backoff.Attempt})");
        await Task.Delay(delay, cts.Token);
    }
}
catch (OperationCanceledException) { Log("stopping"); }
return 0;
