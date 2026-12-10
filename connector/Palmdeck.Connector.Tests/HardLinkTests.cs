using System.Runtime.InteropServices;
using System.Text.Json;
using Palmdeck.Connector;
using Palmdeck.Connector.Approvals;
using Palmdeck.Connector.Files;
using Palmdeck.Connector.Machine;
using Xunit;

// Hard links can only be read on Windows, so these tests do their real work on the Windows CI job; elsewhere they check "unknown".
public class HardLinkTests : IClassFixture<Fixture>
{
    private readonly Fixture _f;
    public HardLinkTests(Fixture f) => _f = f;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateHardLinkW(string newName, string existing, IntPtr reserved);

    [Fact] public void Off_Windows_the_count_is_unknown_and_nothing_is_refused()
    {
        if (OperatingSystem.IsWindows()) return;
        var p = _f.Write($"hl-{Guid.NewGuid():N}.txt");
        Assert.Null(HardLinks.Count(p));
        Assert.False(HardLinks.MustRefuse(p));
    }

    [Fact] public async Task A_hard_link_to_a_file_outside_the_approved_folder_is_not_sent_or_deleted()
    {
        if (!OperatingSystem.IsWindows()) return;
        var secret = Path.Combine(_f.Outside, $"s-{Guid.NewGuid():N}.txt"); File.WriteAllText(secret, "TOP SECRET");
        var inside = Path.Combine(_f.Approved, $"alias-{Guid.NewGuid():N}.txt");
        Assert.True(CreateHardLinkW(inside, secret, IntPtr.Zero), "could not create a hard link in the test");
        Assert.Equal(2, HardLinks.Count(inside));

        var refs = new RefTable(); var uploads = 0;
        var actions = new FileActions(new PathGuard(new[] { _f.Approved }), refs, (_, _, _, _) => { uploads++; return Task.FromResult("t"); });
        var r = refs.Create(inside);
        Assert.Equal("hard_linked", (await actions.SendAsync("s", r, default)).Error);
        Assert.Equal(0, uploads);
        Assert.Equal("hard_linked", actions.PrepareDelete(new[] { r }).Error);
        Assert.True(File.Exists(secret));
    }

    [Fact] public void An_ordinary_file_has_one_name_and_passes()
    {
        if (!OperatingSystem.IsWindows()) return;
        var p = _f.Write($"plain-{Guid.NewGuid():N}.txt");
        Assert.Equal(1, HardLinks.Count(p));
        Assert.False(HardLinks.MustRefuse(p));
    }
}
