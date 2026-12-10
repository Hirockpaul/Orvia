using System.Collections.Concurrent;
using Palmdeck.Connector.Files;

namespace Palmdeck.Connector.Files;

public sealed record WatchEvent(string Kind, string? Name = null, long? Size = null, string? Ref = null, int? WaitedMinutes = null);

/// <summary>
/// "Tell me when the download finishes". Event-driven (FileSystemWatcher, no polling of the whole folder).
/// A file counts as finished when it is not a temp/partial name and its size and time stay unchanged for the settle time.
/// Only approved folders are watched, sensitive files are never reported, and the event carries an opaque ref, never a path.
/// One watch at a time; a new one replaces the old.
/// </summary>
public sealed class DownloadWatcher(PathGuard guard, RefTable refs, Action<WatchEvent> emit, TimeSpan? settle = null, Action<string>? log = null) : IDisposable
{
    private static readonly string[] PartialExt = { ".crdownload", ".part", ".tmp", ".download", ".partial", ".opdownload" };
    private readonly TimeSpan _settle = settle ?? TimeSpan.FromSeconds(3);
    private readonly object _lock = new();
    private CancellationTokenSource? _cts;
    private List<FileSystemWatcher> _fsw = new();

    public bool Active { get { lock (_lock) return _cts is { IsCancellationRequested: false }; } }

    public static bool LooksPartial(string name) => PartialExt.Any(e => name.EndsWith(e, StringComparison.OrdinalIgnoreCase));

    public bool Start(int timeoutMinutes, TimeSpan? timeoutOverride = null)
    {
        Cancel();
        if (guard.Roots.Count == 0) return false;
        var cts = new CancellationTokenSource();
        var seen = new ConcurrentDictionary<string, byte>(StringComparer.Ordinal);
        var watchers = new List<FileSystemWatcher>();
        foreach (var root in guard.Roots)
        {
            var w = new FileSystemWatcher(root.RealPath) { IncludeSubdirectories = false, EnableRaisingEvents = false,
                NotifyFilter = NotifyFilters.FileName | NotifyFilters.Size | NotifyFilters.LastWrite };
            void Candidate(string path)
            {
                if (cts.IsCancellationRequested || !seen.TryAdd(path, 0)) return;
                _ = Task.Run(() => WaitUntilDoneAsync(path, seen, cts));
            }
            w.Created += (_, e) => Candidate(e.FullPath);
            w.Renamed += (_, e) => Candidate(e.FullPath);   // browsers rename "x.crdownload" -> "x.pdf" when done
            w.Error += (_, e) => log?.Invoke($"watcher error: {e.GetException().Message}");
            w.EnableRaisingEvents = true;
            watchers.Add(w);
        }
        lock (_lock) { _cts = cts; _fsw = watchers; }
        var timeout = timeoutOverride ?? TimeSpan.FromMinutes(timeoutMinutes);
        _ = Task.Delay(timeout, cts.Token).ContinueWith(t =>
        {
            if (t.IsCanceled) return;
            Cancel(cts);
            emit(new WatchEvent("watch.timeout", WaitedMinutes: timeoutMinutes));
        }, TaskScheduler.Default);
        return true;
    }

    private async Task WaitUntilDoneAsync(string path, ConcurrentDictionary<string, byte> seen, CancellationTokenSource cts)
    {
        try
        {
            var name = Path.GetFileName(path);
            if (LooksPartial(name)) { seen.TryRemove(path, out _); return; }   // wait for the rename to the final name
            long lastSize = -1; DateTime lastWrite = default; var stableSince = DateTime.UtcNow;
            while (!cts.IsCancellationRequested)
            {
                await Task.Delay(TimeSpan.FromMilliseconds(Math.Max(50, _settle.TotalMilliseconds / 3)), cts.Token);
                var fi = new FileInfo(path);
                if (!fi.Exists) return;
                if (fi.Length != lastSize || fi.LastWriteTimeUtc != lastWrite) { lastSize = fi.Length; lastWrite = fi.LastWriteTimeUtc; stableSince = DateTime.UtcNow; continue; }
                if (DateTime.UtcNow - stableSince < _settle) continue;
                try { using var _ = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.None); }   // still being written?
                catch (IOException) { stableSince = DateTime.UtcNow; continue; }

                if (cts.IsCancellationRequested) return;
                var real = guard.ResolveInside(path);                                // symlink / outside-folder check
                if (real is null || SensitiveFiles.IsBlocked(name)) return;          // never announce sensitive files
                Cancel(cts);                                                         // one event per watch
                emit(new WatchEvent("download.finished", name, fi.Length, refs.Create(real)));
                return;
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception e) { log?.Invoke($"watch error: {e.GetType().Name}"); }
    }

    public void Cancel() { CancellationTokenSource? c; lock (_lock) c = _cts; if (c is not null) Cancel(c); }

    private void Cancel(CancellationTokenSource cts)
    {
        lock (_lock)
        {
            if (!ReferenceEquals(_cts, cts)) { cts.Cancel(); return; }
            cts.Cancel();
            foreach (var w in _fsw) { w.EnableRaisingEvents = false; w.Dispose(); }
            _fsw = new(); _cts = null;
        }
    }

    public void Dispose() => Cancel();
}
