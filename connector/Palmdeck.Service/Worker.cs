using Palmdeck.Connector;
using Palmdeck.Connector.Control;
using ConnectorHostOptions = Palmdeck.Connector.Host.HostOptions;
using Palmdeck.Connector.Host;
using Palmdeck.Connector.Ipc;
using Palmdeck.Connector.Machine;

namespace Palmdeck.Service;

/// <summary>
/// The always-on part: starts at boot, holds the device key, keeps the connection to the backend, runs file actions,
/// verifies approvals. It has no UI (Windows services run in hidden Session 0); the tray app, in the user's session,
/// shows the banner/Stop button/pairing prompts and does lock/close-app, talking to us over a named pipe.
/// </summary>
public sealed class Worker(ILogger<Worker> logger) : BackgroundService
{
    private static string? Env(string n) => Environment.GetEnvironmentVariable(n) is { Length: > 0 } v ? v : null;

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        void Log(string m) => logger.LogInformation("{Message}", m);

        var dir = KeyStore.DefaultDir();
        var store = new KeyStore(dir);
        var backend = Protocol.RequireSecure(Env("PALMDECK_URL") ?? "https://127.0.0.1:3100");
        var heartbeat = TimeSpan.FromSeconds(int.TryParse(Env("PALMDECK_HEARTBEAT_SECONDS"), out var h) ? h : 15);
        // A service runs as SYSTEM, so "my Downloads" is meaningless here: the installer sets the owner's folders.
        var folders = Env("PALMDECK_APPROVED_FOLDERS")?.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries) ?? Array.Empty<string>();

        var state = new ControlState(Path.Combine(dir, "stopped.flag"));
        await using var tray = new AgentServer(state, Env("PALMDECK_PIPE") ?? AgentServer.DefaultPipeName, Log);
        tray.Start();
        var pairRequested = new SemaphoreSlim(0);
        tray.PairRequested += () => pairRequested.Release();

        // Lock/close-app go to the tray (user session). Shutdown runs here. Off Windows (dev) everything is DRY-RUN.
        ISystemControl Factory() => new PipeSystemControl(tray, OperatingSystem.IsWindows() ? new WindowsSystemControl() : new DryRunSystemControl(Log));
        var host = new ConnectorHost(new ConnectorHostOptions(store, backend, heartbeat, folders, Log), state, Factory);
        Log("Palmdeck service started" + (state.Stopped ? " (STOPPED by the owner: all actions refused until resumed)" : ""));

        while (!ct.IsCancellationRequested)
        {
            try
            {
                var identity = store.LoadIdentity();
                if (identity is null)
                {
                    state.SetPaired(false);
                    // Pairing starts ONLY when the owner asks for it at this PC (the tray's "Pair this PC").
                    while (pairRequested.CurrentCount > 0) pairRequested.Wait(0);   // ignore stale requests
                    await pairRequested.WaitAsync(ct);
                    try { await host.PairAsync(tray, ct); }
                    catch (HttpRequestException e) { tray.Info($"Could not reach the Palmdeck server: {e.Message}"); }
                    continue;
                }

                var code = await host.RunAsync(identity, ct);
                if (code is CloseCodes.Unauthorized or CloseCodes.Revoked)
                {
                    store.Forget();                                      // the key is useless now; do not hammer the server
                    state.SetPaired(false);
                    tray.Info("This PC was removed or revoked. Pair it again to reconnect.");
                }
                else await Task.Delay(TimeSpan.FromMinutes(1), ct);      // replaced by another instance: back off
            }
            catch (OperationCanceledException) { break; }
            catch (Exception e) { logger.LogError(e, "connector loop failed; retrying"); await Task.Delay(TimeSpan.FromSeconds(10), CancellationToken.None); }
        }
    }
}
