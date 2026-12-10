using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Palmdeck.Connector.Approvals;

/// <summary>Remembers one-time nonces so an approval can never be replayed (even across a restart).</summary>
public interface INonceStore
{
    /// <summary>True if the nonce was new (and is now recorded); false if it was already used.</summary>
    bool TryUse(string nonce, long expiresAt, long now);
}

public sealed class InMemoryNonceStore : INonceStore
{
    private readonly Dictionary<string, long> _used = new();
    public bool TryUse(string nonce, long expiresAt, long now)
    {
        lock (_used)
        {
            foreach (var k in _used.Where(kv => kv.Value < now).Select(kv => kv.Key).ToList()) _used.Remove(k);
            return _used.TryAdd(nonce, expiresAt);
        }
    }
}

public sealed class FileNonceStore(string path) : INonceStore
{
    private readonly object _lock = new();
    public bool TryUse(string nonce, long expiresAt, long now)
    {
        lock (_lock)
        {
            var used = File.Exists(path)
                ? JsonSerializer.Deserialize<Dictionary<string, long>>(File.ReadAllText(path)) ?? new()
                : new Dictionary<string, long>();
            foreach (var k in used.Where(kv => kv.Value < now).Select(kv => kv.Key).ToList()) used.Remove(k);
            if (!used.TryAdd(nonce, expiresAt)) return false;
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
            File.WriteAllText(path, JsonSerializer.Serialize(used));
            return true;
        }
    }
}

/// <summary>
/// Verifies "the owner tapped Approve for exactly this" using the server key pinned at pairing. The connector never
/// acts on a backend's bare word for a risky action.
/// </summary>
public sealed class ApprovalVerifier(string pcId, string? serverKeyBase64, INonceStore nonces, Func<long>? clock = null)
{
    public const int MaxValiditySeconds = 300;
    private readonly Func<long> _now = clock ?? Protocol.Now;

    /// <returns>null when valid; otherwise a short reason (logged locally, never trusted or echoed in detail).</returns>
    public string? Verify(string stepId, string action, string argsCanon, JsonElement approval)
    {
        if (string.IsNullOrEmpty(serverKeyBase64)) return "no_server_key_pinned (re-pair this PC)";
        if (approval.ValueKind != JsonValueKind.Object) return "missing_approval";

        if (!TryStr(approval, "id", out _) || !TryStr(approval, "nonce", out var nonce) || !TryStr(approval, "sig", out var sig)
            || !approval.TryGetProperty("exp", out var expEl) || expEl.ValueKind != JsonValueKind.Number || !expEl.TryGetInt64(out var exp))
            return "malformed_approval";
        if (nonce.Length is < 16 or > 64) return "malformed_approval";

        try
        {
            using var server = ECDsa.Create();
            server.ImportSubjectPublicKeyInfo(Convert.FromBase64String(serverKeyBase64), out _);
            var msg = Protocol.ApprovalMessage(pcId, stepId, action, argsCanon, nonce, exp);
            if (!server.VerifyData(Encoding.UTF8.GetBytes(msg), Convert.FromBase64String(sig), HashAlgorithmName.SHA256))
                return "bad_signature";   // wrong key, or pc/step/action/args don't match what was approved
        }
        catch (Exception e) when (e is FormatException or CryptographicException) { return "bad_signature"; }

        var now = _now();
        if (exp <= now) return "expired";
        if (exp > now + MaxValiditySeconds) return "validity_too_long";
        if (!nonces.TryUse(nonce, exp, now)) return "replayed";   // checked LAST, only for otherwise-valid tokens
        return null;
    }

    private static bool TryStr(JsonElement o, string name, out string value)
    {
        value = "";
        if (!o.TryGetProperty(name, out var p) || p.ValueKind != JsonValueKind.String) return false;
        value = p.GetString()!;
        return value.Length > 0;
    }
}
