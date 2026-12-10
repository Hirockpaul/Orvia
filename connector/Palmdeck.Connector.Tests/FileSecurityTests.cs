using System.Text.Json;
using Palmdeck.Connector;
using Palmdeck.Connector.Approvals;
using Palmdeck.Connector.Files;
using Palmdeck.Connector.Machine;
using Xunit;

/// <summary>Temp layout:  base/approved/..., base/approved-evil/..., base/outside/secret.txt</summary>
public sealed class Fixture : IDisposable
{
    public string Base = Path.Combine(Path.GetTempPath(), "palmdeck-fs-" + Guid.NewGuid().ToString("N"));
    public string Approved => Path.Combine(Base, "approved");
    public string Evil => Path.Combine(Base, "approved-evil");   // shares the prefix "approved"
    public string Outside => Path.Combine(Base, "outside");

    public Fixture()
    {
        foreach (var d in new[] { Approved, Evil, Outside, Path.Combine(Approved, "sub", "deep") }) Directory.CreateDirectory(d);
        File.WriteAllText(Path.Combine(Outside, "secret.txt"), "TOP SECRET");
        File.WriteAllText(Path.Combine(Evil, "evil.txt"), "evil");
    }
    public string Write(string rel, string content = "x", DateTime? modified = null)
    {
        var p = Path.Combine(Approved, rel);
        Directory.CreateDirectory(Path.GetDirectoryName(p)!);
        File.WriteAllText(p, content);
        if (modified is { } m) File.SetLastWriteTimeUtc(p, m);
        return p;
    }
    public bool TryLink(string linkPath, string target, bool dir)
    {
        try { if (dir) Directory.CreateSymbolicLink(linkPath, target); else File.CreateSymbolicLink(linkPath, target); return true; }
        catch { return false; } // e.g. Windows without the symlink privilege
    }
    public void Dispose() { try { Directory.Delete(Base, true); } catch { } }
}

public class PathGuardTests : IClassFixture<Fixture>
{
    private readonly Fixture _f; private readonly PathGuard _g;
    public PathGuardTests(Fixture f) { _f = f; _g = new PathGuard(new[] { f.Approved }); }

    [Fact] public void Allows_files_inside_the_approved_folder()
    {
        var p = _f.Write("a.txt");
        Assert.NotNull(_g.ResolveInside(p));
        Assert.NotNull(_g.ResolveInside(Path.Combine(_f.Approved, "sub", "deep", "..", "..", "a.txt")));
    }

    [Theory] [InlineData("..", "outside", "secret.txt")] [InlineData("..", "..", "etc", "passwd")] [InlineData("sub", "..", "..", "outside", "secret.txt")]
    public void Dot_dot_traversal_is_rejected(params string[] parts) =>
        Assert.Null(_g.ResolveInside(Path.Combine(new[] { _f.Approved }.Concat(parts).ToArray())));

    [Fact] public void Sibling_folder_sharing_a_prefix_is_NOT_inside()
    {
        // The classic bug: "/x/approved-evil".StartsWith("/x/approved") is true. Must compare on a path boundary.
        Assert.Null(_g.ResolveInside(Path.Combine(_f.Evil, "evil.txt")));
    }

    [Fact] public void Absolute_paths_elsewhere_are_rejected()
    {
        Assert.Null(_g.ResolveInside(Path.Combine(_f.Outside, "secret.txt")));
        Assert.Null(_g.ResolveInside(OperatingSystem.IsWindows() ? @"C:\Windows\System32\cmd.exe" : "/etc/passwd"));
    }

    [Fact] public void Symlinked_file_pointing_outside_is_rejected()
    {
        var link = Path.Combine(_f.Approved, "innocent.txt");
        if (!_f.TryLink(link, Path.Combine(_f.Outside, "secret.txt"), dir: false)) return;
        Assert.Null(_g.ResolveInside(link));
    }

