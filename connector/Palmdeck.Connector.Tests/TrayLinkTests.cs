using System.IO.Pipes;
using System.Text;
using Palmdeck.Connector;
using Palmdeck.Connector.Control;
using Palmdeck.Connector.Files;
using Palmdeck.Connector.Ipc;
using Xunit;

public class ControlStateTests : IDisposable
{
    private readonly string _flag = Path.Combine(Path.GetTempPath(), "palmdeck-stop-" + Guid.NewGuid());
    public void Dispose() { if (File.Exists(_flag)) File.Delete(_flag); }

    [Fact] public void Stop_cancels_the_token_and_Resume_gives_a_fresh_one()
    {
        var s = new ControlState();
        var t1 = s.StopToken;
        Assert.False(t1.IsCancellationRequested);
        s.Stop();
        Assert.True(s.Stopped); Assert.True(t1.IsCancellationRequested); Assert.True(s.StopToken.IsCancellationRequested);
        s.Resume();
        Assert.False(s.Stopped); Assert.False(s.StopToken.IsCancellationRequested);
    }

    [Fact] public void Stop_survives_a_restart_until_the_owner_resumes()
    {
        var a = new ControlState(_flag);
        a.Stop();
        var afterReboot = new ControlState(_flag);          // a brand-new process reading the same file
        Assert.True(afterReboot.Stopped);
        Assert.True(afterReboot.StopToken.IsCancellationRequested);
        afterReboot.Resume();
        Assert.False(new ControlState(_flag).Stopped);
    }

    [Fact] public void Controlling_is_true_only_while_a_command_runs_and_events_fire()
    {
        var s = new ControlState(); var seen = new List<bool>();
        s.Changed += snap => seen.Add(snap.Controlling);
        s.BeginCommand(); s.BeginCommand(); Assert.True(s.Snapshot().Controlling);
        s.EndCommand(); Assert.True(s.Snapshot().Controlling);          // still one running
        s.EndCommand(); Assert.False(s.Snapshot().Controlling);
        s.EndCommand(); Assert.False(s.Snapshot().Controlling);         // never goes negative
        Assert.Contains(true, seen);
    }

    [Fact] public void Stop_and_resume_are_idempotent_and_raise_one_event_each()
    {
        var s = new ControlState(); var n = 0;
        s.Changed += _ => n++;
        s.Stop(); s.Stop(); s.Resume(); s.Resume();
        Assert.Equal(2, n);
    }
}

public class LineReaderTests
{
    private sealed class OneByteStream(byte[] data) : Stream
    {
        private int _p;
        public override int Read(byte[] b, int o, int c) => _p >= data.Length ? 0 : (b[o] = data[_p++]) * 0 + 1;
        public override bool CanRead => true; public override bool CanSeek => false; public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException(); public override long Position { get => 0; set { } }
        public override void Flush() { } public override long Seek(long o, SeekOrigin s) => 0; public override void SetLength(long v) { } public override void Write(byte[] b, int o, int c) { }
    }

    [Fact] public async Task Reads_lines_even_when_bytes_arrive_one_at_a_time_and_handles_CRLF()
    {
        var r = new LineReader(new OneByteStream(Encoding.UTF8.GetBytes("one\r\ntwo\nthree")));
        Assert.Equal("one", await r.ReadLineAsync(default));
        Assert.Equal("two", await r.ReadLineAsync(default));
        Assert.Null(await r.ReadLineAsync(default));        // "three" has no newline: end of stream
    }

    [Fact] public async Task A_line_over_the_cap_is_refused_instead_of_buffered_forever()
    {
        var r = new LineReader(new MemoryStream(Encoding.UTF8.GetBytes(new string('a', 5000))), maxLine: 1000);
        await Assert.ThrowsAsync<InvalidDataException>(() => r.ReadLineAsync(default));
    }
}

public class TrayLinkTests : IAsyncLifetime
{
    private readonly string _pipe = "palmdeck-test-" + Guid.NewGuid().ToString("N");
    private readonly ControlState _state = new();
    private AgentServer _server = null!;
    private readonly CancellationTokenSource _cts = new();
    private readonly List<StateSnapshot> _seen = new();
    private readonly List<string> _log = new();   // what the server said: included in failures so a CI-only problem can be diagnosed
    private AgentClient _client = null!;

    public Task InitializeAsync()
    {
        _server = new AgentServer(_state, _pipe, m => { lock (_log) _log.Add(m); }) { UserActionTimeout = TimeSpan.FromMilliseconds(600) };
        _server.Start();
        return Task.CompletedTask;
    }
    public async Task DisposeAsync() { _cts.Cancel(); await _server.DisposeAsync(); }

    private async Task<AgentClient> Connect()
    {
        _client = new AgentClient(_pipe);
        _client.State += s => { lock (_seen) _seen.Add(s); };
        _ = _client.RunAsync(_cts.Token);
        await Until(() => _server.TrayConnected && _client.Connected);   // both ends really up
        return _client;
    }
    private static async Task Until(Func<bool> cond, int ms = 4000)
    {
        for (var i = 0; i < ms / 20; i++) { if (cond()) return; await Task.Delay(20); }
        throw new TimeoutException("condition not met");
    }
    private StateSnapshot? Last() { lock (_seen) return _seen.LastOrDefault(); }

    [Fact] public async Task Tray_gets_the_current_state_and_every_change_including_the_banner()
    {
        _state.SetPaired(true);
        await Connect();
        await Until(() => Last()?.Paired == true);
        _state.BeginCommand();
        await Until(() => Last()?.Controlling == true);     // banner on
        _state.EndCommand();
        await Until(() => Last()?.Controlling == false);    // banner off
    }

