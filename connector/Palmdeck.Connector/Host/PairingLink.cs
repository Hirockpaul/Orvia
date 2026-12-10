namespace Palmdeck.Connector.Host;

/// <summary>
/// The text a pairing QR code carries: palmdeck://pair?code=ABCD2345&amp;server=https%3A%2F%2Fhost
/// The phone scans it, checks that the server matches the one it is signed in to, and claims the code.
/// The code alone gives nothing: the owner still has to press Allow on THIS PC.
/// </summary>
public static class PairingLink
{
    public static string Build(string code, string backendUrl)
    {
        if (code.Length is < 6 or > 20 || !code.All(char.IsAsciiLetterOrDigit)) throw new ArgumentException("bad code", nameof(code));
        var u = new Uri(backendUrl);
        var origin = $"{u.Scheme}://{u.Host}{(u.IsDefaultPort ? "" : ":" + u.Port)}";   // scheme + host + port only: no path, no credentials (user:pw@ is dropped)
        return $"palmdeck://pair?code={code}&server={Uri.EscapeDataString(origin)}";
    }
}
