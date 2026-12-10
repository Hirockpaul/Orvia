using Palmdeck.Connector;
using Xunit;

public class DeviceKeyTests
{
    [Fact]
    public void Sign_and_verify_roundtrip_and_tamper_detection()
    {
        using var k = DeviceKey.Generate();
        var sig = k.Sign("hello");
        Assert.True(k.Verify("hello", sig));
        Assert.False(k.Verify("hellO", sig));
    }

    [Fact]
    public void Key_survives_export_import()
    {
        using var a = DeviceKey.Generate();
        using var b = DeviceKey.FromPkcs8(a.ExportPkcs8());
        Assert.Equal(a.PublicKeyBase64, b.PublicKeyBase64);
        Assert.True(a.Verify("x", b.Sign("x")));
    }

    [Fact]
    public void Different_devices_have_different_keys_and_cannot_forge_each_other()
    {
        using var a = DeviceKey.Generate();
        using var b = DeviceKey.Generate();
        Assert.NotEqual(a.PublicKeyBase64, b.PublicKeyBase64);
        Assert.False(a.Verify("x", b.Sign("x")));
    }

    [Fact]
    public void Signature_is_64_bytes_p1363_format_the_backend_expects()
    {
        using var k = DeviceKey.Generate();
        Assert.Equal(64, Convert.FromBase64String(k.Sign("x")).Length);
    }
}

public class ProtocolTests
{
    // These exact strings are signed on this side and verified in backend/src/deviceauth.ts. If they change, pairing breaks.
    [Fact]
    public void Signed_message_formats_are_stable()
    {
        Assert.Equal("palmdeck-pair-v1|id1|allow|1700000000|full", Protocol.PairMessage("id1", "allow", 1700000000, "full"));
        Assert.Equal("palmdeck-pair-v1|id1|poll|1700000000|", Protocol.PairMessage("id1", "poll", 1700000000));
        Assert.Equal("palmdeck-ws-v1|pc1|1700000000", Protocol.WsMessage("pc1", 1700000000));
    }

    [Theory]
    [InlineData("http://127.0.0.1:3100")]
    [InlineData("ws://localhost:3100")]
    [InlineData("https://hirock.themidst.xyz")]
    [InlineData("wss://example.com")]
    public void Allows_loopback_or_tls(string url) => Assert.NotNull(Protocol.RequireSecure(url));

    [Theory]
    [InlineData("http://example.com")]
    [InlineData("ws://192.168.1.20:3100")]
    public void Refuses_remote_plaintext(string url) => Assert.Throws<InvalidOperationException>(() => Protocol.RequireSecure(url));

    [Fact]
    public void Scheme_conversion()
    {
        Assert.Equal("https", Protocol.ToHttp(new Uri("wss://a.b")).Scheme);
        Assert.Equal("http", Protocol.ToHttp(new Uri("ws://127.0.0.1")).Scheme);
        Assert.Equal("wss", Protocol.ToWs(new Uri("https://a.b")).Scheme);
    }
}

public class KeyStoreTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "palmdeck-test-" + Guid.NewGuid());
    public void Dispose() { if (Directory.Exists(_dir)) Directory.Delete(_dir, true); }

    [Fact]
    public void Key_is_created_once_and_reloaded()
    {
        var s = new KeyStore(_dir);
        using var a = s.LoadOrCreateKey();
        using var b = s.LoadOrCreateKey();
        Assert.Equal(a.PublicKeyBase64, b.PublicKeyBase64);
    }

    [Fact]
    public void Identity_roundtrip_and_forget()
    {
        var s = new KeyStore(_dir);
        Assert.Null(s.LoadIdentity());
        s.SaveIdentity(new Identity("pc-1", "https://x"));
        Assert.Equal("pc-1", s.LoadIdentity()!.PcId);
        s.LoadOrCreateKey();
        s.Forget();
        Assert.Null(s.LoadIdentity());
        Assert.False(File.Exists(Path.Combine(_dir, "device.key")));
    }

    [Fact]
    public void Private_key_file_is_owner_only_on_unix()
    {
        if (OperatingSystem.IsWindows()) return; // Windows uses DPAPI instead
        new KeyStore(_dir).LoadOrCreateKey();
        var mode = File.GetUnixFileMode(Path.Combine(_dir, "device.key"));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, mode);
    }
}
