namespace Palmdeck.Connector.Control;

public sealed record StateSnapshot(bool Stopped, bool Controlling, bool Online, bool Paired);

/// <summary>
/// The emergency STOP switch plus what the tray banner shows. Stop wins over everything: new commands are refused,
/// running ones are cancelled, and it stays stopped across restarts until the owner resumes.
/// </summary>
public sealed class ControlState
{
    private readonly object _lock = new();
    private readonly string? _flagFile;
    private CancellationTokenSource _stopCts = new();
    private int _active;
    private bool _stopped, _online, _paired;

    public event Action<StateSnapshot>? Changed;
    /// <summary>Raised once when the owner presses Stop (used to cancel background watches).</summary>
    public event Action? StopRequested;

    public ControlState(string? persistFile = null)
    {
        _flagFile = persistFile;
        _stopped = persistFile is not null && File.Exists(persistFile);
        if (_stopped) _stopCts.Cancel();
    }

    public bool Stopped { get { lock (_lock) return _stopped; } }
    /// <summary>Cancelled while stopped. Link running commands to it so Stop interrupts them.</summary>
    public CancellationToken StopToken { get { lock (_lock) return _stopCts.Token; } }

    public StateSnapshot Snapshot() { lock (_lock) return new(_stopped, _active > 0, _online, _paired); }

    public void Stop()
    {
        lock (_lock)
        {
            if (_stopped) return;
            _stopped = true;
            _stopCts.Cancel();
            Persist(true);
        }
        StopRequested?.Invoke();
        Raise();
    }

    public void Resume()
    {
        lock (_lock)
        {
            if (!_stopped) return;
            _stopped = false;
            _stopCts = new CancellationTokenSource();
            Persist(false);
        }
        Raise();
    }

    public void BeginCommand() { lock (_lock) _active++; Raise(); }
    public void EndCommand() { lock (_lock) _active = Math.Max(0, _active - 1); Raise(); }
    public void SetOnline(bool v) { lock (_lock) { if (_online == v) return; _online = v; } Raise(); }
    public void SetPaired(bool v) { lock (_lock) { if (_paired == v) return; _paired = v; } Raise(); }

    private void Raise() => Changed?.Invoke(Snapshot());

    private void Persist(bool stopped)
    {
        if (_flagFile is null) return;
        if (stopped) { Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(_flagFile))!); File.WriteAllText(_flagFile, "stopped"); }
        else if (File.Exists(_flagFile)) File.Delete(_flagFile);
    }
}