    [Fact] public void Symlinked_directory_pointing_outside_is_rejected()
    {
        var link = Path.Combine(_f.Approved, "linkdir");
        if (!_f.TryLink(link, _f.Outside, dir: true)) return;
        Assert.Null(_g.ResolveInside(Path.Combine(link, "secret.txt")));
    }

    [Fact] public void Symlink_loops_do_not_hang_or_pass()
    {
        var a = Path.Combine(_f.Approved, "loopA"); var b = Path.Combine(_f.Approved, "loopB");
        if (!_f.TryLink(a, b, dir: true) || !_f.TryLink(b, a, dir: true)) return;
        Assert.Null(_g.ResolveInside(Path.Combine(a, "x.txt")));
    }

    [Fact] public void Filesystem_root_and_missing_folders_cannot_be_approved()
    {
        var g = new PathGuard(new[] { Path.GetPathRoot(_f.Base)!, Path.Combine(_f.Base, "nope") });
        Assert.Empty(g.Roots);
        Assert.Equal(2, g.Rejected.Count);
    }

    [Fact] public void Display_never_shows_absolute_paths()
    {
        var p = _f.Write(Path.Combine("sub", "doc.pdf"));
        var shown = _g.Display(Path.GetDirectoryName(_g.ResolveInside(p)!)!);
        Assert.Equal("approved/sub", shown);
        Assert.DoesNotContain(_f.Base, shown);
    }

    [Theory]
    [InlineData("C:\\Users\\me\\Downloads\\a.txt", false)]
    [InlineData("\\\\server\\share\\a.txt", true)]
    [InlineData("\\\\?\\C:\\Windows\\a.txt", true)]
    [InlineData("\\\\.\\PhysicalDrive0", true)]
    [InlineData("C:\\Users\\me\\a.txt:hidden", true)]
    [InlineData("C:\\Users\\me\\NUL", true)]
    [InlineData("C:\\Users\\me\\con.txt", true)]
    [InlineData("C:\\Users\\me\\COM1", true)]
    [InlineData("C:\\Users\\me\\console.txt", false)]
    public void Windows_special_syntax(string path, bool suspicious) =>
        Assert.Equal(suspicious, PathGuard.HasSuspiciousSyntax(path, windows: true));

    [Fact] public void Nul_byte_and_empty_are_rejected_on_every_OS()
    {
        Assert.True(PathGuard.HasSuspiciousSyntax("a\0b", false));
        Assert.True(PathGuard.HasSuspiciousSyntax("", false));
        Assert.Null(_g.ResolveInside("a\0b"));
    }
}

public class SensitiveFilesTests
{
    [Theory]
    [InlineData(".env")] [InlineData(".env.production")] [InlineData("id_rsa")] [InlineData("id_ed25519")]
    [InlineData("server.pem")] [InlineData("wallet.key")] [InlineData("vault.kdbx")] [InlineData("cert.pfx")]
    [InlineData("My Passwords.xlsx")] [InlineData("passwords.txt")] [InlineData("credentials.json")] [InlineData("Login Data")] [InlineData("authorized_keys")]
    public void Blocked(string name) => Assert.True(SensitiveFiles.IsBlocked(name));

    [Theory] [InlineData("resume.pdf")] [InlineData("report.docx")] [InlineData("photo.jpg")] [InlineData("environment.txt")]
    public void Allowed(string name) => Assert.False(SensitiveFiles.IsBlocked(name));

    [Theory] [InlineData(".ssh")] [InlineData(".git")] [InlineData(".AWS")] [InlineData("node_modules")]
    public void Blocked_directories(string d) => Assert.True(SensitiveFiles.IsBlockedDir(d));
}

public class RefTableTests
{
    [Fact] public void Refs_are_opaque_unique_and_match_the_backend_pattern()
    {
        var t = new RefTable();
        var ids = Enumerable.Range(0, 200).Select(i => t.Create("/p/" + i)).ToList();
        Assert.Equal(200, ids.Distinct().Count());
        Assert.All(ids, id => Assert.Matches(FileActions.RefPattern, id));
        Assert.DoesNotContain("/p/", ids[0]);
    }

