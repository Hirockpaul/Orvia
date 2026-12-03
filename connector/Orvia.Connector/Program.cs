using Orvia.Connector;
using Orvia.Connector.Approvals;
using Orvia.Connector.Files;
using Orvia.Connector.Machine;

string? Env(string n) => Environment.GetEnvironmentVariable(n) is { Length: > 0 } v ? v : null;
void Log(string m) => Console.WriteLine($"[orvia] {DateTime.Now:HH:mm:ss} {m}");

var store = new KeyStore(KeyStore.DefaultDir());
var backend = Protocol.RequireSecure(Env("ORVIA_URL") ?? "http://127.0.0.1:3100");
var hb = TimeSpan.FromSeconds(int.TryParse(Env("ORVIA_HEARTBEAT_SECONDS"), out var h) ? h : 15);
var stableAfter = TimeSpan.FromSeconds(30);

using var cts = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; cts.Cancel(); };

if (args.Contains("unpair")) { store.Forget(); Log("local identity and key deleted. Revoke the PC from the phone app too."); return 0; }

try
{
    var identity = store.LoadIdentity();
    if (identity is null || args.Contains("pair"))
    {
        identity = await PairAsync(cts.Token);
        if (identity is null) return 1;
    }
    return await RunAsync(identity, cts.Token);
}
catch (OperationCanceledException) { Log("stopping"); return 0; }

// ---- pairing: show a code, wait for a phone, then ask the PC's owner to allow ----
async Task<Identity?> PairAsync(CancellationToken ct)
{
    store.ReplaceKey(DeviceKey.Generate());           // fresh key for a new pairing
    using var key = store.LoadOrCreateKey();
    using var client = new PairingClient(Protocol.ToHttp(backend), key);
    var start = await client.StartAsync(Env("ORVIA_PC_NAME") ?? Environment.MachineName, ct);

    Console.WriteLine();
    Console.WriteLine("  ┌───────────────────────────────────────────────┐");
    Console.WriteLine($"  │  Pairing code:  {start.Code,-8}   (valid ~2 minutes)  │");
    Console.WriteLine("  │  Open the Orvia phone app and enter this code. │");
    Console.WriteLine("  └───────────────────────────────────────────────┘");
    Console.WriteLine();

    while (!ct.IsCancellationRequested)
    {
        await Task.Delay(TimeSpan.FromSeconds(2), ct);
        var p = await client.PollAsync(start.PairingId, ct);
        switch (p.State)
        {
            case "waiting": continue;
            case "expired": Log("the code expired. Run again to get a new one."); return null;
            case "allowed" or "denied": Log($"pairing already {p.State}."); return null;
            case "claimed":
                Console.WriteLine($"A phone signed in as {p.UserHint} wants to control THIS PC.");
                Console.Write("Type  basic | standard | full  to ALLOW, or anything else to deny: ");
                var answer = (Console.ReadLine() ?? "").Trim().ToLowerInvariant();
                if (answer is not ("basic" or "standard" or "full"))
                {
                    await client.DenyAsync(start.PairingId, ct);
                    Log("denied. Nothing was paired.");
                    return null;
                }
                var (pcId, serverKey) = await client.AllowAsync(start.PairingId, answer, ct);
                var id = new Identity(pcId, backend.ToString(), answer, serverKey);   // pin the server's approval key
                store.SaveIdentity(id);
                Log($"paired as PC {pcId} with {answer} access.");
                return id;
        }
    }
    return null;
}

// Folders the AI may touch. Default: Downloads, Documents, Desktop. Override: ORVIA_APPROVED_FOLDERS (path-separator list).
IEnumerable<string> ApprovedFolders()
{
    if (Env("ORVIA_APPROVED_FOLDERS") is { } custom) return custom.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries);
    var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    return new[] { "Downloads", "Documents", "Desktop" }.Select(d => Path.Combine(home, d));
}

// ---- normal operation: signed connection with reconnect ----
async Task<int> RunAsync(Identity identity, CancellationToken ct)
{
    using var key = store.LoadOrCreateKey();
    var uri = new Uri($"{Protocol.ToWs(backend).ToString().TrimEnd('/')}/ws/connector?pcId={Uri.EscapeDataString(identity.PcId)}");
    var guard = new PathGuard(ApprovedFolders());
    foreach (var r in guard.Roots) Log($"approved folder: {r.RealPath}");
    foreach (var r in guard.Rejected) Log($"ignored approved folder (missing or too broad): {r}");
    if (guard.Roots.Count == 0) Log("WARNING: no approved folders; file actions will find nothing.");
    using var uploader = new Uploader(Protocol.ToHttp(backend), identity.PcId, key);
    // Safe by default: on anything but Windows (dev machines) risky actions are DRY-RUN and never touch the machine.
    ISystemControl system = OperatingSystem.IsWindows() && Env("ORVIA_DRY_RUN") is null ? new WindowsSystemControl() : new DryRunSystemControl(Log);
    if (system is DryRunSystemControl) Log("system actions are in DRY-RUN mode (nothing will be locked, closed or shut down).");
    if (identity.ServerKey is null) Log("no approval key pinned: lock/shutdown/close need re-pairing (run `pair`).");
    var verifier = new ApprovalVerifier(identity.PcId, identity.ServerKey, new FileNonceStore(Path.Combine(KeyStore.DefaultDir(), "used-nonces.json")));
    var router = new CommandRouter(new FileActions(guard, new RefTable(), uploader.UploadAsync), system, verifier, identity.AccessLevel, log: Log);
    var session = new Session(uri, identity.PcId, key, hb, router, Log);
    var backoff = new Backoff();
    Log($"starting as PC {identity.PcId}");

    while (!ct.IsCancellationRequested)
    {
        var result = await session.RunAsync(ct);
        Log(result.Reason);
        if (CloseCodes.IsFatal(result.CloseCode))
        {
            Log("not retrying: " + CloseCodes.Describe(result.CloseCode) + ". Run `pair` to pair again.");
            return 1;
        }
        if (result.EverConnected && result.Lasted >= stableAfter) backoff.Reset();
        var delay = backoff.Next();
        Log($"reconnecting in {delay.TotalSeconds:0.0}s (attempt {backoff.Attempt})");
        await Task.Delay(delay, ct);
    }
    return 0;
}
