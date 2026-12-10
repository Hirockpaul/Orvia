namespace Palmdeck.Connector;

/// <summary>Exponential backoff with "full jitter": delay = random(0, min(cap, base * 2^attempt)).
/// Jitter stops many PCs from reconnecting in lockstep after a server restart.</summary>
public sealed class Backoff
{
    private readonly TimeSpan _base, _cap;
    private readonly Func<double> _random;
    private int _attempt;

    public Backoff(TimeSpan? baseDelay = null, TimeSpan? cap = null, Func<double>? random = null)
    {
        _base = baseDelay ?? TimeSpan.FromSeconds(1);
        _cap = cap ?? TimeSpan.FromSeconds(60);
        _random = random ?? Random.Shared.NextDouble;
    }

    public int Attempt => _attempt;

    public TimeSpan Next()
    {
        var ceilingMs = Math.Min(_cap.TotalMilliseconds, _base.TotalMilliseconds * Math.Pow(2, Math.Min(_attempt, 30)));
        _attempt++;
        return TimeSpan.FromMilliseconds(ceilingMs * _random());
    }

    public void Reset() => _attempt = 0;
}