    [Fact] public void Refs_expire()
    {
        var now = DateTime.UtcNow;
        var t = new RefTable(() => now, TimeSpan.FromMinutes(30));
        var id = t.Create("/a");
        Assert.Equal("/a", t.TryGet(id));
        now = now.AddMinutes(31);
        Assert.Null(t.TryGet(id));
    }

    [Fact] public void Unknown_refs_are_null_and_the_oldest_refs_are_evicted_at_capacity()
    {
        var now = DateTime.UtcNow;
        var t = new RefTable(() => now, max: 3);
        Assert.Null(t.TryGet("f_doesnotexist"));
        var ids = new List<string>();
        for (var i = 0; i < 6; i++) { ids.Add(t.Create("/x" + i)); now = now.AddSeconds(1); }
        Assert.All(ids.Take(3), id => Assert.Null(t.TryGet(id)));          // oldest gone
        Assert.All(ids.Skip(3), id => Assert.NotNull(t.TryGet(id)));       // newest kept
    }
}

public class FileActionsTests : IClassFixture<Fixture>
{
    private readonly Fixture _f; private readonly PathGuard _g; private readonly RefTable _refs = new();
    private readonly List<(string Step, string Name, int Len)> _uploads = new();
    private readonly FileActions _a;

    public FileActionsTests(Fixture f)
    {
        _f = f; _g = new PathGuard(new[] { f.Approved });
        _a = new FileActions(_g, _refs, (step, name, bytes, _) => { _uploads.Add((step, name, bytes.Length)); return Task.FromResult("transfer-1"); });
    }

    private static List<JsonElement> Items(CommandReply r) =>
        JsonDocument.Parse(JsonSerializer.Serialize(r.Data, new JsonSerializerOptions(JsonSerializerDefaults.Web))).RootElement.GetProperty("items").EnumerateArray().Select(e => e.Clone()).ToList();

    [Fact] public void Search_finds_by_name_ext_and_age_and_returns_refs_not_paths()
    {
        _f.Write("find-me-resume.pdf", modified: DateTime.UtcNow.AddDays(-2));
        _f.Write(Path.Combine("sub", "old-resume.pdf"), modified: DateTime.UtcNow.AddDays(-100));
        _f.Write("resume.docx");

        var all = Items(_a.Search(new SearchArgs("resume", null, null), default));
        Assert.True(all.Count >= 3);
        var pdf = Items(_a.Search(new SearchArgs("RESUME", "pdf", 7), default));   // case-insensitive, only recent PDFs
        Assert.Single(pdf, e => e.GetProperty("name").GetString() == "find-me-resume.pdf");
        Assert.DoesNotContain(pdf, e => e.GetProperty("name").GetString() == "old-resume.pdf");

        var json = JsonSerializer.Serialize(Items(_a.Search(new SearchArgs("resume", null, null), default)).Select(e => e.ToString()));
        Assert.DoesNotContain(_f.Base.Replace("\\", "\\\\"), json);  // no absolute path ever leaves the PC
        Assert.DoesNotContain(_f.Base, json);
    }

    [Fact] public void Search_hides_sensitive_files_and_directories()
    {
        _f.Write(".env.local", "KEY=1");
        _f.Write("my passwords.txt");
        _f.Write(Path.Combine(".ssh", "id_rsa.txt"));
        _f.Write(Path.Combine("node_modules", "pkg", "env-notes.txt"));
        var names = Items(_a.Search(new SearchArgs("e", null, null), default)).Select(e => e.GetProperty("name").GetString()).ToList();
        Assert.DoesNotContain(".env.local", names);
        Assert.DoesNotContain("my passwords.txt", names);
        Assert.DoesNotContain("id_rsa.txt", names);
        Assert.DoesNotContain("env-notes.txt", names);
    }

