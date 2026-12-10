using Palmdeck.Connector.Host;
using Xunit;

public class PairingLinkTests
{
    [Fact] public void Has_the_exact_shape_the_phone_parses() =>
        Assert.Equal("palmdeck://pair?code=ABCD2345&server=https%3A%2F%2Fapi.palmdeck.app", PairingLink.Build("ABCD2345", "https://api.palmdeck.app"));

    [Theory]
    [InlineData("https://api.palmdeck.app/some/path?x=1#f", "https%3A%2F%2Fapi.palmdeck.app")]
    [InlineData("http://192.168.1.20:3100/", "http%3A%2F%2F192.168.1.20%3A3100")]
    [InlineData("https://user:secret@host.example:8443/x", "https%3A%2F%2Fhost.example%3A8443")]   // credentials never leave the PC
    public void Carries_only_scheme_host_and_port(string backend, string expected)
    {
        var link = PairingLink.Build("ABCD2345", backend);
        Assert.EndsWith("server=" + expected, link);
        Assert.DoesNotContain("secret", link);
    }

    [Theory] [InlineData("")] [InlineData("ABC")] [InlineData("AB CD234")] [InlineData("ABCD2345&server=https://evil")] [InlineData("ABCD2345\n")]
    public void Refuses_a_code_that_could_inject_into_the_link(string code) => Assert.Throws<ArgumentException>(() => PairingLink.Build(code, "https://x.example"));
}
