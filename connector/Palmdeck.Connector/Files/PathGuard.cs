namespace Palmdeck.Connector.Files;

public sealed record ApprovedRoot(string Label, string RealPath);

/// <summary>
/// Decides whether a path may be touched. Everything is resolved through symlinks/junctions FIRST, then compared
/// to the approved folders on a path-segment boundary (so /home/a/Downloads2 is not "inside" /home/a/Downloads).
/// </summary>
public sealed class PathGuard
{
    private static readonly StringComparison Cmp = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
    private static readonly char Sep = Path.DirectorySeparatorChar;

    public IReadOnlyList<ApprovedRoot> Roots { get; }
    public IReadOnlyList<string> Rejected { get; }

    public PathGuard(IEnumerable<string> folders)
    {
        var roots = new List<ApprovedRoot>();
        var rejected = new List<string>();
        foreach (var f in folders)
        {
            try
            {
                var full = Path.GetFullPath(f);
                // A filesystem root ("/" or "C:\") would approve everything.
                if (!Directory.Exists(full) || Path.GetPathRoot(full) == full) { rejected.Add(f); continue; }
                var real = RealPath(full);
                if (roots.All(r => !r.RealPath.Equals(real, Cmp)))
                    roots.Add(new ApprovedRoot(Path.GetFileName(real.TrimEnd(Sep)), real));
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException) { rejected.Add(f); }
        }
        Roots = roots;
        Rejected = rejected;
    }

    /// <summary>Follow every symlink/junction in every component. Bounded, so loops cannot hang us.</summary>
    public static string RealPath(string path, int depth = 0)
    {
        if (depth > 8) throw new IOException("too many symbolic links");
        var full = Path.GetFullPath(path);
        var root = Path.GetPathRoot(full)!;
        var cur = root;
        foreach (var part in full[root.Length..].Split(Sep, StringSplitOptions.RemoveEmptyEntries))
        {
            var next = Path.Combine(cur, part);
            FileSystemInfo info = Directory.Exists(next) ? new DirectoryInfo(next) : new FileInfo(next);
            if (info.Exists && info.LinkTarget is not null)
            {
                var target = info.ResolveLinkTarget(returnFinalTarget: true);
                if (target is not null) next = RealPath(target.FullName, depth + 1);
            }
            cur = next;
        }
        return cur;
    }

    /// <summary>Syntax we never accept: NUL, Windows UNC/device paths, alternate data streams, reserved device names.</summary>
    public static bool HasSuspiciousSyntax(string path, bool windows)
    {
        if (string.IsNullOrWhiteSpace(path) || path.Contains('\0')) return true;
        if (!windows) return false;
        if (path.StartsWith(@"\\") || path.StartsWith("//")) return true;     // UNC, \\?\ and \\.\ device paths
        if (path.IndexOf(':', Math.Min(2, path.Length)) >= 0) return true;    // "file.txt:stream" (only "C:" at index 1 is OK)
        var reserved = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            { "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9" };
        return path.Split('\\', '/').Any(seg => reserved.Contains(Path.GetFileNameWithoutExtension(seg.TrimEnd('.', ' '))));
    }

    public static bool IsUnder(string root, string path)
    {
        if (path.Equals(root, Cmp)) return true;
        var prefix = root.EndsWith(Sep) ? root : root + Sep;
        return path.StartsWith(prefix, Cmp);
    }

    /// <summary>The real path if (and only if) it is inside an approved folder; otherwise null.</summary>
    public string? ResolveInside(string candidate)
    {
        if (HasSuspiciousSyntax(candidate, OperatingSystem.IsWindows())) return null;
        try
        {
            var real = RealPath(candidate);
            return Roots.Any(r => IsUnder(r.RealPath, real)) ? real : null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException) { return null; }
    }

    /// <summary>"Downloads/old/file.pdf": what the phone sees, never an absolute path.</summary>
    public string Display(string realPath)
    {
        var root = Roots.FirstOrDefault(r => IsUnder(r.RealPath, realPath));
        return root is null ? Path.GetFileName(realPath)
            : string.Join('/', new[] { root.Label }.Concat(Path.GetRelativePath(root.RealPath, realPath).Split(Sep).Where(p => p != ".")));
    }
}
