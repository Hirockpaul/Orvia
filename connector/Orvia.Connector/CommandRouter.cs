using System.Text.Json;
using System.Text.RegularExpressions;
using Orvia.Connector.Files;

namespace Orvia.Connector;

/// <summary>
/// Rule 3 of AGENTS.md: the connector does NOT trust the backend. Every command is re-validated here with the same
/// strictness as the backend's schemas: known action, no extra properties, bounded values.
/// </summary>
public sealed class CommandRouter(FileActions files)
{
    private static readonly Regex ExtPattern = new("^[a-z0-9]{1,10}$", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly char[] BadNameChars = { '\\', '/', ':', '*', '?', '"', '<', '>', '|', '\0' };

    // Implemented actions only. Everything else (including risky ones) is refused until its handler + approval exist.
    public static readonly IReadOnlySet<string> Supported = new HashSet<string> { "files.search", "files.send" };

    public async Task<CommandReply> HandleAsync(string stepId, string action, JsonElement args, CancellationToken ct)
    {
        if (!Supported.Contains(action)) return CommandReply.Fail("not_supported");
        if (args.ValueKind != JsonValueKind.Object) return CommandReply.Fail("invalid_args");
        try
        {
            switch (action)
            {
                case "files.search":
                    return TryParseSearch(args, out var s) ? await Task.Run(() => files.Search(s!, ct), ct) : CommandReply.Fail("invalid_args");
                case "files.send":
                    return TryParseSend(args, out var r) ? await files.SendAsync(stepId, r!, ct) : CommandReply.Fail("invalid_args");
            }
        }
        catch (OperationCanceledException) { return CommandReply.Fail("timeout"); }
        catch (HttpRequestException) { return CommandReply.Fail("upload_failed"); }
        catch (Exception) { return CommandReply.Fail("internal_error"); } // never crash the connector, never leak details
        return CommandReply.Fail("not_supported");
    }

    public static bool TryParseSearch(JsonElement a, out SearchArgs? result)
    {
        result = null;
        string? name = null, ext = null; int? days = null;
        foreach (var p in a.EnumerateObject())
        {
            switch (p.Name)
            {
                case "name" when p.Value.ValueKind == JsonValueKind.String: name = p.Value.GetString()!.Trim(); break;
                case "ext" when p.Value.ValueKind == JsonValueKind.String: ext = p.Value.GetString(); break;
                case "modifiedWithinDays" when p.Value.ValueKind == JsonValueKind.Number && p.Value.TryGetInt32(out var d): days = d; break;
                default: return false; // unknown property or wrong type
            }
        }
        if (name is null || name.Length is < 1 or > 100 || name.IndexOfAny(BadNameChars) >= 0) return false;
        if (ext is not null && !ExtPattern.IsMatch(ext)) return false;
        if (days is < 1 or > 365) return false;
        result = new SearchArgs(name, ext, days);
        return true;
    }

    public static bool TryParseSend(JsonElement a, out string? fileRef)
    {
        fileRef = null;
        var props = a.EnumerateObject().ToList();
        if (props.Count != 1 || props[0].Name != "fileRef" || props[0].Value.ValueKind != JsonValueKind.String) return false;
        var v = props[0].Value.GetString()!;
        if (!FileActions.RefPattern.IsMatch(v)) return false;
        fileRef = v;
        return true;
    }
}
