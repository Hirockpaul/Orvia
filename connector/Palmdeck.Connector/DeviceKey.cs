using System.Security.Cryptography;
using System.Text;

namespace Palmdeck.Connector;

/// <summary>The PC's identity: an ECDSA P-256 key pair created on this machine. The private key never leaves it.</summary>
public sealed class DeviceKey : IDisposable
{
    private readonly ECDsa _key;
    private DeviceKey(ECDsa key) => _key = key;

    public static DeviceKey Generate() => new(ECDsa.Create(ECCurve.NamedCurves.nistP256));

    public static DeviceKey FromPkcs8(byte[] pkcs8)
    {
        var k = ECDsa.Create();
        k.ImportPkcs8PrivateKey(pkcs8, out _);
        return new DeviceKey(k);
    }

    public byte[] ExportPkcs8() => _key.ExportPkcs8PrivateKey();

    /// <summary>SPKI DER, base64: what the backend stores as device_pubkey.</summary>
    public string PublicKeyBase64 => Convert.ToBase64String(_key.ExportSubjectPublicKeyInfo());

    /// <summary>SHA-256 ECDSA, IEEE-P1363 (r||s): what the backend verifies.</summary>
    public string Sign(string message) =>
        Convert.ToBase64String(_key.SignData(Encoding.UTF8.GetBytes(message), HashAlgorithmName.SHA256));

    public bool Verify(string message, string signatureBase64) =>
        _key.VerifyData(Encoding.UTF8.GetBytes(message), Convert.FromBase64String(signatureBase64), HashAlgorithmName.SHA256);

    public void Dispose() => _key.Dispose();
}