    [Fact] public void Search_does_not_follow_symlinks_out_of_the_approved_folder()
    {
        var link = Path.Combine(_f.Approved, "escape");
        if (!_f.TryLink(link, _f.Outside, dir: true)) return;
        var names = Items(_a.Search(new SearchArgs("secret", null, null), default)).Select(e => e.GetProperty("name").GetString());
        Assert.DoesNotContain("secret.txt", names);
    }

    [Fact] public void Search_results_are_capped()
    {
        for (var i = 0; i < 40; i++) _f.Write(Path.Combine("many", $"cap-{i}.txt"));
        var r = _a.Search(new SearchArgs("cap-", null, null), default);
        Assert.Equal(FileActions.MaxResults, Items(r).Count);
    }

    [Fact] public async Task Send_uploads_the_file_found_by_search()
    {
        _f.Write("send-me.txt", "hello world");
        var item = Items(_a.Search(new SearchArgs("send-me", null, null), default)).Single();
        var r = await _a.SendAsync("step-1", item.GetProperty("ref").GetString()!, default);
        Assert.True(r.Ok);
        Assert.Equal(("step-1", "send-me.txt", 11), _uploads.Single());
    }

    [Fact] public async Task Send_refuses_unknown_or_forged_refs()
    {
        foreach (var bad in new[] { "f_neverissued", "f_1", "../../etc/passwd", Path.Combine(_f.Outside, "secret.txt") })
            Assert.Equal("unknown_or_expired_ref", (await _a.SendAsync("s", bad, default)).Error);
        Assert.Empty(_uploads);
    }

    [Fact] public async Task Send_rechecks_the_path_at_send_time()
    {
        // A ref was issued for a legit file, then the file is replaced by a link to something outside.
        var p = _f.Write("swap.txt", "innocent");
        var id = _refs.Create(p);
        File.Delete(p);
        if (!_f.TryLink(p, Path.Combine(_f.Outside, "secret.txt"), dir: false)) return;
        Assert.Equal("outside_approved_folders", (await _a.SendAsync("s", id, default)).Error);
        Assert.Empty(_uploads);
    }

    [Fact] public async Task Send_refuses_a_ref_to_a_path_outside_even_if_it_was_somehow_issued()
    {
        var id = _refs.Create(Path.Combine(_f.Outside, "secret.txt"));
        Assert.Equal("outside_approved_folders", (await _a.SendAsync("s", id, default)).Error);
    }

    [Fact] public async Task Send_refuses_blocked_names_directories_missing_and_huge_files()
    {
        var env = _f.Write(".env", "KEY=1");
        Assert.Equal("blocked_file", (await _a.SendAsync("s", _refs.Create(env), default)).Error);
        Assert.Equal("not_found", (await _a.SendAsync("s", _refs.Create(Path.Combine(_f.Approved, "sub")), default)).Error);
        Assert.Equal("not_found", (await _a.SendAsync("s", _refs.Create(Path.Combine(_f.Approved, "gone.txt")), default)).Error);

        var big = Path.Combine(_f.Approved, "big.bin");
        using (var fs = File.Create(big)) fs.SetLength(FileActions.MaxBytes + 1);
        Assert.Equal("too_large", (await _a.SendAsync("s", _refs.Create(big), default)).Error);
        Assert.Empty(_uploads);
    }
}

public class CommandRouterTests : IClassFixture<Fixture>
{
    private readonly Fixture _f; private readonly CommandRouter _r; private int _uploads;
    public CommandRouterTests(Fixture f)
    {
        _f = f;
        var guard = new PathGuard(new[] { f.Approved });
        _r = new CommandRouter(new FileActions(guard, new RefTable(), (_, _, _, _) => { _uploads++; return Task.FromResult("t"); }),
            new DryRunSystemControl(), new ApprovalVerifier("pc", null, new InMemoryNonceStore()), "basic");
    }
    private Task<CommandReply> Run(string action, string argsJson) => _r.HandleAsync(Guid.NewGuid().ToString(), action, JsonDocument.Parse(argsJson).RootElement, default, default);

