using System.Collections.Concurrent;
using System.Text.Json;
using Palmdeck.Connector;
using Palmdeck.Connector.Approvals;
using Palmdeck.Connector.Files;
using Palmdeck.Connector.Machine;
using Xunit;

public sealed class WatcherTests : IDisposable
{
    private readonly string _base = Path.Combine(Path.GetTempPath(), "palmdeck-w-" + Guid.NewGuid().ToString("N"));
    private readonly string _dl, _other;
    private readonly ConcurrentQueue<WatchEvent> _events = new();
    private readonly RefTable _refs = new();
    private readonly DownloadWatcher _w;
    public WatcherTests()
    {
        _dl = Path.Combine(_base, "dl"); _other = Path.Combine(_base, "other");
        Directory.CreateDirectory(_dl); Directory.CreateDirectory(_other);
        _w = new DownloadWatcher(new PathGuard(new[] { _dl }), _refs, e => _events.Enqueue(e), TimeSpan.FromMilliseconds(300));
    }
    public void Dispose() { _w.Dispose(); try { Directory.Delete(_base, true); } catch { } }

    private async Task<WatchEvent?> Next(int ms = 6000)
    {
        var end = DateTime.UtcNow.AddMilliseconds(ms);
        while (DateTime.UtcNow < end) { if (_events.TryDequeue(out var e)) return e; await Task.Delay(50); }
        return null;
    }

    [Fact]
    public async Task A_finished_file_is_reported_once_with_an_opaque_ref_and_no_path()
    {
        Assert.True(_w.Start(5));
        File.WriteAllText(Path.Combine(_dl, "report.pdf"), "hello");
        var e = await Next();
        Assert.NotNull(e);
        Assert.Equal("download.finished", e!.Kind);
        Assert.Equal("report.pdf", e.Name);
        Assert.Matches(FileActions.RefPattern, e.Ref!);
        Assert.Equal(Path.Combine(_dl, "report.pdf"), Path.GetFullPath(_refs.TryGet(e.Ref!)!).Replace("/private", ""));
        Assert.DoesNotContain(_dl, System.Text.Encoding.UTF8.GetString(Protocol.SerializeEvent(e)));
        File.WriteAllText(Path.Combine(_dl, "second.pdf"), "x");
        Assert.Null(await Next(1500));                       // one event per watch
        Assert.False(_w.Active);
    }

    [Fact]
    public async Task A_partial_download_is_reported_only_after_the_rename_to_the_final_name()
    {
        _w.Start(5);
        var part = Path.Combine(_dl, "movie.mp4.crdownload");
        File.WriteAllText(part, "partial");
        Assert.Null(await Next(1200));                       // still downloading
        File.Move(part, Path.Combine(_dl, "movie.mp4"));
        Assert.Equal("movie.mp4", (await Next())?.Name);
    }

    [Fact]
    public async Task A_file_that_keeps_growing_is_not_reported_until_it_stops()
    {
        _w.Start(5);
        var p = Path.Combine(_dl, "big.zip");
        using (var fs = new FileStream(p, FileMode.Create, FileAccess.Write, FileShare.Read))
            for (var i = 0; i < 8; i++) { fs.WriteByte(1); fs.Flush(); await Task.Delay(120); Assert.Empty(_events); }
        Assert.Equal("big.zip", (await Next())?.Name);
    }

    [Fact]
    public async Task Sensitive_files_are_never_announced()
    {
        _w.Start(5);
        File.WriteAllText(Path.Combine(_dl, "passwords.kdbx"), "x");
        File.WriteAllText(Path.Combine(_dl, ".env"), "x");
        Assert.Null(await Next(2000));
    }

    [Fact]
    public async Task Files_outside_the_approved_folder_are_ignored()
    {
        _w.Start(5);
        File.WriteAllText(Path.Combine(_other, "x.pdf"), "x");
        Assert.Null(await Next(1500));
    }

    [Fact]
    public async Task Timeout_is_reported_and_ends_the_watch()
    {
        _w.Start(1, TimeSpan.FromMilliseconds(300));
        var e = await Next(3000);
        Assert.Equal("watch.timeout", e?.Kind);
        Assert.False(_w.Active);
    }

    [Fact]
    public async Task Cancel_means_no_event()
    {
        _w.Start(5);
        _w.Cancel();
        File.WriteAllText(Path.Combine(_dl, "late.pdf"), "x");
        Assert.Null(await Next(1500));
    }

    [Fact]
    public void Without_approved_folders_nothing_starts()
    {
        using var w = new DownloadWatcher(new PathGuard(Array.Empty<string>()), _refs, _ => { });
        Assert.False(w.Start(5));
    }

    [Theory]
    [InlineData("{}", true)] [InlineData("""{"timeoutMinutes":720}""", true)] [InlineData("""{"timeoutMinutes":0}""", false)]
    [InlineData("""{"timeoutMinutes":721}""", false)] [InlineData("""{"timeoutMinutes":"5"}""", false)] [InlineData("""{"folder":"C:\\"}""", false)]
    public void Router_validates_watch_args_like_the_backend(string json, bool ok) =>
        Assert.Equal(ok, CommandRouter.TryParseWatch(JsonDocument.Parse(json).RootElement, out _));

    [Fact]
    public async Task Router_starts_the_watch_and_the_stop_switch_wins()
    {
        var stopped = false;
        var r = new CommandRouter(new FileActions(new PathGuard(new[] { _dl }), _refs, (_, _, _, _) => Task.FromResult("t")),
            new DryRunSystemControl(), new ApprovalVerifier("pc", null, new InMemoryNonceStore()), "basic", () => stopped, null, _w);
        var ok = await r.HandleAsync(Guid.NewGuid().ToString(), "watch.download", JsonDocument.Parse("{}").RootElement, default, default);
        Assert.True(ok.Ok); Assert.True(_w.Active);
        stopped = true;
        var no = await r.HandleAsync(Guid.NewGuid().ToString(), "watch.download", JsonDocument.Parse("{}").RootElement, default, default);
        Assert.Equal("stopped_by_owner", no.Error);
    }
}
