using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using Microsoft.Win32.SafeHandles;

namespace Palmdeck.Connector.Files;

/// <summary>
/// A hard link is a second name for the same file data. One inside an approved folder can point at a file outside it,
/// and no path check can see that (the path really is inside). So files with more than one name are refused for send and delete.
/// Windows only: .NET has no cross-platform way to read the link count. On Linux/macOS (dev machines) this returns "unknown".
/// </summary>
public static class HardLinks
{
    /// <returns>number of names the file has; null = not checked on this OS; -1 = could not be determined (callers must refuse).</returns>
    public static int? Count(string path) => OperatingSystem.IsWindows() ? WindowsCount(path) : null;

    // Pack = 4: Windows declares the three times as FILETIME (two 32-bit halves), so nothing is 8-byte aligned. Found by the Windows CI run:
    // with the default packing every later field was read from the wrong offset (link count came back as 65536).
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct ByHandleFileInformation
    {
        public uint FileAttributes; public long CreationTime, LastAccessTime, LastWriteTime;
        public uint VolumeSerialNumber, FileSizeHigh, FileSizeLow, NumberOfLinks, FileIndexHigh, FileIndexLow;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out ByHandleFileInformation info);

    [SupportedOSPlatform("windows")]
    private static int WindowsCount(string path)
    {
        try
        {
            using var h = File.OpenHandle(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            return GetFileInformationByHandle(h, out var info) ? (int)info.NumberOfLinks : -1;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return -1; }
    }

    /// <summary>True when the file must be refused: more than one name, or we could not tell (on Windows).</summary>
    public static bool MustRefuse(string path) => Count(path) is { } n && n != 1;
}
