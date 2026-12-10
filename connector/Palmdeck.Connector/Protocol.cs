using System.Text.Json;
using System.Text.Json.Serialization;
using Palmdeck.Connector.Files;

namespace Palmdeck.Connector;

/// <summary>Exact strings that get signed. Must match backend/src/deviceauth.ts (domain-separated per purpose).</summary>
public static class Protocol
{
    public static string PairMessage(string pairingId, string action, long ts, string level = "") =>
        $"palmdeck-pair-v1|{pairingId}|{action}|{ts}|{level}";

    public static string ApprovalMessage(string pcId, string stepId, string action, string argsCanon, string nonce, long exp) =>
        $"palmdeck-approval-v1|{pcId}|{stepId}|{action}|{argsCanon}|{nonce}|{exp}";

    public static string UploadMessage(string pcId, long ts, string stepId, string sha256, long size) =>
        $"palmdeck-upload-v1|{pcId}|{ts}|{stepId}|{sha256}|{size}";

    public static string WsMessage(string pcId, long ts) => $"palmdeck-ws-v1|{pcId}|{ts}";

    // Null fields are omitted: the backend's strict schemas expect "absent", not null.
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };

    public static byte[] SerializeResult(string stepId, CommandReply r) =>
        JsonSerializer.SerializeToUtf8Bytes(new { type = "result", stepId, ok = r.Ok, data = r.Data, error = r.Error }, Json);

    public static byte[] SerializeEvent(Files.WatchEvent e) =>
        JsonSerializer.SerializeToUtf8Bytes(new { type = "event", kind = e.Kind, data = new { name = e.Name, size = e.Size, @ref = e.Ref, waitedMinutes = e.WaitedMinutes } }, Json);

    public static long Now() => DateTimeOffset.UtcNow.ToUnixTimeSeconds();

    /// <summary>Plain http/ws is allowed only to this machine. Anything remote must use TLS.</summary>
    public static Uri RequireSecure(string url)
    {
        var u = new Uri(url);
        var secure = u.Scheme is "https" or "wss";
        if (!secure && !u.IsLoopback)
            throw new InvalidOperationException($"Refusing insecure connection to {u.Host}: use https/wss.");
        return u;
    }

    public static Uri ToHttp(Uri u) =>
        new UriBuilder(u) { Scheme = u.Scheme == "wss" ? "https" : u.Scheme == "ws" ? "http" : u.Scheme }.Uri;

    public static Uri ToWs(Uri u) =>
        new UriBuilder(u) { Scheme = u.Scheme == "https" ? "wss" : u.Scheme == "http" ? "ws" : u.Scheme }.Uri;
}
