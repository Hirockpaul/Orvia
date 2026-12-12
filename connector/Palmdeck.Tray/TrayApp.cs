using System.Drawing.Drawing2D;
using Palmdeck.Connector.Control;
using Palmdeck.Connector.Files;
using Palmdeck.Connector.Host;
using Palmdeck.Connector.Ipc;
using Palmdeck.Connector.Machine;

namespace Palmdeck.Tray;

/// <summary>
/// The part of Palmdeck the PC owner sees: tray icon, the "AI is controlling this PC" banner, the STOP button and the
/// pairing prompts. It holds no secrets and no network access; everything goes through the service over a local pipe.
/// All logic lives in AgentClient (tested on Linux); this file is only UI. NOT yet run on Windows: see deploy/windows/README.md.
/// </summary>
internal sealed class TrayApp : ApplicationContext
{
    private readonly AgentClient _client = new();
    private readonly NotifyIcon _icon = new() { Visible = true };
    private readonly BannerForm _banner;
    private readonly ToolStripMenuItem _status = new("Starting…") { Enabled = false };
    private readonly ToolStripMenuItem _stop = new("STOP the AI now");
    private readonly ToolStripMenuItem _resume = new("Let the AI work again");
    private readonly ToolStripMenuItem _pair = new("Pair this PC with my phone…");
    private readonly CancellationTokenSource _cts = new();
    private readonly SynchronizationContext _ui;
    private readonly System.Windows.Forms.Timer _tick = new() { Interval = 1000 };
    private StateSnapshot _state = new(false, false, false, false);
    private Form? _codeForm;

    public TrayApp()
    {
        _ui = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();
        _banner = new BannerForm(async () => await StopAsync());

        _stop.Click += async (_, _) => await StopAsync();
        _resume.Click += async (_, _) => { if (!await _client.ResumeAsync()) NotConnected(); };
        _pair.Click += async (_, _) => { if (!await _client.RequestPairingAsync()) NotConnected(); };
        var quit = new ToolStripMenuItem("Close this tray icon (the service keeps running)");
        quit.Click += (_, _) => ExitThread();
        _icon.ContextMenuStrip = new ContextMenuStrip();
        _icon.ContextMenuStrip.Items.AddRange(new ToolStripItem[] { _status, new ToolStripSeparator(), _stop, _resume, _pair, new ToolStripSeparator(), quit });

        _client.State += s => _ui.Post(_ => { _state = s; Refresh(); }, null);
        _client.PairCode += (code, until, link) => _ui.Post(_ => ShowCode(code, until, link), null);
        _client.PairAsk += user => _ui.Post(_ => AskAllow(user), null);
        _client.Info += m => _ui.Post(_ => { _codeForm?.Close(); _codeForm = null; _icon.ShowBalloonTip(5000, "Palmdeck", m, ToolTipIcon.Info); }, null);
        // lock / close-app must run in THIS (the user's) session; the service cannot do it from Session 0
        _client.UserAction = (action, proc) =>
        {
            var sys = new WindowsSystemControl();
            return action switch
            {
                "lock" => sys.LockAsync(_cts.Token),
                "close-app" when proc is not null => sys.CloseAppAsync(proc, _cts.Token),
                // The service already checked the path (approved folder, real file, approval verified); the pipe is limited to the desktop user.
                "recycle" when proc is not null => sys.RecycleAsync(proc, _cts.Token),
                "print" when proc is not null => sys.PrintAsync(proc, _cts.Token),
                _ => Task.FromResult(CommandReply.Fail("not_supported")),
            };
        };

        _tick.Tick += (_, _) => Refresh();   // also notices when the service goes away
        _tick.Start();
        Refresh();
        _ = _client.RunAsync(_cts.Token);
    }

    private async Task StopAsync()
    {
        // A Stop that was not delivered is not a Stop: say so loudly.
        if (!await _client.StopAsync()) NotConnected();
    }

    private void NotConnected() =>
        MessageBox.Show("The Palmdeck service is not running, so nothing is controlling this PC.\n\nIf this looks wrong, open Services and start “Palmdeck Connector”.",
            "Palmdeck", MessageBoxButtons.OK, MessageBoxIcon.Warning);

    private void Refresh()
    {
        var connected = _client.Connected;
        var (text, color) =
            !connected ? ("Palmdeck service is not running", Color.Gray)
            : _state.Stopped ? ("AI is STOPPED. It cannot touch this PC.", Color.Crimson)
            : !_state.Paired ? ("Not paired with a phone yet", Color.Goldenrod)
            : !_state.Online ? ("Paired, but offline", Color.Goldenrod)
            : _state.Controlling ? ("AI is controlling this PC", Color.DarkOrange)
            : ("Connected, waiting for instructions", Color.SeaGreen);
        _status.Text = text;
        _icon.Text = ("Palmdeck: " + text)[..Math.Min(63, ("Palmdeck: " + text).Length)];   // NotifyIcon text limit
        SetIcon(color);
        _stop.Enabled = connected && !_state.Stopped;
        _resume.Enabled = connected && _state.Stopped;
        _pair.Enabled = connected && !_state.Paired;
        _banner.Visible = connected && _state.Controlling;    // the visible indicator required by the safety rules
    }

