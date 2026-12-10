using System.Net.Http.Json;
using System.Text.Json;

namespace Palmdeck.Connector;

public sealed record StartResult(string PairingId, string Code, DateTime ExpiresAt);
public sealed record PollResult(string State, string? UserHint);

/// <summary>Talks to /pairing/*. Every call after "start" is signed with the device key.</summary>
public sealed class PairingClient(Uri backendHttp, DeviceKey key) : IDisposable
{
    private readonly HttpClient _http = new() { BaseAddress = backendHttp, Timeout = TimeSpan.FromSeconds(15) };
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public async Task<StartResult> StartAsync(string pcName, CancellationToken ct)
    {
        var r = await _http.PostAsJsonAsync("/pairing/start", new { publicKey = key.PublicKeyBase64, name = pcName }, ct);
        r.EnsureSuccessStatusCode();
        return (await r.Content.ReadFromJsonAsync<StartResult>(Json, ct))!;
    }

    public async Task<PollResult> PollAsync(string id, CancellationToken ct)
    {
        var ts = Protocol.Now();
        var r = await _http.PostAsJsonAsync($"/pairing/{id}/poll", new { ts, sig = key.Sign(Protocol.PairMessage(id, "poll", ts)) }, ct);
        r.EnsureSuccessStatusCode();
        return (await r.Content.ReadFromJsonAsync<PollResult>(Json, ct))!;
    }

    public async Task<(string PcId, string? ServerKey)> AllowAsync(string id, string level, CancellationToken ct)
    {
        var ts = Protocol.Now();
        var r = await _http.PostAsJsonAsync($"/pairing/{id}/allow",
            new { ts, sig = key.Sign(Protocol.PairMessage(id, "allow", ts, level)), accessLevel = level }, ct);
        r.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(await r.Content.ReadAsStringAsync(ct));
        var serverKey = doc.RootElement.TryGetProperty("serverKey", out var k) && k.ValueKind == JsonValueKind.String ? k.GetString() : null;
        return (doc.RootElement.GetProperty("pcId").GetString()!, serverKey);
    }

    public async Task DenyAsync(string id, CancellationToken ct)
    {
        var ts = Protocol.Now();
        var r = await _http.PostAsJsonAsync($"/pairing/{id}/deny", new { ts, sig = key.Sign(Protocol.PairMessage(id, "deny", ts)) }, ct);
        r.EnsureSuccessStatusCode();
    }

    public void Dispose() => _http.Dispose();
}
