namespace Palmdeck.Connector;

/// <summary>Server close codes (see backend routes/connector.ts) and what the connector should do about them.</summary>
public static class CloseCodes
{
    public const int BadMessage = 4400;
    public const int Unauthorized = 4401;
    public const int Revoked = 4403;
    public const int Replaced = 4000;

    /// <summary>Retrying cannot help (or would cause flapping), so stop instead of hammering the server.</summary>
    public static bool IsFatal(int? code) => code is Unauthorized or Revoked or Replaced;

    public static string Describe(int? code) => code switch
    {
        Unauthorized => "unauthorized (bad key)",
        Revoked => "this PC is unknown or was revoked",
        Replaced => "another connector instance took over this PC",
        BadMessage => "server rejected a message",
        _ => "connection closed",
    };
}
