using System.Text.Json;
using Palmdeck.Connector;
using Palmdeck.Connector.Approvals;
using Palmdeck.Connector.Files;
using Palmdeck.Connector.Machine;
using Xunit;

/// <summary>Moves files into a folder instead of the Recycle Bin, so the tests can see exactly what was "recycled".</summary>
internal sealed class FakeBin(string binDir) : ISystemControl
{
    public List<string> Recycled { get; } = new();
    public Task<CommandReply> RecycleAsync(string realPath, CancellationToken ct)
    {
        Recycled.Add(realPath);
        File.Move(realPath, Path.Combine(binDir, Path.GetFileName(realPath)));
        return Task.FromResult(new CommandReply(true));
    }
    public Task<CommandReply> PrintAsync(string realPath, CancellationToken ct) => throw new InvalidOperationException("delete must never print");
    public Task<CommandReply> LockAsync(CancellationToken ct) => throw new InvalidOperationException("delete must never lock");
    public Task<CommandReply> ShutdownAsync(int d, CancellationToken ct) => throw new InvalidOperationException();
    public Task<CommandReply> CloseAppAsync(string p, CancellationToken ct) => throw new InvalidOperationException();
}

public class DeleteTests : IClassFixture<Fixture>, IDisposable
{
    private readonly Fixture _f; private readonly Server _s = new(); private readonly RefTable _refs = new();
    private readonly string _bin; private readonly FakeBin _sys;
    public DeleteTests(Fixture f) { _f = f; _bin = Path.Combine(f.Base, "bin-" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(_bin); _sys = new FakeBin(_bin); }
    public void Dispose() => _s.Dispose();

    private CommandRouter Router(string level = "standard") =>
        new(new FileActions(new PathGuard(new[] { _f.Approved }), _refs, (_, _, _, _) => Task.FromResult("t")), _sys,
            new ApprovalVerifier("pc1", _s.PublicKey, new InMemoryNonceStore(), () => _s.Now), level);
    private static JsonElement Args(params string[] refs) => JsonDocument.Parse(JsonSerializer.Serialize(new { fileRefs = refs })).RootElement;
    private JsonElement Tok(string step, params string[] refs) => _s.Token("pc1", step, "files.delete", Canonical.Delete(refs));
    private string NewFile(string name) => _f.Write($"del-{Guid.NewGuid():N}-{name}", "dummy");

    [Fact] public void Canonical_encoding_matches_the_backend_golden_vector() =>
        Assert.Equal("fileRefs=f_a,f_b", Canonical.Delete(new[] { "f_a", "f_b" }));

    [Fact] public async Task An_approved_delete_moves_exactly_that_file()
    {
        var keep = NewFile("keep.txt"); var gone = NewFile("gone.txt");
        var r = _refs.Create(gone);
        var res = await Router().HandleAsync("st1", "files.delete", Args(r), Tok("st1", r), default);
        Assert.True(res.Ok);
        Assert.False(File.Exists(gone)); Assert.True(File.Exists(keep));
        Assert.Equal(new[] { gone }, _sys.Recycled);
    }

    [Fact] public async Task No_approval_or_a_wrong_one_deletes_nothing()
    {
        var p = NewFile("a.txt"); var r = _refs.Create(p); var other = _refs.Create(NewFile("b.txt"));
        Assert.Equal("approval_invalid", (await Router().HandleAsync("st1", "files.delete", Args(r), default, default)).Error);
        Assert.Equal("approval_invalid", (await Router().HandleAsync("st1", "files.delete", Args(r), Tok("st1", other), default)).Error);   // signed for a different file
        Assert.Equal("approval_invalid", (await Router().HandleAsync("st2", "files.delete", Args(r), Tok("st1", r), default)).Error);       // signed for a different step
        Assert.True(File.Exists(p)); Assert.Empty(_sys.Recycled);
    }

    [Fact] public async Task A_token_cannot_be_used_twice()
    {
        var p = NewFile("one.txt"); var r1 = _refs.Create(p); var t = Tok("st1", r1);
        var router = Router();
        Assert.True((await router.HandleAsync("st1", "files.delete", Args(r1), t, default)).Ok);
        File.WriteAllText(p, "same name appears again");                                                         // so only the token stands in the way
        Assert.Equal("approval_invalid", (await router.HandleAsync("st1", "files.delete", Args(r1), t, default)).Error);   // replay
        Assert.Single(_sys.Recycled);
    }

    [Fact] public async Task Basic_access_level_cannot_delete_even_with_a_valid_approval()
    {
        var p = NewFile("a.txt"); var r = _refs.Create(p);
        Assert.Equal("access_level_too_low", (await Router("basic").HandleAsync("st1", "files.delete", Args(r), Tok("st1", r), default)).Error);
        Assert.True(File.Exists(p));
    }

    [Fact] public async Task Files_outside_the_approved_folders_are_never_touched()
    {
        var secret = Path.Combine(_f.Outside, "secret.txt"); var evil = Path.Combine(_f.Evil, "evil.txt");
        foreach (var path in new[] { secret, evil })
        {
            var r = _refs.Create(path);
            Assert.Equal("outside_approved_folders", (await Router().HandleAsync("st1", "files.delete", Args(r), Tok("st1", r), default)).Error);
            Assert.True(File.Exists(path));
        }
        Assert.Equal("outside_approved_folders", (await Router().HandleAsync("st1", "files.delete", Args(_refs.Create(Path.Combine(_f.Approved, "..", "outside", "secret.txt"))), default, default)).Error);
    }

    [Fact] public async Task One_bad_ref_in_a_list_means_none_are_deleted()
    {
        var good = NewFile("good.txt"); var rg = _refs.Create(good); var rb = _refs.Create(Path.Combine(_f.Outside, "secret.txt"));
        Assert.Equal("outside_approved_folders", (await Router().HandleAsync("st1", "files.delete", Args(rg, rb), Tok("st1", rg, rb), default)).Error);
        Assert.True(File.Exists(good)); Assert.Empty(_sys.Recycled);
    }

    [Fact] public async Task Unknown_refs_and_sensitive_files_and_folders_are_refused()
    {
        Assert.Equal("unknown_or_expired_ref", (await Router().HandleAsync("st1", "files.delete", Args("f_neverMade"), Tok("st1", "f_neverMade"), default)).Error);
        var env = _f.Write(".env", "KEY=1"); var re = _refs.Create(env);
        Assert.Equal("blocked_file", (await Router().HandleAsync("st1", "files.delete", Args(re), Tok("st1", re), default)).Error);
        var dir = Path.Combine(_f.Approved, "sub"); var rd = _refs.Create(dir);
        Assert.Equal("not_found", (await Router().HandleAsync("st1", "files.delete", Args(rd), Tok("st1", rd), default)).Error);
        Assert.True(File.Exists(env)); Assert.True(Directory.Exists(dir)); Assert.Empty(_sys.Recycled);
    }

    [Fact] public async Task A_bad_ref_does_not_use_up_the_owners_approval()
    {
        var p = NewFile("later.txt"); var r = _refs.Create(p); var t = Tok("st1", r);
        var router = Router();
        File.Move(p, p + ".moved");                                                                              // file vanished after the search
        Assert.Equal("not_found", (await router.HandleAsync("st1", "files.delete", Args(r), t, default)).Error);
        File.Move(p + ".moved", p);                                                                              // ... and came back
        Assert.True((await router.HandleAsync("st1", "files.delete", Args(r), t, default)).Ok);                  // same tap still works
    }

    [Fact] public async Task A_link_swapped_in_after_the_search_is_refused()
    {
        var p = NewFile("swap.txt"); var r = _refs.Create(p);
        File.Delete(p);
        if (!_f.TryLink(p, Path.Combine(_f.Outside, "secret.txt"), dir: false)) return;                          // no symlink privilege on this machine
        var res = await Router().HandleAsync("st1", "files.delete", Args(r), Tok("st1", r), default);
        Assert.False(res.Ok);
        Assert.True(File.Exists(Path.Combine(_f.Outside, "secret.txt"))); Assert.Empty(_sys.Recycled);
    }

    [Theory]
    [InlineData("""{"fileRefs":[]}""")] [InlineData("""{}""")] [InlineData("""{"fileRefs":"f_a"}""")] [InlineData("""{"fileRefs":[5]}""")]
    [InlineData("""{"fileRefs":["C:\\Windows\\win.ini"]}""")] [InlineData("""{"fileRefs":["../../x"]}""")] [InlineData("""{"fileRefs":["f_a","f_a"]}""")]
    [InlineData("""{"fileRefs":["f_a"],"force":true}""")] [InlineData("""{"fileRefs":["f_a"],"path":"C:\\"}""")]
    public async Task Delete_args_are_validated_like_the_backend(string args)
    {
        var res = await Router().HandleAsync("st1", "files.delete", JsonDocument.Parse(args).RootElement, default, default);
        Assert.Equal("invalid_args", res.Error);
    }

    [Fact] public async Task More_than_twenty_files_is_refused()
    {
        var refs = Enumerable.Range(0, 21).Select(i => $"f_x{i}").ToArray();
        Assert.Equal("invalid_args", (await Router().HandleAsync("st1", "files.delete", Args(refs), default, default)).Error);
    }

    [Fact] public async Task Dry_run_control_touches_nothing()
    {
        var p = NewFile("dry.txt"); var r = _refs.Create(p);
        var dry = new DryRunSystemControl();
        var router = new CommandRouter(new FileActions(new PathGuard(new[] { _f.Approved }), _refs, (_, _, _, _) => Task.FromResult("t")), dry,
            new ApprovalVerifier("pc1", _s.PublicKey, new InMemoryNonceStore(), () => _s.Now), "standard");
        Assert.True((await router.HandleAsync("st1", "files.delete", Args(r), Tok("st1", r), default)).Ok);
        Assert.True(File.Exists(p));
        Assert.Contains(dry.Calls, c => c.StartsWith("recycle "));
    }
}
