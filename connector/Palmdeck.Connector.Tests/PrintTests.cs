using System.Text.Json;
using Palmdeck.Connector;
using Palmdeck.Connector.Approvals;
using Palmdeck.Connector.Files;
using Palmdeck.Connector.Machine;
using Xunit;

/// <summary>Records what would be printed. Anything else a print must never do throws.</summary>
internal sealed class FakePrinter : ISystemControl
{
    public List<string> Printed { get; } = new();
    public Task<CommandReply> PrintAsync(string realPath, CancellationToken ct) { Printed.Add(realPath); return Task.FromResult(new CommandReply(true)); }
    public Task<CommandReply> RecycleAsync(string realPath, CancellationToken ct) => throw new InvalidOperationException("print must never delete");
    public Task<CommandReply> LockAsync(CancellationToken ct) => throw new InvalidOperationException("print must never lock");
    public Task<CommandReply> ShutdownAsync(int d, CancellationToken ct) => throw new InvalidOperationException();
    public Task<CommandReply> CloseAppAsync(string p, CancellationToken ct) => throw new InvalidOperationException();
}

public class PrintTests : IClassFixture<Fixture>, IDisposable
{
    private readonly Fixture _f; private readonly Server _s = new(); private readonly RefTable _refs = new(); private readonly FakePrinter _sys = new();
    public PrintTests(Fixture f) { _f = f; }
    public void Dispose() => _s.Dispose();

    private CommandRouter Router(string level = "standard") =>
        new(new FileActions(new PathGuard(new[] { _f.Approved }), _refs, (_, _, _, _) => Task.FromResult("t")), _sys,
            new ApprovalVerifier("pc1", _s.PublicKey, new InMemoryNonceStore(), () => _s.Now), level);
    private static JsonElement Args(string r) => JsonDocument.Parse(JsonSerializer.Serialize(new { fileRef = r })).RootElement;
    private JsonElement Tok(string step, string r) => _s.Token("pc1", step, "files.print", Canonical.Print(r));
    private string NewFile(string name) => _f.Write($"print-{Guid.NewGuid():N}-{name}", "dummy");

    [Fact] public void Canonical_encoding_matches_the_backend_golden_vector() => Assert.Equal("fileRef=f_a", Canonical.Print("f_a"));

    [Fact] public async Task An_approved_print_sends_exactly_that_file_to_the_printer()
    {
        var keep = NewFile("other.pdf"); var p = NewFile("invoice.pdf"); var r = _refs.Create(p);
        var res = await Router().HandleAsync("st1", "files.print", Args(r), Tok("st1", r), default);
        Assert.True(res.Ok);
        Assert.Equal(new[] { p }, _sys.Printed);
        Assert.True(File.Exists(p) && File.Exists(keep));                       // printing never touches the file
    }

    [Theory]
    [InlineData("pdf")] [InlineData("txt")] [InlineData("PNG")] [InlineData("jpg")] [InlineData("docx")]
    public async Task Documents_and_pictures_may_be_printed(string ext)
    {
        var p = NewFile("doc." + ext); var r = _refs.Create(p);
        Assert.True((await Router().HandleAsync("st1", "files.print", Args(r), Tok("st1", r), default)).Ok);
    }

    [Theory]
    [InlineData("exe")] [InlineData("bat")] [InlineData("ps1")] [InlineData("lnk")] [InlineData("docm")] [InlineData("xlsm")] [InlineData("doc")] [InlineData("rtf")] [InlineData("js")] [InlineData("noext")]
    public async Task Anything_that_could_run_code_or_hide_macros_is_refused_even_with_an_approval(string ext)
    {
        var p = NewFile(ext == "noext" ? "README" : "thing." + ext); var r = _refs.Create(p);
        Assert.Equal("not_printable", (await Router().HandleAsync("st1", "files.print", Args(r), Tok("st1", r), default)).Error);
        Assert.Empty(_sys.Printed);
    }

