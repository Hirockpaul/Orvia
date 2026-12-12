using System.Text.RegularExpressions;

namespace Palmdeck.Connector.Files;

public sealed record SearchArgs(string Name, string? Ext, int? ModifiedWithinDays);
public sealed record CommandReply(bool Ok, object? Data = null, string? Error = null)
{
    public static CommandReply Fail(string code) => new(false, null, code);
}

public sealed class FileActions(PathGuard guard, RefTable refs, Func<string, string, byte[], CancellationToken, Task<string>> upload)
{
    public const int MaxResults = 20, MaxDepth = 6, MaxVisited = 100_000;
    public const long MaxBytes = 25L * 1024 * 1024;

    public CommandReply Search(SearchArgs a, CancellationToken ct)
    {
        var cutoff = a.ModifiedWithinDays is { } d ? DateTime.UtcNow.AddDays(-d) : (DateTime?)null;
        var hits = new List<FileInfo>();
        var visited = 0;
        var truncated = false;

        foreach (var root in guard.Roots)
        {
            var stack = new Stack<(string Dir, int Depth)>();
            stack.Push((root.RealPath, 0));
            while (stack.Count > 0)
            {
                ct.ThrowIfCancellationRequested();
                var (dir, depth) = stack.Pop();
                List<FileSystemInfo> entries;
                try { entries = new DirectoryInfo(dir).EnumerateFileSystemInfos().ToList(); }
                catch (Exception e) when (e is UnauthorizedAccessException or IOException) { continue; }

                foreach (var e in entries)
                {
                    if (++visited > MaxVisited) { truncated = true; goto done; }
                    // Never follow or list links: they could lead outside the approved folders.
                    if (e.LinkTarget is not null || e.Attributes.HasFlag(FileAttributes.ReparsePoint)) continue;
                    if (e is DirectoryInfo di)
                    {
                        if (depth < MaxDepth && !SensitiveFiles.IsBlockedDir(di.Name)) stack.Push((di.FullName, depth + 1));
                        continue;
                    }
                    var f = (FileInfo)e;
                    if (SensitiveFiles.IsBlocked(f.Name)) continue;
                    if (!f.Name.Contains(a.Name, StringComparison.OrdinalIgnoreCase)) continue;
                    if (a.Ext is not null && !f.Extension.TrimStart('.').Equals(a.Ext, StringComparison.OrdinalIgnoreCase)) continue;
                    if (cutoff is not null && f.LastWriteTimeUtc < cutoff) continue;
                    hits.Add(f);
                }
            }
        }
        done:
        var top = hits.OrderByDescending(f => f.LastWriteTimeUtc).Take(MaxResults).ToList();
        var items = top.Select(f => new
        {
            @ref = refs.Create(f.FullName),                                  // opaque id, not a path
            name = f.Name,
            folder = guard.Display(f.DirectoryName ?? f.FullName),
            size = f.Length,
            modified = f.LastWriteTimeUtc.ToString("o"),
        }).ToList();
        return new CommandReply(true, new { items, truncated = truncated || hits.Count > MaxResults });
    }

    public async Task<CommandReply> SendAsync(string stepId, string fileRef, CancellationToken ct)
    {
        if (refs.TryGet(fileRef) is not { } path) return CommandReply.Fail("unknown_or_expired_ref");

        // Re-check at send time: the folder list or the file system may have changed since the search.
        var real = guard.ResolveInside(path);
        if (real is null) return CommandReply.Fail("outside_approved_folders");
        var info = new FileInfo(real);
        if (!info.Exists) return CommandReply.Fail("not_found");          // also false for directories
        if (SensitiveFiles.IsBlocked(info.Name)) return CommandReply.Fail("blocked_file");
        if (HardLinks.MustRefuse(real)) return CommandReply.Fail("hard_linked");   // a second name could lead outside the approved folders
        if (info.Length > MaxBytes) return CommandReply.Fail("too_large");

        byte[] bytes;
        try { bytes = await File.ReadAllBytesAsync(real, ct); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return CommandReply.Fail("cannot_read"); }
        if (bytes.Length > MaxBytes) return CommandReply.Fail("too_large");
        // The path must still point where it did while we read it (guards against a swap during the read).
        if (guard.ResolveInside(path) != real) return CommandReply.Fail("outside_approved_folders");

        var transferId = await upload(stepId, info.Name, bytes, ct);
        return new CommandReply(true, new { transferId, name = info.Name, size = bytes.Length });
    }

    public const int MaxDeleteFiles = 20;   // stricter than the backend's 200: the PC never trusts the backend's limits

    /// <summary>
    /// Everything that must be true before a file may be recycled, checked for ALL refs before ANY is touched.
    /// Pure (no side effects), so it can run both before the approval is checked and again right before the delete.
    /// </summary>
    public (List<string>? Paths, string? Error) PrepareDelete(IReadOnlyList<string> fileRefs)
    {
        var paths = new List<string>();
        foreach (var fileRef in fileRefs)
        {
            if (refs.TryGet(fileRef) is not { } path) return (null, "unknown_or_expired_ref");
            var real = guard.ResolveInside(path);
            if (real is null) return (null, "outside_approved_folders");
            // The path must be exactly what the search saw: if a folder or file became a link since, refuse.
            if (!real.Equals(Path.GetFullPath(path), OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal)) return (null, "changed_since_search");
            var info = new FileInfo(real);
            if (!info.Exists || info.LinkTarget is not null || info.Attributes.HasFlag(FileAttributes.ReparsePoint)) return (null, "not_found");   // files only, no links
            if (SensitiveFiles.IsBlocked(info.Name)) return (null, "blocked_file");
            if (HardLinks.MustRefuse(real)) return (null, "hard_linked");
            if (paths.Contains(real)) return (null, "invalid_args");
            paths.Add(real);
        }
        return (paths, null);
    }

    /// <summary>The same checks as a delete (approved folder, still the same real file, no links, not sensitive), plus: only printable kinds.</summary>
    public (string? Path, string? Error) PreparePrint(string fileRef)
    {
        var (paths, error) = PrepareDelete(new[] { fileRef });
        if (error is not null || paths is null) return (null, error ?? "not_found");
        return PrintableTypes.IsAllowed(paths[0]) ? (paths[0], null) : (null, "not_printable");
    }

    public static readonly Regex RefPattern = new("^f_[A-Za-z0-9]{1,32}$", RegexOptions.Compiled);
}
