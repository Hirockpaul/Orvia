namespace Palmdeck.Tray;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        // One tray per user session.
        using var mutex = new Mutex(true, @"Local\PalmdeckTray", out var first);
        if (!first) return;
        ApplicationConfiguration.Initialize();
        Application.Run(new TrayApp());
    }
}
