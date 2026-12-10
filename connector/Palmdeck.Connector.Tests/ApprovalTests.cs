using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Palmdeck.Connector;
using Palmdeck.Connector.Approvals;
using Palmdeck.Connector.Files;
using Palmdeck.Connector.Machine;
using Xunit;

/// <summary>Plays the backend: signs approval tokens with a "server" key the PC pinned at pairing.</summary>
public sealed class Server : IDisposable
{
    public ECDsa Key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
    public string PublicKey => Convert.ToBase64String(Key.ExportSubjectPublicKeyInfo());
    public long Now = 1_700_000_000;

    public JsonElement Token(string pcId, string stepId, string action, string canon, string? nonce = null, long? exp = null, ECDsa? signer = null)
    {
        nonce ??= Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
        exp ??= Now + 120;
        var sig = Convert.ToBase64String((signer ?? Key).SignData(Encoding.UTF8.GetBytes(Protocol.ApprovalMessage(pcId, stepId, action, canon, nonce, exp.Value)), HashAlgorithmName.SHA256));
        return JsonDocument.Parse(JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString(), nonce, exp, sig })).RootElement.Clone();
    }
    public void Dispose() => Key.Dispose();
}

public class ApprovalCanonicalTests
{
    // Golden vectors: the SAME strings are asserted in backend/test/approvals.test.ts.
    [Fact] public void Canonical_encodings_match_the_backend()
    {
        Assert.Equal("delaySeconds=60", Canonical.Shutdown(60));
        Assert.Equal("delaySeconds=0", Canonical.Shutdown(0));
        Assert.Equal("processName=chrome.exe", Canonical.CloseApp("chrome.exe"));
        Assert.Equal("fileRefs=f_a,f_b", Canonical.Delete(new[] { "f_a", "f_b" }));
        Assert.Equal("palmdeck-approval-v1|pc1|st1|system.shutdown|delaySeconds=60|n0nce|1700000000",
            Protocol.ApprovalMessage("pc1", "st1", "system.shutdown", "delaySeconds=60", "n0nce", 1700000000));
    }
}

public class ApprovalVerifierTests : IDisposable
{
    private readonly Server _s = new();
    private readonly InMemoryNonceStore _nonces = new();
    private ApprovalVerifier V(string? key = "USE") => new("pc1", key == "USE" ? _s.PublicKey : key, _nonces, () => _s.Now);
    public void Dispose() => _s.Dispose();

    [Fact] public void A_correct_token_is_accepted_once()
    {
        var t = _s.Token("pc1", "st1", "system.lock", "");
        Assert.Null(V().Verify("st1", "system.lock", "", t));
        Assert.Equal("replayed", V().Verify("st1", "system.lock", "", t));   // same token again
    }

    [Fact] public void Token_is_bound_to_pc_step_action_and_arguments()
    {
        var t = _s.Token("pc1", "st1", "system.shutdown", "delaySeconds=60");
        Assert.Equal("bad_signature", V().Verify("st1", "system.shutdown", "delaySeconds=0", t));      // different args
        Assert.Equal("bad_signature", V().Verify("st2", "system.shutdown", "delaySeconds=60", t));     // different step
        Assert.Equal("bad_signature", V().Verify("st1", "system.lock", "delaySeconds=60", t));         // different action
        Assert.Equal("bad_signature", new ApprovalVerifier("OTHER-PC", _s.PublicKey, _nonces, () => _s.Now).Verify("st1", "system.shutdown", "delaySeconds=60", t));
        Assert.Null(V().Verify("st1", "system.shutdown", "delaySeconds=60", t));                        // and the right one still works (failures burned nothing)
    }

    [Fact] public void Token_from_any_other_key_is_rejected()
    {
        using var attacker = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var t = _s.Token("pc1", "st1", "system.lock", "", signer: attacker);
        Assert.Equal("bad_signature", V().Verify("st1", "system.lock", "", t));
    }

    [Fact] public void Expired_and_too_long_tokens_are_rejected()
    {
        Assert.Equal("expired", V().Verify("a", "system.lock", "", _s.Token("pc1", "a", "system.lock", "", exp: _s.Now - 1)));
        Assert.Equal("validity_too_long", V().Verify("b", "system.lock", "", _s.Token("pc1", "b", "system.lock", "", exp: _s.Now + 3600)));
    }

    [Fact] public void Rejected_tokens_do_not_burn_their_nonce_but_accepted_ones_do()
    {
        var t = _s.Token("pc1", "st1", "system.lock", "", exp: _s.Now - 1);
        V().Verify("st1", "system.lock", "", t);
        Assert.True(_nonces.TryUse("fresh", _s.Now + 10, _s.Now));
    }

