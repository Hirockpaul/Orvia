using System.Text;
using System.Text.Json;

namespace Palmdeck.Connector.Ipc;

/// <summary>Newline-delimited JSON with a hard size cap, so a hostile local process cannot make us buffer without limit.</summary>
public sealed class LineReader(Stream stream, int maxLine = Framing.MaxLine)
{
    private readonly byte[] _buf = new byte[4096];
    private int _pos, _len;
    private readonly MemoryStream _line = new();

    /// <returns>The next line, or null at end of stream. Throws InvalidDataException if a line exceeds the cap.</returns>
    public async Task<string?> ReadLineAsync(CancellationToken ct)
    {
        while (true)
        {
            if (_pos >= _len)
            {
                _len = await stream.ReadAsync(_buf, ct);
                _pos = 0;
                if (_len == 0) return null;
            }
            while (_pos < _len)
            {
                var b = _buf[_pos++];
                if (b == (byte)'\n')
                {
                    var s = Encoding.UTF8.GetString(_line.GetBuffer(), 0, (int)_line.Length);
                    _line.SetLength(0);
                    return s.TrimEnd('\r');
                }
                if (_line.Length >= maxLine) throw new InvalidDataException("line too long");
                _line.WriteByte(b);
            }
        }
    }
}

public static class Framing
{
    public const int MaxLine = 16 * 1024;

    public static async Task WriteAsync(Stream s, SemaphoreSlim sendLock, object message, CancellationToken ct)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(message, Protocol.Json).Concat(new[] { (byte)'\n' }).ToArray();
        await sendLock.WaitAsync(ct);
        try { await s.WriteAsync(bytes, ct); await s.FlushAsync(ct); }
        finally { sendLock.Release(); }
    }
}
