using System.Security.Cryptography;
using System.Text;
using Palmdeck.Connector.Host;

namespace Palmdeck.Connector.Tests;

// The real proof of correctness is tools/qr-verify (jsQR + ZXing-C++ decode 217 generated codes). These tests keep it that way.
public class QrCodeTests
{
    private static string Bits(QrCode q) { var sb = new StringBuilder(); for (int y = 0; y < q.Size; y++) for (int x = 0; x < q.Size; x++) sb.Append(q.IsDark(x, y) ? '1' : '0'); return sb.ToString(); }

    [Theory]
    [InlineData(1, 1)] [InlineData(14, 1)] [InlineData(15, 2)] [InlineData(26, 2)] [InlineData(42, 3)] [InlineData(62, 4)] [InlineData(84, 5)] [InlineData(106, 6)]
    [InlineData(122, 7)] [InlineData(152, 8)] [InlineData(180, 9)] [InlineData(213, 10)]
    public void Picks_the_smallest_version_that_fits(int length, int version)
    {
        var q = QrCode.Encode(new string('a', length));
        Assert.Equal(version, q.Version);
        Assert.Equal(17 + 4 * version, q.Size);
    }

    [Fact]
    public void Refuses_text_that_is_too_long()
    {
        Assert.Throws<ArgumentException>(() => QrCode.Encode(new string('a', QrCode.MaxBytes + 1)));
        QrCode.Encode(new string('a', QrCode.MaxBytes));
        Assert.Throws<ArgumentException>(() => QrCode.Encode(new string('é', 110)));      // counted in UTF-8 bytes, not characters
    }

    [Fact]
    public void Has_the_fixed_patterns_a_scanner_looks_for()
    {
        var q = QrCode.Encode("palmdeck://pair?code=ABCD2345&server=https%3A%2F%2Fapi.palmdeck.app");
        foreach (var (ox, oy) in new[] { (0, 0), (q.Size - 7, 0), (0, q.Size - 7) })        // three 7x7 finder squares
            for (int dy = 0; dy < 7; dy++) for (int dx = 0; dx < 7; dx++)
            {
                bool ring = dx is 0 or 6 || dy is 0 or 6, core = dx is >= 2 and <= 4 && dy is >= 2 and <= 4;
                Assert.Equal(ring || core, q.IsDark(ox + dx, oy + dy));
            }
        for (int i = 8; i < q.Size - 8; i++) { Assert.Equal(i % 2 == 0, q.IsDark(i, 6)); Assert.Equal(i % 2 == 0, q.IsDark(6, i)); }   // timing lines
        Assert.True(q.IsDark(8, q.Size - 8));                                                // the always-dark module
    }

    [Theory]
    [InlineData("a")] [InlineData("palmdeck://pair?code=ABCD2345&server=https%3A%2F%2Fapi.palmdeck.app")] [InlineData("palmdeck://pair?code=A2B3C4D5&server=https%3A%2F%2Fvery-long-subdomain.example-company-name.internal.example.org%3A8443")]
    public void Format_information_is_exact_in_both_copies(string text)
    {
        // Decoders silently repair 1-3 wrong format bits, so they cannot prove these are right. Check the BCH code directly.
        var q = QrCode.Encode(text); int n = q.Size;
        int Read(Func<int, (int x, int y)> at) { int v = 0; for (int i = 0; i < 15; i++) { var (x, y) = at(i); if (q.IsDark(x, y)) v |= 1 << i; } return v; }
        int first = Read(i => i <= 5 ? (8, i) : i == 6 ? (8, 7) : i == 7 ? (8, 8) : i == 8 ? (7, 8) : (14 - i, 8));
        int second = Read(i => i < 8 ? (n - 1 - i, 8) : (8, n - 15 + i));
        Assert.Equal(first, second);
        int raw = first ^ 0x5412;
        Assert.Equal(0, raw >> 13);                                    // error correction level M is "00"
        int rem = raw;
        for (int i = 14; i >= 10; i--) if (((rem >> i) & 1) != 0) rem ^= 0x537 << (i - 10);
        Assert.Equal(0, rem);                                          // a valid BCH(15,5) codeword
    }

    [Fact]
    public void Is_deterministic_and_changes_with_the_text()
    {
        Assert.Equal(Bits(QrCode.Encode("palmdeck://pair?code=ABCD2345")), Bits(QrCode.Encode("palmdeck://pair?code=ABCD2345")));
        Assert.NotEqual(Bits(QrCode.Encode("palmdeck://pair?code=ABCD2345")), Bits(QrCode.Encode("palmdeck://pair?code=ABCD2346")));
    }

    [Fact]
    public void Golden_pairing_code_does_not_drift()
    {
        // This exact link was decoded correctly by jsQR and ZXing-C++ (tools/qr-verify). If this changes, re-run that check.
        var q = QrCode.Encode(PairingLink.Build("ABCD2345", "https://api.palmdeck.app"));
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.ASCII.GetBytes(Bits(q))));
        Assert.Equal("F74CF6541715D4D9EC605249BF91EABE", hash[..32]);
        Assert.Equal("01073991CB80347D65C2B99ADECA37BC", hash[32..]);
    }

    [Fact]
    public void Png_is_a_valid_greyscale_image_with_a_quiet_zone()
    {
        var q = QrCode.Encode("palmdeck://pair?code=ABCD2345");
        var png = q.ToPng(4);
        Assert.Equal(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }, png[..8]);
        int px = (q.Size + 8) * 4;
        Assert.Equal(px, (png[16] << 24) | (png[17] << 16) | (png[18] << 8) | png[19]);          // IHDR width
        Assert.Equal(px, (png[20] << 24) | (png[21] << 16) | (png[22] << 8) | png[23]);          // height
        Assert.Equal("IEND", Encoding.ASCII.GetString(png[^8..^4]));
    }

    [Fact]
    public void Console_form_has_a_quiet_zone_and_the_right_height()
    {
        var q = QrCode.Encode("palmdeck://pair?code=ABCD2345");
        var lines = q.ToConsole().TrimEnd('\n').Split('\n');
        Assert.Equal((q.Size + 4 + 1) / 2, lines.Length);
        Assert.All(lines, l => Assert.Equal(q.Size + 4, l.Length));
        Assert.Equal(new string('█', q.Size + 4), lines[0]);                                    // first rows are all light margin
    }
}

public class PairingQrTests
{
    [Fact]
    public void Draws_only_real_pairing_links()
    {
        Assert.NotNull(PairingQr.TryRender(PairingLink.Build("ABCD2345", "https://api.palmdeck.app")));
        Assert.NotNull(PairingQr.TryPng(PairingLink.Build("ABCD2345", "https://api.palmdeck.app")));
    }

    [Theory]
    [InlineData(null)] [InlineData("")] [InlineData("https://evil.example/pair?code=ABCD2345")] [InlineData("palmdeck://other?code=ABCD2345")] [InlineData("javascript:alert(1)")]
    [InlineData("palmdeck://pair?code=ABCD2345\nextra")] [InlineData("palmdeck://pair?code=ABCD2345\u0000")] [InlineData("palmdeck://pair?code=ÄBCD2345")]
    public void Refuses_anything_else(string? link)
    {
        Assert.False(PairingQr.IsPairingLink(link));
        Assert.Null(PairingQr.TryRender(link));
        Assert.Null(PairingQr.TryPng(link));
    }

    [Fact]
    public void Refuses_a_link_longer_than_the_encoder_can_carry() =>
        Assert.Null(PairingQr.TryRender("palmdeck://pair?code=ABCD2345&server=" + new string('a', 300)));
}