    [Fact] public void Missing_or_malformed_approvals_are_rejected()
    {
        var v = V();
        Assert.Equal("missing_approval", v.Verify("s", "system.lock", "", default));
        foreach (var bad in new[] { "{}", "[]", "\"x\"", """{"id":"a","nonce":"short","exp":1,"sig":"x"}""", """{"id":"a","nonce":"0123456789abcdef","exp":"9","sig":"x"}""", """{"id":"a","nonce":"0123456789abcdef","exp":9}""" })
        {
            var r = v.Verify("s", "system.lock", "", JsonDocument.Parse(bad).RootElement);
            Assert.NotNull(r);
        }
        Assert.Equal("bad_signature", v.Verify("s", "system.lock", "", JsonDocument.Parse("""{"id":"a","nonce":"0123456789abcdef","exp":1700000100,"sig":"!!notbase64"}""").RootElement));
    }

    [Fact] public void Without_a_pinned_server_key_nothing_is_approved()
    {
        var t = _s.Token("pc1", "st1", "system.lock", "");
        Assert.StartsWith("no_server_key_pinned", V(key: null).Verify("st1", "system.lock", "", t));
        Assert.StartsWith("no_server_key_pinned", V(key: "").Verify("st1", "system.lock", "", t));
    }

    [Fact] public void Replay_protection_survives_a_restart()
    {
        var path = Path.Combine(Path.GetTempPath(), "palmdeck-nonce-" + Guid.NewGuid() + ".json");
        try
        {
            var t = _s.Token("pc1", "st1", "system.lock", "");
            Assert.Null(new ApprovalVerifier("pc1", _s.PublicKey, new FileNonceStore(path), () => _s.Now).Verify("st1", "system.lock", "", t));
            // "restart": a brand-new store and verifier reading the same file
            Assert.Equal("replayed", new ApprovalVerifier("pc1", _s.PublicKey, new FileNonceStore(path), () => _s.Now).Verify("st1", "system.lock", "", t));
        }
        finally { File.Delete(path); }
    }

    [Fact] public void Old_nonces_are_forgotten_after_expiry()
    {
        var store = new InMemoryNonceStore();
        Assert.True(store.TryUse("n", 100, 50));
        Assert.False(store.TryUse("n", 100, 60));
        Assert.True(store.TryUse("n", 200, 150));   // pruned once it can no longer be valid anyway
    }
}

public class RiskyRouterTests : IClassFixture<Fixture>, IDisposable
{
    private readonly Server _s = new();
    private readonly DryRunSystemControl _sys = new();
    private readonly InMemoryNonceStore _nonces = new();
    private readonly Fixture _f;
    public RiskyRouterTests(Fixture f) { _f = f; }
    public void Dispose() => _s.Dispose();

    private CommandRouter Router(string level = "standard", Func<bool>? stopped = null, string? serverKey = "USE") =>
        new(new FileActions(new PathGuard(new[] { _f.Approved }), new RefTable(), (_, _, _, _) => Task.FromResult("t")), _sys,
            new ApprovalVerifier("pc1", serverKey == "USE" ? _s.PublicKey : serverKey, _nonces, () => _s.Now), level, stopped);

    private static JsonElement J(string json) => JsonDocument.Parse(json).RootElement.Clone();

    [Fact] public async Task Risky_actions_without_an_approval_do_nothing()
    {
        foreach (var (action, args) in new[] { ("system.lock", "{}"), ("system.shutdown", "{}"), ("app.close", """{"processName":"notepad"}""") })
            Assert.Equal("approval_invalid", (await Router().HandleAsync("st", action, J(args), default, default)).Error);
        Assert.Empty(_sys.Calls);
    }

    [Fact] public async Task A_valid_approval_runs_exactly_the_approved_action()
    {
        var r = await Router().HandleAsync("st1", "system.shutdown", J("""{"delaySeconds":30}"""), _s.Token("pc1", "st1", "system.shutdown", "delaySeconds=30"), default);
        Assert.True(r.Ok);
        Assert.Equal(new[] { "shutdown in 30s" }, _sys.Calls);
    }

    [Fact] public async Task Shutdown_default_delay_matches_the_backend_default()
    {
        var r = await Router().HandleAsync("st1", "system.shutdown", J("{}"), _s.Token("pc1", "st1", "system.shutdown", "delaySeconds=60"), default);
        Assert.True(r.Ok);
        Assert.Equal(new[] { "shutdown in 60s" }, _sys.Calls);
    }

    [Fact] public async Task A_token_approved_for_30s_cannot_run_a_0s_shutdown()
    {
        var tok = _s.Token("pc1", "st1", "system.shutdown", "delaySeconds=30");
        Assert.Equal("approval_invalid", (await Router().HandleAsync("st1", "system.shutdown", J("""{"delaySeconds":0}"""), tok, default)).Error);
        Assert.Empty(_sys.Calls);
    }

