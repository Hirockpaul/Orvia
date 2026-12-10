using System.Security.Cryptography;

namespace Palmdeck.Connector;

/// <summary>Uploads a file the user asked for. Signed with the device key and tied to one pending command.</summary>
public sealed class Uploader(Uri backendHttp, string pcId, DeviceKey key) : IDisposable
{
    private readonly HttpClient _http = new() { BaseAddress = backendHttp, Timeout = TimeSpan.FromSeconds(60) };

    public async Task<string> UploadAsync(string stepId, string name, byte[] bytes, CancellationToken ct)
    {
        var sha = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
        var ts = Protocol.Now();
        using var req = new HttpRequestMessage(HttpMethod.Post, "/transfers") { Content = new ByteArrayContent(bytes) };
        req.Content.Headers.ContentType = new("application/octet-stream");
        req.Headers.Add("x-palmdeck-pc", pcId);
        req.Headers.Add("x-palmdeck-step", stepId);
        req.Headers.Add("x-palmdeck-ts", ts.ToString());
        req.Headers.Add("x-palmdeck-sha256", sha);
        req.Headers.Add("x-palmdeck-name", Uri.EscapeDataString(name));
        req.Headers.Add("x-palmdeck-sig", key.Sign(Protocol.UploadMessage(pcId, ts, stepId, sha, bytes.Length)));
        using var res = await _http.SendAsync(req, ct);
        res.EnsureSuccessStatusCode();
        using var doc = System.Text.Json.JsonDocument.Parse(await res.Content.ReadAsStringAsync(ct));
        return doc.RootElement.GetProperty("transferId").GetString()!;
    }

    public void Dispose() => _http.Dispose();
}
