using System.Security.Principal;
using System.Text;
using Palmdeck.Connector.Machine;
using Xunit;

/// <summary>The REAL Windows Recycle Bin call (SHFileOperation). Only runs on Windows; elsewhere it passes trivially.</summary>
public class RecycleBinTests
{
    [Fact] public async Task A_file_really_goes_to_the_Recycle_Bin_and_is_not_deleted_for_good()
    {
        if (!OperatingSystem.IsWindows()) return;
        var name = $"palmdeck-recycle-test-{Guid.NewGuid():N}.txt";
        var path = Path.Combine(Path.GetTempPath(), name);                  // temp lives on the system drive, which has a Recycle Bin
        File.WriteAllText(path, "dummy");

        var r = await new WindowsSystemControl().RecycleAsync(path, default);

        Assert.True(r.Ok, "RecycleAsync failed: " + r.Error);
        Assert.False(File.Exists(path));
        // Proof it was MOVED, not erased: the bin keeps a "$I" record holding the original path (UTF-16) for every item.
        var sid = WindowsIdentity.GetCurrent().User!.Value;
        var bin = Path.Combine(Path.GetPathRoot(path)!, "$Recycle.Bin", sid);
        Assert.True(Directory.Exists(bin), "no Recycle Bin folder for this user at " + bin);
        var needle = Encoding.Unicode.GetBytes(name);
        var found = Directory.EnumerateFiles(bin, "$I*").Any(f => { try { return File.ReadAllBytes(f).AsSpan().IndexOf(needle) >= 0; } catch { return false; } });
        Assert.True(found, "the file is gone but is NOT in the Recycle Bin: it was deleted permanently");
    }

    [Fact] public async Task A_missing_file_or_a_folder_is_refused_and_touched_not_at_all()
    {
        if (!OperatingSystem.IsWindows()) return;
        var ctl = new WindowsSystemControl();
        Assert.Equal("not_found", (await ctl.RecycleAsync(Path.Combine(Path.GetTempPath(), "palmdeck-nope-" + Guid.NewGuid().ToString("N")), default)).Error);
        var dir = Path.Combine(Path.GetTempPath(), "palmdeck-dir-" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(dir);
        try { Assert.Equal("not_found", (await ctl.RecycleAsync(dir, default)).Error); Assert.True(Directory.Exists(dir)); }
        finally { Directory.Delete(dir, true); }
    }
}
