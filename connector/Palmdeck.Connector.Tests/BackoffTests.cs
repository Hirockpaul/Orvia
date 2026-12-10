using Palmdeck.Connector;
using Xunit;

public class BackoffTests
{
    private static Backoff Max() => new(TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(60), () => 1.0); // no jitter reduction
    private static Backoff Zero() => new(TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(60), () => 0.0);

    [Fact]
    public void Ceiling_doubles_each_attempt()
    {
        var b = Max();
        Assert.Equal([1, 2, 4, 8, 16, 32], Enumerable.Range(0, 6).Select(_ => b.Next().TotalSeconds));
    }

    [Fact]
    public void Ceiling_is_capped()
    {
        var b = Max();
        for (var i = 0; i < 20; i++) b.Next();
        Assert.Equal(60, b.Next().TotalSeconds);
    }

    [Fact]
    public void Never_overflows_after_many_attempts()
    {
        var b = Max();
        for (var i = 0; i < 5000; i++) Assert.True(b.Next() <= TimeSpan.FromSeconds(60));
    }

    [Fact]
    public void Jitter_scales_the_delay_between_zero_and_ceiling()
    {
        Assert.Equal(0, Zero().Next().TotalSeconds);
        var half = new Backoff(TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(60), () => 0.5);
        Assert.Equal(0.5, half.Next().TotalSeconds);
    }

    [Fact]
    public void Real_jitter_stays_in_range_and_varies()
    {
        var delays = Enumerable.Range(0, 200).Select(_ => { var b = new Backoff(); b.Next(); return b.Next().TotalSeconds; }).ToList();
        Assert.All(delays, d => Assert.InRange(d, 0, 2));
        Assert.True(delays.Distinct().Count() > 50, "jitter should spread reconnects out");
    }

    [Fact]
    public void Reset_starts_over()
    {
        var b = Max();
        b.Next(); b.Next(); b.Next();
        b.Reset();
        Assert.Equal(0, b.Attempt);
        Assert.Equal(1, b.Next().TotalSeconds);
    }
}

public class CloseCodeTests
{
    [Theory]
    [InlineData(4401)] [InlineData(4403)] [InlineData(4000)]
    public void Fatal_codes_stop_retrying(int code) => Assert.True(CloseCodes.IsFatal(code));

    [Theory]
    [InlineData(null)] [InlineData(1000)] [InlineData(1001)] [InlineData(1006)] [InlineData(4400)]
    public void Other_codes_are_retried(int? code) => Assert.False(CloseCodes.IsFatal(code));
}
