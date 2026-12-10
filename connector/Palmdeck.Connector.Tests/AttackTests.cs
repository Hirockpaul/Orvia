using System.Text.Json;
using Palmdeck.Connector;
using Palmdeck.Connector.Approvals;
using Palmdeck.Connector.Files;
using Palmdeck.Connector.Machine;
using Xunit;

// Things an attacker (or a compromised backend) would try, beyond the basics in FileSecurityTests.
public class AttackTests : IClassFixture<Fixture>
{
    private readonly Fixture _f; private readonly CommandRouter _r; private readonly RefTable _refs = new(); private readonly FileActions _a; private int _uploads;
    public AttackTests(Fixture f)
    {
        _f = f;
        var guard = new PathGuard(new[] { f.Approved });
        _a = new FileActions(guard, _refs, (_, _, _, _) => { _uploads++; return Task.FromResult("t"); });
        _r = new CommandRouter(_a, new DryRunSystemControl(), new ApprovalVerifier("pc", null, new InMemoryNonceStore()), "basic");
    }
    private Task<CommandReply> Run(string action, string argsJson) => _r.HandleAsync(Guid.NewGuid().ToString(), action, JsonDocument.Parse(argsJson).RootElement, default, default);

    [Fact] public async Task Oversized_arguments_are_refused_not_processed()
    {
        Assert.Equal("invalid_args", (await Run("files.search", $$"""{"name":"{{new string('a', 5000)}}"}""")).Error);
        Assert.Equal("invalid_args", (await Run("files.search", $$"""{"name":"a","ext":"{{new string('p', 500)}}"}""")).Error);
        Assert.Equal("invalid_args", (await Run("files.send", $$"""{"fileRef":"f_{{new string('A', 5000)}}"}""")).Error);
    }

    [Fact] public async Task A_search_never_reports_files_outside_the_approved_folder_whatever_the_name()
    {
        foreach (var name in new[] { "secret", "evil", "outside", "approved-evil", "." })
        {
            var r = await Run("files.search", $$"""{"name":"{{name}}"}""");
            var text = JsonSerializer.Serialize(r.Data);
            Assert.DoesNotContain("TOP SECRET", text);
            Assert.DoesNotContain("secret.txt", text);
            Assert.DoesNotContain("evil.txt", text);
            Assert.DoesNotContain(_f.Base, text);                    // no absolute path ever leaves the PC
        }
    }

    [Fact] public async Task A_parent_folder_swapped_for_a_link_after_the_search_is_caught_at_send_time()
    {
        var dir = Path.Combine(_f.Approved, "docs-" + Guid.NewGuid().ToString("N")[..6]);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, "secret.txt"), "innocent");
        var id = _refs.Create(Path.Combine(dir, "secret.txt"));       // issued for a harmless file...
        Directory.Delete(dir, true);
        if (!_f.TryLink(dir, _f.Outside, dir: true)) return;            // ...then the folder becomes a link to the folder with the real secret
        Assert.Equal("outside_approved_folders", (await _a.SendAsync("s", id, default)).Error);
        Assert.Equal(0, _uploads);
    }
}
