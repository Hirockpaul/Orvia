namespace Palmdeck.Connector.Files;

/// <summary>
/// Files the connector will hand to the printer. Documents and pictures only: nothing that can run code (programs, scripts,
/// shortcuts) and nothing that commonly carries macros or embedded objects (old .doc, .rtf, .xlsm and friends).
/// Checked on the PC, whatever the backend says.
/// </summary>
public static class PrintableTypes
{
    private static readonly HashSet<string> Allowed = new(StringComparer.OrdinalIgnoreCase)
        { ".pdf", ".txt", ".png", ".jpg", ".jpeg", ".bmp", ".gif", ".docx" };

    public static bool IsAllowed(string path) => Allowed.Contains(Path.GetExtension(path));
}