    private void SetIcon(Color c)
    {
        using var bmp = new Bitmap(32, 32);
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using var b = new SolidBrush(c);
            g.FillEllipse(b, 3, 3, 26, 26);
        }
        var old = _icon.Icon;
        _icon.Icon = Icon.FromHandle(bmp.GetHicon());
        old?.Dispose();
    }

    private void ShowCode(string code, DateTime until, string? link)
    {
        _codeForm?.Close();
        var png = link is null ? null : PairingQr.TryPng(link);   // drawn here from the link; never fetched from anywhere
        var f = new Form { Text = "Pair with Palmdeck", Width = 380, Height = png is null ? 190 : 520, StartPosition = FormStartPosition.CenterScreen, TopMost = true, FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false };
        f.Controls.Add(new Label { Text = "Enter this code in the Palmdeck phone app:", Dock = DockStyle.Top, Height = 40, TextAlign = ContentAlignment.BottomCenter });
        f.Controls.Add(new Label { Text = code, Dock = DockStyle.Fill, Font = new Font("Consolas", 30, FontStyle.Bold), TextAlign = ContentAlignment.MiddleCenter });
        f.Controls.Add(new Label { Text = $"Valid until {until.ToLocalTime():HH:mm}", Dock = DockStyle.Bottom, Height = 30, TextAlign = ContentAlignment.MiddleCenter });
        if (png is not null)
        {
            f.Controls.Add(new PictureBox { Image = Image.FromStream(new MemoryStream(png)), SizeMode = PictureBoxSizeMode.Zoom, Dock = DockStyle.Bottom, Height = 300, AccessibleName = "Pairing QR code" });
            f.Controls.Add(new Label { Text = "Or scan this with the Palmdeck phone app:", Dock = DockStyle.Bottom, Height = 24, TextAlign = ContentAlignment.MiddleCenter });
        }
        _codeForm = f;
        f.Show();
    }

    private async void AskAllow(string userHint)
    {
        _codeForm?.Close(); _codeForm = null;
        var level = AllowDialog.Ask(userHint);                // modal; only a person at this PC can click
        await _client.AnswerAllowAsync(level);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) { _cts.Cancel(); _tick.Dispose(); _icon.Visible = false; _icon.Dispose(); _banner.Dispose(); }
        base.Dispose(disposing);
    }
}

/// <summary>Small always-on-top red bar shown while the AI is acting. Has its own STOP button.</summary>
internal sealed class BannerForm : Form
{
    public BannerForm(Func<Task> stop)
    {
        FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true; StartPosition = FormStartPosition.Manual;
        BackColor = Color.Firebrick; Width = 360; Height = 38;
        var wa = Screen.PrimaryScreen!.WorkingArea;
        Location = new Point(wa.Left + (wa.Width - Width) / 2, wa.Top);
        var btn = new Button { Text = "STOP", Dock = DockStyle.Right, Width = 80, BackColor = Color.White, FlatStyle = FlatStyle.Flat };
        btn.Click += async (_, _) => await stop();
        Controls.Add(btn);
        Controls.Add(new Label { Text = "AI is controlling this PC", ForeColor = Color.White, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, Font = new Font(SystemFonts.DefaultFont, FontStyle.Bold) });
    }
    protected override bool ShowWithoutActivation => true;   // never steal focus from what the user is doing
}

/// <summary>The consent screen. Default focus is DENY.</summary>
internal static class AllowDialog
{
    public static string? Ask(string userHint)
    {
        string? result = null;
        using var f = new Form { Text = "Allow Palmdeck to control this PC?", Width = 460, Height = 230, StartPosition = FormStartPosition.CenterScreen, TopMost = true, FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false };
        f.Controls.Add(new Label { Left = 15, Top = 15, Width = 420, Height = 80, Text = $"A phone signed in as {userHint} is asking to control THIS PC.\n\nOnly allow this if it is you. Choose how much it may do:\nBasic = find & send files · Standard = + lock, shutdown, close apps (each needs your phone's approval) · Full = everything" });
        Button Make(string text, string? level, int left)
        {
            var b = new Button { Text = text, Left = left, Top = 120, Width = 100, Height = 36 };
            b.Click += (_, _) => { result = level; f.Close(); };
            f.Controls.Add(b);
            return b;
        }
        var deny = Make("Deny", null, 15);
        Make("Allow: Basic", "basic", 125); Make("Standard", "standard", 235); Make("Full", "full", 345);
        f.AcceptButton = deny; f.CancelButton = deny; f.ActiveControl = deny;
        f.ShowDialog();
        return result;
    }
}