    [Fact] public async Task An_approval_cannot_be_used_twice()
    {
        var tok = _s.Token("pc1", "st1", "system.lock", "");
        var router = Router();
        Assert.True((await router.HandleAsync("st1", "system.lock", J("{}"), tok, default)).Ok);
        Assert.Equal("approval_invalid", (await router.HandleAsync("st1", "system.lock", J("{}"), tok, default)).Error);
        Assert.Single(_sys.Calls);
    }

    [Fact] public async Task Basic_access_PCs_refuse_risky_actions_even_with_a_valid_approval()
    {
        var tok = _s.Token("pc1", "st1", "system.lock", "");
        Assert.Equal("access_level_too_low", (await Router("basic").HandleAsync("st1", "system.lock", J("{}"), tok, default)).Error);
        Assert.Empty(_sys.Calls);
    }

    [Theory] [InlineData("explorer")] [InlineData("explorer.exe")] [InlineData("LSASS.EXE")] [InlineData("winlogon")] [InlineData("MsMpEng")] [InlineData("Palmdeck.Service")] [InlineData("svchost")]
    public async Task Critical_processes_can_never_be_closed_even_with_a_valid_approval(string name)
    {
        var tok = _s.Token("pc1", "st1", "app.close", $"processName={name}");
        Assert.Equal("protected_process", (await Router().HandleAsync("st1", "app.close", J($$"""{"processName":"{{name}}"}"""), tok, default)).Error);
        Assert.Empty(_sys.Calls);
    }

    [Fact] public async Task A_normal_app_can_be_closed_with_approval()
    {
        var tok = _s.Token("pc1", "st1", "app.close", "processName=notepad.exe");
        Assert.True((await Router().HandleAsync("st1", "app.close", J("""{"processName":"notepad.exe"}"""), tok, default)).Ok);
        Assert.Equal(new[] { "close notepad.exe" }, _sys.Calls);
    }

    [Theory]
    [InlineData("system.lock", """{"x":1}""")] [InlineData("system.shutdown", """{"delaySeconds":-1}""")] [InlineData("system.shutdown", """{"delaySeconds":99999}""")]
    [InlineData("system.shutdown", """{"delaySeconds":"5"}""")] [InlineData("system.shutdown", """{"cmd":"calc"}""")]
    [InlineData("app.close", """{"processName":"a;b"}""")] [InlineData("app.close", """{"processName":"..\\x"}""")] [InlineData("app.close", """{}""")] [InlineData("app.close", """{"processName":"a","pid":4}""")]
    public async Task Risky_args_are_validated_before_anything_else(string action, string args)
    {
        Assert.Equal("invalid_args", (await Router().HandleAsync("st1", action, J(args), default, default)).Error);
        Assert.Empty(_sys.Calls);
    }

    [Fact] public async Task The_stop_switch_beats_everything_including_valid_approvals_and_safe_actions()
    {
        var stopped = true;
        var router = Router(stopped: () => stopped);
        var tok = _s.Token("pc1", "st1", "system.lock", "");
        Assert.Equal("stopped_by_owner", (await router.HandleAsync("st1", "system.lock", J("{}"), tok, default)).Error);
        Assert.Equal("stopped_by_owner", (await router.HandleAsync("st2", "files.search", J("""{"name":"a"}"""), default, default)).Error);
        Assert.Empty(_sys.Calls);
        stopped = false;                                              // owner resumes
        Assert.True((await router.HandleAsync("st1", "system.lock", J("{}"), tok, default)).Ok);   // the unused token still works
    }

    [Fact] public async Task Old_pairings_without_a_pinned_key_refuse_risky_actions()
    {
        var tok = _s.Token("pc1", "st1", "system.lock", "");
        Assert.Equal("approval_invalid", (await Router(serverKey: null).HandleAsync("st1", "system.lock", J("{}"), tok, default)).Error);
    }
}

public class ProtectedProcessTests
{
    [Theory] [InlineData("Explorer.EXE", "Explorer")] [InlineData("notepad", "notepad")] [InlineData("  app.exe ", "app")]
    public void Normalize(string input, string expected) => Assert.Equal(expected, ProtectedProcesses.Normalize(input));

    [Fact] public void Empty_names_count_as_protected() => Assert.True(ProtectedProcesses.IsProtected(" .exe"));
}

public class DryRunTests
{
    [Fact] public async Task Dry_run_records_but_touches_nothing()
    {
        var d = new DryRunSystemControl();
        await d.LockAsync(default); await d.ShutdownAsync(5, default); await d.CloseAppAsync("x", default);
        Assert.Equal(new[] { "lock", "shutdown in 5s", "close x" }, d.Calls);
    }
}