    [Theory]
    [InlineData("terminal.execute")] [InlineData("files.deleteAll")] [InlineData("SYSTEM.LOCK")] [InlineData("FILES.SEARCH")] [InlineData("")] [InlineData("files.search; calc")]
    public async Task Unsupported_or_unknown_actions_are_refused_even_if_the_backend_asks(string action) =>
        Assert.Equal("not_supported", (await Run(action, "{}")).Error);

    [Theory]
    [InlineData("""{"name":"a","path":"C:\\x"}""")]                // extra property
    [InlineData("""{"name":"..\\..\\Windows"}""")]                 // traversal in a name
    [InlineData("""{"name":"../etc/passwd"}""")]
    [InlineData("""{"name":"a:b"}""")] [InlineData("""{"name":""}""")] [InlineData("""{"name":"   "}""")]
    [InlineData("""{"name":"a","ext":"p df"}""")] [InlineData("""{"name":"a","ext":"pdf;calc"}""")]
    [InlineData("""{"name":"a","modifiedWithinDays":0}""")] [InlineData("""{"name":"a","modifiedWithinDays":9999}""")]
    [InlineData("""{"name":"a","modifiedWithinDays":"7"}""")] [InlineData("""{"name":5}""")] [InlineData("""{}""")]
    public async Task Search_args_are_validated_like_the_backend(string args) =>
        Assert.Equal("invalid_args", (await Run("files.search", args)).Error);

    [Theory]
    [InlineData("""{"fileRef":"C:\\Windows\\win.ini"}""")] [InlineData("""{"fileRef":"../../x"}""")] [InlineData("""{"fileRef":"f_"}""")]
    [InlineData("""{"fileRef":"f_a b"}""")] [InlineData("""{"fileRef":"f_a","path":"x"}""")] [InlineData("""{}""")] [InlineData("""{"fileRef":7}""")]
    public async Task Send_args_are_validated(string args)
    {
        Assert.Equal("invalid_args", (await Run("files.send", args)).Error);
        Assert.Equal(0, _uploads);
    }

    [Fact] public async Task Args_must_be_an_object()
    {
        Assert.Equal("invalid_args", (await _r.HandleAsync("s", "files.search", JsonDocument.Parse("\"str\"").RootElement, default, default)).Error);
        Assert.Equal("invalid_args", (await _r.HandleAsync("s", "files.search", default, default, default)).Error);
    }

    [Fact] public async Task A_valid_search_works_end_to_end_through_the_router()
    {
        _f.Write("router-test.txt");
        var r = await Run("files.search", """{"name":"router-test"}""");
        Assert.True(r.Ok);
    }
}

public class WireContractTests
{
    // Regression: the C# connector once sent "error": null and the backend's strict schema closed the connection.
    [Fact] public void Result_messages_omit_null_fields()
    {
        var ok = System.Text.Encoding.UTF8.GetString(Protocol.SerializeResult("11111111-1111-1111-1111-111111111111", new CommandReply(true, new { items = new[] { 1 } })));
        Assert.DoesNotContain("\"error\"", ok);
        Assert.Contains("\"ok\":true", ok);
        var fail = System.Text.Encoding.UTF8.GetString(Protocol.SerializeResult("11111111-1111-1111-1111-111111111111", CommandReply.Fail("not_found")));
        Assert.DoesNotContain("\"data\"", fail);
        Assert.Contains("\"error\":\"not_found\"", fail);
        Assert.DoesNotContain("null", ok + fail);
    }

    [Fact] public void Result_has_exactly_the_fields_the_backend_accepts()
    {
        using var d = JsonDocument.Parse(Protocol.SerializeResult("s", new CommandReply(true, new { a = 1 })));
        var names = d.RootElement.EnumerateObject().Select(p => p.Name).OrderBy(x => x).ToArray();
        Assert.Equal(new[] { "data", "ok", "stepId", "type" }, names);
    }
}