    [Fact] public async Task The_STOP_button_stops_the_AI_and_Resume_restores_it()
    {
        var c = await Connect();
        await c.StopAsync();
        await Until(() => _state.Stopped);
        await Until(() => Last()?.Stopped == true);
        await c.ResumeAsync();
        await Until(() => !_state.Stopped);
    }

    [Fact] public async Task A_stop_that_cannot_be_delivered_says_so()
    {
        var offline = new AgentClient("palmdeck-no-such-pipe-" + Guid.NewGuid().ToString("N"));
        Assert.False(offline.Connected);
        Assert.False(await offline.StopAsync());           // the tray must show "not connected", never pretend it stopped
    }

    [Fact] public async Task Lock_and_close_app_are_forwarded_to_the_user_session_and_results_come_back()
    {
        var c = await Connect();
        var calls = new List<string>();
        c.UserAction = (a, p) => { calls.Add($"{a}:{p}"); return Task.FromResult(a == "lock" ? new CommandReply(true) : CommandReply.Fail("not_running")); };
        Assert.True((await _server.RunUserActionAsync("lock", null, default)).Ok);
        Assert.Equal("not_running", (await _server.RunUserActionAsync("close-app", "notepad.exe", default)).Error);
        Assert.Equal(new[] { "lock:", "close-app:notepad.exe" }, calls);
    }

    [Fact] public async Task Without_a_tray_user_actions_fail_cleanly()
    {
        Assert.Equal("tray_not_running", (await _server.RunUserActionAsync("lock", null, default)).Error);
    }

    [Fact] public async Task A_tray_that_never_answers_times_out()
    {
        var c = await Connect();
        c.UserAction = async (_, _) => { await Task.Delay(5000); return new CommandReply(true); };
        Assert.Equal("tray_timeout", (await _server.RunUserActionAsync("lock", null, default)).Error);
    }

    [Fact] public async Task Pairing_allow_comes_only_from_the_tray_and_only_valid_levels_count()
    {
        var c = await Connect();
        string? asked = null;
        c.PairAsk += u => asked = u;
        foreach (var (reply, expected) in new (string?, string?)[] { ("standard", "standard"), ("full", "full"), (null, null), ("root", null), ("STANDARD", null), ("", null) })
        {
            asked = null;
            var pending = _server.AskAllowAsync("al***@x.io", default);
            await Until(() => asked is not null);
            Assert.Equal("al***@x.io", asked);
            await c.AnswerAllowAsync(reply);
            Assert.Equal(expected, await pending);
        }
    }

    [Fact] public async Task With_nobody_at_the_PC_pairing_is_denied_not_auto_allowed()
    {
        Assert.Null(await _server.AskAllowAsync("x", default));
    }

    [Fact] public async Task If_the_tray_disappears_while_a_prompt_is_open_the_answer_is_deny()
    {
        var c = await Connect();
        var asked = false; c.PairAsk += _ => asked = true;
        var pending = _server.AskAllowAsync("x", default);
        await Until(() => asked);
        await _cts.CancelAsync();                              // tray goes away
        Assert.Null(await pending.WaitAsync(TimeSpan.FromSeconds(5)));
    }

    [Fact] public async Task A_stray_allow_with_no_open_prompt_does_nothing()
    {
        var c = await Connect();
        await c.AnswerAllowAsync("full");
        await Task.Delay(100);
        var asked = false; c.PairAsk += _ => asked = true;
        var pending = _server.AskAllowAsync("x", default);     // a LATER prompt must not inherit the stray answer
        await Until(() => asked);
        await c.AnswerAllowAsync("basic");
        Assert.Equal("basic", await pending);
    }

    [Fact] public async Task Pair_request_event_is_raised()
    {
        var c = await Connect();
        var raised = false; _server.PairRequested += () => raised = true;
        await c.RequestPairingAsync();
        await Until(() => raised);
    }

    [Fact] public async Task Garbage_and_unknown_messages_are_ignored_and_oversized_ones_drop_the_link_but_not_the_server()
    {
        var raw = new NamedPipeClientStream(".", _pipe, PipeDirection.InOut, PipeOptions.Asynchronous);
        try
        {
            await raw.ConnectAsync(3000);
            _ = raw.CopyToAsync(Stream.Null);                   // like a real tray, keep reading what the server sends (state snapshots)
            await Until(() => _server.TrayConnected);
            foreach (var junk in new[] { "not json", "{}", "[]", "{\"type\":\"launch-missiles\"}", "{\"type\":\"user-action-result\"}", "{\"type\":\"allow\",\"level\":5}" })
                await raw.WriteAsync(Encoding.UTF8.GetBytes(junk + "\n")).AsTask().WaitAsync(TimeSpan.FromSeconds(5));
            await raw.WriteAsync(Encoding.UTF8.GetBytes("{\"type\":\"stop\"}\n")).AsTask().WaitAsync(TimeSpan.FromSeconds(5));
            await Until(() => _state.Stopped);                  // still alive, and a real message afterwards works
            // No newline, over the cap. Every wait is bounded: on Windows this write blocks until the server reads or hangs up, and an
            // unbounded wait here once hung the whole CI run. A broken pipe is the EXPECTED answer (the server cut us off).
            try { await raw.WriteAsync(Encoding.UTF8.GetBytes(new string('x', 40_000))).AsTask().WaitAsync(TimeSpan.FromSeconds(8)); }
            catch (IOException) { }
            catch (TimeoutException) { string log; lock (_log) log = string.Join(" | ", _log); throw new TimeoutException("the oversized write never finished; server log: " + log); }
            await Until(() => !_server.TrayConnected, 8000);    // server cut us off
        }
        finally { raw.Dispose(); }
        _state.Resume();
        var c = await Connect();                                // and a legitimate tray can reconnect afterwards
        await c.StopAsync();
        await Until(() => _state.Stopped);
    }
}
