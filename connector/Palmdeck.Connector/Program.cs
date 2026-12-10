using Palmdeck.Connector;
using Palmdeck.Connector.Control;
using Palmdeck.Connector.Host;
using Palmdeck.Connector.Ipc;
using Palmdeck.Connector.Machine;

// Dev/console entry point. In production the Windows Service (Palmdeck.Service) + tray (Palmdeck.Tray) host the same code.
//   (no args)  run the connector       pair     pair this PC (console prompts)
//   unpair     forget local identity   tray-sim talk to a running service like the tray would (for testing without Windows)

string? Env(string n) => Environment.GetEnvironmentVariable(n) is { Length: > 0 } v ? v : null;
void Log(string m) => Console.WriteLine($"[palmdeck] {DateTime.Now:HH:mm:ss} {m}");

using var cts = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; cts.Cancel(); };

if (args.Contains("tray-sim")) return await TraySimAsync(cts.Token);

var dir = KeyStore.DefaultDir();
var store = new KeyStore(dir);
var backend = Protocol.RequireSecure(Env("PALMDECK_URL") ?? "http://127.0.0.1:3100");
var hb = TimeSpan.FromSeconds(int.TryParse(Env("PALMDECK_HEARTBEAT_SECONDS"), out var h) ? h : 15);

if (args.Contains("unpair")) { store.Forget(); Log("local identity and key deleted. Revoke the PC from the phone app too."); return 0; }

var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
var folders = Env("PALMDECK_APPROVED_FOLDERS")?.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries)
              ?? new[] { "Downloads", "Documents", "Desktop" }.Select(d => Path.Combine(home, d)).ToArray();

var state = new ControlState(Path.Combine(dir, "stopped.flag"));
// Safe by default: anything but Windows (dev machines) is DRY-RUN and never touches the machine.
var host = new ConnectorHost(new HostOptions(store, backend, hb, folders, Log), state,
    () => OperatingSystem.IsWindows() && Env("PALMDECK_DRY_RUN") is null ? new WindowsSystemControl() : new DryRunSystemControl(Log));

try
{
    var identity = store.LoadIdentity();
    if (identity is null || args.Contains("pair"))
    {
        identity = await host.PairAsync(new ConsolePairingUi(), cts.Token);
        if (identity is null) return 1;
    }
    var code = await host.RunAsync(identity, cts.Token);
    Log($"not retrying: {CloseCodes.Describe(code)}. Run `pair` to pair again.");
    return 1;
}
catch (OperationCanceledException) { Log("stopping"); return 0; }
catch (HttpRequestException e)
{
    // e.g. the server said no (too many attempts), is down, or the address is wrong: say so plainly instead of a stack trace.
    Log($"could not talk to the server at {backend}: {e.Message}");
    return 1;
}

// A text-mode stand-in for the Windows tray: shows banner/state lines, answers pairing prompts, sends stop/resume.
// Type: stop | resume | pair | allow basic|standard|full | deny | quit
async Task<int> TraySimAsync(CancellationToken ct)
{
    var client = new AgentClient(Env("PALMDECK_PIPE") ?? AgentServer.DefaultPipeName);
    client.State += s => Console.WriteLine($"[tray] state: stopped={s.Stopped} controlling={s.Controlling} online={s.Online} paired={s.Paired}"
                                           + (s.Controlling ? "   <<< BANNER: AI is controlling this PC >>>" : ""));
    client.PairCode += (c, e, l) => Console.WriteLine($"[tray] pairing code: {c} (until {e:HH:mm:ss}Z){(l is null ? "" : " link: " + l)}");
    client.PairAsk += u => Console.WriteLine($"[tray] ALLOW? a phone signed in as {u} wants to control this PC. Type: allow basic|standard|full  or  deny");
    client.Info += m => Console.WriteLine($"[tray] {m}");
    client.UserAction = (a, p) => { Console.WriteLine($"[tray] (dry-run) would {a} {p}"); return Task.FromResult(new Palmdeck.Connector.Files.CommandReply(true)); };
    var run = client.RunAsync(ct);
    while (!ct.IsCancellationRequested && Console.ReadLine() is { } line)
    {
        var w = line.Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries);
        switch (w.FirstOrDefault())
        {
            case "stop": if (!await client.StopAsync()) Console.WriteLine("[tray] NOT DELIVERED: not connected to the service"); break;
            case "resume": await client.ResumeAsync(); break;
            case "pair": await client.RequestPairingAsync(); break;
            case "allow": await client.AnswerAllowAsync(w.ElementAtOrDefault(1)); break;
            case "deny": await client.AnswerAllowAsync(null); break;
            case "quit": return 0;
        }
    }
    return 0;
}
