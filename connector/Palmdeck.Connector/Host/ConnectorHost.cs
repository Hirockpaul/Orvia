using Palmdeck.Connector.Approvals;
using Palmdeck.Connector.Control;
using Palmdeck.Connector.Files;
using Palmdeck.Connector.Machine;

namespace Palmdeck.Connector.Host;

public sealed record HostOptions(KeyStore Store, Uri Backend, TimeSpan Heartbeat, IReadOnlyList<string> ApprovedFolders, Action<string> Log);

/// <summary>Everything the connector does, independent of how it is hosted (console, Windows Service, tests).</summary>
public sealed class ConnectorHost(HostOptions o, ControlState state, Func<ISystemControl> systemFactory)
{
    private static readonly TimeSpan StableAfter = TimeSpan.FromSeconds(30);
    private void Log(string m) => o.Log(m);

    /// <summary>Show a code, wait for a phone to claim it, then ask the owner AT THIS PC to allow.</summary>
    public async Task<Identity?> PairAsync(IPairingUi ui, CancellationToken ct)
    {
        o.Store.ReplaceKey(DeviceKey.Generate());           // fresh key for a new pairing
        using var key = o.Store.LoadOrCreateKey();
        using var client = new PairingClient(Protocol.ToHttp(o.Backend), key);
        var start = await client.StartAsync(Environment.GetEnvironmentVariable("PALMDECK_PC_NAME") is { Length: > 0 } n ? n : Environment.MachineName, ct);
        var link = PairingLink.Build(start.Code, o.Backend.ToString());
        ui.ShowCode(start.Code, start.ExpiresAt.ToUniversalTime(), link);

        var failures = 0;
        while (!ct.IsCancellationRequested)
        {
            await Task.Delay(TimeSpan.FromSeconds(1), ct);
            PollResult p;
            // A hiccup (server restarting, brief network loss, being throttled) must not abort a pairing a person is in the middle of.
            try { p = await client.PollAsync(start.PairingId, ct); failures = 0; }
            catch (HttpRequestException) when (++failures < 15) { continue; }
            switch (p.State)
            {
                case "waiting": continue;
                case "expired": ui.Info("The code expired. Start pairing again to get a new one."); return null;
                case "allowed" or "denied": ui.Info($"Pairing already {p.State}."); return null;
                case "claimed":
                    var level = await ui.AskAllowAsync(p.UserHint ?? "unknown", ct);
                    if (level is null)
                    {
                        await client.DenyAsync(start.PairingId, ct);
                        ui.Info("Denied. Nothing was paired.");
                        return null;
                    }
                    var (pcId, serverKey) = await client.AllowAsync(start.PairingId, level, ct);
                    var id = new Identity(pcId, o.Backend.ToString(), level, serverKey);   // pin the server's approval key
                    o.Store.SaveIdentity(id);
                    state.SetPaired(true);
                    ui.Info($"Paired as PC {pcId} with {level} access.");
                    return id;
            }
        }
        return null;
    }

    /// <summary>Connect and serve commands with reconnect. Returns the fatal close code, or throws OperationCanceledException on shutdown.</summary>
    public async Task<int> RunAsync(Identity identity, CancellationToken ct)
    {
        using var key = o.Store.LoadOrCreateKey();
        var uri = new Uri($"{Protocol.ToWs(o.Backend).ToString().TrimEnd('/')}/ws/connector?pcId={Uri.EscapeDataString(identity.PcId)}");

        var guard = new PathGuard(o.ApprovedFolders);
        foreach (var r in guard.Roots) Log($"approved folder: {r.RealPath}");
        foreach (var r in guard.Rejected) Log($"ignored approved folder (missing or too broad): {r}");
        if (guard.Roots.Count == 0) Log("WARNING: no approved folders; file actions will find nothing.");

        using var uploader = new Uploader(Protocol.ToHttp(o.Backend), identity.PcId, key);
        var system = systemFactory();
        if (system is DryRunSystemControl) Log("system actions are in DRY-RUN mode (nothing will be locked, closed or shut down).");
        if (identity.ServerKey is null) Log("no approval key pinned: lock/shutdown/close need re-pairing (run `pair`).");
        var verifier = new ApprovalVerifier(identity.PcId, identity.ServerKey, new FileNonceStore(Path.Combine(o.Store.Dir, "used-nonces.json")));
        var refs = new RefTable();
        Session? session = null;
        using var watcher = new DownloadWatcher(guard, refs, e =>
        {
            if (state.Stopped) return;                                   // STOP wins: no announcements either
            Log($"watch event: {e.Kind}");
            if (session is null || !session.TrySendEvent(Protocol.SerializeEvent(e))) Log("  (offline: event dropped)");
        }, log: Log);
        state.StopRequested += watcher.Cancel;
        var router = new CommandRouter(new FileActions(guard, refs, uploader.UploadAsync), system, verifier, identity.AccessLevel,
            () => state.Stopped, Log, watcher);
        session = new Session(uri, identity.PcId, key, o.Heartbeat, router, state, Log);
        var backoff = new Backoff();
        state.SetPaired(true);
        Log($"starting as PC {identity.PcId}" + (state.Stopped ? " (STOPPED by the owner: all actions refused until resumed)" : ""));

        try
        {
            while (!ct.IsCancellationRequested)
            {
                var result = await session.RunAsync(ct);
                state.SetOnline(false);
                Log(result.Reason);
                if (CloseCodes.IsFatal(result.CloseCode)) return result.CloseCode!.Value;
                if (result.EverConnected && result.Lasted >= StableAfter) backoff.Reset();
                var delay = backoff.Next();
                Log($"reconnecting in {delay.TotalSeconds:0.0}s (attempt {backoff.Attempt})");
                await Task.Delay(delay, ct);
            }
        }
        finally { state.SetOnline(false); }
        return 0;
    }
}