    [Fact] public async Task No_approval_or_a_wrong_one_prints_nothing()
    {
        var r = _refs.Create(NewFile("a.pdf")); var other = _refs.Create(NewFile("b.pdf"));
        Assert.Equal("approval_invalid", (await Router().HandleAsync("st1", "files.print", Args(r), default, default)).Error);
        Assert.Equal("approval_invalid", (await Router().HandleAsync("st1", "files.print", Args(r), Tok("st1", other), default)).Error);   // signed for a different file
        Assert.Equal("approval_invalid", (await Router().HandleAsync("st2", "files.print", Args(r), Tok("st1", r), default)).Error);       // signed for a different step
        Assert.Empty(_sys.Printed);
    }

    [Fact] public async Task An_approval_for_a_delete_cannot_be_used_to_print()
    {
        var p = NewFile("a.pdf"); var r = _refs.Create(p);
        var deleteToken = _s.Token("pc1", "st1", "files.delete", Canonical.Delete(new[] { r }));
        Assert.Equal("approval_invalid", (await Router().HandleAsync("st1", "files.print", Args(r), deleteToken, default)).Error);
        Assert.Empty(_sys.Printed);
    }

    [Fact] public async Task A_token_cannot_be_used_twice()
    {
        var r = _refs.Create(NewFile("one.pdf")); var t = Tok("st1", r); var router = Router();
        Assert.True((await router.HandleAsync("st1", "files.print", Args(r), t, default)).Ok);
        Assert.Equal("approval_invalid", (await router.HandleAsync("st1", "files.print", Args(r), t, default)).Error);
        Assert.Single(_sys.Printed);
    }

    [Fact] public async Task Basic_access_level_cannot_print_even_with_a_valid_approval()
    {
        var r = _refs.Create(NewFile("a.pdf"));
        Assert.Equal("access_level_too_low", (await Router("basic").HandleAsync("st1", "files.print", Args(r), Tok("st1", r), default)).Error);
        Assert.Empty(_sys.Printed);
    }

    [Fact] public async Task A_file_outside_the_approved_folders_or_an_unknown_ref_is_refused()
    {
        var outside = Path.Combine(Path.GetTempPath(), $"outside-{Guid.NewGuid():N}.pdf"); File.WriteAllText(outside, "x");
        try
        {
            var r = _refs.Create(outside);
            Assert.Equal("outside_approved_folders", (await Router().HandleAsync("st1", "files.print", Args(r), Tok("st1", r), default)).Error);
            Assert.Equal("unknown_or_expired_ref", (await Router().HandleAsync("st1", "files.print", Args("f_neverMade"), Tok("st1", "f_neverMade"), default)).Error);
            Assert.Empty(_sys.Printed);
        }
        finally { File.Delete(outside); }
    }

    [Theory]
    [InlineData("passwords.txt")] [InlineData("my-password-list.pdf")] [InlineData("credentials.txt")] [InlineData("id_rsa.txt")] [InlineData("seed phrase.txt")]
    public async Task A_secrets_file_is_never_printed_even_with_a_printable_extension(string name)
    {
        var dir = Path.Combine(_f.Approved, "sec-" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(dir);   // own folder: the name itself must stay exact
        var p = Path.Combine(dir, name); File.WriteAllText(p, "x"); var r = _refs.Create(p);
        Assert.Equal("blocked_file", (await Router().HandleAsync("st1", "files.print", Args(r), Tok("st1", r), default)).Error);
        Assert.Empty(_sys.Printed);
    }

    [Theory]
    [InlineData("{}")] [InlineData("{\"fileRef\":\"f_a\",\"copies\":50}")] [InlineData("{\"fileRefs\":[\"f_a\"]}")] [InlineData("{\"fileRef\":\"../../x\"}")] [InlineData("{\"fileRef\":5}")]
    public async Task Wrong_shaped_arguments_are_refused_before_anything_else(string json)
    {
        var res = await Router().HandleAsync("st1", "files.print", JsonDocument.Parse(json).RootElement, default, default);
        Assert.Equal("invalid_args", res.Error);
        Assert.Empty(_sys.Printed);
    }

    [Fact] public async Task The_dry_run_machine_only_records_the_print()
    {
        var dry = new DryRunSystemControl();
        var p = NewFile("a.pdf");
        var r = await dry.PrintAsync(p, default);
        Assert.True(r.Ok); Assert.Single(dry.Calls); Assert.StartsWith("print ", dry.Calls[0]);
    }
}
