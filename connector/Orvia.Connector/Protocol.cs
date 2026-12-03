namespace Orvia.Connector;

/// <summary>Exact strings that get signed. Must match backend/src/deviceauth.ts (domain-separated per purpose).</summary>
public static class Protocol
{
    public static string PairMessage(string pairingId, string action, long ts, string level = "") =>
        $"orvia-pair-v1|{pairingId}|{action}|{ts}|{level}";

    public static string WsMessage(string pcId, long ts) => $"orvia-ws-v1|{pcId}|{ts}";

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
