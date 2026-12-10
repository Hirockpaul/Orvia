using System.Security.Cryptography;

namespace Palmdeck.Connector.Files;

/// <summary>
/// Maps opaque ids ("f_ab12…") to real paths. The backend/phone only ever sees the id, never a path, so a
/// compromised backend cannot name an arbitrary file: it can only ask for ones this PC listed recently.
/// </summary>
public sealed class RefTable(Func<DateTime>? clock = null, TimeSpan? ttl = null, int max = 500)
{
    private readonly Dictionary<string, (string Path, DateTime Expires)> _items = new();
    private readonly object _lock = new();
    private readonly Func<DateTime> _now = clock ?? (() => DateTime.UtcNow);
    private readonly TimeSpan _ttl = ttl ?? TimeSpan.FromMinutes(30);
    private const string Alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

    public string Create(string realPath)
    {
        lock (_lock)
        {
            Purge();
            while (_items.Count >= max) _items.Remove(_items.MinBy(kv => kv.Value.Expires).Key); // evict oldest
            var id = "f_" + RandomNumberGenerator.GetString(Alphabet, 16);
            _items[id] = (realPath, _now() + _ttl);
            return id;
        }
    }

    public string? TryGet(string id)
    {
        lock (_lock)
        {
            Purge();
            return _items.TryGetValue(id, out var v) ? v.Path : null;
        }
    }

    private void Purge()
    {
        var now = _now();
        foreach (var k in _items.Where(kv => kv.Value.Expires <= now).Select(kv => kv.Key).ToList()) _items.Remove(k);
    }
}
