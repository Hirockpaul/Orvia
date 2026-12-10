using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text.Json;

namespace Palmdeck.Connector;

public sealed record Identity(string PcId, string BackendUrl, string AccessLevel = "basic", string? ServerKey = null);

/// <summary>Stores the device key (protected) and the paired identity (not secret) on disk.</summary>
public sealed class KeyStore(string dir)
{
    public string Dir => dir;
    private string KeyPath => Path.Combine(dir, "device.key");
    private string IdentityPath => Path.Combine(dir, "identity.json");

    public static string DefaultDir() =>
        Environment.GetEnvironmentVariable("PALMDECK_STATE_DIR") is { Length: > 0 } d ? d
        : OperatingSystem.IsWindows()
            ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Palmdeck")
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".config", "palmdeck");

    public DeviceKey LoadOrCreateKey()
    {
        if (File.Exists(KeyPath)) return DeviceKey.FromPkcs8(Unprotect(File.ReadAllBytes(KeyPath)));
        var key = DeviceKey.Generate();
        WriteSecret(KeyPath, Protect(key.ExportPkcs8()));
        return key;
    }

    public void ReplaceKey(DeviceKey key) => WriteSecret(KeyPath, Protect(key.ExportPkcs8()));

    public Identity? LoadIdentity() =>
        File.Exists(IdentityPath) ? JsonSerializer.Deserialize<Identity>(File.ReadAllText(IdentityPath)) : null;

    public void SaveIdentity(Identity id)
    {
        Directory.CreateDirectory(dir);
        File.WriteAllText(IdentityPath, JsonSerializer.Serialize(id));
    }

    public void Forget()
    {
        if (File.Exists(IdentityPath)) File.Delete(IdentityPath);
        if (File.Exists(KeyPath)) File.Delete(KeyPath);
    }

    // Windows: DPAPI. Elsewhere (dev only): a file only the current user can read.
    // TODO(step 2.6): when running as a Windows Service, decide CurrentUser vs LocalMachine scope.
    private static byte[] Protect(byte[] data) =>
        OperatingSystem.IsWindows() ? ProtectWindows(data) : data;

    private static byte[] Unprotect(byte[] data) =>
        OperatingSystem.IsWindows() ? UnprotectWindows(data) : data;

    [SupportedOSPlatform("windows")]
    private static byte[] ProtectWindows(byte[] d) => ProtectedData.Protect(d, null, DataProtectionScope.CurrentUser);

    [SupportedOSPlatform("windows")]
    private static byte[] UnprotectWindows(byte[] d) => ProtectedData.Unprotect(d, null, DataProtectionScope.CurrentUser);

    private void WriteSecret(string path, byte[] data)
    {
        Directory.CreateDirectory(dir);
        var opts = new FileStreamOptions { Mode = FileMode.Create, Access = FileAccess.Write };
        if (!OperatingSystem.IsWindows()) opts.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        using var fs = new FileStream(path, opts);
        fs.Write(data);
    }
}
