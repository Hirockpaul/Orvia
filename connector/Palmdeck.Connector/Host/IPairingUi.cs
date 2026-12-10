namespace Palmdeck.Connector.Host;

/// <summary>Where the PC owner sees the pairing code and decides Allow/Deny. Console in dev; the tray app in production.</summary>
public interface IPairingUi
{
    /// <param name="link">What the QR code carries (see PairingLink). The typed code stays as the fallback.</param>
    void ShowCode(string code, DateTime expiresUtc, string link);
    /// <returns>"basic" | "standard" | "full" to allow, or null to deny. Must only come from a human at THIS PC.</returns>
    Task<string?> AskAllowAsync(string userHint, CancellationToken ct);
    void Info(string message);
}

public sealed class ConsolePairingUi : IPairingUi
{
    public void ShowCode(string code, DateTime expiresUtc, string link)
    {
        Console.WriteLine();
        Console.WriteLine("  ┌───────────────────────────────────────────────┐");
        Console.WriteLine($"  │  Pairing code:  {code,-8}   (valid ~2 minutes)  │");
        Console.WriteLine("  │  Open the Palmdeck phone app and enter this code. │");
        Console.WriteLine("  └───────────────────────────────────────────────┘");
        Console.WriteLine();
        if (PairingQr.TryRender(link) is { } qr)
        {
            Console.WriteLine("  Or scan this with the Palmdeck phone app:");
            Console.WriteLine(qr);
        }
    }

    public Task<string?> AskAllowAsync(string userHint, CancellationToken ct)
    {
        Console.WriteLine($"A phone signed in as {userHint} wants to control THIS PC.");
        Console.Write("Type  basic | standard | full  to ALLOW, or anything else to deny: ");
        var a = (Console.ReadLine() ?? "").Trim().ToLowerInvariant();
        return Task.FromResult<string?>(a is "basic" or "standard" or "full" ? a : null);
    }

    public void Info(string message) => Console.WriteLine($"[palmdeck] {DateTime.Now:HH:mm:ss} {message}");
}
