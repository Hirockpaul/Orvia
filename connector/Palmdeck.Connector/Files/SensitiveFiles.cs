namespace Palmdeck.Connector.Files;

/// <summary>Never read or send these, even inside an approved folder (AGENTS.md: "never read passwords").</summary>
public static class SensitiveFiles
{
    private static readonly HashSet<string> BlockedExtensions = new(StringComparer.OrdinalIgnoreCase)
        { ".pem", ".key", ".kdbx", ".kdb", ".pfx", ".p12", ".ppk", ".jks", ".keystore", ".gpg", ".pgp" };

    private static readonly string[] BlockedNamePrefixes =
        { ".env", "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa", ".htpasswd", ".netrc", "credentials", "wallet.dat" };

    private static readonly string[] BlockedNameParts = { "password", "secret_key", "private_key", "seed phrase", "recovery phrase" };

    private static readonly HashSet<string> BlockedExactNames = new(StringComparer.OrdinalIgnoreCase)
        { "login data", "cookies", "web data", "ntuser.dat", "known_hosts", "authorized_keys" };

    private static readonly HashSet<string> BlockedDirs = new(StringComparer.OrdinalIgnoreCase)
        { ".ssh", ".gnupg", ".aws", ".kube", ".azure", ".git", "node_modules", ".docker" };

    public static bool IsBlocked(string fileName)
    {
        var n = fileName.Trim();
        if (BlockedExactNames.Contains(n) || BlockedExtensions.Contains(Path.GetExtension(n))) return true;
        var lower = n.ToLowerInvariant();
        return BlockedNamePrefixes.Any(lower.StartsWith) || BlockedNameParts.Any(lower.Contains);
    }

    public static bool IsBlockedDir(string dirName) => BlockedDirs.Contains(dirName);
}
