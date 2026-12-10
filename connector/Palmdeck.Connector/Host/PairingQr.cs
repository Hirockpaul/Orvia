namespace Palmdeck.Connector.Host;

/// <summary>Turns a pairing link into a QR picture, but only for a link that really is a Palmdeck pairing link.</summary>
public static class PairingQr
{
    public static bool IsPairingLink(string? link) =>
        link is { Length: > 0 and <= QrCode.MaxBytes } && link.StartsWith("palmdeck://pair?code=", StringComparison.Ordinal) && link.All(c => c is >= ' ' and < (char)127);

    /// <summary>Text blocks for a console, or null when there is nothing safe to draw (the typed code still works).</summary>
    public static string? TryRender(string? link) => IsPairingLink(link) ? QrCode.Encode(link!).ToConsole() : null;

    /// <summary>PNG bytes for the tray window, or null (same rule).</summary>
    public static byte[]? TryPng(string? link) => IsPairingLink(link) ? QrCode.Encode(link!).ToPng(8) : null;
}
